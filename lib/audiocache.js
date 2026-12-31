/**
 * 音频磁盘缓存：文件名是 key 的 sha256（`w-…` 存 wav / `p-…` 存 raw PCM），
 * 全局按总字节容量做 LRU 淘汰，不占 DSH 进程内存，重启后仍能命中。
 *
 * 同步读写：单条上限 8MB，本地 SSD 上毫秒级，比在 TTS 合成路径里再引入异步状态简单可靠。
 * @module dsh-elysia-tts/lib/audiocache
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 单条音频最大缓存体积：超大整段不值得占磁盘（也避免一次写入卡顿）。 */
export const 单条上限 = 8 * 1024 * 1024
const 文件名规则 = /^[wp]-[0-9a-f]{64}$/

/**
 * @param {object} options
 * @param {string} options.dir 缓存目录
 * @param {number} [options.maxBytes] 容量上限（字节）
 * @param {(msg: string) => void} [options.onWarn]
 */
export function createAudioCache({ dir, maxBytes = 300 * 1024 * 1024, onWarn } = {}) {
  let 上限 = Math.max(1024, Number(maxBytes) || 300 * 1024 * 1024)
  const 目录 = String(dir || '')
  let 可用 = !!目录
  /** @type {Map<string, { size: number, 序: number }>} */
  const 索引 = new Map()
  let 总字节 = 0
  let 序号 = 0

  const 告警 = (msg) => {
    try {
      onWarn?.(msg)
    } catch {}
  }

  if (可用) {
    try {
      mkdirSync(目录, { recursive: true })
    } catch (error) {
      可用 = false
      告警('目录不可用（' + ((error && error.message) || error) + '），本次不启用磁盘缓存')
    }
  }

  /** 启动/重建时扫描目录：只认自己命名的文件，按 mtime 还原 LRU 顺序。 */
  const 扫描 = () => {
    索引.clear()
    总字节 = 0
    if (!可用) return
    let names = []
    try {
      names = readdirSync(目录)
    } catch {
      return
    }
    const 列表 = []
    for (const name of names) {
      if (!文件名规则.test(name)) continue
      try {
        const st = statSync(join(目录, name))
        if (!st.isFile()) continue
        const 序 = Math.round(st.mtimeMs * 1000)
        列表.push({ name, size: st.size, 序 })
      } catch {}
    }
    列表.sort((a, b) => a.序 - b.序)
    for (const item of 列表) {
      索引.set(item.name, { size: item.size, 序: ++序号 })
      // 保留原 mtime 的相对顺序：扫描完成后重排一次序号更简单，直接按排序顺序赋新序号
      总字节 += item.size
    }
    淘汰()
  }

  const 删条目 = (name) => {
    const item = 索引.get(name)
    if (!item) return
    索引.delete(name)
    总字节 -= item.size
    try {
      rmSync(join(目录, name), { force: true })
    } catch {}
  }

  const 淘汰 = (保护 = null) => {
    while (总字节 > 上限 && 索引.size > 1) {
      let 最旧 = null
      let 最旧序 = Infinity
      for (const [name, item] of 索引) {
        if (name === 保护) continue
        if (item.序 < 最旧序) {
          最旧 = name
          最旧序 = item.序
        }
      }
      if (!最旧) break
      删条目(最旧)
    }
  }

  const 文件名 = (类别, key) => `${String(类别 || 'w').slice(0, 1)}-${createHash('sha256').update(String(key)).digest('hex')}`

  /**
   * 读一条缓存；命中时刷新访问时间（LRU）。返回 Buffer 或 undefined。
   * @param {'w'|'p'} 类别
   * @param {string} key
   * @returns {Buffer | undefined}
   */
  const 获取 = (类别, key) => {
    if (!可用) return undefined
    const name = 文件名(类别, key)
    const item = 索引.get(name)
    if (!item) return undefined
    let buf
    try {
      buf = readFileSync(join(目录, name))
    } catch {
      删条目(name)
      return undefined
    }
    item.序 = ++序号
    try {
      const now = new Date()
      utimesSync(join(目录, name), now, now)
    } catch {}
    return buf
  }

  /**
   * 写一条缓存；超过单条上限或超容量时按 LRU 淘汰旧条目。返回是否写入成功。
   * @param {'w'|'p'} 类别
   * @param {string} key
   * @param {Buffer} buf
   * @param {{ 单条最大?: number }} [opts]
   */
  const 保存 = (类别, key, buf, opts = {}) => {
    if (!可用 || !Buffer.isBuffer(buf) || !buf.length) return false
    // 超过单条上限或单条比整个容量还大，都不值得写（写进去也会立刻把别的全挤掉）
    if (buf.length > (Number(opts.单条最大) || 单条上限) || buf.length > 上限) return false
    const name = 文件名(类别, key)
    const 目标 = join(目录, name)
    const 临时 = `${目标}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    try {
      writeFileSync(临时, buf)
      renameSync(临时, 目标)
    } catch (error) {
      try {
        rmSync(临时, { force: true })
      } catch {}
      告警('写缓存失败：' + ((error && error.message) || error))
      return false
    }
    const 旧 = 索引.get(name)
    if (旧) 总字节 -= 旧.size
    索引.set(name, { size: buf.length, 序: ++序号 })
    总字节 += buf.length
    淘汰(name)
    return true
  }

  const 设置上限 = (bytes) => {
    const next = Math.max(1024, Number(bytes) || 上限)
    if (next === 上限) return
    上限 = next
    淘汰()
  }

  /** 测试/诊断用：当前索引统计。 */
  const 统计 = () => ({ files: 索引.size, bytes: 总字节, maxBytes: 上限, dir: 目录, enabled: 可用 })

  const 清空 = () => {
    for (const name of Array.from(索引.keys())) 删条目(name)
  }

  扫描()

  return { 获取, 保存, 设置上限, 统计, 清空, 重建索引: 扫描 }
}
