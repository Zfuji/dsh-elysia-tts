// 只测纯函数和扫描器：这两块是「会不会念错」的核心，且不需要 DSH 运行时。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { 切句, 取预算, 去不能念的, 切块, createScanner, 裁尾静音, 静音压缩, 剩余部分, wav取PCM } from '../lib/index.js'
import { createAudioCache } from '../lib/audiocache.js'
import { CONFIG_VERSION, DEFAULTS, RULES, 旧默认, 缓存字段, 校验值, applyConfigPatch, 待落盘配置, 解析API端点 } from '../lib/config.js'

/** 造一段 32kHz/mono/s16 的 wav：samples 是振幅序列。 */
function wav(samples, sr = 32000) {
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2))
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + data.length, 4)
  h.write('WAVE', 8, 'ascii')
  h.write('fmt ', 12, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(sr, 24)
  h.writeUInt32LE(sr * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}
const tone = (sec, amp = 2000, sr = 32000) => Array(Math.round(sec * sr)).fill(amp)
const silence = (sec, sr = 32000) => Array(Math.round(sec * sr)).fill(0)

test('裁尾静音：剪掉尾巴但保留 120ms 余量，头部结构不变', () => {
  const buf = wav([...tone(0.5), ...silence(1.0)])
  const out = 裁尾静音(buf, 32000)
  const dataLen = out.readUInt32LE(40)
  const dur = dataLen / 2 / 32000
  assert.ok(dur > 0.55 && dur < 0.7, `裁后时长异常：${dur}`)
  assert.equal(out.readUInt32LE(4), out.length - 8, 'RIFF 长度要同步')
  assert.equal(out.toString('ascii', 0, 4), 'RIFF')
})

test('裁尾静音：本来就短或全静音时原样返回', () => {
  const quiet = wav(silence(1.0))
  assert.equal(裁尾静音(quiet, 32000), quiet)
  const short = wav([1000, 2000, 3000])
  assert.equal(裁尾静音(short, 32000), short)
})

test('静音压缩：2 秒停顿压到 200ms，跨 chunk 也接得上', () => {
  const samples = [...tone(0.4), ...silence(2.0), ...tone(0.4)]
  const squeeze = 静音压缩(32000, 200)
  const parts = []
  for (let i = 0; i < samples.length; i += 1000) {
    const chunk = Buffer.alloc(Math.min(1000, samples.length - i) * 2)
    for (let k = 0; k < chunk.length / 2; k++) chunk.writeInt16LE(samples[i + k], k * 2)
    parts.push(squeeze(chunk))
  }
  const total = parts.reduce((a, b) => a + b.length, 0)
  const dur = total / 2 / 32000
  assert.ok(dur >= 0.98 && dur < 1.3, `压缩后时长异常：${dur}`)
})

test('预设库：id 唯一、文字/文件非空、时长 3–7s、文件都在（没有真实清单时跳过）', () => {
  const real = new URL('../lib/presets.json', import.meta.url)
  const example = new URL('../lib/presets.example.json', import.meta.url)
  const own = existsSync(real)
  const db = JSON.parse(readFileSync(own ? real : example, 'utf8'))
  const list = db.presets
  assert.ok(list.length >= 1, '预设为空')
  assert.equal(new Set(list.map((p) => p.id)).size, list.length, 'id 有重复')
  for (const p of list) {
    assert.ok(p.id && p.file && p.text && p.emotion, '缺字段：' + JSON.stringify(p))
    assert.ok(p.dur >= 3 && p.dur <= 7, `${p.id} 时长越界：${p.dur}`)
    assert.ok(!p.text.startsWith('【'), `${p.id} 的 text 还带着情绪标签`)
    // 只有本机真实清单才检查音频是否存在；公开仓库里只带示例
    if (own && existsSync(db.dir)) {
      assert.ok(existsSync(join(db.dir, p.file)), `${p.id} 找不到参考音：${p.file}`)
    }
  }
})

/** 够用的 Session 替身：seq 是日志长度，snapshotEvents(from) 取后缀。 */
function fakeSession(id, events, header = {}) {
  return {
    id,
    header,
    get seq() {
      return events.length
    },
    snapshotEvents: (from) => events.slice(from)
  }
}

test('去不能念的：代码块、链接、emoji 不念，行内英文保留', () => {
  const raw = [
    '先说结论：**可以**。',
    '```js',
    'const a = 1',
    '```',
    '见 https://example.com/x 和 `inline`。',
    '![图](a.png)',
    '🐳 出发吧'
  ].join('\n')
  const out = 去不能念的(raw)
  assert.equal(out.includes('https'), false)
  assert.equal(out.includes('const a'), false)
  assert.equal(out.includes('inline'), true, '行内代码的英文要保留，不能整块跳过')
  assert.equal(out.includes('🐳'), false)
  assert.ok(out.includes('先说结论'))
  assert.ok(out.includes('出发吧'))
})

test('去不能念的：比较式、HTML 实体、分隔线、无头竖线表格行', () => {
  // 「x < 10 且 y > 5」不是 HTML 标签，不能整段删掉
  const cmp = 去不能念的('当 x < 10 且 y > 5 时继续，另外 a<b>c 里的标签要去掉。')
  assert.ok(cmp.includes('x < 10'), `比较式被误删：${cmp}`)
  assert.ok(cmp.includes('y > 5'), `比较式被误删：${cmp}`)
  assert.equal(cmp.includes('<b>'), false)
  assert.ok(cmp.includes('c'))

  // &nbsp; / &amp; 等实体要解码，不能念成英文 nbsp / amp
  const ent = 去不能念的('第一行&nbsp;第二行，Tom &amp; Jerry &#39;ok&#39;')
  assert.equal(/nbsp|&amp;|amp|#39/.test(ent), false, `实体没解干净：${ent}`)
  assert.ok(ent.includes('Tom & Jerry'))
  assert.ok(ent.includes("'ok'"))

  // 分隔线、有头尾竖线的表格、无头竖线的表格行都不念
  const md = ['标题', '---', '| 列A | 列B |', '--- | ---', '名称 | 说明 | 备注', '正常的一句话。'].join('\n')
  const clean = 去不能念的(md)
  assert.equal(clean.includes('---'), false, `分隔线没清：${clean}`)
  assert.equal(clean.includes('列A'), false, `表格没清：${clean}`)
  assert.equal(clean.includes('名称'), false, `无头竖线表格没清：${clean}`)
  assert.ok(clean.includes('标题'))
  assert.ok(clean.includes('正常的一句话。'))
})

test('剩余部分：按已播音长估算断点，只续念剩下的句子', () => {
  const text = '第一句话说完了。第二句话也说完了。第三句话还说完了。第四句话快说完了。'
  assert.equal(剩余部分(text, 0), text, '没有已播音长时原样返回')
  const rest = 剩余部分(text, 3, 1)
  assert.ok(rest.startsWith('第二句') || rest.startsWith('第三句'), `断点估算异常：${rest}`)
  assert.equal(rest.includes('第一句'), false, '已播出的第一句不应重复')
  assert.equal(剩余部分(text, 999, 1), '', '全部播完时返回空串')
  // 倍速影响估算：2 倍速下同样秒数对应更多字
  const fast = 剩余部分(text, 3, 2)
  assert.ok(fast.length <= rest.length)
})

test('配置 schema：默认值唯一来源，校验夹范围，落盘只写与默认不同的项', () => {
  assert.equal(CONFIG_VERSION, 2)
  assert.equal(旧默认.shortReplyChars, 60, '旧默认值用于迁移老配置')
  assert.notEqual(DEFAULTS.shortReplyChars, 旧默认.shortReplyChars)
  assert.equal(DEFAULTS.shortReplyChars, 20)
  assert.equal(RULES.shortReplyChars.default, DEFAULTS.shortReplyChars)
  assert.ok(缓存字段.includes('promptText') && 缓存字段.includes('sampleSteps') && 缓存字段.includes('maxSilenceMs'))
  assert.ok(!缓存字段.includes('volume'), '音量不该进缓存键')

  assert.deepEqual(校验值('volume', 999), { ok: true, value: 100 })
  assert.deepEqual(校验值('volume', -5), { ok: true, value: 0 })
  assert.equal(DEFAULTS.torchThreads, 12)
  assert.deepEqual(校验值('torchThreads', 99), { ok: true, value: 32 })
  assert.equal(校验值('speed', 'abc').ok, false)
  assert.equal(校验值('trim', 'sideways').ok, false)
  assert.deepEqual(校验值('topK', 15.9), { ok: true, value: 15 })

  const cfg = { ...DEFAULTS }
  const changed = applyConfigPatch(cfg, { volume: 60, maxQueue: 'abc', trim: 'head', unknownKey: 1 })
  assert.deepEqual(changed.sort(), ['trim', 'volume'])
  assert.equal(cfg.maxQueue, DEFAULTS.maxQueue, '非法值应被拒绝并保留原值')
  assert.equal('unknownKey' in cfg, false)

  const saved = 待落盘配置({ ...cfg, port: 12345 })
  assert.deepEqual(saved, { port: 12345, volume: 60, trim: 'head' })
})

test('解析API端点：从 cfg.api 解出 host/port 给子进程用，且强制回环绑定', () => {
  assert.deepEqual(解析API端点('http://127.0.0.1:9977'), { host: '127.0.0.1', port: 9977 })
  assert.deepEqual(解析API端点('http://localhost:9977'), { host: '127.0.0.1', port: 9977 })
  assert.deepEqual(解析API端点('http://127.0.0.1'), { host: '127.0.0.1', port: 80 })
  assert.deepEqual(解析API端点('not a url'), { host: '127.0.0.1', port: 9880 })
  // 配成 0.0.0.0 或局域网地址也不能把无鉴权 /tts 暴露出去
  assert.deepEqual(解析API端点('http://0.0.0.0:9880'), { host: '127.0.0.1', port: 9880 })
  assert.deepEqual(解析API端点('http://192.168.1.20:9880'), { host: '127.0.0.1', port: 9880 })
})

test('wav取PCM：从 RIFF 里取出 PCM 与采样率，非 wav 返回 null', () => {
  const buf = wav([1000, -1000, 2000], 16000)
  const parsed = wav取PCM(buf)
  assert.ok(parsed, '合法 wav 应能解析')
  assert.equal(parsed.sr, 16000)
  assert.equal(parsed.pcm.length, 6)
  assert.equal(parsed.pcm.readInt16LE(0), 1000)
  assert.equal(parsed.pcm.readInt16LE(2), -1000)
  assert.equal(wav取PCM(Buffer.alloc(4000, 1)), null)
  assert.equal(wav取PCM(Buffer.alloc(0)), null)
})

test('磁盘缓存：写入/命中/重启重建索引/容量 LRU 淘汰', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elysia-cache-'))
  try {
    const cache = createAudioCache({ dir, maxBytes: 3000 })
    const a = Buffer.alloc(1200, 1)
    const b = Buffer.alloc(1200, 2)
    const c = Buffer.alloc(1200, 3)
    assert.equal(cache.保存('w', 'key-a', a), true)
    assert.equal(cache.保存('p', 'key-b', b), true)
    assert.equal(cache.获取('w', 'key-a').length, 1200)
    // 单条超过容量不写入
    assert.equal(cache.保存('w', 'too-big', Buffer.alloc(5000, 9)), false)
    // 第三条 1200B → 总 3600 > 3000，应淘汰最旧的 key-b（虽然它是第二个，但 key-a 刚被访问过）
    assert.equal(cache.保存('w', 'key-c', c), true)
    assert.equal(cache.获取('w', 'key-a').length, 1200)
    assert.equal(cache.获取('p', 'key-b'), undefined, '最久未用的条目应被淘汰')
    assert.equal(cache.获取('w', 'key-c').length, 1200)
    assert.equal(readdirSync(dir).filter((n) => /^[wp]-[0-9a-f]{64}$/.test(n)).length, 2)

    // 模拟进程重启：新实例扫描目录后仍能命中
    const restarted = createAudioCache({ dir, maxBytes: 3000 })
    assert.equal(restarted.获取('w', 'key-c').length, 1200)
    assert.equal(restarted.统计().files, 2)
    // 上限调小后立即淘汰到配额内
    restarted.设置上限(1300)
    assert.equal(restarted.统计().bytes <= 1300, true)
    assert.equal(restarted.统计().files, 1)
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
})

test('切句：短句并前、长句按逗号或 45 字切开', () => {
  const sentences = 切句('好的。嗯。今天天气不错，要不要一起出去走走？我觉得路边的花都开了，而且风也刚刚好，适合散步。')
  assert.ok(sentences.length >= 2)
  for (const s of sentences) assert.ok(s.length <= 45, `超长句：${s.length}`)
  assert.ok(sentences[0].includes('好的。嗯。'), '过短的句子应并入前一句')

  const long = '这'.repeat(120)
  const hard = 切句(long)
  assert.ok(hard.every((s) => s.length <= 45))
  assert.equal(hard.join(''), long, '硬切不能丢字')
})

test('切句：英文句点也切，长英文不切断单词', () => {
  const sentences = 切句('First sentence is here. Second sentence is here too. 第三句中文也在这里。')
  assert.ok(
    sentences.some((s) => s.includes('First sentence is here.')),
    `英文句点没切开：${JSON.stringify(sentences)}`
  )
  assert.ok(
    sentences.some((s) => s.includes('Second sentence')),
    `第二句丢了：${JSON.stringify(sentences)}`
  )
  assert.ok(
    sentences.some((s) => s.includes('第三句')),
    `中文丢了：${JSON.stringify(sentences)}`
  )

  const longEn =
    'This is a fairly long English sentence used to check that hard wrapping does not split words in the middle of a token at all.'
  const parts = 切句(longEn)
  const words = new Set(longEn.split(/\s+/).map((w) => w.replace(/[.,]/g, '')))
  for (const s of parts) {
    assert.ok(s.length <= 45, `英文超长句：${s.length}`)
    for (const w of s.trim().split(/\s+/)) {
      const clean = w.replace(/[.,]/g, '')
      if (clean) assert.ok(words.has(clean), `英文单词被切断了：${clean}`)
    }
  }
  assert.equal(parts.join('').replace(/\s+/g, ''), longEn.replace(/\s+/g, ''), '拼接后不能丢字')
})

test('取预算：默认取尾部结论，head 模式取开头', () => {
  const text = '第一句话说完了。第二句话也说完了。第三句话还说完了。第四句话快说完了。第五句话真的说完了。'
  const tail = 取预算(text, 40)
  assert.ok(tail.length <= 40, `尾部预算超了：${tail.length}`)
  assert.ok(tail.includes('第五句'), `尾部预算应包含结论：${tail}`)
  assert.equal(tail.includes('第一句'), false)

  const head = 取预算(text, 40, 'head')
  assert.ok(head.length <= 40)
  assert.ok(head.includes('第一句'))
  assert.equal(head.includes('第五句'), false)
})

test('取预算：没有标点的超长输入也不越界', () => {
  const text = '啊'.repeat(500)
  const out = 取预算(text, 80)
  assert.ok(out.length <= 80, `超出预算：${out.length}`)
  assert.ok(out.length > 0)
})

test('扫描器：一轮结束后只念最后一条有文字的助手消息', () => {
  const events = []
  const seen = []
  const scan = createScanner(
    (text, id, turn) => seen.push({ text, id, turn }),
    (e) => {
      throw e
    }
  )
  const session = fakeSession('s1', events)

  events.push({ type: 'turn/start', seq: 0, data: { turn: 1 } })
  scan([session]) // 首轮只记水位，不念历史
  assert.deepEqual(seen, [])

  const push = (type, data) => events.push({ type, seq: events.length, time: 0, data })
  push('assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: '我先看看文件。' }] } })
  push('assistant/message', { turn: 1, step: 2, message: { content: [{ type: 'tool-call', name: 'read' }] } })
  push('assistant/message', { turn: 1, step: 3, message: { content: [{ type: 'text', text: '结论：这里没问题。' }] } })
  push('turn/end', { turn: 1, reason: { kind: 'completed' } })
  scan([session])

  assert.equal(seen.length, 1)
  assert.equal(seen[0].text, '结论：这里没问题。')
  assert.equal(seen[0].turn, 1)

  scan([session])
  assert.equal(seen.length, 1, '同一批事件不能重复念')

  push('turn/start', { turn: 2 })
  push('assistant/message', { turn: 2, step: 1, message: { content: [{ type: 'text', text: '这句不该念。' }] } })
  push('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  scan([session])
  assert.equal(seen.length, 1, '被打断的轮次不念')
})

test('扫描器：会话重启（seq 回退）后重新记水位，不念旧账', () => {
  const events = [
    { type: 'turn/start', seq: 0, data: { turn: 1 } },
    { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '旧内容' }] } } },
    { type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } }
  ]
  const seen = []
  const scan = createScanner(
    (text) => seen.push(text),
    (e) => {
      throw e
    }
  )
  const session = fakeSession('s1', events)
  scan([session])
  assert.deepEqual(seen, [], '首次扫到已有历史不念')

  events.length = 0 // 会话被重建
  scan([session])
  assert.deepEqual(seen, [])
})

test('切块：长文按句子分组，不切在句子中间', () => {
  const sentence = '这是一句用来测试分块的中文句子，长度大约二十个字左右。'
  const text = sentence.repeat(40)
  const chunks = 切块(text, 300)
  assert.ok(chunks.length > 1, '应该被切成多块')
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 300 + sentence.length, `块过长：${chunk.length}`)
    assert.ok(chunk.endsWith('。'), `块应该停在句末：${chunk.slice(-6)}`)
  }
  assert.equal(chunks.join(''), text, '拼起来应该和原文一致')
})

test('切块：短文本只出一块', () => {
  const chunks = 切块('你好呀。今天也要开心。', 600)
  assert.equal(chunks.length, 1)
})

test('仓库文件不带 UTF-8 BOM（BOM 会让 DSH 的 JSON.parse 直接失败）', () => {
  const files = [
    'package.json',
    'locale/en.json',
    'locale/zh.json',
    'icon.svg',
    'lib/index.js',
    'lib/client.js',
    'lib/config.js',
    'lib/audiocache.js',
    'lib/hub.js',
    'lib/tts.js',
    'lib/routes.js',
    'lib/player.js',
    'lib/text.js',
    'lib/scanner.js',
    'test/helpers.test.mjs',
    'test/integration.test.mjs'
  ]
  for (const file of files) {
    const buf = readFileSync(new URL(`../${file}`, import.meta.url))
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
    assert.ok(!hasBom, `${file} 带 UTF-8 BOM`)
  }
})

test('README 与 CHANGELOG 不含孤立回车控制字符', () => {
  for (const file of ['README.md', 'README.en.md', 'CHANGELOG.md']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    const at = [...text].findIndex((ch) => {
      const code = ch.charCodeAt(0)
      return code < 32 && code !== 9 && code !== 10 && code !== 13
    })
    const strayCr = text.search(/\r(?!\n)/)
    assert.equal(at, -1, `${file} 含非法控制字符`)
    assert.equal(strayCr, -1, `${file} 含孤立回车字符`)
  }
})

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('插件清单：DSH 版本范围、清单版本、导出与锁文件一致', () => {
  assert.equal(manifest.name, 'dsh-elysia-tts')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.dsh.manifestVersion, 1)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.4 || ^0.4.0-rc.2')
  for (const [key, target] of Object.entries(manifest.exports)) {
    if (target.includes('*')) {
      const [prefix, suffix] = target.replace(/^\.\//, '').split('*')
      assert.ok(
        manifest.files.some((file) => file.startsWith(prefix) && file.endsWith(suffix)),
        `通配导出 ${key} 没有对应的发布文件：${target}`
      )
      continue
    }
    assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), `导出 ${key} 指向的文件不存在：${target}`)
  }
  for (const file of manifest.files) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `files 列出的文件不存在：${file}`)
  }
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(lock.version, manifest.version)
  assert.equal(lock.packages[''].version, manifest.version)
  assert.equal(lock.packages[''].engines.dsh, manifest.engines.dsh)
})

test('插件展示元数据：中英文标题与说明完整', () => {
  for (const lang of ['zh', 'en']) {
    const locale = JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8'))
    assert.equal(typeof locale.meta.title, 'string', `${lang} 缺 meta.title`)
    assert.equal(typeof locale.meta.description, 'string', `${lang} 缺 meta.description`)
    assert.ok(locale.meta.title.trim().length >= 4, `${lang} 标题过短`)
    assert.ok(locale.meta.description.trim().length >= 120, `${lang} 说明缺少使用方式或限制`)
    assert.equal(locale.meta.description.trim(), locale.meta.description, `${lang} 说明有多余空白`)
  }
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8'))
  assert.equal(zh.meta.title, '爱莉希雅朗读')
  assert.equal(en.meta.title, 'Elysia voice reading')
})

test('插件图标：36×36 自包含 SVG，不引用外部资源或脚本', () => {
  const icon = readFileSync(new URL('../icon.svg', import.meta.url), 'utf8')
  assert.ok(Buffer.byteLength(icon) <= 256 * 1024, '图标超过 256 KiB')
  assert.match(icon, /<svg[^>]*\bwidth="36"[^>]*\bheight="36"[^>]*\bviewBox="0 0 36 36"/)
  assert.match(icon, /<title>爱莉希雅朗读<\/title>|<desc>/)
  assert.doesNotMatch(icon, /<(?:script|style|image|foreignObject|text|animate|set)\b/i)
  assert.doesNotMatch(icon, /\bon[a-z]+\s*=/i)
  assert.doesNotMatch(icon, /\b(?:href|src)\s*=/i)
})

test('发布白名单：包含运行与展示资源，不包含私有预设或个人配置', () => {
  assert.ok(!manifest.files.includes('lib'), '不要把整个 lib 目录交给 npm，本机私有的 presets.json 会被打进包')
  assert.ok(!manifest.files.some((file) => /presets(?!\.example)\.json$/i.test(file)))
  assert.ok(!manifest.files.some((file) => /(?:^|\/)(?:presets\.json|elysia-tts\.json|node_modules|test)(?:\/|$)/.test(file)))
  for (const file of [
    'lib/index.js',
    'lib/client.js',
    'lib/presets.example.json',
    'cordis.patch.yml',
    'locale/en.json',
    'locale/zh.json',
    'icon.svg',
    'docs/panel.png'
  ]) {
    assert.ok(manifest.files.includes(file), `发布白名单缺少 ${file}`)
  }
})
