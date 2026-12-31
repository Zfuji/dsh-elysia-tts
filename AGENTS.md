# AGENTS.md — 给 AI 协作者 / 自动化脚本的说明

本仓库是 DSH 插件「爱莉希雅朗读」，GitHub 远程为 `Zfuji/dsh-elysia-tts`。

## Git：怎么用（重点）

- 远程 `origin` = `https://github.com/Zfuji/dsh-elysia-tts.git`，主分支 `main`。
  本地开发常在 `release/v0.11.x` 分支，推送用 `git push origin HEAD:main`（或先合并后推送）。
- **凭据已经配置好：直接 `git push` / `git fetch` / `git ls-remote` 即可，不需要也不要再触发登录、授权弹窗或重新填凭据。**
  - 凭据存在 Windows 凭据管理器（Git Credential Manager，`credential.helper=manager`，用户名 `Zfuji`），对应 GitHub classic PAT `elysia-tts push6`（repo 权限，无过期）。
  - 若 push 报 `Authentication failed`：先确认该 token 没被撤销（GitHub → Settings → Developer settings → Personal access tokens → Tokens (classic)）；不要擅自创建新 token 或重新登录，先问用户。
  - 不要把 token 明文写进命令、配置或文件。
- **在沙箱/自动化环境里**（例如会注入 `HTTP_PROXY=http://127.0.0.1:6602` 的终端），执行 git 前要先去掉代理环境变量，否则连不上 GitHub：

  ```bash
  env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy -u ALL_PROXY -u all_proxy \
    git push origin HEAD:main
  ```

- 如果 `github.com` 连接超时 / 连接被重置：检查 `C:\Windows\System32\drivers\etc\hosts` 里 `github.com` 对应的 IP
  （GitHub520 自动写入的 `20.205.243.166` 常已失效）。可提醒用户更新 GitHub520，或临时加
  `140.82.112.3 github.com`（改系统 hosts 前先备份，用完告知用户）。
- 提交前看 `git status`；提交信息简练、可用 Conventional Commits（`feat:` / `fix:` / `docs:` …），可参考 `git log`。
- **不要提交**：`node_modules/`、`lib/presets.json`（本机私有参考音清单）、`*.wav`、`*.pth`、`*.ckpt`、`test/.tmp-*`
  （`.gitignore` 已覆盖，不要 `add -f`）。

## 改代码时必须做的

- 运行验证：`npm test`（node:test）、`npm run lint`、`npx prettier --check .`；改完先 `npx prettier --write`。
- 版本发布要同步：`package.json` 与 `package-lock.json` 的 `version`、`CHANGELOG.md` 顶部新增 `## [x.y.z] - YYYY-MM-DD`。
  更新日志另有一份在仓库外：`../update-logs/x.y.z.md`（不随本仓库提交）。
- 配置项统一放 `lib/config.js`（schema 唯一来源）；测试在 `test/`。
- 服务端（GPT-SoVITS）不在本仓库：`../GPT-SoVITS/GPT-SoVITS-v4-20250529/`。

## 结构

见 `CONTRIBUTING.md` 与 `README.md`（`README.en.md` 为英文版）。
