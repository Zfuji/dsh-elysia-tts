// 集成测试：用假 fetch + 系统静默播放器，覆盖
// 短回复整段 / 长回复流式 / 失败重试 / 同源鉴权 / 音量 / 新配置字段。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const home = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '.tmp-'))
process.env.DSH_HOME = home
writeFileSync(
  join(home, 'elysia-tts.json'),
  JSON.stringify({
    ffplay: process.platform === 'win32' ? 'C:\\\\Windows\\\\System32\\\\cmd.exe' : '/bin/true',
    auto: false,
    api: 'http://127.0.0.1:1'
  }),
  'utf8'
)

const requests = []
const weightCalls = []
const cancels = []
let probes = 0
let failNextTTS = false
let failStreaming = false
let failAllTTS = false
// 合法的 32k/mono/s16 wav（2000 个幅度 1 的采样，共 4000 字节 PCM）
const wav = (() => {
  const data = Buffer.alloc(4000, 1)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(32000, 24)
  h.writeUInt32LE(64000, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
})()
const pcm = Buffer.alloc(6400, 0)

globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  if (u.endsWith('/docs')) {
    probes++
    return { ok: true, status: 200, text: async () => '' }
  }
  if (u.endsWith('/cancel')) {
    cancels.push(u)
    return { ok: true, status: 200, text: async () => '{"message":"cancelled"}' }
  }
  if (u.includes('/set_') || u.includes('/control')) {
    if (u.includes('/set_gpt_weights') || u.includes('/set_sovits_weights')) weightCalls.push(u)
    return { ok: true, status: 200, text: async () => 'ok' }
  }
  if (u.endsWith('/tts')) {
    const body = JSON.parse(init.body)
    requests.push(body)
    if (failAllTTS) throw new Error('boom simulated')
    if (failNextTTS) {
      failNextTTS = false
      throw new Error('simulated network error')
    }
    if (body.streaming_mode && failStreaming) {
      return { ok: false, status: 500, text: async () => 'simulated streaming failure' }
    }
    // 文本里带「慢」的请求延迟 1000ms，用来制造「队列积压」
    if (body.text.includes('慢')) await new Promise((r) => setTimeout(r, 1000))
    if (body.streaming_mode) {
      return {
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(pcm))
            controller.enqueue(new Uint8Array(pcm))
            controller.close()
          }
        }),
        text: async () => ''
      }
    }
    return { ok: true, status: 200, arrayBuffer: async () => wav, text: async () => '' }
  }
  return { ok: true, status: 200, text: async () => '' }
}

const { apply } = await import('../lib/index.js')
const routes = new Map()
apply({
  effect: (fn) => fn(),
  interval: () => () => {},
  webServer: { register: (def) => (routes.set(def.path, def.handler), () => {}) },
  sessions: { list: () => [] }
})

const call = (path, { method = 'GET', body = null, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      writeHead(code) {
        this.code = code
      },
      end(chunk) {
        resolve({ code: this.code, json: JSON.parse(chunk) })
      },
      on() {}
    }
    const req = {
      method,
      url: path,
      headers,
      on(event, cb) {
        if (event === 'data' && body) cb(Buffer.from(JSON.stringify(body)))
        if (event === 'end') cb()
        return this
      },
      destroy() {}
    }
    Promise.resolve(routes.get(path)(req, res)).catch(reject)
  })
const status = () => call('/elysia-tts/status').then((r) => r.json)

async function waitSpoken(before, timeout = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const s = await status()
    if (s.spoken > before) return s
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error('等不到 spoken 增长')
}

async function waitStatus(pred, timeout = 5000) {
  const t0 = Date.now()
  let s = await status()
  while (!pred(s)) {
    if (Date.now() - t0 > timeout) throw new Error('等待状态超时：' + JSON.stringify(s))
    await new Promise((r) => setTimeout(r, 60))
    s = await status()
  }
  return s
}

/** 把 SSE 文本解析成 { event, data } 帧列表（忽略 `: ping` 注释）。 */
function 解析SSE(text) {
  const frames = []
  for (const block of String(text).split('\n\n')) {
    if (!block.trim()) continue
    let event = 'message'
    const data = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trim())
    }
    if (data.length) frames.push({ event, data: data.join('\n') })
  }
  return frames
}

/** 模拟浏览器建立一条 /elysia-tts/events SSE 长连接。 */
function 打开SSE(query = '') {
  const res = new EventEmitter()
  res.code = 0
  res.headers = null
  res.chunks = []
  res.writableEnded = false
  res.destroyed = false
  res.writeHead = (code, headers) => {
    res.code = code
    res.headers = headers
  }
  res.write = (chunk) => {
    res.chunks.push(String(chunk))
    return true
  }
  res.end = () => {
    res.writableEnded = true
    res.emit('close')
  }
  const req = Object.assign(new EventEmitter(), { method: 'GET', url: '/elysia-tts/events' + query, headers: {} })
  const done = Promise.resolve(routes.get('/elysia-tts/events')(req, res))
  return {
    res,
    帧: () => 解析SSE(res.chunks.join('')),
    清空帧: () => {
      res.chunks.length = 0
    },
    关闭: () => res.end(),
    done
  }
}

async function 等到(pred, timeout = 5000, label = '条件') {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('等待超时：' + label)
}

test('短回复走整段合成（cut5 + 非流式 + fragment_interval）', async () => {
  const s0 = await status()
  await call('/elysia-tts/say', { method: 'POST', body: { text: '短句测试。' } })
  await waitSpoken(s0.spoken)
  const last = requests[requests.length - 1]
  assert.equal(last.streaming_mode, false)
  assert.equal(last.text_split_method, 'cut5')
  assert.equal(last.fragment_interval, 0.05)
})

test('长回复走流式（cut5 + raw）', async () => {
  const s0 = await status()
  const text = '这是一段比较长的回复，用来确认它会走流式而不是整段合成。'.repeat(3)
  assert.ok(text.length > 60)
  await call('/elysia-tts/say', { method: 'POST', body: { text } })
  await waitSpoken(s0.spoken)
  const last = requests[requests.length - 1]
  assert.equal(last.streaming_mode, true)
  assert.equal(last.media_type, 'raw')
  assert.equal(last.text_split_method, 'cut5')
})

test('单次失败会自动重试并最终播出', async () => {
  const s0 = await status()
  failNextTTS = true
  const before = requests.length
  await call('/elysia-tts/say', { method: 'POST', body: { text: '重试测试。' } })
  const s1 = await waitSpoken(s0.spoken)
  assert.equal(s1.lastError, null)
  assert.equal(requests.length - before, 2, '应该恰好重试一次')
})

test('跨站请求被拦，同源放行', async () => {
  const cross = await call('/elysia-tts/say', {
    method: 'POST',
    body: { text: 'x' },
    headers: { 'sec-fetch-site': 'cross-site' }
  })
  assert.equal(cross.code, 403)
  const same = await call('/elysia-tts/status', { headers: { 'sec-fetch-site': 'same-origin' } })
  assert.equal(same.code, 200)
})

test('音量可调并写入配置', async () => {
  const r = await call('/elysia-tts/preset', { method: 'POST', body: { volume: 60 } })
  assert.equal(r.json.volume, 60)
  assert.equal((await status()).volume, 60)
})

test('status 暴露新配置字段', async () => {
  const s = await status()
  assert.equal(s.fragmentInterval, 0.05)
  assert.equal(s.shortReplyChars, 20)
  assert.equal(s.sameSiteOnly, true)
})

test('缓存：同一句第二次命中，只发一次 /tts', async () => {
  const 句子 = '缓存命中测试。'
  const before = await status()
  const sent = () => requests.filter((r) => r.text === 句子).length
  assert.equal(sent(), 0, '这句还没发过')
  await call('/elysia-tts/say', { method: 'POST', body: { text: 句子 } })
  await waitSpoken(before.spoken)
  const mid = await status()
  await call('/elysia-tts/say', { method: 'POST', body: { text: 句子 } })
  await waitSpoken(mid.spoken)
  const after = await status()
  assert.equal(sent(), 1, '第二次应该命中缓存，不再请求引擎')
  assert.ok(after.cacheHits > before.cacheHits, 'cacheHits 应该增长')
})

test('流式失败会退回逐句（cut0）', async () => {
  const 内容 = '这是一段够长的文字用来触发流式路径。'.repeat(4)
  const before = await status()
  const start = requests.length
  failStreaming = true
  try {
    await call('/elysia-tts/say', { method: 'POST', body: { text: 内容 } })
    const after = await waitSpoken(before.spoken, 12000)
    assert.equal(after.lastError, null)
  } finally {
    failStreaming = false
  }
  const during = requests.slice(start)
  assert.ok(
    during.some((r) => r.streaming_mode === true),
    '应该先试过流式'
  )
  assert.ok(
    during.some((r) => r.streaming_mode === false && r.text_split_method === 'cut0'),
    '应该退回逐句 cut0'
  )
})

test('/stop 清空队列并中断当前朗读', async () => {
  const before = await status()
  const cancelBefore = cancels.length
  await call('/elysia-tts/say', { method: 'POST', body: { text: '慢的请求，用来验证停止。' } })
  const stop = await call('/elysia-tts/stop', { method: 'POST' })
  assert.equal(stop.json.ok, true)
  assert.equal(typeof stop.json.cleared, 'number')
  assert.ok(cancels.length > cancelBefore, '/stop 应通知服务端 /cancel')
  const s = await status()
  assert.equal(s.queue, 0)
  await new Promise((r) => setTimeout(r, 700))
  const end = await status()
  assert.equal(end.spoken, before.spoken, '被停止的那段不应该算进 spoken')
})

test('队列满时丢掉最早的一段并累计 dropped', async () => {
  await call('/elysia-tts/config', { method: 'POST', body: { maxQueue: 1 } })
  const before = await status()
  // 第一条走「慢」分支，占住 worker；后两条只能排队，第二条会被挤掉
  await call('/elysia-tts/say', { method: 'POST', body: { text: '慢的第一条。' } })
  await new Promise((r) => setTimeout(r, 50))
  await call('/elysia-tts/say', { method: 'POST', body: { text: '排队第二条。' } })
  await call('/elysia-tts/say', { method: 'POST', body: { text: '排队第三条。' } })
  const s = await status()
  assert.ok(s.dropped > before.dropped, `dropped 应该增长：${before.dropped} -> ${s.dropped}`)
  assert.ok(s.queue <= 1)
  await call('/elysia-tts/config', { method: 'POST', body: { maxQueue: 3 } })
  await waitSpoken(before.spoken, 12000)
})

test.after(() => {
  try {
    rmSync(home, { recursive: true, force: true })
  } catch {}
})

test('读文件：切块排队，状态里有进度，stop 能清掉', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  const text = '这是用来测试读文件功能的一段文字。'.repeat(80)
  const r = await call('/elysia-tts/read', { method: 'POST', body: { name: '测试.txt', text } })
  assert.equal(r.json.ok, true)
  assert.ok(r.json.total >= 2, `应该切成多块：${r.json.total}`)
  assert.equal(r.json.truncated, false)
  const s = await status()
  assert.equal(s.read.name, '测试.txt')
  assert.equal(s.read.total, r.json.total)
  await call('/elysia-tts/stop', { method: 'POST' })
  const after = await status()
  assert.equal(after.read, null)
  assert.equal(after.queue, 0)
})

test('读文件：超过 readMaxChars 会截断并标记', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  await call('/elysia-tts/config', { method: 'POST', body: { readMaxChars: 500 } })
  const text = '长文截断测试。'.repeat(400)
  const r = await call('/elysia-tts/read', { method: 'POST', body: { name: 'long.txt', text } })
  assert.equal(r.json.ok, true)
  assert.equal(r.json.truncated, true)
  assert.ok(r.json.chars <= 500)
  await call('/elysia-tts/stop', { method: 'POST' })
  await call('/elysia-tts/config', { method: 'POST', body: { readMaxChars: 20000 } })
})

test('读文件：非 POST 被拒，空文本 400', async () => {
  const get = await call('/elysia-tts/read')
  assert.equal(get.code, 405)
  const empty = await call('/elysia-tts/read', { method: 'POST', body: { name: 'a.txt', text: '   ' } })
  assert.equal(empty.code, 400)
})

test('lastError：念失败会记下来，念成功或 /stop 后清空', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  failAllTTS = true
  try {
    await call('/elysia-tts/say', { method: 'POST', body: { text: '失败测试。' } })
    const failed = await waitStatus((s) => !!s.lastError)
    assert.ok(String(failed.lastError).includes('boom'))
  } finally {
    failAllTTS = false
  }
  const s0 = await status()
  await call('/elysia-tts/say', { method: 'POST', body: { text: '成功测试。' } })
  const ok = await waitSpoken(s0.spoken)
  assert.equal(ok.lastError, null, '成功后应清掉旧错误')

  failAllTTS = true
  try {
    await call('/elysia-tts/say', { method: 'POST', body: { text: '再来一次失败。' } })
    await waitStatus((s) => !!s.lastError)
  } finally {
    failAllTTS = false
  }
  await call('/elysia-tts/stop', { method: 'POST' })
  assert.equal((await status()).lastError, null, '/stop 后应清掉错误')
})

test('队列满时只丢自动朗读，不挤掉读文件块', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  await call('/elysia-tts/config', { method: 'POST', body: { maxQueue: 1, shortReplyChars: 0 } })
  try {
    // 「慢」占住 worker，让后面排队的块留在队列里
    await call('/elysia-tts/say', { method: 'POST', body: { text: '慢的占位句子。' } })
    const text = '这是读文件测试的内容。'.repeat(100)
    const r = await call('/elysia-tts/read', { method: 'POST', body: { name: 'q.txt', text } })
    assert.ok(r.json.total >= 2, `需要至少 2 块：${r.json.total}`)
    const before = await status()
    assert.equal(before.queue, r.json.total, '读文件块应全部在队列里')
    await call('/elysia-tts/say', { method: 'POST', body: { text: '自动朗读一。' } })
    await call('/elysia-tts/say', { method: 'POST', body: { text: '自动朗读二。' } })
    const s = await status()
    assert.equal(s.queue, r.json.total, '自动朗读不能挤掉读文件块')
    assert.ok(s.dropped >= before.dropped + 2, '被丢掉的应是自动朗读')
  } finally {
    await call('/elysia-tts/stop', { method: 'POST' })
    await call('/elysia-tts/config', { method: 'POST', body: { maxQueue: 3, shortReplyChars: 20 } })
  }
})

test('/read 超过 4MB 立刻回 413，不会挂起', async () => {
  const handlers = {}
  const req = {
    method: 'POST',
    url: '/elysia-tts/read',
    headers: {},
    on(event, cb) {
      handlers[event] = cb
      return this
    },
    destroy() {}
  }
  const resWait = new Promise((resolve) => {
    const res = {
      writeHead(code) {
        this.code = code
      },
      end(chunk) {
        resolve({ code: this.code, json: JSON.parse(chunk) })
      }
    }
    Promise.resolve(routes.get('/elysia-tts/read')(req, res)).catch(() => resolve({ code: -1 }))
  })
  // 喂一块超过 4MB 的数据，但不触发 end：旧实现 destroy 后 Promise 永不 resolve
  handlers.data(JSON.stringify({ name: 'big.txt', text: 'a'.repeat(4 * 1024 * 1024 + 1024) }))
  const r = await Promise.race([resWait, new Promise((_, reject) => setTimeout(() => reject(new Error('readJson 没有及时返回')), 1500))])
  assert.equal(r.code, 413)
  assert.equal(r.json.ok, false)
})

test('配置落盘只写和默认值不同的项，且夹住非法值', async () => {
  await call('/elysia-tts/config', { method: 'POST', body: { seed: 1234, volume: 999, maxQueue: 'abc' } })
  const saved = JSON.parse(readFileSync(join(home, 'elysia-tts.json'), 'utf8'))
  assert.equal(saved.seed, 1234)
  assert.equal(saved.volume, undefined, '越界值夹回默认值后不该再落盘')
  assert.equal(saved.maxQueue, undefined, '非法值应被拒绝，不写入')
  for (const key of ['topK', 'sampleSteps', 'readMaxChars', 'shortReplyChars', 'maxQueue']) {
    assert.equal(key in saved, false, `没改过/改回默认的 ${key} 不该落盘`)
  }
  assert.equal((await status()).volume, 100)
  await call('/elysia-tts/config', { method: 'POST', body: { seed: -1 } })
  const after = JSON.parse(readFileSync(join(home, 'elysia-tts.json'), 'utf8'))
  assert.equal('seed' in after, false, '改回默认值后应从文件里消失')
})

test('缓存键：改采样参数后不再命中旧缓存', async () => {
  const 句子 = '缓存键敏感测试。'
  const s0 = await status()
  const sent = () => requests.filter((r) => r.text === 句子).length
  await call('/elysia-tts/say', { method: 'POST', body: { text: 句子 } })
  await waitSpoken(s0.spoken)
  assert.equal(sent(), 1)
  await call('/elysia-tts/config', { method: 'POST', body: { temperature: 0.75 } })
  const s1 = await status()
  await call('/elysia-tts/say', { method: 'POST', body: { text: 句子 } })
  await waitSpoken(s1.spoken)
  assert.equal(sent(), 2, '采样参数变了应重新合成')
  assert.equal(requests[requests.length - 1].temperature, 0.75)
  await call('/elysia-tts/config', { method: 'POST', body: { temperature: 0.8 } })
})

test('换音色档只重装 SoVITS，不重装 GPT', async () => {
  await call('/elysia-tts/warmup')
  const before = await status()
  const presets = await call('/elysia-tts/presets').then((r) => r.json)
  assert.ok(presets.models.length >= 1, '需要至少一个音色档')
  const target = presets.models[0]
  weightCalls.length = 0
  const r = await call('/elysia-tts/preset', { method: 'POST', body: { model: target.id } })
  assert.equal(r.json.ok, true)
  const s0 = await status()
  await call('/elysia-tts/say', { method: 'POST', body: { text: '换音色档测试。' } })
  await waitSpoken(s0.spoken)
  assert.ok(
    weightCalls.some((u) => u.includes('/set_sovits_weights')),
    '应只重装 SoVITS'
  )
  assert.equal(
    weightCalls.some((u) => u.includes('/set_gpt_weights')),
    false,
    'GPT 权重没变，不该重装'
  )
  // 切回原权重路径
  await call('/elysia-tts/config', { method: 'POST', body: { sovitsWeights: before.sovitsWeights } })
  await call('/elysia-tts/warmup')
})

test('磁盘缓存：合成结果落盘到 %DSH_HOME%/cache 且重启式复用', async () => {
  const dir = join(home, 'cache')
  const names = readdirSync(dir).filter((n) => /^[wp]-[0-9a-f]{64}$/.test(n))
  assert.ok(names.length > 0, '合成后应有缓存文件落盘')
  assert.ok(readFileSync(join(dir, names[0])).length > 0, '缓存文件不应为空')
})

test('SSE：/events 首帧带完整快照，状态变化会主动推送', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  const sse = 打开SSE('')
  await sse.done
  try {
    await 等到(() => sse.帧().some((f) => f.event === 'state'), 3000, '首帧 state')
    const first = JSON.parse(sse.帧().find((f) => f.event === 'state').data)
    assert.equal(first.status.ok, true)
    assert.equal(first.status.playback, 'ffplay', '没有 player 连接时 playback 应为 ffplay')
    assert.ok(Array.isArray(first.presets.refs), 'state 帧应同时带 presets')

    sse.清空帧()
    const s0 = await status()
    await call('/elysia-tts/say', { method: 'POST', body: { text: '推送测试句子。' } })
    await 等到(() => sse.帧().some((f) => f.event === 'state' && JSON.parse(f.data).status.spoken > s0.spoken), 6000, '状态变化推送')
  } finally {
    sse.关闭()
  }
  await new Promise((r) => setTimeout(r, 60))
  assert.equal((await status()).playback, 'ffplay')
})

test('Web Audio：播放端连接后走 web 通道（play/chunk/end），/played 回执后推进队列', async () => {
  await call('/elysia-tts/stop', { method: 'POST' })
  const sse = 打开SSE('?player=1')
  await sse.done
  try {
    await 等到(() => sse.帧().some((f) => f.event === 'state'), 3000, 'player 首帧')
    const s0 = await status()
    assert.equal(s0.playback, 'web', '有 player 连接时应切到 web 播放')

    // 1) 短回复（整段 wav）：PCM 从 wav 里抽取后推送，等 /played 回执才算播完
    sse.清空帧()
    await call('/elysia-tts/say', { method: 'POST', body: { text: '短句测试。' } })
    await 等到(() => sse.帧().some((f) => f.event === 'end'), 5000, 'wav end 帧')
    const frames1 = sse.帧()
    assert.ok(
      frames1.some((f) => f.event === 'play'),
      '应有 play 帧'
    )
    const pcmB64 = frames1
      .filter((f) => f.event === 'chunk')
      .map((f) => f.data)
      .join('')
    assert.equal(Buffer.from(pcmB64, 'base64').length, 4000, '应推送 wav 里的 4000 字节 PCM')
    const end1 = JSON.parse(frames1.find((f) => f.event === 'end').data)
    assert.equal((await status()).spoken, s0.spoken, '未收到 /played 回执前不应算播完')
    await call('/elysia-tts/played', { method: 'POST', body: { id: end1.id } })
    const s1 = await waitSpoken(s0.spoken)
    assert.equal(s1.playback, 'web')

    // 2) 长回复（流式 raw PCM）
    sse.清空帧()
    await call('/elysia-tts/say', { method: 'POST', body: { text: '这是一段比较长的回复，用来验证浏览器流式播放通道。' } })
    await 等到(() => sse.帧().some((f) => f.event === 'end'), 6000, '流式 end 帧')
    const frames2 = sse.帧()
    assert.ok(frames2.some((f) => f.event === 'play'))
    // 每帧单独 base64 解码（浏览器也是逐帧 atob，不能把两段带 = 填充的字符串直接拼接）
    const streamBytes = frames2.filter((f) => f.event === 'chunk').reduce((sum, f) => sum + Buffer.from(f.data, 'base64').length, 0)
    assert.equal(streamBytes, 12800, '两段流式 PCM 共 12800 字节')
    const end2 = JSON.parse(frames2.find((f) => f.event === 'end').data)
    await call('/elysia-tts/played', { method: 'POST', body: { id: end2.id } })
    await waitSpoken(s1.spoken)
  } finally {
    sse.关闭()
  }

  // 断开播放端后自动回退 ffplay
  await new Promise((r) => setTimeout(r, 80))
  const s2 = await status()
  assert.equal(s2.playback, 'ffplay')
  await call('/elysia-tts/say', { method: 'POST', body: { text: '回退测试短句。' } })
  const s3 = await waitSpoken(s2.spoken)
  assert.equal(s3.playback, 'ffplay')
})

test('卸载：取消尚未触发的预热定时器，不留晚到的探活', async () => {
  const before = probes
  const localRoutes = new Map()
  const disposers = []
  apply({
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    interval: () => () => {},
    webServer: {
      register: (def) => {
        localRoutes.set(def.path, def.handler)
        return () => localRoutes.delete(def.path)
      }
    },
    sessions: { list: () => [] }
  })
  assert.ok(localRoutes.has('/elysia-tts/status'), '卸载前路由应已注册')
  for (const dispose of disposers.reverse()) dispose()
  assert.equal(localRoutes.size, 0, '卸载后路由应全部移除')
  await new Promise((resolve) => setTimeout(resolve, 3200))
  assert.equal(probes, before, '预热定时器已在 3 秒前取消，不应再探活')
})
