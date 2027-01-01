# dsh-elysia-tts

[![test](https://github.com/Zfuji/dsh-elysia-tts/actions/workflows/test.yml/badge.svg)](https://github.com/Zfuji/dsh-elysia-tts/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)](package.json)

[中文](README.md) | [English](README.en.md)

这是给 DeepSeek Harness（DSH）用的「爱莉希雅音色朗读」插件。插件只运行在宿主侧：持续监听活跃会话，每完成一整轮回复，就把文字切成句子交给本地 GPT-SoVITS 合成，再用 `ffplay` 在本机播放。

![🐳 控制台与右键菜单](docs/panel.png)

> 仓库只发布代码。模型权重、参考音和 `lib/presets.json` 不随仓库分发，需要自行准备（见「参考音预设」）。角色音色请仅限个人使用。

## 安装

需要 DSH `^0.3.0-rc.4` 或 `^0.4.0-rc.2` 与 Node.js 22 或更高版本；兼容范围声明在 `package.json` 的 `engines.dsh` 中。在 DSH 的 profile（`%DSH_HOME%\profiles\<名字>\package.json`）里添加依赖，并把插件加入 bundle 列表：

```jsonc
{
  "dependencies": {
    "dsh-elysia-tts": "https://codeload.github.com/Zfuji/dsh-elysia-tts/tar.gz/refs/heads/main"
  },
  "dsh": { "profile": { "bundles": ["…", "dsh-elysia-tts"] } }
}
```

重启 DSH 后，页面右下角会出现 🐳 按钮。本地开发时，也可以直接使用 `link:D:/path/to/dsh-elysia-tts` 链接本地目录。

开始使用前还需要准备：一份 GPT-SoVITS 整合包、你自己的音色权重、放在 `PATH` 里的 `ffplay`，以及一份 `lib/presets.json`（复制 `lib/presets.example.json` 后按实际内容填写）。

## 它怎么决定念什么

- 只朗读**完整结束且成功**的轮次（`turn/end` 且 `reason.kind === 'completed'`）；被打断、出错或被 fork 的轮次不读。
- 一轮回复可能包含多条助手消息（工具调用的每一步各一条）。插件只取**最后一条带文字的**消息，中间“我先看看文件”这类过程独白不会念。
- 子代理会话（`header.origin === 'subagent'`）整条跳过，因为它们不是对你说的话。
- 朗读前会清理代码块、链接、URL、HTML 标签、Markdown 标记与表格行、emoji；行内代码只去掉反引号，保留里面的文字。
- **超长回复默认只读尾部**（`trim: "tail"`）：长回答的开场白往往是“我先看看…”，结论在最后。想改成只读开头，把 `trim` 设为 `"head"`。
- 单句最长 45 字，优先在逗号处断开，找不到逗号才硬切。90 字的长句合成要 40 秒以上，句与句之间的空档会很明显。

## 选中文字朗读（右键菜单）

在页面上选中一段文字后右键，菜单里有：

- **🐳 朗读选中（N 字）**：直接朗读选中内容，不受“每轮 150 字、只读尾部”的限制（上限 2000 字，避免误选整页）。
- **⏹ 停止朗读**：等同于面板上的“停止”。
- **📋 复制选中**：原生右键菜单被接管了，所以这里补一个复制入口。

行为细节：

- 没有选中文字时不拦截，沿用浏览器原生菜单；
- 在输入框、文本域或 contenteditable 元素内右键也不拦截（那里更需要复制粘贴）；
- 点击空白处、滚动页面、按 Esc 或切换窗口都会收起菜单；
- 每次操作底部会弹出一条短提示（已送去朗读 / 已停止 / 已复制）；
- 快捷键 **Ctrl+Shift+R**：有选中时朗读选中内容，没有选中时执行停止。

## 读文件

在面板里点“选择文件…”，选择一个纯文本文件（txt / md / json / csv / log / srt / vtt / yaml / html），插件会：

1. 在浏览器中读取文字（上限 4MB），交给宿主；
2. 宿主清理文本后按句子切成约 600 字一块（`readChunkChars`），逐块排队朗读；
3. 面板“现在”一栏显示“读文件 3/12”，全部读完后显示“读完「文件名」”；
4. 点击“停止”会清掉整个任务。

单次最多朗读 `readMaxChars`（默认 20000 字）。按 `字数 / 4 × 2.6` 估算，合成时间约 3.6 小时（实测约 0.47 秒/字，仅供参考）；超出部分会被截断，并在提示里标明。读文件任务不受自动朗读“队列满丢最早”的影响：队列满时只丢弃最早的自动朗读段；如果队列里全是读文件块，则宁可丢弃这次自动朗读，也不会让读到一半的文件被新回复挤掉。

> Word / PDF 暂不支持，请先另存为 .txt 或复制成纯文本。浏览器侧无法可靠提取这类文件的文本，而宿主也不想为此引入解析依赖。

## 延迟是怎么压的

CPU 推理比播放慢，实测 **RTF（合成耗时 / 音频时长）≈ 1.6–2.0**，这是硬件上限。插件能做的，是不在这之上再增加额外延迟：

1. **短回复整段合成**：不超过 `shortReplyChars`（默认 20 字，约一句话）的回复会一次合成整段再播放，段间没有空隙；多句回复直接走流式，首响快得多——60 字整段要等约 20 秒才出声，流式首段约 4.6 秒就能到。
2. **流式播放**：一次请求内部按标点切段（`cut5`），边生成边写入**同一个** `ffplay`。实测首段 4.6 秒到达（逐句模式要 13.5 秒才开口），每请求只付一次固定开销，也只需启动一个播放器。
3. **静音压缩**：模型每段自带约 0.45 秒尾静音，段段累加就会显得拖沓。流式路径把超过 `maxSilenceMs`（默认 200ms）的连续静音截短；整段/逐句路径则用 `裁尾静音` 剪掉 wav 尾巴。
4. **`fragment_interval` 从 0.3 降到 0.05**：服务端在 cut5 每段之间默认插入 0.3 秒静音。对同一段四句话实测：总音频 15.36s → 12.66s，段间停顿 4.81s → 2.84s。
5. **网络侧读满，播放器自行消化**：读取网络流时不 `await` 播放器，否则会出现“播放慢 → TCP 反压 → 生成也慢”的连锁反应，实测会把 40 秒的任务拖到 50 秒。
6. **语气档默认 `stable`**：`temperature=0.8 / top_k=15 / top_p=0.85`。想要更生动的语气，在控制台切到“生动”即可。
7. **浏览器 Web Audio 播放（第二期）**：DSH 页面打开且浏览器允许 `AudioContext` 时，宿主把 PCM 经 SSE 推给页面，用 Web Audio 精确排程播放——不再每段起停 `ffplay` 进程、不再写临时 wav 文件，段间无缝；`/stop` 毫秒级生效（本地停源 + 服务端 `/cancel`），音量由 `GainNode` 实时调整。页面没开、不支持或 `AudioContext` 被自动播放策略挂起时自动回退到 `ffplay`；首次被挂起时点一下页面任意处即解锁并切到浏览器播放。状态变化也改由 SSE 主动推送，面板不再每 2 秒轮询 `/status` 和 `/presets`（浏览器不支持 SSE 时才退回轮询）。

`/stop` 会通过“代号 + AbortController”停止播放、清空队列、取消在飞的请求，同时调用服务端的 `/cancel`，让正在运行的推理在下一个分段边界退出（需要打了补丁的 `api_v2.py`；老版本服务端返回 404，直接忽略）。

**为什么仍然会有停顿**：RTF > 1 意味着“说完 9 秒的话需要 13~18 秒来合成”，缺口总得落在某处——流式把它摊成一次次短停顿，逐句模式则是一个个大空洞。想做到接近真人对话，需要 RTF < 1（换 GPU 或 ONNX），这台纯 CPU 机器做不到。退一步的办法：把 `maxChars` 调小（80 字约一句话），或者听的时候别同时跑视频或编译任务。

**关于停止的边界**：已经开始合成的那一段仍然无法打断（同步推理进入前向后就不能中途退出），但后续分段不会再开始，CPU 也不会一直被旧任务占着（实测以前停止后立刻再点一句要等约 14 秒，现在通常可以直接接上）。逐句模式按句边界停，流式模式按服务端 cut5 的段边界停。此外，服务端事件循环被同步推理堵住的问题也已修复：合成期间 `/docs` 探活仍能正常响应，插件不会再误判引擎挂掉而去重复拉起进程。

## 参考音预设

仓库只附带 `lib/presets.example.json`（3 条占位）。真正生效的 `lib/presets.json` **不入库**，因为它指向你自己的参考音和台词。复制示例并按实际内容改一份即可：

```jsonc
{
  "version": 1,
  "dir": "D:\\GPT-SoVITS\\refs", // 参考音目录
  "presets": [
    {
      "id": "p01",
      "emotion": "普通",
      "label": "普通 · 开场",
      "text": "这段参考音对应的台词（必须和音频逐字一致）",
      "file": "ref-normal.wav",
      "dur": 5.0
    }
  ]
}
```

挑选参考音时可以参考以下经验（均来自实测）：

- **时长 3–7 秒**最稳：太长会拖慢每句的推理，太短则学不到音色。
- **内部停顿不超过 0.5 秒**：长停顿会被模型模仿成“结巴”，句间空档也会变长。
- **台词必须逐字一致**：文件名里的 ASR 转写常有错字（比如把“芽衣”写成“牙医”），文本一错，韵律和相似度都会下降。
- **不要混入其他声线**：同一份素材里如果混了别的角色台词，被选作 prompt 时会直接“换人”。
- 情绪主要由参考音决定，而不是采样参数：不同情绪各放一条，控制台会按 `emotion` 分组，语气档里的“撒娇 / 撩拨 / 调皮 / 温柔”会自动挑选对应组的第一条。

## 它依赖什么

- **GPT-SoVITS 整合包**（自带 Python 运行时），示例路径为 `D:\GPT-SoVITS\GPT-SoVITS-v4-20250529`；v4 整合包也能加载 v2/v3 训练出来的模型。
- **你自己的音色模型**（自备，不随仓库分发）：
  - GPT 权重：`<模型目录>\GPT_weights\*.ckpt`
  - SoVITS 权重：`<模型目录>\SoVITS_weights\*.pth`
  - 只有 LoRA 模型才需要额外填写 `sovitsBase` 底模
- **参考音和台词**：由 `lib/presets.json` 指定（见上一节）。
- **`ffplay`**（ffmpeg 自带，放进 `PATH` 即可）：负责播放声音。

以上路径都可以在 `%DSH_HOME%\elysia-tts.json` 中修改，也可以在控制台里直接操作。

## 语气档

采样参数只决定“节奏与起伏”，真正决定情绪的是参考音，因此语气档分为两类：

| 档 | temperature / top_k / top_p | 是否切参考音 |
| --- | --- | --- |
| 稳定 | 0.80 / 15 / 0.85 | 不动，保留你手选的参考音 |
| 自然 | 0.90 / 20 / 0.90 | 不动 |
| 生动 | 0.95 / 10 / 0.90 | 不动 |
| 撒娇 | 0.95 / 15 / 0.90 | 切到「撒娇」组第一条 |
| 撩拨 | 0.90 / 15 / 0.90 | 切到「撩拨」组第一条 |
| 调皮 | 1.00 / 20 / 0.90 | 切到「调皮」组第一条 |
| 温柔 | 0.75 / 15 / 0.85 | 切到「感动」组第一条 |
| 平静 | 0.70 / 10 / 0.80 | 不动 |

单独切换参考音或单独修改采样参数，都会把语气档标成“自定义”；此时只改变你操作的那一项，另一项保持不变。想精确挑选某条参考音时，直接使用“参考音”下拉即可，语气档会自动变为“自定义”。

## 配置

配置文件位于 `%DSH_HOME%\elysia-tts.json`（默认 `C:\Users\<你>\.dsh\elysia-tts.json`）。只写你想覆盖的项，其余走默认值：

| 键 | 说明 |
| --- | --- |
| `auto` | 是否自动朗读每一轮回复 |
| `maxChars` | 每轮最多朗读多少字（默认 150；RTF > 1 时调到 80 会明显更顺） |
| `trim` | 超长回复取哪一头：`"tail"`（默认，读结论）/ `"head"`（读开场） |
| `streaming` | 是否流式播放（默认 `true`）。关掉后退回“逐句请求 + 预取”，开口更晚，但每句更完整 |
| `shortReplyChars` | 不超过这个字数的回复整段合成再播放（默认 20 字，约一句话），段间零空隙；设为 `0` 关闭，多句回复走流式首响更快 |
| `readMaxChars` / `readChunkChars` | 读文件单次上限（默认 20000 字）/ 每块字数（默认 600） |
| `fragmentInterval` | 服务端 cut5 段间插入的静音秒数（默认 `0.05`）。API 默认 0.3，段段累加会很拖沓 |
| `volume` | 播放音量 0–100（默认 100），传给 ffplay 的 `-volume` |
| `sameSiteOnly` | 只接受同源请求（默认 `true`），挡住别的小网页用 `<img>` 触发朗读 |
| `trimSilence` / `maxSilenceMs` | 是否压缩超长静音（默认开启，200ms）。静音太长听起来像掉线 |
| `sampleRate` | 合成采样率，v2 模型固定为 `32000`。流式 PCM 没有文件头，必须与模型一致 |
| `gptWeights` / `sovitsWeights` | GPT / SoVITS 模型路径；`sovitsBase` 只有 LoRA 模型才需要（填底模） |
| `presetDir` / `refAudio` / `promptText` | 预设库目录 / 当前参考音 / 它对应的台词（必须逐字一致） |
| `temperature` / `topK` / `topP` | 采样参数；默认 `0.8 / 15 / 0.85` |
| `seed` | `-1` 每句随机；`>= 0` 固定种子，同一句输出完全可复现（调试时有用） |
| `style` | 语气档：`stable` / `natural` / `lively` / `sweet` / `tease` / `playful` / `tender` / `calm` / `custom`；带情绪的语气档会顺带切换参考音，详见「语气档」 |
| `speed` | 语速倍率（服务端用 ffmpeg `atempo`，保持音高；但**不会减少合成耗时**，调快只会让句间空档更明显） |
| `sampleSteps` | v3/v4 扩散步数（v2 模型不用） |
| `maxQueue` | 最多排几段自动朗读；排满时只丢**最早**的那段自动朗读并计入 `dropped`，不会挤掉读文件块 |
| `torchThreads` | GPT-SoVITS 的 PyTorch CPU 线程数（默认 12，范围 1–32；插件拉起子进程时作为 `OMP_NUM_THREADS` / `ELYSIA_TORCH_THREADS` 传入，**重启服务端后生效**）。同时子进程默认 `TQDM_DISABLE=1` 关闭进度条刷屏，绑定地址强制限制在回环地址 |
| `cacheDir` / `cacheMaxMB` | 音频磁盘缓存目录（默认 `%DSH_HOME%\cache`，改目录需重启生效）/ 容量上限（默认 300MB，改上限实时按 LRU 淘汰） |
| `port` | 插件写回的 DSH 端口，供外部 .bat 脚本使用 |

## 本机接口

接口只监听 `127.0.0.1`，且默认**只接受同源请求**（跨站的 `Sec-Fetch-Site` 或 `Origin` 对不上会返回 403），避免别的小网页借用 `<img src="…/say?text=">` 让角色念出奇怪的内容。

- `GET  /elysia-tts/status`：查看状态（`queue` / `spoken` / `dropped` / `cacheHits` / `style` / `volume` / `lastError` 等）
- `POST /elysia-tts/say {"text":"…"}`：朗读一段文字；带上 `"full": true` 时不再按每轮字数截断（右键朗读走此参数）
- `POST /elysia-tts/read {"name":"a.txt","text":"…"}`：朗读文件，插件会切块排队，进度看 `/status` 里的 `read`
- `GET  /elysia-tts/events`：SSE 长连接；建连立即推一份完整快照（`state` 事件带状态 + 预设），之后状态变化（30ms 合并）主动推送。带 `?player=1` 表示该页面启用 Web Audio 播放，宿主会通过 `play` / `chunk`（base64 s16le PCM）/ `end` / `stop` 事件推送音频
- `POST /elysia-tts/played {id}`：浏览器播完一段音频后的回执（宿主据此推进队列、进度与 `spoken`）
- `POST /elysia-tts/stop`：停止播放并清空队列（同时通知服务端取消在飞推理、向浏览器播放端发 `stop`）
- `POST /elysia-tts/config {…}`：修改配置，立即生效并写入文件
- `POST /elysia-tts/auto`：开关自动朗读
- `POST /elysia-tts/warmup`：预热引擎
- `GET  /elysia-tts/presets`：查看参考音和音色档列表
- `POST /elysia-tts/preset {"ref":"p01"}` / `{"style":"lively"}` / `{"volume":60}`：切换参考音、语气档或音量

## 缓存

缓存全部落在磁盘（默认 `%DSH_HOME%\cache`，可用 `cacheDir` 改目录、`cacheMaxMB` 改上限，默认 300MB），文件名是缓存键的 sha256（`w-…` 存 wav、`p-…` 存 raw PCM），按总字节容量做 LRU 淘汰，**不占进程内存、重启后仍能命中**。key 由文本、参考音路径及其修改时间，以及 `config.js` 中标记了 `cache` 的全部参数（模型、语速、采样参数、静音策略等）组成；单条超过 8MB 或流式文本超过 2000 字不进缓存。自动朗读几乎不会重复同一句，因此缓存主要用于加速“试听”和重复 `/say`（实测第二遍几毫秒出声）。命中次数可在 `/status` 的 `cacheHits` 中查看。

## 性能（这台机器，无独显，CPU fp32）

| 场景 | 合成耗时 | 音频时长 |
| --- | --- | --- |
| 2 字 | 2.4–2.6s | 0.4–0.9s |
| 17 字 | 10.7s | 5.18s |
| 23 字 · 生动 `0.95/10/0.9` | 13.0 / 16.7s | 7.42 / 8.46s |
| 23 字 · 稳定 `0.80/15/0.85` | 8.2 / 9.6s | 7.30 / 7.50s |
| 41 字 | 19.2s | 9.54s |
| 115 字（流式，三段） | 合计 ≈ 39s | 24.6s（裁静音后 22.7s） |

结论：每个请求的固定开销约 2.4 秒；空闲时 RTF 为 1.1–1.6，后台开着视频时会升到 2.0–2.5；同一句话在较松的采样参数下，输出时长最多能差 37%（表现为拖长或结巴）。`parallel_infer: true` 没有稳定收益（13.1s 对 13.9s，差异被抖动吃掉）；e16 与 e24 速度没有差别（22.3s 对 22.8s）。音量也不需要归一化：9 个片段的 `mean_volume` 仅在 −18.3 ~ −19.6 dB 之间（相差 1.1dB，听不出来）。

## 开发

```bash
npm ci                                   # 只装 oxlint / prettier
cp lib/presets.example.json lib/presets.json   # 填自己的参考音与台词

npm test          # helpers + integration（含清单、元数据、图标与发布白名单回归）
npm run lint      # oxlint，要求 0 warning
npm run format:check
```

代码结构：`config.js`（配置 schema：默认值 / 范围 / 权重与缓存字段）、`index.js`（引擎生命周期 / 队列 / 接线）、`text.js`（纯文本处理）、`scanner.js`（会话扫描）、`player.js`（播放：Web Audio 通道 + ffplay 回退）、`hub.js`（SSE 推送与浏览器播放通道）、`tts.js`（整段 / 流式 / 逐句 + 缓存 + 重试）、`audiocache.js`（磁盘哈希缓存）、`routes.js`（本机接口）、`client.js`（网页侧）。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

> 浏览器播放需要 DSH 页面保持打开；页面关闭或播放端断开时会自动回退到宿主 `ffplay`。`AudioContext` 被自动播放策略挂起时首次点一下页面即可解锁（面板底部会提示“已启用浏览器播放”）。

宿主侧代码的改动需要重启 DSH 才能生效。网页侧（`lib/client.js`）的 bundle 同样在启动时打包，因此也建议重启一次；只有本地运行 `pnpm run dev:web` 时才会热更新。

## 参与

- 版本记录：[CHANGELOG.md](CHANGELOG.md)（打 `v*` tag 会自动生成 Release）
- 贡献指南与代码结构：[CONTRIBUTING.md](CONTRIBUTING.md)
- 来源与许可边界：[ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)

## 致谢

本项目建立在许多优秀开源工作的基础上，完整来源与许可边界见 **[ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)**：

- **GPT-SoVITS**（MIT）：合成引擎，`/tts` 的切段与语言约定都来自它。
- **FFmpeg / ffplay**：播放与音频分析。
- **DeepSeek Harness**：插件 API（会话、Web 服务、客户端模块加载器）。
- 角色「爱莉希雅」与音色素材版权归 **miHoYo / HoYoverse** 及原配音演员所有，模型与参考音不随仓库分发。

## 许可

插件本体采用 MIT 许可（见 [LICENSE](LICENSE)）。模型、参考音和音色素材不随仓库分发，请自行准备并确认你有权使用；角色音色仅限个人使用，请勿商用或二次传播。第三方组件各自遵循其原有许可，详见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)。
