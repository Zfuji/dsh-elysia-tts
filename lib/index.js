// dsh-elysia-tts · 宿主半边
// 盯住 DSH 里活着的会话 → 每说完一整轮，就把文字送去本地 GPT-SoVITS 合成，然后用 ffplay 放出来。
//
// 结构：这个文件只做「配置 + 引擎生命周期 + 队列 + 接线」。
//   text.js    纯文本处理（清理 / 切句 / 预算 / 静音裁剪）
//   scanner.js 会话事件扫描
//   player.js  ffplay 进程（整段 wav 或 raw PCM 管道）
//   tts.js     三条朗读策略（整段 / 流式 / 逐句）+ 缓存 + 重试
//   routes.js  本机 HTTP 接口
//
// 设计取舍：不做网页半边。DSH 桌面端就跑在这台机器上，宿主放声 = 你听得到。
// CPU 推理比播放慢（实测 RTF≈1.6–2.0），所以短回复整段合成、长回复流式、并压缩静音。

import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { createPlayer } from './player.js'
import { createTts } from './tts.js'
import { createHub } from './hub.js'
import { createAudioCache } from './audiocache.js'
import { registerRoutes, HEADERS, 状态快照, 预设快照 } from './routes.js'
import { CONFIG_VERSION, DEFAULTS, 旧默认, 待落盘配置, 解析API端点 } from './config.js'
import * as text from './text.js'
import { createScanner } from './scanner.js'

export { 去不能念的, 切句, 取预算, 切块, 裁尾静音, 静音压缩, 剩余部分, wav取PCM } from './text.js'
export { createScanner } from './scanner.js'

export const name = 'elysia-tts'
export const inject = ['sessions', 'std:timer', 'webServer']

const P = '/elysia-tts'
const CFG_DIR = process.env.DSH_HOME || join(homedir(), '.dsh')
const CFG_PATH = join(CFG_DIR, 'elysia-tts.json')

/** 默认值与 schema 在 config.js 统一维护；下面会按本地预设库覆盖参考音相关默认值。 */

/**
 * 参考音预设库：`lib/presets.json`（不进仓库，放你自己的参考音清单）。
 * 没有这个文件时读 `presets.example.json` 当占位，并提示你复制一份。
 * 运行时只读这一个 JSON，不扫目录、不调 ffprobe。
 */
const PRESET_DB = (() => {
  try {
    return { ...JSON.parse(readFileSync(new URL('./presets.json', import.meta.url), 'utf8')), missing: false }
  } catch {
    try {
      const example = JSON.parse(readFileSync(new URL('./presets.example.json', import.meta.url), 'utf8'))
      return { ...example, missing: true }
    } catch {
      return { dir: '', presets: [], missing: true }
    }
  }
})()
const PRESETS = Array.isArray(PRESET_DB.presets) ? PRESET_DB.presets.filter((p) => p && p.file && p.text) : []
if (PRESET_DB.missing) {
  console.warn('[爱莉希雅朗读] 没找到 lib/presets.json，先按 presets.example.json 占位；复制一份并填好参考音路径/台词。')
}

// 预设库读不出来时的最后兜底：三条只动参数的占位（文件要自己放）。
const FALLBACK_PRESETS = [
  { id: 'r1', emotion: '普通', label: '普通 · 示例 1', file: 'ref-normal.wav', text: '这行填参考音对应的台词，必须和音频逐字一致。' },
  { id: 'r2', emotion: '开心', label: '开心 · 示例 2', file: 'ref-happy.wav', text: '开心的参考音台词。' },
  { id: 'r3', emotion: '撒娇', label: '撒娇 · 示例 3', file: 'ref-sweet.wav', text: '撒娇的参考音台词。' }
]
const ACTIVE_PRESETS = PRESETS.length ? PRESETS : FALLBACK_PRESETS
const PRESET_DIR = PRESET_DB.dir || (PRESETS.length ? '' : 'D:\\GPT-SoVITS\\refs')

DEFAULTS.presetDir = PRESET_DIR
// 音频磁盘缓存默认放在 %DSH_HOME%\cache（用户可在配置里用 cacheDir 覆盖）
DEFAULTS.cacheDir = join(CFG_DIR, 'cache')
if (ACTIVE_PRESETS.length) {
  // 默认参考音取库里第一条（零内部停顿那条），比原来的 r2 稳。
  DEFAULTS.refAudio = join(PRESET_DIR, ACTIVE_PRESETS[0].file)
  DEFAULTS.promptText = ACTIVE_PRESETS[0].text
}

/**
 * 语气档：采样参数是「节奏/起伏」，真正决定情绪的是参考音。
 * 所以带 `refEmotion` 的档会顺手把参考音切到那一组的第一条（撒娇/撩拨/调皮/温柔），
 * 不带的那几档只动参数，保留你手选的参考音。
 */
const STYLES = [
  { id: 'stable', label: '稳定', params: { temperature: 0.8, topK: 15, topP: 0.85 } },
  { id: 'natural', label: '自然', params: { temperature: 0.9, topK: 20, topP: 0.9 } },
  { id: 'lively', label: '生动', params: { temperature: 0.95, topK: 10, topP: 0.9 } },
  { id: 'sweet', label: '撒娇', params: { temperature: 0.95, topK: 15, topP: 0.9 }, refEmotion: '撒娇' },
  { id: 'tease', label: '撩拨', params: { temperature: 0.9, topK: 15, topP: 0.9 }, refEmotion: '撩拨' },
  { id: 'playful', label: '调皮', params: { temperature: 1.0, topK: 20, topP: 0.9 }, refEmotion: '调皮' },
  { id: 'tender', label: '温柔', params: { temperature: 0.75, topK: 15, topP: 0.85 }, refEmotion: '感动' },
  { id: 'calm', label: '平静', params: { temperature: 0.7, topK: 10, topP: 0.8 } }
]
const STYLE_MAP = new Map(STYLES.map((s) => [s.id, s]))
const 代表参考音 = (emotion) => ACTIVE_PRESETS.find((p) => p.emotion === emotion)

/** SoVITS 版本预设：同一批数据训出来的两个存档点。 */
const MODEL_PRESETS = [
  { id: 'e16', label: 'e16 · 稳一些', file: 'Elysia_v2_e16_s8720.pth' },
  { id: 'e24', label: 'e24 · 学得更久', file: 'Elysia_v2_e24_s13080.pth' }
]

function loadCfg() {
  try {
    const raw = JSON.parse(readFileSync(CFG_PATH, 'utf8'))
    const cfg = { ...DEFAULTS, ...raw }
    // v1 文件把全部默认值都写死了：没改过、恰好等于旧默认的项按新默认走，升级才有效
    if (!raw.configVersion) {
      for (const [key, old] of Object.entries(旧默认)) {
        if (raw[key] === old) cfg[key] = DEFAULTS[key]
      }
    }
    delete cfg.configVersion
    return cfg
  } catch {
    return { ...DEFAULTS }
  }
}

function saveCfg(cfg) {
  try {
    mkdirSync(CFG_DIR, { recursive: true })
    // 只写和默认值不同的项，升级插件改默认值时老用户没动过的项会跟着走
    const data = { configVersion: CONFIG_VERSION, ...待落盘配置(cfg) }
    writeFileSync(CFG_PATH, JSON.stringify(data, null, 2), 'utf8')
  } catch (error) {
    console.error('[爱莉希雅朗读] 存配置失败：' + (error && error.message))
  }
}

export function apply(ctx) {
  const cfg = loadCfg()
  const say = (m) => console.log('[爱莉希雅朗读] ' + m)
  let disposed = false
  const state = {
    queue: [],
    playing: null,
    /** 当前播放通道：'web'（浏览器 Web Audio，有播放端连接时）或 'ffplay'（回退）。 */
    playback: 'ffplay',
    apiReady: false,
    lastError: null,
    spoken: 0,
    dropped: 0,
    cacheHits: 0,
    weightsOk: false,
    /** 读文件任务：{ id, name, total, done }，没有任务时为 null。 */
    read: null,
    /** 每次 /stop 自增：老的合成/播放循环看到代号变了就收手。 */
    epoch: 0,
    controller: new AbortController()
  }

  const reply = (res, code, obj) => {
    res.writeHead(code, HEADERS)
    res.end(JSON.stringify(obj))
  }
  const readJson = (req, limit = 200000) =>
    new Promise((resolve) => {
      let raw = ''
      let tooBig = false
      let done = false
      const finish = (value) => {
        if (done) return
        done = true
        resolve(value)
      }
      // 超限时立刻 resolve（不再 destroy）：destroy 不会触发 end/error，Promise 会永远挂着，
      // 413 分支形同虚设。剩下的数据继续被静默丢弃，等服务器自己把请求读完。
      req.on('data', (c) => {
        if (tooBig) return
        raw += c
        if (raw.length > limit) {
          tooBig = true
          raw = ''
          finish({ __tooBig: true })
        }
      })
      req.on('end', () => {
        if (tooBig) {
          finish({ __tooBig: true })
          return
        }
        try {
          finish(JSON.parse(raw || '{}'))
        } catch {
          finish({})
        }
      })
      req.on('error', () => finish({}))
      // 客户端中途断开时也别让 Promise 悬着
      req.on('close', () => finish(tooBig ? { __tooBig: true } : {}))
    })

  const abs = (p) => (isAbsolute(p) ? p : join(cfg.root, p))
  /** 参数兜底：配置里写了非法值就回默认。 */
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d)

  // ---- 磁盘缓存 / SSE 推送中心 ----
  const audioCache = createAudioCache({
    dir: cfg.cacheDir || join(CFG_DIR, 'cache'),
    maxBytes: Math.max(20, num(cfg.cacheMaxMB, 300)) * 1024 * 1024,
    onWarn: (m) => say('音频缓存：' + m)
  })
  const presetData = { ACTIVE_PRESETS, MODEL_PRESETS, STYLES, STYLE_MAP, 代表参考音 }
  const 快照 = () => ({ status: 状态快照(cfg, state, num), presets: 预设快照(cfg, presetData) })
  let notifyTimer = null
  const hub = createHub({
    onChange: () => {
      state.playback = hub.webPlayer() ? 'web' : 'ffplay'
      notify()
    }
  })
  /** 状态变化后合并 30ms 推一次完整快照（SSE）。 */
  function notify() {
    if (disposed || notifyTimer) return
    notifyTimer = setTimeout(() => {
      notifyTimer = null
      try {
        hub.广播('state', 快照())
      } catch {}
    }, 30)
    notifyTimer.unref?.()
  }

  /** 清掉上次异常退出留下的临时 wav（只碰自己的前缀）。 */
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!/^elysia-.*\.wav$/.test(name)) continue
      const file = join(tmpdir(), name)
      try {
        if (Date.now() - statSync(file).mtimeMs > 6 * 3600 * 1000) rmSync(file, { force: true })
      } catch {}
    }
  } catch {}

  // ---- GPT-SoVITS 服务 ----
  let apiChild = null
  let warmupTimer = null
  /** 当前服务端已经装好的权重（路径），用于只重装变化的那个而不是全量重装。 */
  const 已装权重 = { gpt: null, base: null, sovits: null }
  const 重置已装权重 = () => {
    已装权重.gpt = null
    已装权重.base = null
    已装权重.sovits = null
  }
  const 权重计划 = () => {
    const gpt = cfg.gptWeights ? abs(cfg.gptWeights) : null
    const base = cfg.sovitsBase ? abs(cfg.sovitsBase) : null
    const sovits = cfg.sovitsWeights ? abs(cfg.sovitsWeights) : null
    const steps = []
    if (gpt && 已装权重.gpt !== gpt) steps.push(['gpt', 'set_gpt_weights', gpt])
    if (base && 已装权重.base !== base) steps.push(['base', 'set_sovits_weights', base]) // LoRA 才需要底模
    if (sovits && 已装权重.sovits !== sovits) steps.push(['sovits', 'set_sovits_weights', sovits])
    return steps
  }
  const 权重已同步 = () => 权重计划().length === 0

  /** 通知服务端停掉正在跑的推理（/cancel 是本地补的端点，老版本服务端可能 404，忽略即可）。 */
  const cancelRemote = () => {
    if (!cfg.api) return
    try {
      void fetch(cfg.api + '/cancel', { signal: AbortSignal.timeout(1500) }).catch(() => {})
    } catch {}
  }

  /** 配置改动后的联动：缓存上限实时生效；换了引擎地址就把旧子进程与权重状态作废。 */
  const onConfigChanged = (keys) => {
    if (!Array.isArray(keys)) return
    if (keys.includes('cacheMaxMB')) {
      audioCache.设置上限(Math.max(20, num(cfg.cacheMaxMB, 300)) * 1024 * 1024)
    }
    if (!keys.includes('api')) return
    state.apiReady = false
    state.weightsOk = false
    重置已装权重()
    const child = apiChild
    apiChild = null
    try {
      child?.kill()
    } catch {}
    notify()
  }

  async function apiAlive() {
    try {
      const r = await fetch(cfg.api + '/docs', { signal: AbortSignal.timeout(2500) })
      if (r.status === 200) return true
      if (r.status !== 404) return false
      // /docs 被关掉时，用「/tts 只接受 POST」这个签名确认对面是 GPT-SoVITS，
      // 而不是 9880 上碰巧占着端口的别的服务。
      const probe = await fetch(cfg.api + '/tts', { signal: AbortSignal.timeout(2500) })
      return probe.status === 405 || probe.status === 422
    } catch {
      return false
    }
  }

  /**
   * 探活要容忍「引擎正在忙」：合成期间 FastAPI 的事件循环被同步推理占住，
   * /docs 会超时。误判成「没起来」就会重复拉一个进程、还会把权重再装一遍。
   * 所以先重试几次，仍然不通才认为真的挂了。
   */
  async function apiLookAlive() {
    for (let i = 0; i < 3; i++) {
      if (disposed) return false
      if (await apiAlive()) return true
      if (i < 2) await new Promise((r) => setTimeout(r, 800))
    }
    return false
  }

  /** 日志超过 5MB 就轮转一次，避免 tqdm 进度条把日志撑爆。 */
  const 轮转日志 = (file, maxBytes = 5 * 1024 * 1024) => {
    try {
      if (statSync(file).size <= maxBytes) return
      rmSync(file + '.1', { force: true })
      renameSync(file, file + '.1')
    } catch {}
  }

  async function ensureApi() {
    if (disposed) return false
    if (await apiLookAlive()) {
      if (disposed) return false
      // 之前判定没就绪、现在又活了（外部重启 / 换了服务）：服务端权重状态未知，重新对齐
      if (!state.apiReady) {
        state.weightsOk = false
        重置已装权重()
      }
      state.apiReady = true
      notify()
      return true
    }
    state.apiReady = false
    state.weightsOk = false
    重置已装权重()
    notify()
    if (disposed || !cfg.autoStart) return false
    if (apiChild === null) {
      const python = cfg.python || join(cfg.root, 'runtime', 'python.exe')
      const script = join(cfg.root, 'api_v2.py')
      const { host, port } = 解析API端点(cfg.api)
      say('启动 GPT-SoVITS：' + python)
      let out = null
      let err = null
      try {
        mkdirSync(cfg.mplConfigDir, { recursive: true })
        mkdirSync(cfg.logDir, { recursive: true })
        const logFile = join(cfg.logDir, 'tts-api.log')
        const errFile = join(cfg.logDir, 'tts-api.err.log')
        轮转日志(logFile)
        轮转日志(errFile)
        out = openSync(logFile, 'a')
        err = openSync(errFile, 'a')
        const threads = String(Math.max(1, Math.round(num(cfg.torchThreads, 12))))
        const child = spawn(python, [script, '-a', host, '-p', String(port)], {
          cwd: cfg.root,
          windowsHide: true,
          stdio: ['ignore', out, err],
          env: {
            ...process.env,
            MPLCONFIGDIR: cfg.mplConfigDir,
            PYTHONIOENCODING: 'utf-8',
            // PyTorch CPU 线程收敛（见 config.js 的 torchThreads 说明），同时兼容手动设过 OMP/MKL 的场景
            ELYSIA_TORCH_THREADS: threads,
            OMP_NUM_THREADS: threads,
            MKL_NUM_THREADS: threads,
            // 关掉服务端 tqdm 进度条刷屏，减少 stderr I/O 与 err 日志膨胀
            TQDM_DISABLE: process.env.TQDM_DISABLE || '1'
          }
        })
        apiChild = child
        child.on('error', (error) => {
          say('启动 GPT-SoVITS 失败：' + (error && error.message))
          if (apiChild === child) apiChild = null
          state.apiReady = false
          state.weightsOk = false
          重置已装权重()
          notify()
        })
        child.on('exit', (code) => {
          say('GPT-SoVITS 进程退出：' + code)
          if (apiChild === child) apiChild = null
          state.apiReady = false
          state.weightsOk = false
          重置已装权重()
          notify()
        })
      } catch (error) {
        say('启动 GPT-SoVITS 失败：' + (error && error.message))
        return false
      } finally {
        // spawn 已把句柄继承给子进程；父进程留着副本会随每次重启累积。
        if (out !== null) {
          try {
            closeSync(out)
          } catch {}
        }
        if (err !== null) {
          try {
            closeSync(err)
          } catch {}
        }
      }
    }
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 2000))
      if (disposed || apiChild === null) {
        state.apiReady = false
        notify()
        return false
      }
      if (await apiAlive()) {
        if (disposed) return false
        state.apiReady = true
        notify()
        say('GPT-SoVITS 起来了')
        return true
      }
    }
    state.apiReady = false
    notify()
    return false
  }

  /** 把需要的 GPT / SoVITS 底模 / 音色权重装上：只装和当前服务端状态不一致的那几个。 */
  async function applyWeights() {
    if (state.weightsOk && 权重已同步()) return
    for (const [role, endpoint, path] of 权重计划()) {
      if (disposed) return
      const r = await fetch(`${cfg.api}/${endpoint}?weights_path=${encodeURIComponent(path)}`, {
        signal: AbortSignal.timeout(300000)
      })
      const t = (await r.text()).slice(0, 200)
      if (!r.ok || t.includes('"message":"error"')) throw new Error(`${endpoint} 失败：${t}`)
      已装权重[role] = path
      say(`${endpoint} ← ${path.split(/[\\/]/).pop()}`)
    }
    if (!disposed) {
      state.weightsOk = true
      state.lastError = null
      notify()
    }
  }

  let ensuring = null
  let readyAt = 0
  const ready = () => {
    if (disposed) return Promise.resolve(false)
    // 刚确认过、且权重还是想要的那套，就不要再探活；换了音色档/配置时权重同步会不通过，需要重走 applyWeights
    if (state.weightsOk && 权重已同步() && Date.now() - readyAt < 60000) return Promise.resolve(true)
    return (ensuring ||= (async () => {
      const ok = await ensureApi()
      if (!ok || disposed) return false
      await applyWeights()
      if (disposed) return false
      readyAt = Date.now()
      return true
    })().finally(() => (ensuring = null)))
  }

  // ---- 播放 / 合成 ----
  const player = createPlayer({ cfg, state, say, num, hub, onPlayState: notify })
  const tts = createTts({ cfg, state, say, num, abs, player, text, ready, audioCache })

  let worker = null
  async function drain() {
    if (worker) return
    worker = (async () => {
      while (state.queue.length) {
        const item = state.queue.shift()
        notify()
        if (item.epoch !== state.epoch) continue
        try {
          await tts.speak(item.text, state.controller.signal)
          // 念成功了就把上一次的错误红字清掉，免得用户以为还在故障
          state.lastError = null
        } catch (error) {
          if (state.controller.signal.aborted) break
          state.lastError = String((error && error.message) || error)
          say('这一段念失败：' + state.lastError)
        }
        // 读文件任务：念完一块推进度；念完最后一块就把任务标成完成
        if (item.job && state.read && state.read.id === item.job) {
          state.read.done++
          if (state.read.done >= state.read.total) state.read.finished = true
        }
        notify()
      }
      worker = null
      if (state.queue.length) void drain()
      notify()
    })()
  }

  /**
   * 排队一段话。
   * @param {string} 原文
   * @param {{full?: boolean, job?: string|null}} [options]
   *   `full` 不按每轮字数截尾；`job` 是读文件的任务 id（不参与「队列满丢最早」）
   */
  const enqueue = (原文, { full = false, job = null } = {}) => {
    const cleaned = text.去不能念的(原文)
    // 右键「朗读选中」/读文件时，内容不该再按每轮 150 字截尾；
    // 但仍给个 2000 字上限，避免误选整页把引擎排爆。
    const clean = full ? cleaned.slice(0, 2000).trim() : text.取预算(cleaned, cfg.maxChars, cfg.trim)
    if (!clean.trim()) return false
    // 队列满时的策略：只丢「普通自动朗读」里最早的一段，绝不碰读文件块（job）。
    // 要是队列里全是读文件块，就丢这次新来的自动朗读，保证文件不被挤掉。
    if (!job && state.queue.length >= cfg.maxQueue) {
      const victim = state.queue.findIndex((item) => !item.job)
      if (victim >= 0) {
        state.queue.splice(victim, 1)
        state.dropped++
        say(`队列满了，跳过更早的 1 段（累计跳过 ${state.dropped} 段）`)
      } else {
        state.dropped++
        say(`队列里都是读文件块，跳过这次自动朗读（累计跳过 ${state.dropped} 段）`)
        notify()
        return false
      }
    }
    state.queue.push({ text: clean, at: Date.now(), epoch: state.epoch, job })
    say('排队 ' + state.queue.length + ' 段：' + clean.slice(0, 40).replace(/\s+/g, ' '))
    notify()
    void drain()
    return true
  }

  const scan = createScanner(
    (原文) => {
      if (cfg.auto) enqueue(原文)
    },
    (error, id) => say('读会话 ' + id + ' 出错：' + (error && error.message))
  )

  ctx.effect(() =>
    ctx.interval(() => {
      try {
        // 子代理（origin: 'subagent'）的回复不念：那不是说给你听的话。
        const live = ctx.sessions.list().filter((s) => !(s.header && s.header.origin === 'subagent'))
        scan(live)
      } catch (error) {
        say('扫描出错：' + (error && error.message))
      }
    }, 1500)
  )

  // ---- 本机接口 ----
  registerRoutes(ctx, {
    P,
    cfg,
    state,
    CFG_PATH,
    reply,
    readJson,
    saveCfg,
    num,
    ready,
    enqueue,
    say,
    cancelRemote,
    onConfigChanged,
    notify,
    hub,
    presets: presetData
  })

  // 把端口写进配置：桌面端每次启动端口都会变，外面的小工具靠它找回来
  try {
    if (ctx.webServer && typeof ctx.webServer.port === 'number') {
      cfg.port = ctx.webServer.port
      cfg.api = cfg.api || 'http://127.0.0.1:9880'
      saveCfg(cfg)
    }
  } catch {}

  // 插件卸载 / DSH 退出时停掉自己的定时器、朗读与引擎，别留下常驻进程。
  ctx.effect(() => () => {
    disposed = true
    if (notifyTimer) {
      clearTimeout(notifyTimer)
      notifyTimer = null
    }
    if (warmupTimer) {
      clearTimeout(warmupTimer)
      warmupTimer = null
    }
    state.queue = []
    state.read = null
    state.epoch++
    try {
      state.controller.abort()
    } catch {}
    cancelRemote()
    try {
      state.playing?.kill()
    } catch {}
    state.playing = null
    try {
      hub.dispose()
    } catch {}
    const child = apiChild
    apiChild = null
    try {
      child?.kill()
    } catch {}
  })

  // 起来就在背后把引擎热好（模型加载要 1~2 分钟，别等到第一句话才等）
  warmupTimer = setTimeout(() => {
    warmupTimer = null
    if (disposed) return
    void ready().then(
      (ok) => say(ok ? '预热完成，可以说话了' : '预热没成功：' + state.lastError),
      (error) => say('预热出错：' + (error && error.message))
    )
  }, 3000)
  warmupTimer.unref?.()

  say('已加载；自动朗读=' + cfg.auto + '；参考音=' + cfg.refAudio)
}
