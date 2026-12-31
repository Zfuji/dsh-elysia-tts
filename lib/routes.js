/**
 * 本机 HTTP 接口：状态、朗读、停止、配置、预设、预热。
 * 全部只监听 127.0.0.1，并且默认只接受同源请求。
 * @module dsh-elysia-tts/lib/routes
 */
import { join } from 'node:path'
import { 切块, 去不能念的 } from './text.js'
import { RULES, 校验值, applyConfigPatch } from './config.js'

/** 读文件合成耗时粗估（秒）：实测约 0.47 秒/字，这里按字数/4×2.6（每字 0.65 秒）略微保守。 */
export const 估算合成秒数 = (chars) => Math.round(((Number(chars) || 0) / 4) * 2.6)

/** 响应头。 */
export const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
}

/**
 * 只接受同源请求：别的小网页可以用 `<img src="/elysia-tts/say?text=...">` 触发朗读，
 * 浏览器会带 `Sec-Fetch-Site: cross-site`（或至少 Origin 对不上），这里直接挡掉。
 * curl / 本页 fetch 不受影响（不带这些头，或就是 same-origin）。
 * @param {{headers?: Record<string, any>}} req
 * @param {boolean} sameSiteOnly
 */
export function 同源请求(req, sameSiteOnly) {
  if (sameSiteOnly === false) return true
  const site = String((req.headers && req.headers['sec-fetch-site']) || '')
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = String((req.headers && req.headers.origin) || '')
  if (origin) {
    try {
      if (new URL(origin).host !== String((req.headers && req.headers.host) || '')) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * 状态快照：`/status` 与 SSE `state` 事件共用同一份结构。
 * @param {Record<string, any>} cfg
 * @param {Record<string, any>} state
 * @param {(v: unknown, d: number) => number} num
 */
export function 状态快照(cfg, state, num) {
  return {
    ok: true,
    auto: cfg.auto,
    api: cfg.api,
    apiReady: state.apiReady,
    weightsOk: state.weightsOk,
    playing: state.playing !== null,
    playback: state.playback || 'ffplay',
    queue: state.queue.length,
    spoken: state.spoken,
    dropped: state.dropped,
    cacheHits: state.cacheHits,
    lastError: state.lastError,
    read: state.read,
    refAudio: cfg.refAudio,
    promptText: cfg.promptText,
    sampleSteps: cfg.sampleSteps,
    speed: cfg.speed,
    maxChars: cfg.maxChars,
    trim: cfg.trim,
    style: cfg.style,
    streaming: cfg.streaming !== false,
    trimSilence: cfg.trimSilence !== false,
    maxSilenceMs: cfg.maxSilenceMs,
    sampleRate: Number(cfg.sampleRate) || 32000,
    temperature: num(cfg.temperature, 0.8),
    topK: num(cfg.topK, 15),
    topP: num(cfg.topP, 0.85),
    seed: Number(cfg.seed),
    volume: num(cfg.volume, 100),
    fragmentInterval: num(cfg.fragmentInterval, 0.05),
    shortReplyChars: num(cfg.shortReplyChars, 20),
    sameSiteOnly: cfg.sameSiteOnly !== false,
    sovitsWeights: cfg.sovitsWeights,
    cacheDir: cfg.cacheDir,
    cacheMaxMB: num(cfg.cacheMaxMB, 300)
  }
}

/**
 * 预设快照：`/presets` 与 SSE `state` 事件共用。
 * @param {Record<string, any>} cfg
 * @param {{ACTIVE_PRESETS: any[], MODEL_PRESETS: any[], STYLES: any[]}} presets
 */
export function 预设快照(cfg, presets) {
  const { ACTIVE_PRESETS, MODEL_PRESETS, STYLES } = presets
  const curRef = ACTIVE_PRESETS.find((p) => join(cfg.presetDir, p.file) === cfg.refAudio)
  const curModel = MODEL_PRESETS.find((p) => join(cfg.modelDir, p.file) === cfg.sovitsWeights)
  return {
    ok: true,
    refs: ACTIVE_PRESETS.map((p) => ({
      id: p.id,
      emotion: p.emotion || '其他',
      text: p.text,
      dur: p.dur,
      current: curRef ? curRef.id === p.id : false
    })),
    models: MODEL_PRESETS.map((p) => ({ id: p.id, label: p.label, current: curModel ? curModel.id === p.id : false })),
    styles: STYLES.map((s) => ({ id: s.id, label: s.label, current: cfg.style === s.id })),
    style: cfg.style,
    refAudio: cfg.refAudio,
    promptText: cfg.promptText,
    sovitsWeights: cfg.sovitsWeights
  }
}

/**
 * @param {object} ctx DSH 插件上下文（只用 webServer）
 * @param {object} deps
 * @param {string} deps.P 接口前缀
 * @param {Record<string, any>} deps.cfg
 * @param {Record<string, any>} deps.state
 * @param {string} deps.CFG_PATH
 * @param {(res: any, code: number, obj: unknown) => void} deps.reply
 * @param {(req: any, limit?: number) => Promise<any>} deps.readJson
 * @param {(cfg: any) => void} deps.saveCfg
 * @param {(v: unknown, d: number) => number} deps.num
 * @param {() => Promise<boolean>} deps.ready
 * @param {(text: string, opts?: {full?: boolean}) => boolean} deps.enqueue
 * @param {() => void} deps.cancelRemote
 * @param {(keys: string[]) => void} deps.onConfigChanged
 * @param {() => void} [deps.notify] 状态变化后触发一次（debounce）SSE 推送
 * @param {any} [deps.hub] SSE / Web Audio 推送中心（hub.js）
 * @param {{ACTIVE_PRESETS: any[], MODEL_PRESETS: any[], STYLES: any[], STYLE_MAP: Map<string, any>, 代表参考音: (emotion: string) => any}} deps.presets
 */
export function registerRoutes(ctx, deps) {
  const {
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
    presets,
    say,
    cancelRemote,
    onConfigChanged,
    notify,
    hub
  } = deps
  const { ACTIVE_PRESETS, MODEL_PRESETS, STYLE_MAP, 代表参考音 } = presets

  const route = (path, handler) =>
    ctx.effect(() =>
      ctx.webServer.register({
        kind: 'exact',
        path: P + path,
        handler: async (req, res) => {
          try {
            if (!同源请求(req, cfg.sameSiteOnly)) {
              reply(res, 403, { ok: false, error: 'cross-site request blocked' })
              return
            }
            await handler(req, res)
          } catch (error) {
            reply(res, 500, { ok: false, error: String((error && error.message) || error) })
          }
        }
      })
    )

  /** SSE：状态推送 + Web Audio 播放通道（`?player=1` 表示浏览器可放声）。 */
  route('/events', async (req, res) => {
    if (!hub) {
      reply(res, 503, { ok: false, error: 'events unavailable' })
      return
    }
    const player = new URL(req.url, 'http://x').searchParams.get('player') === '1'
    const client = hub.订阅(req, res, { player })
    if (!client) return
    // 建连立刻给一份完整快照，后续靠状态变化推送（不需客户端轮询）
    hub.发送(client, 'state', { status: 状态快照(cfg, state, num), presets: 预设快照(cfg, presets) })
  })

  /** 浏览器播完一段音频后的回执（Web Audio 通道用，宿主据此推进队列/进度）。 */
  route('/played', async (req, res) => {
    const body = req.method === 'POST' ? await readJson(req) : {}
    const ok = hub?.标记已播(Number(body.id))
    reply(res, 200, { ok: !!ok })
  })

  route('/say', async (req, res) => {
    const body = req.method === 'POST' ? await readJson(req) : {}
    const text = String(body.text || new URL(req.url, 'http://x').searchParams.get('text') || '')
    if (!text.trim()) {
      reply(res, 400, { ok: false, error: 'needs text' })
      return
    }
    const ok = enqueue(text, { full: body.full === true })
    reply(res, 200, { ok, queue: state.queue.length })
  })

  /** 读文件：接收纯文本，切块排队；进度看 /status 的 read。 */
  route('/read', async (req, res) => {
    if (req.method !== 'POST') {
      reply(res, 405, { ok: false, error: 'use POST' })
      return
    }
    const body = await readJson(req, 4 * 1024 * 1024)
    if (body.__tooBig) {
      reply(res, 413, { ok: false, error: '文件太大（上限 4MB，建议先另存为纯文本）' })
      return
    }
    const name = String(body.name || '未命名').slice(0, 120)
    const raw = String(body.text || '').trim()
    if (!raw) {
      reply(res, 400, { ok: false, error: 'needs text' })
      return
    }
    const maxChars = Math.max(500, Number(cfg.readMaxChars) || 20000)
    const 内容 = 去不能念的(raw)
    const truncated = 内容.length > maxChars
    const chunks = 切块(内容.slice(0, maxChars), cfg.readChunkChars).filter((c) => c.trim())
    if (!chunks.length) {
      reply(res, 400, { ok: false, error: '这个文件里没有可朗读的文字' })
      return
    }
    // 换任务时清掉上一次没读完的旧块，避免两份文件混着念
    state.queue = state.queue.filter((item) => !item.job)
    const job = 'read-' + Date.now().toString(36)
    const chars = Math.min(内容.length, maxChars)
    state.read = {
      id: job,
      name,
      total: chunks.length,
      done: 0,
      chars,
      truncated,
      finished: false,
      startedAt: Date.now()
    }
    for (const chunk of chunks) enqueue(chunk, { full: true, job })
    say(`读文件「${name}」：${chars} 字 → ${chunks.length} 块${truncated ? '（超出上限已截断）' : ''}`)
    reply(res, 200, {
      ok: true,
      job,
      name,
      total: chunks.length,
      chars,
      truncated,
      estSeconds: 估算合成秒数(chars)
    })
  })

  route('/status', async (_req, res) => {
    reply(res, 200, 状态快照(cfg, state, num))
  })

  route('/stop', async (_req, res) => {
    const pending = state.queue.length
    state.queue = []
    state.read = null
    state.epoch++ // 正在念的那一段自己会看到代号变了
    state.lastError = null
    try {
      state.controller.abort()
    } catch {}
    state.controller = new AbortController()
    // 顺手让服务端在下一段边界停掉推理，别让被停掉的请求继续占满 CPU、挡住下一句
    try {
      cancelRemote?.()
    } catch {}
    try {
      state.playing?.kill()
    } catch {}
    state.playing = null
    notify?.()
    reply(res, 200, { ok: true, cleared: pending })
  })

  route('/config', async (req, res) => {
    if (req.method === 'POST') {
      const patch = await readJson(req)
      const changed = applyConfigPatch(cfg, patch)
      onConfigChanged?.(changed)
      saveCfg(cfg)
      notify?.()
    }
    const out = {}
    for (const key of Object.keys(RULES)) out[key] = cfg[key]
    reply(res, 200, { ok: true, config: out, path: CFG_PATH })
  })

  route('/presets', async (_req, res) => {
    reply(res, 200, 预设快照(cfg, presets))
  })

  route('/preset', async (req, res) => {
    const body = await readJson(req)
    if (body.ref) {
      const p = ACTIVE_PRESETS.find((x) => x.id === body.ref)
      if (!p) {
        reply(res, 400, { ok: false, error: 'unknown ref preset' })
        return
      }
      cfg.refAudio = join(cfg.presetDir, p.file)
      cfg.promptText = p.text
      // 手动换参考音 = 离开语气档（参数不动），免得下拉框还写着「撒娇」
      if (!body.style) cfg.style = 'custom'
    }
    if (body.model) {
      const p = MODEL_PRESETS.find((x) => x.id === body.model)
      if (!p) {
        reply(res, 400, { ok: false, error: 'unknown model preset' })
        return
      }
      cfg.sovitsWeights = join(cfg.modelDir, p.file)
      // 不在这里盲目标 weightsOk=false：ready() 发现权重和已装的不一致时只会重装 SoVITS，不会连 GPT 一起重装
    }
    if (body.style) {
      const s = STYLE_MAP.get(body.style)
      if (!s) {
        reply(res, 400, { ok: false, error: 'unknown style preset' })
        return
      }
      cfg.style = s.id
      cfg.temperature = s.params.temperature
      cfg.topK = s.params.topK
      cfg.topP = s.params.topP
      // 情绪来自参考音：带 refEmotion 的档顺手切到那一组的第一条
      const ref = s.refEmotion ? 代表参考音(s.refEmotion) : null
      if (ref) {
        cfg.refAudio = join(cfg.presetDir, ref.file)
        cfg.promptText = ref.text
      }
    }
    // 数值项统一走 config.js 的范围校验，别各写一套 clamp 规则
    const setField = (key, value) => {
      const r = 校验值(key, value)
      if (r.ok) cfg[key] = r.value
    }
    // 单独调任何一个采样参数 = 离开语气档，标成自定义
    if (body.temperature !== undefined || body.topK !== undefined || body.topP !== undefined || body.seed !== undefined) {
      if (body.temperature !== undefined) setField('temperature', body.temperature)
      if (body.topK !== undefined) setField('topK', body.topK)
      if (body.topP !== undefined) setField('topP', body.topP)
      if (body.seed !== undefined) setField('seed', body.seed)
      cfg.style = 'custom'
    }
    if (body.speed !== undefined) setField('speed', body.speed)
    if (body.maxChars !== undefined) setField('maxChars', body.maxChars)
    if (body.volume !== undefined) setField('volume', body.volume)
    if (body.shortReplyChars !== undefined) setField('shortReplyChars', body.shortReplyChars)
    state.lastError = null
    saveCfg(cfg)
    notify?.()
    reply(res, 200, {
      ok: true,
      refAudio: cfg.refAudio,
      promptText: cfg.promptText,
      sovitsWeights: cfg.sovitsWeights,
      speed: cfg.speed,
      maxChars: cfg.maxChars,
      volume: cfg.volume,
      shortReplyChars: cfg.shortReplyChars,
      style: cfg.style,
      temperature: cfg.temperature,
      topK: cfg.topK,
      topP: cfg.topP
    })
  })

  route('/auto', async (req, res) => {
    const q = new URL(req.url, 'http://x').searchParams
    const raw = q.get('on') ?? q.get('enabled')
    if (raw !== null) cfg.auto = !/^(0|false|off|no)$/i.test(raw)
    else if (req.method === 'POST') {
      const body = await readJson(req)
      if (body.auto !== undefined) cfg.auto = !!body.auto
    } else cfg.auto = !cfg.auto
    saveCfg(cfg)
    notify?.()
    reply(res, 200, { ok: true, auto: cfg.auto })
  })

  route('/warmup', async (_req, res) => {
    const ok = await ready().catch((error) => {
      state.lastError = String(error.message || error)
      return false
    })
    notify?.()
    reply(res, 200, { ok, weightsOk: state.weightsOk, lastError: state.lastError })
  })
}
