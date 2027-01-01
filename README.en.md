# dsh-elysia-tts

[![test](https://github.com/Zfuji/dsh-elysia-tts/actions/workflows/test.yml/badge.svg)](https://github.com/Zfuji/dsh-elysia-tts/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)](package.json)

[中文](README.md) | English

A DeepSeek Harness (DSH) plugin that reads completed assistant turns aloud with a locally hosted [GPT-SoVITS](https://github.com/RVC-Boss/GPT-SoVITS) voice. Running on the host side, it watches live sessions, takes the last text-bearing assistant message of each completed turn, synthesizes it, and plays the audio through `ffplay`.

![control panel and selection menu](docs/panel.png)

> This repository ships **code only**. Voice models, reference audio and the real `lib/presets.json` are not distributed here — bring your own (see “Reference presets”). Character voices are for personal use only.

## Install

Requires DSH `^0.3.0-rc.4` or `^0.4.0-rc.2` and Node.js 22 or newer; the supported range is declared in `package.json` under `engines.dsh`. Add the package to a DSH profile (`%DSH_HOME%\profiles\<name>\package.json`) and include it in the bundle list:

```jsonc
{
  "dependencies": {
    "dsh-elysia-tts": "https://codeload.github.com/Zfuji/dsh-elysia-tts/tar.gz/refs/heads/main"
  },
  "dsh": { "profile": { "bundles": ["…", "dsh-elysia-tts"] } }
}
```

Restart DSH and the 🐳 button appears in the bottom-right corner. For local development, link the folder directly with `link:D:/path/to/dsh-elysia-tts`.

Before first use, prepare a GPT-SoVITS bundle, your own voice weights, `ffplay` on `PATH`, and a `lib/presets.json` copied from `lib/presets.example.json` and filled in for your setup.

## What gets read

- Only turns that finish successfully (`turn/end` with `reason.kind === 'completed'`); interrupted, failed or forked turns are skipped.
- Only the **last** text-bearing assistant message of a turn — intermediate “let me check…” steps and tool-call-only messages are ignored.
- Subagent sessions (`header.origin === 'subagent'`) are skipped entirely.
- Before reading, the text is cleaned: code fences, links, URLs, HTML tags, markdown formatting and table rows, and emoji are removed; inline code keeps its text with only the backticks stripped.
- Long replies are read **from the tail** (`trim: "tail"`) — the conclusion sits at the end. Set `trim` to `"head"` to read the opening instead.
- Each sentence is capped at 45 characters, split at commas where possible and hard-wrapped only when there is no comma. A 90-character sentence takes over 40 seconds to synthesize, and the gap between sentences becomes noticeable.

## Latency: what actually helps

CPU inference is slower than playback (RTF ≈ 1.6–2.0 measured), so the plugin avoids adding extra delay on top of that:

1. **Short replies are synthesized as one piece** (≤ `shortReplyChars`, default 20 — about one sentence) — zero gaps between segments. Multi-sentence replies stream instead: a 60-character whole synthesis would wait ~20 s before the first sound, while streaming starts in ~4.6 s.
2. **Streaming** for longer replies: one request, segmented server-side by punctuation (`cut5`), raw PCM written into a single `ffplay`. First audio arrives in ~4.6 s instead of ~13.5 s, and each request pays its fixed overhead and player startup only once.
3. **Silence squeezing**: model output carries ~0.45 s of trailing silence per segment; long silences are capped at `maxSilenceMs` (200 ms).
4. **`fragment_interval` 0.3 → 0.05**: the server inserts 0.3 s of silence between cut5 segments. Measured on a four-sentence reply: audio 15.36 s → 12.66 s, internal pauses 4.81 s → 2.84 s.
5. **Read the socket eagerly**, never `await` the player while reading: otherwise TCP back-pressure throttles generation (a 40 s job became 50 s).
6. **Browser Web Audio playback**: when the DSH page is open and `AudioContext` is allowed, PCM is pushed over SSE and scheduled with Web Audio — no per-segment `ffplay` process, no temp wav files, gap-free scheduling, millisecond `/stop`, real-time gain. Unavailable or suspended by autoplay policy falls back to `ffplay` (first click on the page unlocks it). Status updates are pushed over SSE as well, replacing the old 2 s polling of `/status` and `/presets`.

`/stop` stops playback, clears the queue, cancels the in-flight request, and calls the server's `/cancel` so a running inference exits at the next segment boundary (requires the patched `api_v2.py`; older servers return 404 and it is ignored). A segment already inside its forward pass still cannot be interrupted mid-segment, but no further segment starts.

## Reference presets and voice styles

`lib/presets.json` (git-ignored) lists your reference clips:

```jsonc
{
  "version": 1,
  "dir": "D:\\GPT-SoVITS\\refs",
  "presets": [
    {
      "id": "p01",
      "emotion": "普通",
      "label": "normal",
      "text": "exact transcript of the clip",
      "file": "ref-normal.wav",
      "dur": 5.0
    }
  ]
}
```

A good reference clip is 3–7 s long, has internal pauses ≤ 0.5 s, and its transcript matches the audio word for word. The panel groups clips by `emotion`; styles that carry an emotion (“sweet”, “tease”, “playful”, “tender”) switch to the first clip of that group automatically.

| Style | temperature / top_k / top_p | Switches reference audio |
| --- | --- | --- |
| stable | 0.80 / 15 / 0.85 | no |
| natural | 0.90 / 20 / 0.90 | no |
| lively | 0.95 / 10 / 0.90 | no |
| sweet | 0.95 / 15 / 0.90 | yes |
| tease | 0.90 / 15 / 0.90 | yes |
| playful | 1.00 / 20 / 0.90 | yes |
| tender | 0.75 / 15 / 0.85 | yes |
| calm | 0.70 / 10 / 0.80 | no |

Selecting a reference clip or tweaking sampling parameters separately marks the style as “custom”; only the item you changed moves, while the other stays as is.

## Selecting text

Select any text and right-click to **read selection / stop / copy**. Alternatively press **Ctrl+Shift+R**: it reads the selection, or stops when nothing is selected. The `/say` endpoint accepts `"full": true` to skip the per-turn character budget (capped at 2000 characters).

## Reading a file

Click **选择文件… (choose file)** in the panel and pick a plain-text file (txt / md / json / csv / log / srt / vtt / yaml / html). The browser reads the file (4 MB cap) and hands the text to the host, which cleans it, splits it into ~600-character chunks (`readChunkChars`), and queues them one by one. The panel shows “读文件 3/12” while playing and “读完「filename」” when finished; **停止** clears the whole job.

One job is capped at `readMaxChars` (default 20 000 characters). Estimated synthesis time is `chars / 4 × 2.6` ≈ 3.6 h (~0.47 s/char measured — a rough estimate only); anything beyond the cap is truncated and flagged in the toast. File chunks are **not** subject to the “drop the oldest when the queue is full” rule: only the oldest auto-read is evicted, and if the queue holds nothing but file chunks, the incoming auto-read is dropped instead.

> Word / PDF files are not supported yet — save them as .txt first. Browser-side extraction is unreliable, and the host deliberately avoids adding a document-parsing dependency.

## Configuration

`%DSH_HOME%\elysia-tts.json` — only the keys you want to override:

| Key | Meaning |
| --- | --- |
| `auto` | read every completed turn |
| `maxChars` | characters per turn (default 150; 80 is noticeably smoother when RTF > 1) |
| `trim` | `"tail"` (default, read the conclusion) or `"head"` (read the opening) |
| `streaming` | streaming playback (default true) |
| `shortReplyChars` | replies up to this length are synthesized as one piece (default 20, `0` disables) |
| `readMaxChars` / `readChunkChars` | file-reading cap (default 20 000 characters) / chunk size (default 600) |
| `fragmentInterval` | silence inserted between server-side segments (default 0.05 s) |
| `volume` | playback volume 0–100 (default 100) |
| `sameSiteOnly` | reject cross-site requests (default true) |
| `trimSilence` / `maxSilenceMs` | silence squeezing (default on, 200 ms) |
| `sampleRate` | synthesis sample rate (32000 for v2 models) |
| `gptWeights` / `sovitsWeights` / `sovitsBase` | model paths (`sovitsBase` only for LoRA models) |
| `presetDir` / `refAudio` / `promptText` | reference clip dir / current clip / its transcript (must match word for word) |
| `temperature` / `topK` / `topP` / `seed` | sampling; `seed >= 0` makes one sentence reproducible |
| `style` | `stable` / `natural` / `lively` / `sweet` / `tease` / `playful` / `tender` / `calm` / `custom` |
| `speed` | speed factor (server-side `atempo`; it does **not** reduce synthesis time) |
| `sampleSteps` | diffusion steps for v3/v4 models (unused by v2) |
| `maxQueue` | queued auto-reads; the oldest auto-read is dropped when full (`dropped` counter); file chunks are never evicted |
| `torchThreads` | PyTorch CPU thread count for GPT-SoVITS (default 12, 1–32; passed as `OMP_NUM_THREADS` / `ELYSIA_TORCH_THREADS` when spawning the server — **takes effect after a server restart**). Spawned servers also run with `TQDM_DISABLE=1` and loopback-only binding |
| `cacheDir` / `cacheMaxMB` | disk audio cache dir (default `%DSH_HOME%\cache`, restart to apply) / size cap in MB (default 300, LRU eviction applied immediately) |
| `port` | DSH port written back by the plugin for external .bat helpers |

## Local HTTP API

Bound to `127.0.0.1` only, same-origin by default (cross-site requests get 403):

- `GET /elysia-tts/status`
- `POST /elysia-tts/say {"text":"…","full":true}`
- `POST /elysia-tts/read {"name":"a.txt","text":"…"}` — queue a file; progress under `/status` → `read`
- `GET /elysia-tts/events` — SSE stream: immediately sends a full state + presets snapshot (`state` event), then pushes changes (30 ms debounce). With `?player=1` the page also accepts Web Audio playback frames: `play` / `chunk` (base64 s16le PCM) / `end` / `stop`
- `POST /elysia-tts/played {id}` — browser playback receipt; the host advances queue/progress/`spoken` only after this
- `POST /elysia-tts/stop` — stop playback and clear the queue (also cancels server-side inference and tells the browser player to stop)
- `POST /elysia-tts/config {…}`
- `POST /elysia-tts/auto`, `POST /elysia-tts/warmup`
- `GET /elysia-tts/presets`, `POST /elysia-tts/preset {"ref":"p01"|"style":"sweet"|"volume":60}`

## Caching

All cached audio lives on disk (default `%DSH_HOME%\cache`, configurable via `cacheDir`; cap `cacheMaxMB`, default 300 MB). File names are sha256 hashes of the cache key (`w-…` for wav, `p-…` for raw PCM), evicted by total-byte LRU — no process memory is used and entries survive restarts. The key consists of the text, the reference audio path and its mtime, and every parameter marked `cache` in `config.js` (models, speed, sampling parameters, silence settings, and so on); items over 8 MB or streamed text over 2000 characters are not cached. Auto-reads rarely repeat the same sentence, so caching mainly speeds up previews and repeated `/say` calls. Hit counts are exposed as `cacheHits` in `/status`.

## Performance (this machine, CPU only, fp32)

| Case | Synthesis | Audio |
| --- | --- | --- |
| 2 chars | 2.4–2.6 s | 0.4–0.9 s |
| 17 chars | 10.7 s | 5.18 s |
| 23 chars (lively) | 13.0 / 16.7 s | 7.42 / 8.46 s |
| 23 chars (stable) | 8.2 / 9.6 s | 7.30 / 7.50 s |
| 115 chars (streaming, 3 segments) | ≈ 39 s total | 24.6 s → 22.7 s after trimming |

Conclusion: fixed per-request overhead is about 2.4 s; RTF is 1.1–1.6 when idle and 2.0–2.5 while a video plays in the background; with looser sampling settings the same sentence can differ in output length by up to 37% (dragging or stuttering). `parallel_infer: true` gives no consistent gain (13.1 s vs 13.9 s, within noise), and e16/e24 are equally fast (22.3 s vs 22.8 s). Loudness normalization is unnecessary: across 9 segments `mean_volume` ranges only from −18.3 to −19.6 dB (a 1.1 dB spread that is inaudible).

## Development

```bash
npm ci
cp lib/presets.example.json lib/presets.json   # fill in your reference clips and transcripts
npm test           # helpers + integration, including manifest, metadata, icon and package-allowlist checks
npm run lint       # oxlint, 0 warnings required
npm run format:check
```

Structure: `config.js` (config schema: defaults / ranges / weight and cache fields), `index.js` (engine lifecycle / queue / wiring), `text.js` (pure text), `scanner.js` (session events), `player.js` (Web Audio channel + ffplay fallback), `hub.js` (SSE push and browser playback channel), `tts.js` (three strategies + cache + retry), `audiocache.js` (disk hash cache), `routes.js` (HTTP API), `client.js` (web half). See [CONTRIBUTING.md](CONTRIBUTING.md).

> Browser playback requires the DSH page to stay open; closing it or losing the player connection falls back to host `ffplay`. If `AudioContext` is suspended by autoplay policy, click anywhere on the page once to unlock it (a toast confirms “browser playback enabled”).

Changes on the host side require a DSH restart to take effect. The web bundle (`lib/client.js`) is built at startup as well, so restarting is the safest option there too; it only hot-reloads when running `pnpm run dev:web` locally.

## Credits and license

Plugin code is [MIT](LICENSE). Sources, third-party licenses and character-asset boundaries are listed in [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md). Changelog in [CHANGELOG.md](CHANGELOG.md).
