/**
 * 合成与朗读策略：整段（短回复）/ 流式（长回复）/ 逐句（退路）。
 *
 * 三条路径共用一套参数、缓存和播放器；选哪条由 `shortReplyChars` 和 `streaming` 决定。
 * @module dsh-elysia-tts/lib/tts
 */
import { rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { 缓存字段 } from './config.js'

/** 流式空闲超时：段与段之间这么久没有新数据才算卡死（长文本总时长不受限）。 */
const 流式空闲毫秒 = 60000
/** 非流式响应体读超时（整段 wav 一次性返回，本地传输很快）。 */
const 读响应毫秒 = 180000
/** 流式整段 PCM 超过这个字数就不进磁盘缓存（2000 字约 10MB 级音频，缓存收益低）。 */
const 流式缓存最长文本 = 2000

/**
 * @param {object} deps
 * @param {Record<string, any>} deps.cfg
 * @param {{cacheHits: number, spoken: number}} deps.state
 * @param {(msg: string) => void} deps.say
 * @param {(v: unknown, d: number) => number} deps.num
 * @param {(p: string) => string} deps.abs
 * @param {ReturnType<typeof import('./player.js').createPlayer>} deps.player
 * @param {typeof import('./text.js')} deps.text
 * @param {() => Promise<boolean>} deps.ready 引擎就绪（等模型加载完、权重装好）
 * @param {ReturnType<typeof import('./audiocache.js').createAudioCache>} [deps.audioCache] 磁盘音频缓存
 */
export function createTts({ cfg, state, say, num, abs, player, text, ready, audioCache }) {
  /** 缓存统一走磁盘（audiocache.js）：不占进程内存、重启后仍能命中；类别 w=wav、p=raw PCM。 */
  const 缓存取 = (类别, key) => audioCache?.获取(类别, key)
  const 缓存存 = (类别, key, buf) => audioCache?.保存(类别, key, buf)

  const 音频钥匙 = (text) => {
    let stamp = 0
    try {
      const st = statSync(abs(cfg.refAudio))
      stamp = st.size + st.mtimeMs
    } catch {}
    // 参与缓存的字段统一由 config.js 标记，新参数忘记加进键里的事故不会再发生
    const 参数 = 缓存字段.map((key) => cfg[key])
    return JSON.stringify([text, abs(cfg.refAudio), stamp, 参数])
  }
  const 落盘 = (buf) => {
    const file = join(tmpdir(), `elysia-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`)
    writeFileSync(file, buf)
    return file
  }

  /** 请求体：流式用 cut5（内部按标点切段） + raw PCM；非流式用 cut0 整句。 */
  const 合成参数 = (text, { split = 'cut0', stream = false } = {}) => {
    const seed = Number(cfg.seed)
    return {
      text,
      text_lang: cfg.textLang,
      ref_audio_path: abs(cfg.refAudio),
      prompt_text: cfg.promptText,
      prompt_lang: cfg.promptLang,
      text_split_method: split,
      batch_size: 1,
      media_type: stream ? 'raw' : 'wav',
      streaming_mode: stream,
      speed_factor: Number(cfg.speed) || 1,
      top_k: num(cfg.topK, 15),
      top_p: num(cfg.topP, 0.85),
      temperature: num(cfg.temperature, 0.8),
      sample_steps: Number(cfg.sampleSteps) || 8,
      parallel_infer: !!cfg.parallelInfer,
      repetition_penalty: 1.35,
      fragment_interval: num(cfg.fragmentInterval, 0.05),
      ...(Number.isInteger(seed) && seed >= 0 ? { seed } : {})
    }
  }

  /**
   * 空闲超时控制器：超时后中止 fetch/读流，每次有新数据时调用 `touch()` 重新计时。
   * 以前是对整个请求固定 600s，长文本（>2000 字）必然先超时，再触发整段重念。
   */
  const 空闲计时器 = (毫秒, signal) => {
    const ctrl = new AbortController()
    let timer = null
    let fired = false
    const abort = (reason) => {
      try {
        ctrl.abort(reason)
      } catch {}
    }
    const touch = (next = 毫秒) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        fired = true
        abort(new Error(`TTS 超过 ${Math.round(next / 1000)}s 没有新数据，已放弃`))
      }, next)
      timer.unref?.()
    }
    const onAbort = () => abort(new Error('已停止'))
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    touch(毫秒)
    return {
      signal: ctrl.signal,
      touch,
      timedOut: () => fired,
      dispose: () => {
        if (timer) clearTimeout(timer)
        timer = null
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    }
  }

  /**
   * 发一次 /tts；网络错误或 5xx 自动重试一次，4xx、「已停止」和超时不重试。
   * 返回 `{ res, touch, dispose }`：`touch()` 在收到数据时重置空闲计时，`dispose()` 收尾。
   */
  async function 请求TTS(body, signal, retries = 1) {
    // 非流式要等整段合成完才回响应头；流式首段也在这段时间里出。按字数给预算（实测约 0.47s/字）。
    const 首响预算 = Math.min(30 * 60 * 1000, Math.max(120 * 1000, String(body.text || '').length * 2500))
    let lastError = null
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal && signal.aborted) throw new Error('已停止')
      const guard = 空闲计时器(首响预算, signal)
      try {
        const res = await fetch(cfg.api + '/tts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: guard.signal
        })
        if (res.ok) return { res, touch: guard.touch, dispose: guard.dispose }
        const detail = (await res.text().catch(() => '')).slice(0, 200)
        const error = new Error('TTS HTTP ' + res.status + ' ' + detail)
        if (res.status < 500) {
          error.fatal = true
          throw error
        }
        lastError = error
      } catch (error) {
        if (signal && signal.aborted) {
          guard.dispose()
          throw error
        }
        if (error && error.fatal) {
          guard.dispose()
          throw error
        }
        // 已经等了很久的超时不再重试，免得白白再等一轮
        if (guard.timedOut()) {
          guard.dispose()
          throw error
        }
        lastError = error
      }
      guard.dispose()
      if (attempt < retries) {
        say('TTS 请求失败，稍后重试：' + ((lastError && lastError.message) || lastError))
        await new Promise((r) => setTimeout(r, 600))
      }
    }
    throw lastError || new Error('TTS 请求失败')
  }

  async function synthesize(内容, signal) {
    const key = 音频钥匙(内容)
    const hit = 缓存取('w', 'cut0:' + key)
    if (hit) {
      state.cacheHits++
      return 落盘(hit)
    }
    const { res: r, touch, dispose } = await 请求TTS(合成参数(内容, { split: 'cut0' }), signal)
    let buf
    try {
      touch(读响应毫秒)
      buf = Buffer.from(await r.arrayBuffer())
    } finally {
      dispose()
    }
    if (buf.length < 2000) throw new Error('TTS 返回的音频太小（' + buf.length + ' 字节）')
    if (cfg.trimSilence !== false) buf = text.裁尾静音(buf, Number(cfg.sampleRate) || 32000)
    缓存存('w', 'cut0:' + key, buf)
    return 落盘(buf)
  }

  /**
   * 逐句模式（`streaming: false` 或流式失败时的退路）：切句 → 边合成边放，预取一句。
   */
  async function speakChunked(内容, signal) {
    const sentences = text.切句(内容)
    if (!sentences.length) return
    const jobs = Array.from({ length: sentences.length })
    const 合成一句 = (i) => {
      if (i >= sentences.length || jobs[i]) return
      jobs[i] = (async () => {
        if (!(await ready())) throw new Error('GPT-SoVITS 没起来')
        if (signal.aborted) return { cancelled: true }
        const t0 = Date.now()
        const file = await synthesize(sentences[i], signal)
        say(`合成 ${((Date.now() - t0) / 1000).toFixed(1)}s：${sentences[i].slice(0, 26)}`)
        return { file }
      })().catch((error) => (signal.aborted ? { cancelled: true } : { error }))
    }
    try {
      for (let i = 0; i < sentences.length; i++) {
        if (signal.aborted) break
        合成一句(i)
        合成一句(i + 1)
        const r = await jobs[i]
        if (signal.aborted) break
        if (r.cancelled) break
        if (r.error) throw r.error
        await player.play(r.file, signal)
        if (signal.aborted) break
        state.spoken++
      }
    } finally {
      // 预取了但没播到的句子：把已经落盘的临时文件收掉。
      for (let j = 0; j < jobs.length; j++) {
        if (!jobs[j]) continue
        void jobs[j].then((r) => {
          if (r && r.file) rmSync(r.file, { force: true })
        })
      }
    }
  }

  /**
   * 流式模式：一次请求内部按标点切段（cut5），边生成边推进同一个 ffplay。
   * 只付一次每请求固定开销、只起一个播放器，第一段一出就能开口；
   * 顺手把 PCM 里超过 maxSilenceMs 的静音压短，避免每段自带的停顿堆起来。
   */
  async function speakStream(内容, signal) {
    if (!(await ready())) throw new Error('GPT-SoVITS 没起来')
    const sr = Number(cfg.sampleRate) || 32000
    const cacheKey = 'stream:' + 音频钥匙(内容)
    const hit = 缓存取('p', cacheKey)
    if (hit) {
      state.cacheHits++
      say('缓存命中，直接放')
      await player.播PCM(hit, sr, signal)
      if (!signal.aborted) state.spoken++
      return
    }
    const req = await 请求TTS(合成参数(内容, { split: 'cut5', stream: true }), signal)
    const r = req.res
    if (!r.body) {
      req.dispose()
      throw new Error('流式响应没有 body')
    }

    const 输出 = player.开输出(sr, signal)
    const squeeze = cfg.trimSilence !== false ? text.静音压缩(sr, cfg.maxSilenceMs) : (c) => c
    const kept = []
    const queue = []
    let emitted = 0
    let generationDone = false
    let readerError = null
    let wake = null
    const kick = () => {
      const w = wake
      wake = null
      w?.()
    }
    const t0 = Date.now()
    // 读网络：一口气读完，不等播放器。否则「播放慢 → TCP 反压 → 生成也慢」，
    // 实测会把 40 秒的活儿拖成 50 秒。每来一块就重置空闲计时（长文本总时长不设上限）。
    const reader = (async () => {
      req.touch(流式空闲毫秒)
      for await (const chunk of r.body) {
        req.touch(流式空闲毫秒)
        if (signal.aborted) break
        const pcm = squeeze(Buffer.from(chunk))
        if (!pcm.length) continue
        if (!emitted) say(`首段音频 +${((Date.now() - t0) / 1000).toFixed(1)}s`)
        emitted += pcm.length
        kept.push(pcm)
        queue.push(pcm)
        kick()
      }
    })()
      .catch((error) => {
        readerError = error
      })
      .finally(() => {
        req.dispose()
        generationDone = true
        kick()
      })

    // 写输出通道：只受通道自己的节奏限制，内存里排队的 PCM 由它慢慢吃。
    try {
      while (!generationDone || queue.length) {
        if (!queue.length) {
          await new Promise((resolve) => (wake = resolve))
          continue
        }
        await 输出.write(queue.shift())
        if (signal.aborted) break
      }
    } finally {
      await 输出.end()
      await reader
    }
    if (readerError) {
      const wrapped = new Error((readerError && readerError.message) || String(readerError))
      wrapped.partial = emitted > 0
      wrapped.audioSeconds = emitted / 2 / sr
      throw wrapped
    }
    if (signal.aborted || !emitted) return
    // 磁盘缓存按总容量 LRU 管理；这里只限制超长文本不进缓存
    if (内容.length <= 流式缓存最长文本) 缓存存('p', cacheKey, Buffer.concat(kept))
    state.spoken++
    say(`流式播完 ${(emitted / 2 / sr).toFixed(1)}s 音频，总 ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  }

  /**
   * 短回复：整段一次合成（服务端按 cut5 切段、拼成一个 wav），再整段播。
   * 首声会晚一点，但段间零空隙——一两句话的回复比流式更好听。
   */
  async function speakWhole(内容, signal) {
    if (!(await ready())) throw new Error('GPT-SoVITS 没起来')
    const key = 'whole:' + 音频钥匙(内容)
    let buf = 缓存取('w', key)
    if (buf) {
      state.cacheHits++
      say('缓存命中（整段），直接放')
    } else {
      const t0 = Date.now()
      const { res: r, touch, dispose } = await 请求TTS(合成参数(内容, { split: 'cut5' }), signal)
      try {
        touch(读响应毫秒)
        buf = Buffer.from(await r.arrayBuffer())
      } finally {
        dispose()
      }
      if (buf.length < 2000) throw new Error('TTS 返回的音频太小（' + buf.length + ' 字节）')
      if (cfg.trimSilence !== false) buf = text.裁尾静音(buf, Number(cfg.sampleRate) || 32000)
      缓存存('w', key, buf)
      say(`整段合成 ${((Date.now() - t0) / 1000).toFixed(1)}s：${内容.slice(0, 26)}`)
    }
    if (signal.aborted) return
    await player.play(落盘(buf), signal)
    if (!signal.aborted) state.spoken++
  }

  /** 对外只有这一个入口：短回复整段、否则流式；流式失败且没出过声就退回逐句。 */
  async function speak(内容, signal) {
    const shortLimit = Number(cfg.shortReplyChars) || 0
    if (shortLimit > 0 && 内容.length <= shortLimit) {
      try {
        await speakWhole(内容, signal)
        return
      } catch (error) {
        if (signal.aborted) return
        say('整段合成失败，改走流式：' + ((error && error.message) || error))
      }
    }
    if (cfg.streaming !== false) {
      try {
        await speakStream(内容, signal)
        return
      } catch (error) {
        if (signal.aborted) return
        if (error && error.partial) {
          // 已经播出去一半：按已播时长估算断点，只续念剩下的部分，绝不从头再来一遍
          const rest = text.剩余部分(内容, error.audioSeconds, Number(cfg.speed) || 1)
          if (!rest) return
          say('流式播到一半断开，从断开处续念：' + ((error && error.message) || error))
          await speakChunked(rest, signal)
          return
        }
        say('流式失败，退回逐句：' + ((error && error.message) || error))
      }
    }
    await speakChunked(内容, signal)
  }

  return { synthesize, speakWhole, speakStream, speakChunked, speak }
}
