/**
 * 播放器：两条输出通道——
 *   1) 浏览器 Web Audio（经 hub 的 SSE 推送 PCM，见 hub.js）：零进程启动、精确排程、毫秒级停止；
 *   2) 本机 ffplay 进程（原链路，也是没有浏览器播放端时的回退）：整段 wav 文件或 raw PCM 管道。
 * @module dsh-elysia-tts/lib/player
 */
import { spawn } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'

import { wav取PCM } from './text.js'

/** 浏览器通道每次发送的 PCM 块大小（base64 后仍远小于浏览器单条事件承受上限）。 */
const WEB块字节 = 128 * 1024

/**
 * @param {object} deps
 * @param {Record<string, any>} deps.cfg 运行时配置（读 `ffplay` / `volume`）
 * @param {{ playing: any, playback?: string }} deps.state 播放状态
 * @param {(msg: string) => void} deps.say 日志
 * @param {(v: unknown, d: number) => number} deps.num 数字兜底
 * @param {ReturnType<typeof import('./hub.js').createHub>} [deps.hub] SSE/Web Audio 通道
 * @param {() => void} [deps.onPlayState] 开始/结束播放时回调（宿主用它推送状态）
 */
export function createPlayer({ cfg, state, say, num, hub, onPlayState }) {
  const 通知 = () => {
    try {
      onPlayState?.()
    } catch {}
  }
  /** ffplay 公共参数：音量 + 不弹窗。 */
  const 播放参数 = () => ['-nodisp', '-autoexit', '-loglevel', 'error', '-volume', String(Math.max(0, Math.min(100, num(cfg.volume, 100))))]

  const web可用 = () => !!(hub && hub.webPlayer && hub.webPlayer())

  /**
   * 起一个只读 stdin 的 ffplay（raw PCM），返回 child 与 done。
   * @param {number} sr 采样率
   * @param {AbortSignal} [signal]
   */
  function 开播放器(sr, signal) {
    const child = spawn(cfg.ffplay, [...播放参数(), '-f', 's16le', '-ar', String(sr || 32000), '-ch_layout', 'mono', '-i', 'pipe:0'], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    // 播放器可能先于音频数据退出（比如参数不对、设备被占用）：吞掉 EPIPE，别让写管道炸掉整段流程。
    try {
      child.stdin.on('error', () => {})
    } catch {}
    state.playing = child
    state.playback = 'ffplay'
    通知()
    const onAbort = () => {
      try {
        child.kill()
      } catch {}
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    const done = new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        if (signal) signal.removeEventListener('abort', onAbort)
        if (state.playing === child) {
          state.playing = null
          通知()
        }
        resolve()
      }
      child.on('exit', finish)
      child.on('error', finish)
    })
    return { child, done }
  }

  /**
   * 往 ffplay 的 stdin 写一块 PCM；播放器提前退出（EPIPE）时安静放弃。
   * @param {{child: import('node:child_process').ChildProcess}} player
   * @param {Buffer} pcm
   * @returns {Promise<void>}
   */
  const 写PCM = (player, pcm) =>
    new Promise((resolve) => {
      const stdin = player.child.stdin
      if (!stdin || !stdin.writable || stdin.destroyed || player.child.exitCode !== null) {
        resolve()
        return
      }
      try {
        stdin.write(pcm, () => resolve())
      } catch {
        resolve()
      }
    })

  /**
   * 把一段 PCM 发给浏览器播放（分块 base64 走 SSE），等浏览器回报播完/超时/中断。
   * @param {ReturnType<NonNullable<ReturnType<typeof import('./hub.js').createHub>>['打开音频通道']>} sink
   * @param {Buffer} pcm
   * @param {AbortSignal} [signal]
   */
  async function 发送到通道(sink, pcm, signal) {
    const 句柄 = {
      web: true,
      kill: () => {
        try {
          sink.中止()
        } catch {}
      }
    }
    state.playing = 句柄
    state.playback = 'web'
    通知()
    try {
      for (let off = 0; off < pcm.length; off += WEB块字节) {
        if (signal && signal.aborted) break
        await sink.write(pcm.subarray(off, off + WEB块字节))
        if (sink.已结束?.()) break
      }
      await sink.end()
    } finally {
      if (state.playing === 句柄) {
        state.playing = null
        通知()
      }
    }
  }

  /**
   * 直接把一整段 PCM 播完（缓存命中时走这条）。
   * @param {Buffer} pcm
   * @param {number} sr
   * @param {AbortSignal} [signal]
   */
  async function 播PCM(pcm, sr, signal) {
    if (signal && signal.aborted) return
    if (web可用()) {
      const sink = hub.打开音频通道(sr, signal)
      if (sink) {
        await 发送到通道(sink, pcm, signal)
        return
      }
    }
    state.playback = 'ffplay'
    const 播放器 = 开播放器(sr, signal)
    await 写PCM(播放器, pcm)
    try {
      播放器.child.stdin.end()
    } catch {}
    await 播放器.done
  }

  /**
   * 播一个 wav 文件，播完删掉它。
   * 浏览器通道可用时直接读文件取 PCM 推送（不 spawn 进程），否则走 ffplay。
   * @param {string} file
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  function play(file, signal) {
    if (web可用()) {
      let parsed = null
      try {
        parsed = wav取PCM(readFileSync(file))
      } catch {}
      if (parsed && parsed.pcm.length) {
        const 默认sr = Number(cfg.sampleRate) || 32000
        const sink = hub.打开音频通道(parsed.sr || 默认sr, signal)
        if (sink) {
          return 发送到通道(sink, parsed.pcm, signal).finally(() => {
            try {
              rmSync(file, { force: true })
            } catch {}
          })
        }
      }
    }
    state.playback = 'ffplay'
    return 播放文件(file, signal)
  }

  /**
   * ffplay 原链路：播 wav 文件，播完删掉。
   * @param {string} file
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  function 播放文件(file, signal) {
    return new Promise((resolve) => {
      let settled = false
      let child = null
      const finish = () => {
        if (settled) return
        settled = true
        if (signal) signal.removeEventListener('abort', onAbort)
        if (state.playing === child) {
          state.playing = null
          通知()
        }
        try {
          rmSync(file, { force: true })
        } catch {}
        resolve()
      }
      const onAbort = () => {
        try {
          child?.kill()
        } catch {}
        finish()
      }
      if (signal && signal.aborted) {
        finish()
        return
      }
      if (signal) signal.addEventListener('abort', onAbort)
      try {
        child = spawn(cfg.ffplay, [...播放参数(), '-i', file], {
          windowsHide: true,
          stdio: 'ignore'
        })
      } catch (error) {
        say('ffplay 起不来：' + (error && error.message))
        finish()
        return
      }
      state.playing = child
      state.playback = 'ffplay'
      通知()
      child.on('exit', finish)
      child.on('error', finish)
    })
  }

  /**
   * 流式输出通道：浏览器可用时返回 SSE 通道，否则返回 ffplay 管道。
   * 统一接口 `{ web, write(pcm), end() }`，供 speakStream 边收边写。
   * @param {number} sr
   * @param {AbortSignal} [signal]
   */
  function 开输出(sr, signal) {
    if (web可用()) {
      const sink = hub.打开音频通道(sr, signal)
      if (sink) {
        const 句柄 = {
          web: true,
          kill: () => {
            try {
              sink.中止()
            } catch {}
          }
        }
        state.playing = 句柄
        state.playback = 'web'
        通知()
        let 已收尾 = false
        return {
          web: true,
          write: (pcm) => {
            if (signal && signal.aborted) return Promise.resolve()
            return sink.write(pcm)
          },
          end: async () => {
            if (已收尾) return
            已收尾 = true
            try {
              await sink.end()
            } finally {
              if (state.playing === 句柄) {
                state.playing = null
                通知()
              }
            }
          }
        }
      }
    }
    state.playback = 'ffplay'
    const p = 开播放器(sr, signal)
    let 已收尾 = false
    return {
      web: false,
      write: (pcm) => 写PCM(p, pcm),
      end: async () => {
        if (已收尾) return
        已收尾 = true
        try {
          p.child.stdin.end()
        } catch {}
        await p.done
      }
    }
  }

  return { 播放参数, 开播放器, 写PCM, 播PCM, play, 开输出, web可用 }
}
