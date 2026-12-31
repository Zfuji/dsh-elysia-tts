/**
 * 唯一一份配置 schema：默认值、取值范围、哪些改动要重装权重、哪些进缓存键。
 *
 * 之前默认值散落在 DEFAULTS、/status、/preset、/config、README 五处，容易漂移；
 * 现在新增或调整配置项只改这里（以及 README 的说明表）。
 * @module dsh-elysia-tts/lib/config
 */

/**
 * @typedef {object} ConfigRule
 * @property {'boolean'|'number'|'string'|'enum'} type
 * @property {any} default
 * @property {number} [min]
 * @property {number} [max]
 * @property {boolean} [integer]
 * @property {string[]} [values] enum 可选值
 * @property {''|'gpt'|'base'|'sovits'} [reload] 改动后需要在服务端重装的权重
 * @property {boolean} [cache] 是否参与 TTS 缓存键
 */

/** @type {Record<string, ConfigRule>} */
export const RULES = {
  auto: { type: 'boolean', default: true },
  api: { type: 'string', default: 'http://127.0.0.1:9880' },
  /** 以下路径都是示例默认值，装好后请用控制台或 %DSH_HOME%\elysia-tts.json 改成你自己的。 */
  root: { type: 'string', default: 'D:\\GPT-SoVITS\\GPT-SoVITS-v4-20250529' },
  python: { type: 'string', default: '' },
  gptWeights: { type: 'string', default: 'D:\\GPT-SoVITS\\weights\\Elysia-e15.ckpt', reload: 'gpt', cache: true },
  sovitsBase: { type: 'string', default: '', reload: 'base', cache: true },
  sovitsWeights: { type: 'string', default: 'D:\\GPT-SoVITS\\weights\\Elysia_e16_s8720.pth', reload: 'sovits', cache: true },
  refAudio: { type: 'string', default: 'D:\\GPT-SoVITS\\refs\\ref.wav', cache: true },
  promptText: { type: 'string', default: '这行填参考音对应的台词，必须和音频逐字一致。', cache: true },
  modelDir: { type: 'string', default: 'D:\\GPT-SoVITS\\weights' },
  presetDir: { type: 'string', default: '' },
  promptLang: { type: 'string', default: 'zh', cache: true },
  textLang: { type: 'string', default: 'zh', cache: true },
  speed: { type: 'number', default: 1.0, min: 0.5, max: 2, cache: true },
  sampleSteps: { type: 'number', default: 4, min: 1, max: 64, integer: true, cache: true },
  parallelInfer: { type: 'boolean', default: false, cache: true },
  /** PyTorch CPU intra-op 线程数（重启 GPT-SoVITS 后生效）。125H 实测 12 比 4/6 快得多，比 14 多留出 UI 余量。 */
  torchThreads: { type: 'number', default: 12, min: 1, max: 32, integer: true },
  /** 采样参数（语气档就是改这三个）。实测收紧后合成快 35~40%，输出时长也更稳。 */
  temperature: { type: 'number', default: 0.8, min: 0.05, max: 2, cache: true },
  topK: { type: 'number', default: 15, min: 1, max: 100, integer: true, cache: true },
  topP: { type: 'number', default: 0.85, min: 0.05, max: 1, cache: true },
  /** >=0 时固定随机种子，同一句每次输出完全一致；-1 每次随机。 */
  seed: { type: 'number', default: -1, min: -1, max: 2147483647, integer: true, cache: true },
  /** 语气档：stable=稳定 / lively=生动 / custom=手动调过参数 */
  style: { type: 'string', default: 'stable' },
  /** 流式：一次请求内部按标点切段、边生成边播；关掉则退回「逐句请求 + 预取」。 */
  streaming: { type: 'boolean', default: true },
  /** 合成采样率（v2 模型固定 32000）。流式 PCM 没有文件头，必须知道它。 */
  sampleRate: { type: 'number', default: 32000, min: 8000, max: 96000, integer: true, cache: true },
  /** 静音裁剪：把超过 maxSilenceMs 的停顿压到这么短，避免模型每段自带的 0.45s 尾巴。 */
  trimSilence: { type: 'boolean', default: true, cache: true },
  maxSilenceMs: { type: 'number', default: 200, min: 60, max: 5000, integer: true, cache: true },
  /** 服务端在 cut5 每段之间插入的静音长度（秒）。默认 0.3 太长，段段累加就是死气。 */
  fragmentInterval: { type: 'number', default: 0.05, min: 0.01, max: 1, cache: true },
  /** 播放音量 0–100（ffplay -volume）。 */
  volume: { type: 'number', default: 100, min: 0, max: 100, integer: true },
  /** 这么短的回复直接整段合成再播（省掉段间空隙）；0 = 关闭该策略。默认 20：约一句话，多句直接走流式首响更快。 */
  shortReplyChars: { type: 'number', default: 20, min: 0, max: 2000, integer: true },
  /** 读文件：单次最多读多少字、每块多少字（块太小会多付每请求固定开销）。 */
  readMaxChars: { type: 'number', default: 20000, min: 500, max: 200000, integer: true },
  readChunkChars: { type: 'number', default: 600, min: 80, max: 5000, integer: true },
  /** 只接受同源请求（拦掉别的小网页用图片标签触发 /say）。 */
  sameSiteOnly: { type: 'boolean', default: true },
  autoStart: { type: 'boolean', default: true },
  ffplay: { type: 'string', default: 'ffplay' },
  maxQueue: { type: 'number', default: 3, min: 1, max: 50, integer: true },
  maxChars: { type: 'number', default: 150, min: 20, max: 2000, integer: true },
  /** 超长回复取哪一头念：tail=只念结论，head=念开场。 */
  trim: { type: 'enum', values: ['tail', 'head'], default: 'tail' },
  mplConfigDir: { type: 'string', default: 'D:\\GPT-SoVITS\\.mplconfig' },
  logDir: { type: 'string', default: 'D:\\GPT-SoVITS\\logs' },
  /** 音频磁盘缓存目录（留空默认 %DSH_HOME%\cache，启动时解析）与容量上限（MB）。 */
  cacheDir: { type: 'string', default: '' },
  cacheMaxMB: { type: 'number', default: 300, min: 20, max: 10000, integer: true }
}

/** 默认配置（从 schema 派生；index.js 会按本地预设库覆盖 refAudio / promptText 等）。 */
export const DEFAULTS = Object.fromEntries(Object.entries(RULES).map(([key, rule]) => [key, rule.default]))

/**
 * 配置文件格式版本，写进 `%DSH_HOME%\elysia-tts.json`。
 * v1（0.11.2 及以前）：把全部默认值一起落盘；v2（0.11.3 起）：只落盘与默认不同的项。
 */
export const CONFIG_VERSION = 2
/** v1 全量落盘时写死的旧默认值：读到没有 configVersion 的老文件时据此迁移。 */
export const 旧默认 = { shortReplyChars: 60 }

/** 参与 TTS 缓存键的字段（参考音路径还会额外带 mtime，见 tts.js）。 */
export const 缓存字段 = Object.keys(RULES).filter((key) => RULES[key].cache)

/**
 * 校验并规范化单个配置值。范围越界会被夹到区间内，类型不对则拒绝（ok=false）。
 * @param {string} key
 * @param {unknown} value
 * @returns {{ok: boolean, value?: any}}
 */
export function 校验值(key, value) {
  const rule = RULES[key]
  if (!rule) return { ok: false }
  if (rule.type === 'boolean') return { ok: true, value: !!value }
  if (rule.type === 'enum') {
    const v = String(value)
    return rule.values.includes(v) ? { ok: true, value: v } : { ok: false }
  }
  if (rule.type === 'number') {
    const raw = Number(value)
    if (!Number.isFinite(raw)) return { ok: false }
    let n = raw
    if (rule.integer) n = Math.trunc(n)
    if (rule.min !== undefined) n = Math.max(rule.min, n)
    if (rule.max !== undefined) n = Math.min(rule.max, n)
    return { ok: true, value: n }
  }
  return { ok: true, value: String(value) }
}

/**
 * 把一组配置改动应用到 cfg 上；返回真正变化的字段名。
 * @param {Record<string, any>} cfg
 * @param {Record<string, any>} patch
 * @returns {string[]}
 */
export function applyConfigPatch(cfg, patch) {
  const changed = []
  if (!patch || typeof patch !== 'object') return changed
  for (const key of Object.keys(RULES)) {
    if (patch[key] === undefined) continue
    const r = 校验值(key, patch[key])
    if (!r.ok) continue
    if (cfg[key] !== r.value) changed.push(key)
    cfg[key] = r.value
  }
  return changed
}

/**
 * 只把「和默认值不同」的项写进配置文件（加上运行时端口 `port`）。
 * 这样升级插件改动默认值后，老用户没动过的项会自动跟着新默认走。
 * @param {Record<string, any>} cfg
 * @returns {Record<string, any>}
 */
export function 待落盘配置(cfg) {
  const out = {}
  for (const [key, value] of Object.entries(cfg)) {
    if (key in RULES) {
      if (JSON.stringify(value) !== JSON.stringify(DEFAULTS[key])) out[key] = value
    } else if (key === 'port') {
      out[key] = value
    }
  }
  return out
}

/**
 * 从 cfg.api 解出子进程该监听的 host / port（以前 spawn 写死 9880，改端口就永远探不到）。
 * 安全限制：host 只接受回环地址（127.0.0.1 / localhost / ::1）；若误配成 0.0.0.0 或局域网 IP，
 * 子进程也强制绑回 127.0.0.1，避免把无鉴权的 /tts（含任意文件路径读参考音）暴露给外部。
 * @param {string} api
 * @returns {{host: string, port: number}}
 */
export function 解析API端点(api) {
  try {
    const u = new URL(String(api))
    const rawHost = u.hostname || '127.0.0.1'
    const 回环 = rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '::1' || rawHost === '[::1]'
    const cleanHost = rawHost === 'localhost' ? '127.0.0.1' : rawHost.replace(/^\[|\]$/g, '')
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
    return { host: 回环 ? cleanHost : '127.0.0.1', port }
  } catch {
    return { host: '127.0.0.1', port: 9880 }
  }
}
