# Changelog

所有重要改动都记在这里。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 SemVer。

## [Unreleased]

## [0.11.5] - 2027-01-01

### Fixed

- **兼容 DSH 0.4.0-rc.2**：`engines.dsh` 改为 `^0.4.0-rc.2`（原先的 `^0.3.0-rc.4` 只匹配 0.3.x，DSH 0.4.0-rc.2 会把插件判为不兼容并拒绝启动）；同时把服务注入 `inject` 里的 `timer` 改为 `std:timer`——DSH 0.4 的计时服务键（`TimerService`）已更名，沿用旧键会让组件一直停在「等待依赖」；`ctx.interval` 仍然可用。本版本不再支持 DSH 0.3.x

## [0.11.4] - 2026-12-31

### Added

- **浏览器 Web Audio 播放**（第二期）：DSH 页面通过 `GET /events?player=1` 建立 SSE 长连接后，宿主把 PCM 以 `play` / `chunk`（base64 s16le）/ `end` / `stop` 事件推给页面，由 `AudioContext` 精确排程播放；浏览器播完 POST `/played {id}` 回报，宿主据此推进队列、读文件进度和 `spoken`。页面未开、不支持或 `AudioContext` 被自动播放策略挂起时自动回退 `ffplay`（首次点击页面解锁后切到浏览器播放）
- **SSE 状态推送**：`GET /events` 建连立即推完整快照（状态 + 预设），状态变化 30ms 合并主动推送；面板不再每 2 秒轮询 `/status` 与 `/presets`（仅无 `EventSource` 时退回轮询）；`/status` 新增 `playback` 字段（`web` / `ffplay`）
- **磁盘音频缓存**：新增 `lib/audiocache.js`，缓存落在 `%DSH_HOME%\cache`（`cacheDir` 可改）、文件名为缓存键 sha256（`w-` wav / `p-` PCM）、按总字节 LRU 淘汰（`cacheMaxMB` 默认 300MB，实时生效）、重启后复用；单条上限 8MB、流式文本上限 2000 字；替代原先的内存 16MB PCM 与 8 条 wav 缓存
- 新增 `lib/hub.js`（SSE 与浏览器播放通道）；`text.js` 新增 `wav取PCM()`；新增回归测试：`wav取PCM`、磁盘缓存 LRU/重启索引、SSE 首帧与变化推送、Web Audio 整段/流式播放与 `/played` 回执、断开回退 ffplay、缓存落盘

### Changed

- `player.js` 支持两条输出通道（Web Audio / ffplay），`开输出()` 统一流式与整段播放；浏览器播放时音量由 `GainNode` 实时生效，`/stop` 毫秒级停源并通知服务端 `/cancel`
- `tts.js` 的整段/流式缓存改为磁盘读写；`index.js` 增加状态变化 debounce 推送、卸载时释放 SSE 与缓存通道
- README、英文 README、CONTRIBUTING 更新接口、缓存、配置表与代码结构说明

### 已知限制

- 浏览器播放依赖 DSH 页面保持打开；页面关闭或播放端断开会自动回退 `ffplay`
- 原生 Web Audio 的 `playbackRate` 变速会变调，因此保音高的语速调节仍由服务端 `atempo` 负责（缓存键仍包含 `speed`）

## [0.11.3] - 2026-12-31

### Fixed

- **读文件块被挤掉**：队列满时只丢最早的自动朗读段；队列里全是读文件块时宁可丢弃这次自动朗读，绝不挤掉文件内容
- **`/read` 超 4MB 挂死**：`readJson` 超限立即 resolve，不再 `destroy()` 让 Promise 永远悬着，413 分支真正生效
- **长文本 600s 必超时**：`/tts` 改为空闲超时（首响按字数给预算，流式每来一块重置计时），长文本总时长不再被一刀切
- **流式断流整段重念**：播到一半断开时按已播时长估算断点（`剩余部分`），只续念剩下的句子，不再从头重播
- **面板参考音不同步**：每轮都拉 `/presets`，切语气档自动换参考音、换音色档后下拉框立即跟着变；配置值不在预设选项里时自动补选项
- **`cfg.api` 改端口无效**：拉起的子进程按 `cfg.api` 的 host/port 监听，不再写死 9880
- **缓存键缺失字段**：由 `config.js` 的 `cache` 标记统一决定，补上 `promptText` / `promptLang` / `textLang` / 采样步数 / 并行推理 / `fragmentInterval` / `sampleRate` / 静音参数 / 底模
- **配置落盘固化默认值**：只写和默认值不同的项并写入 `configVersion: 2`，升级改默认值对老用户生效；读到无版本号的旧文件时，`shortReplyChars=60`（旧默认）按新默认 20 处理
- **换音色档/改配置全量重装权重**：记录已装权重，只装变化的那一个；`/preset` 换档不再盲目让 `weightsOk` 失效
- **流式缓存无上限**：PCM 缓存改为 16MB 总字节 LRU，只缓存 ≤300 字短文本
- **`lastError` 不会清**：成功朗读、`/stop`、切预设成功后清掉旧错误
- **短回复阈值下调**：`shortReplyChars` 默认 60 → 20，多句回复默认走流式，首响从 ~20s 降到 ~4.6s；一句话以内仍整段合成
- **文本清理**：`<[^>\n]{1,80}>` 改为只删真正的 HTML/XML 标签（保留 `x < 10 且 y > 5`）；解码 `&nbsp;` / `&amp;` 等实体；清理 `---`、`***` 分隔线与无头竖线的表格行
- **读文件耗时说明**：文档与提示改为与 `chars/4×2.6` 估算一致（20000 字约 3.6 小时合成时间），提示明确是「预计合成」而非播放时长

### Changed

- 新增 `lib/config.js` 作为配置 schema 唯一来源（默认值、范围校验、权重重装/缓存键标记），`DEFAULTS`、`/status`、`/config`、`/preset` 统一从它派生
- 新增 `torchThreads` 配置（默认 12，重启服务端生效）：子进程注入 `OMP_NUM_THREADS` / `MKL_NUM_THREADS` / `ELYSIA_TORCH_THREADS` 与 `TQDM_DISABLE=1`，spawn 绑定地址强制限制为回环地址
- 新增回归测试：读文件块不被挤掉、413 不挂起、`lastError` 清理、缓存键敏感性、增量装权重、配置落盘 diff、schema 校验与文本清理新行为

### 配套服务端（GPT-SoVITS v4-20250529，改动在 `elysia-tts/GPT-SoVITS`，不在本插件包内）

- `api_v2.py`：推理改到 `run_in_threadpool`（流式用 `iterate_in_threadpool`）并用异步锁串行化，合成期间事件循环不再被堵死，`/docs` 探活、`/cancel` 都能随时响应；切权重/参考音同样进线程池加锁
- `api_v2.py` 新增 `GET /cancel`：给在飞请求的取消代数自增，插件 `/stop` 与卸载时会调用；新请求带自己的代数，不会被旧取消误伤
- `TTS.py`：`run()` 支持可选 `cancel_check` 回调，在分段边界及时退出（不再抛 16k 占位静音）；`stop()` / `stop_flag` 依旧可用
- 线程收敛：`api_v2.py` 设置 `torch.set_num_threads(_torch_threads)` 与 `set_num_interop_threads(1)`，`/tts` 序列化改用 `model_dump()`（兼容 `.dict()`）
- 进度条静默：实测该整合包的 tqdm 不响应 `TQDM_DISABLE` 环境变量，改为在 `TTS.py`、`TextPreprocessor.py`、`t2s_model.py`（含逐 token 解码循环里的 3 处进度条）显式读取该变量并传 `disable` 参数
- `GPT_SoVITS/configs/tts_infer.yaml` 的 `custom.version` 从 `v1` 改为 `v2`：顶层缺 `version` 时旧代码一直 fallback 到 `v2`，原文档写法若被新版解析读取会误切到 `v1`，现已与 `Elysia_v2` 权重对齐

## [0.11.2] - 2026-12-31

### Fixed

- **朗读跳过英文**：`去不能念的` 不再整块删掉行内代码，保留反引号里的文字；`切句` 支持英文句点断句，45 字硬切时回退到最近空格，避免切断英文单词
- **流式中途断开**：流式已播出一半时失败不再直接抛错，改为退回逐句重念，避免后半段被整块丢掉

### 配套服务端（GPT-SoVITS v4-20250529，改动在 `elysia-tts/GPT-SoVITS`，不在本插件包内）

- `TTS_infer_pack/TextPreprocessor.py`：新增 `_split_en_tokens()`，判成 zh 却夹带英文的片段按英文 token 拆开并强制走 en 清洗，避免 `chinese2` 正则删光字母；zh 分支逐子段清洗拼接，空段返回 0 列特征不再 `torch.cat([])`
- `TTS_infer_pack/TTS.py`：流式 `make_batch()` 空段判断改为 `not phones or not norm_text`，空段直接跳过

## [0.11.1] - 2026-12-21

### Fixed

- **DSH 插件清单**：按 DSH 0.3.0-rc.4 补 `engines.dsh`、`dsh.manifestVersion`、`./icon`、`./locale/*.json` 导出及 `files` 白名单；新增原创声波气泡图标与中英文标题、说明
- **发布隐私**：`files` 改为逐个列出运行时文件，`npm pack` 不再顺带打进本机私有的 `lib/presets.json`
- **卸载清理**：清除尚未触发的预热定时器，中止在飞的朗读并停止播放器与插件拉起的引擎；关闭父进程日志句柄并为子进程 `error` 事件兜底
- 修复 README、英文 README 与 CHANGELOG 中误写成回车控制字符的 `readMaxChars` / `readChunkChars`
- 补充清单、元数据、图标、发布白名单回归测试并同步锁文件版本

## [0.11.0] - 2026-10-28

### Added

- **读文件**：面板选一个纯文本文件（txt/md/json/csv/log/srt/vtt/yaml/html），宿主切块排队朗读；/status 暴露进度，停止 清空任务；单次上限 `readMaxChars`（默认 20000 字），单块 `readChunkChars`（默认 600）
- POST /elysia-tts/read 接口；切块() 纯函数与对应单测
- README 中英文补「读文件」章节，控制台截图更新

## [0.10.0] - 2026-10-27

### Changed

- **拆分 `lib/index.js`**：现在是 `text.js`（纯文本处理）、`scanner.js`（会话扫描）、`player.js`（ffplay 进程）、`tts.js`（三种朗读策略）、`routes.js`（本机接口）五个模块；`index.js` 只负责配置、引擎生命周期、队列和接线（1230 行 → 约 500 行）
- 测试命令改为同时跑 helpers 与 integration

### Added

- **oxlint + prettier**，CI 增加 lint 与格式检查（Node 22/24 双矩阵）
- **集成测试**新增：`/stop` 中断、队列满丢弃、缓存命中、流式失败退回逐句（共 20 个用例）
- `CHANGELOG.md`；打 `v*` tag 时由 `release.yml` 自动生成 Release
- Issue 模板（bug / feature）、PR 模板、`CONTRIBUTING.md`
- README 增加控制台截图与英文版（`README.en.md`）

## [0.9.0] - 2026-10-27

### Added

- 短回复（≤ `shortReplyChars`，默认 60 字）整段合成再播，段间零空隙
- 音量可调（40–100，ffplay `-volume`）
- 本机接口只接受同源请求，挡掉跨站 `<img>` 触发朗读
- `Ctrl+Shift+R`：读选中内容，没选中则停止
- 日志超过 5MB 自动轮转
- 集成测试：短/长路径、重试、鉴权、音量

### Changed

- `fragment_interval` 0.3 → 0.05（服务端段间静音）。同一段四句话实测音频 15.36s → 12.66s，段间停顿 4.81s → 2.84s
- `/tts` 请求失败自动重试一次（4xx 与「已停止」不重试）

### Fixed

- 播放器先于音频数据退出时，写 stdin 的 `EPIPE` 会把整段朗读流程打挂（CI 在 Linux 上抓到）

## [0.8.0] - 2026-10-27

### Added

- 语气档从 2 个扩到 8 个：稳定 / 自然 / 生动 / 撒娇 / 撩拨 / 调皮 / 温柔 / 平静
- 带情绪的档会同时切换对应情绪的参考音；手动换参考音会把语气标成「自定义」

## [0.7.0] - 2026-10-27

### Added

- 选中文字右键朗读（朗读选中 / 停止 / 复制），`/say` 支持 `full:true` 不按每轮字数截断

## [0.6.0] - 2026-10-27

### Added

- 流式播放：一次请求内部按标点切段（`cut5`）→ raw PCM → 单个 ffplay
- 流式静音压缩（>200ms 压到 200ms）、裁尾静音、流式整段缓存

## [0.5.0] - 2026-10-27

### Added

- 39 条情绪参考音预设（`presets.json`，不入库）、`presets.example.json`
- 采样参数与语气档（`temperature` / `topK` / `topP` / `seed` / `style`）、内存 LRU 缓存
- 引擎探活容错（合成期间不再误判「引擎挂了」）

## [0.4.0] - 2026-10-27

### Fixed

- `/stop` 真正中断当前朗读（代号 + `AbortController`）
- 跳过子代理会话；长回复取尾部而非开头；队列满时明确记录丢弃
- 句间预取；45 字硬切；临时 wav 清理；跨站接口风险

## [0.3.0] - 2026-10-27

### Added

- 首个可用版本：会话监听、按句合成、ffplay 播放、🐳 控制台
