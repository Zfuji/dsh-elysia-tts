/**
 * 纯文本处理：清理、切句、预算裁剪、静音裁剪。
 *
 * 这里刻意不碰任何状态，方便单测（`test/helpers.test.mjs` 直接测这些）。
 * @module dsh-elysia-tts/lib/text
 */

/** 单句硬上限：90 字要合成 40 秒以上，句间空档就藏不住了。 */
export const 单句上限 = 45

/** 常见 HTML 实体：不处理就会被念成「amp」「nbsp」这类英文。 */
const 实体表 = {
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–'
}

/**
 * 把模型输出清理成「能念」的句子：去掉代码块、链接、URL、HTML、markdown 标记和 emoji。
 * @param {unknown} s 原始文本
 * @returns {string}
 */
export function 去不能念的(s) {
  let t = String(s == null ? '' : s)
  t = t.replace(/```[\s\S]*?```/g, ' ')
  t = t.replace(/`([^`]*)`/g, '$1')
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.replace(/https?:\/\/\S+/g, ' ')
  t = t.replace(/<!--[\s\S]*?-->/g, ' ')
  // 只删真正的 HTML/XML 标签（< 后紧跟字母或 /）；「x < 10 且 y > 5」这类比较式要留下
  t = t.replace(/<\/?[A-Za-z][^<>\n]{0,78}>/g, ' ')
  // 实体解码放在去标签之后，免得 &lt;tag&gt; 解出标签又被删掉
  t = t.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      try {
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' '
      } catch {
        return ' '
      }
    }
    const hit = 实体表[code.toLowerCase()]
    return hit === undefined ? m : hit
  })
  t = t.replace(/^[ \t]*\|.*\|[ \t]*$/gm, ' ') // markdown 表格行（有头尾竖线）
  t = t.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, ' ') // markdown 分隔线
  // 无头尾竖线的表格行：`a | b | c`、`a | b` 这种切成短格的整行不念
  t = t.replace(/^[^\n|]*\|[^\n]*$/gm, (line) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('|') || trimmed.endsWith('|')) return ' '
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length >= 2 && cells.every((c) => c.length <= 24) && !/[。！？!?]/.test(line)) return ' '
    return line
  })
  t = t.replace(/^[ \t]*[-*+][ \t]+/gm, '')
  t = t.replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
  t = t.replace(/[*_~]{1,3}/g, '')
  // oxlint-disable-next-line no-misleading-character-class -- 变体选择符 FE0F 就是要跟着 emoji 一起删
  t = t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]/gu, '')
  t = t.replace(/[（(][^）)]*[）)]/g, (m) => (/[\u4e00-\u9fa5a-zA-Z0-9]/.test(m) ? m : ' '))
  t = t.replace(/[ \t\u3000]+/g, ' ')
  t = t.replace(/\n{2,}/g, '\n')
  return t.trim()
}

/**
 * 流式播到一半断开时，按已经播出的音频时长估算还没念到的文本。
 *
 * 语速按「每秒约 4.5 字 × 播放倍速」粗估；从覆盖到已播位置的那句开始返回
 * （宁可重播半句，也不跳过内容），切句粒度和逐句退路一致。
 * 估算没有意义时（时长为 0 或文本为空）原样返回全文。
 * @param {unknown} text
 * @param {number} spokenSeconds 已播出的音频时长（秒）
 * @param {number} [speed] 播放倍速（cfg.speed）
 * @returns {string}
 */
export function 剩余部分(text, spokenSeconds, speed = 1) {
  const s = String(text == null ? '' : text)
  const seconds = Number(spokenSeconds)
  if (!s || !(seconds > 0)) return s
  const rate = 4.5 * (Number(speed) > 0 ? Number(speed) : 1)
  const spokenChars = seconds * rate
  const sentences = 切句(s)
  let acc = 0
  for (let i = 0; i < sentences.length; i++) {
    acc += sentences[i].length
    if (acc > spokenChars) return sentences.slice(i).join('')
  }
  return ''
}

/**
 * 切句：按中英文标点切；太短的（<8 字）并到前一句，太长的在逗号处或 45 字硬切。
 * @param {unknown} text
 * @returns {string[]}
 */
export function 切句(text) {
  const raw = String(text)
    .split(/(?<=[。！？!?；;…\n])|(?<=[A-Za-z0-9]\.)(?=\s)/u)
    .map((x) => x.trim())
    .filter(Boolean)
  const merged = []
  for (const piece of raw) {
    if (merged.length && piece.length < 8) merged[merged.length - 1] += piece
    else merged.push(piece)
  }
  const fin = []
  for (const s of merged) {
    let rest = s
    while (rest.length > 单句上限) {
      const window = rest.slice(0, 单句上限)
      const cut = Math.max(
        window.lastIndexOf('，'),
        window.lastIndexOf(','),
        window.lastIndexOf('、'),
        window.lastIndexOf('：'),
        window.lastIndexOf(':')
      )
      const at = cut > 12 ? cut + 1 : 单句上限
      let end = at
      if (at === 单句上限) {
        // 硬切时尽量别切在英文单词中间
        const space = window.lastIndexOf(' ')
        if (space > 12) end = space + 1
      }
      fin.push(rest.slice(0, end))
      rest = rest.slice(end)
    }
    if (rest) fin.push(rest)
  }
  return fin
}

/**
 * 按字数预算挑要念的内容。
 * 默认取尾部（长回答的开场白通常是「我先看看…」，结论在最后）；
 * `mode: 'head'` 则取头部。
 * @param {unknown} text
 * @param {unknown} budget 字数上限
 * @param {'tail'|'head'} [mode]
 * @returns {string}
 */
export function 取预算(text, budget, mode = 'tail') {
  const s = String(text == null ? '' : text).trim()
  const limit = Math.max(20, Number(budget) || 150)
  if (s.length <= limit) return s
  const parts = 切句(s)
  const picked = []
  let n = 0
  if (mode === 'head') {
    for (const piece of parts) {
      if (picked.length && n + piece.length > limit) break
      picked.push(piece)
      n += piece.length
    }
  } else {
    for (let i = parts.length - 1; i >= 0; i--) {
      const piece = parts[i]
      if (picked.length && n + piece.length > limit) break
      picked.unshift(piece)
      n += piece.length
    }
  }
  if (!picked.length) return mode === 'head' ? s.slice(0, limit) : s.slice(-limit)
  return picked.join('')
}

/**
 * 把长文切成一串「朗读块」（读文件用）：按句子累积，到 `target` 字左右就断。
 * 比按字符硬切好在不会切在词中间；每块再交给整段/流式策略。
 * @param {unknown} text 已清理过的文本
 * @param {number} [target] 每块目标字数（默认 600）
 * @returns {string[]}
 */
export function 切块(text, target = 600) {
  const limit = Math.max(80, Number(target) || 600)
  const out = []
  let buf = ''
  for (const sentence of 切句(text)) {
    if (buf && buf.length + sentence.length > limit) {
      out.push(buf)
      buf = ''
    }
    buf += sentence
    if (buf.length >= limit) {
      out.push(buf)
      buf = ''
    }
  }
  if (buf.trim()) out.push(buf)
  return out
}

/**
 * 把 wav 末尾的静音剪掉（GPT-SoVITS 每段自带 ~0.45s 尾巴，句句都留着就是死气）。
 * 只动 data 块长度，不重新编码。
 * @param {Buffer} buf
 * @param {number} sr 采样率
 * @param {number} [threshold] 静音阈值（int16 幅度）
 * @param {number} [keepMs] 保留的毫秒数
 * @returns {Buffer}
 */
export function 裁尾静音(buf, sr, threshold = 200, keepMs = 120) {
  try {
    if (buf.length < 64 || buf.toString('ascii', 0, 4) !== 'RIFF') return buf
    let off = 12
    let dataOff = -1
    let dataLen = 0
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4)
      const size = buf.readUInt32LE(off + 4)
      if (id === 'data') {
        dataOff = off + 8
        dataLen = Math.min(size, buf.length - dataOff)
        break
      }
      off += 8 + size + (size % 2)
    }
    if (dataOff < 0 || dataLen < 4) return buf
    const n = Math.floor(dataLen / 2)
    let last = n - 1
    while (last >= 0 && Math.abs(buf.readInt16LE(dataOff + last * 2)) <= threshold) last--
    if (last < 0) return buf
    const keepSamples = Math.min(n, last + 1 + Math.round(((Number(sr) || 32000) * keepMs) / 1000))
    if (keepSamples >= n - 1) return buf
    const out = Buffer.from(buf.subarray(0, dataOff + keepSamples * 2))
    out.writeUInt32LE(keepSamples * 2, dataOff - 4)
    out.writeUInt32LE(out.length - 8, 4)
    return out
  } catch {
    return buf
  }
}

/**
 * 从 RIFF/WAVE 字节里取出 PCM 数据（跳过 fmt、LIST 等所有非 data 块）。不是合法 wav 返回 null。
 * 浏览器 Web Audio 播放走这条：不落临时文件，直接把 PCM 推给浏览器。
 * @param {Buffer} buf
 * @returns {{ pcm: Buffer, sr: number } | null}
 */
export function wav取PCM(buf) {
  try {
    if (!buf || buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null
    let off = 12
    let dataOff = -1
    let dataLen = 0
    let sr = 32000
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4)
      const size = buf.readUInt32LE(off + 4)
      if (id === 'fmt ' && off + 8 + 16 <= buf.length) {
        sr = buf.readUInt32LE(off + 8 + 4) || 32000
      } else if (id === 'data') {
        dataOff = off + 8
        dataLen = Math.min(size, buf.length - dataOff)
        break
      }
      off += 8 + size + (size % 2)
    }
    if (dataOff < 0 || dataLen <= 0) return null
    return { pcm: buf.subarray(dataOff, dataOff + dataLen), sr }
  } catch {
    return null
  }
}

/**
 * 流式 PCM 的静音压缩器：把超过 maxSilenceMs 的连续静音截短，
 * 跨 chunk 的静音也能接上算（状态留在闭包里）。
 * @param {number} sr 采样率
 * @param {number} maxSilenceMs 最长保留的静音
 * @returns {(chunk: Buffer) => Buffer}
 */
export function 静音压缩(sr, maxSilenceMs) {
  const limit = Math.round(((Number(sr) || 32000) * Math.max(60, Number(maxSilenceMs) || 200)) / 1000)
  let quiet = 0
  let carry = Buffer.alloc(0)
  return (chunk) => {
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk
    const n = Math.floor(buf.length / 2)
    carry = n * 2 < buf.length ? Buffer.from(buf.subarray(n * 2)) : Buffer.alloc(0)
    const out = Buffer.allocUnsafe(n * 2)
    let w = 0
    for (let i = 0; i < n; i++) {
      const s = buf.readInt16LE(i * 2)
      if (Math.abs(s) <= 200) {
        quiet++
        if (quiet > limit) continue
      } else quiet = 0
      out.writeInt16LE(s, w)
      w += 2
    }
    return out.subarray(0, w)
  }
}
