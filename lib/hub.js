/**
 * 事件推送中心：管理 `/elysia-tts/events` 的 SSE 连接，向浏览器推送状态快照与音频 PCM 块。
 *
 * 连接带 `?player=1` 表示浏览器侧 Web Audio 已就绪；宿主播放时优先走这条通道：
 * `play` → 若干 `chunk`(base64 s16le mono) → `end`，浏览器播完后 POST `/played {id}` 回报，
 * 这样队列进度（读文件块数、spoken）仍按「真正播完」推进。没有可用的 player 连接时，
 * 调用方（player.js）自动回退到 ffplay，老链路完全不受影响。
 * @module dsh-elysia-tts/lib/hub
 */
const 心跳毫秒 = 15000

/**
 * @param {object} [options]
 * @param {() => void} [options.onChange] player 连接增删时回调（宿主用来刷新 playback 状态）
 */
export function createHub({ onChange } = {}) {
  /** @type {Set<{ res: any, player: boolean, id: number, alive: boolean }>} */
  const 连接 = new Set()
  let 下一个连接 = 1
  let 下一个播放 = 1
  /** @type {null | { id: number, client: any, 完成: (结果: any) => void, timer: any, 已结束: boolean }} */
  let 当前播放 = null

  const 写 = (res, 文本) => {
    if (!res || res.writableEnded || res.destroyed) return false
    try {
      res.write(文本)
      return true
    } catch {
      return false
    }
  }

  const 发送 = (client, event, data) => {
    if (!client || !client.alive) return false
    const payload = typeof data === 'string' ? data : JSON.stringify(data ?? {})
    return 写(client.res, `event: ${event}\ndata: ${payload}\n\n`)
  }

  const 清理 = (client) => {
    if (!连接.delete(client)) return
    client.alive = false
    if (当前播放 && 当前播放.client === client) {
      // 播放端断开（页面刷新/关闭）：结束当前等待，避免 worker 卡住；下一段会自动回退 ffplay
      当前播放.完成({ kind: 'gone' })
    }
    try {
      client.res.end?.()
    } catch {}
    try {
      onChange?.()
    } catch {}
  }

  const 心跳 = setInterval(() => {
    for (const client of 连接) {
      if (!写(client.res, ': ping\n\n')) 清理(client)
    }
  }, 心跳毫秒)
  心跳.unref?.()

  /**
   * 登记一条 SSE 连接。handler 应立即返回，连接由 res 自己保持。
   * @param {any} req
   * @param {any} res
   * @param {{ player?: boolean }} [opts]
   */
  const 订阅 = (req, res, { player = false } = {}) => {
    try {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no'
      })
    } catch {
      return null
    }
    const client = { res, player: !!player, id: 下一个连接++, alive: true }
    连接.add(client)
    try {
      res.write('retry: 2000\n\n')
    } catch {}
    const 关闭 = () => 清理(client)
    res.on?.('close', 关闭)
    res.on?.('error', 关闭)
    req?.on?.('close', 关闭)
    try {
      onChange?.()
    } catch {}
    return client
  }

  /** 当前有 Web Audio 播放能力的连接（页面只开一个时就是它；多个时取最新连接的）。 */
  const webPlayer = () => {
    let found = null
    for (const client of 连接) {
      if (client.player && client.alive && !client.res.writableEnded && !client.res.destroyed) found = client
    }
    return found
  }

  /** 给所有 SSE 连接广播事件（状态快照等）。 */
  const 广播 = (event, data) => {
    const payload = typeof data === 'string' ? data : JSON.stringify(data ?? {})
    for (const client of 连接) {
      if (!写(client.res, `event: ${event}\ndata: ${payload}\n\n`)) 清理(client)
    }
  }

  /**
   * 打开一条 web 音频通道（当前只有一个播放端/一个串行 worker）。没有可用 player 返回 null。
   * @param {number} sr
   * @param {AbortSignal} [signal]
   */
  const 打开音频通道 = (sr, signal) => {
    if (signal && signal.aborted) return null
    const client = webPlayer()
    if (!client) return null
    if (当前播放) 当前播放.完成({ kind: 'replaced' })
    const id = 下一个播放++
    let 已结束 = false
    let 字节数 = 0
    let 结束等待 = null
    const 播放 = {
      id,
      client,
      已结束: false,
      完成(结果) {
        if (已结束) return
        已结束 = true
        播放.已结束 = true
        if (播放.timer) clearTimeout(播放.timer)
        if (signal) signal.removeEventListener('abort', 中止)
        if (当前播放 === 播放) 当前播放 = null
        结束等待?.(结果)
      }
    }
    const 结束 = new Promise((resolve) => {
      结束等待 = resolve
    })
    当前播放 = 播放

    const 停止帧 = () => {
      if (!播放.已结束) 发送(client, 'stop', { id })
    }
    function 中止() {
      停止帧()
      播放.完成({ kind: 'aborted' })
    }
    if (signal) signal.addEventListener('abort', 中止, { once: true })
    if (!发送(client, 'play', { id, sr: Number(sr) || 32000 })) {
      播放.完成({ kind: 'gone' })
      return null
    }

    return {
      id,
      web: true,
      /** 发送一块 raw PCM（s16le mono）；返回的 Promise 只用于保持统一接口。 */
      write(pcm) {
        if (播放.已结束 || !pcm || !pcm.length) return Promise.resolve()
        字节数 += pcm.length
        const ok = 发送(client, 'chunk', pcm.toString('base64'))
        if (!ok) 播放.完成({ kind: 'gone' })
        return Promise.resolve()
      },
      /** 标记发完并等待浏览器回报 played（带兜底超时、abort/断开立即结束）。 */
      async end() {
        if (播放.已结束) return { kind: 'done' }
        if (signal && signal.aborted) {
          中止()
          return await 结束
        }
        const 音频毫秒 = Math.round((字节数 / 2 / (Number(sr) || 32000)) * 1000)
        if (!发送(client, 'end', { id, durationMs: 音频毫秒 })) {
          播放.完成({ kind: 'gone' })
          return await 结束
        }
        // 浏览器回报 played 之前别让队列卡死：按音频时长 + 8s 兜底
        播放.timer = setTimeout(() => 播放.完成({ kind: 'timeout' }), Math.min(10 * 60 * 1000, 音频毫秒 + 8000))
        播放.timer.unref?.()
        return await 结束
      },
      /** 主动中止（/stop 或卸载时走这里，幂等）。 */
      中止,
      停止帧,
      已结束: () => 播放.已结束
    }
  }

  /** 浏览器回报某段播完。返回是否对应一个正在等待的播放。 */
  const 标记已播 = (id) => {
    if (!当前播放 || 当前播放.id !== Number(id)) return false
    当前播放.完成({ kind: 'played' })
    return true
  }

  /** 停止所有播放端并取消当前等待（`/stop` 用）。 */
  const 停止全部 = () => {
    for (const client of 连接) {
      if (client.player) 发送(client, 'stop', {})
    }
    if (当前播放) 当前播放.完成({ kind: 'stopped' })
  }

  /** 插件卸载：结束所有长连接与定时器。 */
  const dispose = () => {
    clearInterval(心跳)
    if (当前播放) 当前播放.完成({ kind: 'disposed' })
    for (const client of 连接) {
      client.alive = false
      try {
        client.res.end?.()
      } catch {}
    }
    连接.clear()
  }

  return { 订阅, 发送, 广播, webPlayer, 打开音频通道, 标记已播, 停止全部, dispose, 连接数: () => 连接.size }
}
