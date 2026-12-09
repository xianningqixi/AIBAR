# AIBAR Discord Public Publishing Service

本机手动触发的 Discord 热门角色卡编排服务。它只在管理员电脑运行，不部署到 AIBAR/SillyTavern 服务器，也不持有 Discord 或 AIBAR 登录凭据。

## 工作方式

只有在本地控制台点击“开始同步”才会创建独立任务并启动一次性 Codex Worker。任务语义是热度榜 Top N：目标数量默认 100（控制台可设 10–300），不限帖子发布日期，worker 在三个栏目按“最近活跃”收集候选，服务端全局按回应数排序截取前 N 张。服务启动、SSE 状态连接和 Worker heartbeat 都不建单、不启动 Worker，也不做定时调度。

服务负责：

- 保存三个固定 Discord 栏目的采集覆盖与 Worker 进度心跳。
- 校验帖子来源、标签条件和资源类型；按回应数全局排序并截取目标数量。
- 按 `threadId` 合并重复帖子，按真实来源生成 `period: "today"` manifest，并在控制台合并为一个热门榜。
- 超过 200 项时拆成多批交接，总量上限 1000。
- 使用稳定 `batchId` 确认交接；重复确认不会跳过下一批。
- 在本地控制台展示热门角色卡、保存用户勾选和逐项发布结果。
- 两级去重：历史已发布的卡从榜单硬去重，之前扫过未发布的卡默认隐藏、可一键显示。
- 发布受阻或 Worker 中途退出后，“继续发布”按钮用已持久化的请求重启一次性发布 Worker，重试剩余项。
- 发布采用流水线：Discord 下载交互串行，AIBAR 发布上一批时继续收集下一批；服务器附件下载默认全局 8 并发，写入串行，避免同名文件和重复作品。配置与缓冲上限见 Runbook。

服务通过 `codex exec --ephemeral` 启动临时浏览器 Worker，但自身不接触 Chrome 会话、不调用 Discord 私有 API，也不下载角色卡。同步 Worker 负责读取 Discord 后退出；用户点击“发布已选”时再启动一条发布 Worker，取得临时卡体文件链接（支持 PNG/JSON/CHARX/BYAF/YAML），通过 `AIBAR_DISCORD_AIBAR_URL` 指定的已部署 AIBAR 服务器解析卡体并发布为公共社区作品。默认目标是 `http://127.0.0.1:8001/aibar/#/hub?source=discord`，当前使用本机 SillyTavern；如需远端实例，显式设置该环境变量。导入服务自身只保存任务编排状态。目标实例的私人角色写入只是 SillyTavern 解析所需的内部暂存，不能作为成功结果。

完整架构与 API 见 [`../docs/local-discord-import-service.md`](../docs/local-discord-import-service.md)。

## 启动

需要 Node.js 20 或更高版本，无第三方 npm 依赖。

```bash
cd discord-import-service
npm start
```

默认监听 `http://127.0.0.1:4317`，状态写入 `discord-import-service/data/state.json`。首次启动会生成权限为 `0600` 的 `data/service-token`；`npm run client` 会自动读取。

Linux 常驻运行可使用 [`deploy/aibar-discord-import.service.example`](deploy/aibar-discord-import.service.example)：按本机路径和代理配置调整后安装到 `~/.config/systemd/user/aibar-discord-import.service`，执行 `systemctl --user daemon-reload` 和 `systemctl --user enable --now aibar-discord-import.service`。切换前先停止原实例，避免占用同一端口。服务重启只恢复任务状态；已有发布请求仍由控制台“继续发布”启动。

不要从临时受限的 Worker shell 启动常驻编排服务，否则后续 Worker 会继承其文件系统限制，可能无法初始化 Codex 的运行目录。用户服务保持正常的用户运行环境，Codex Worker 自身的审批与沙箱配置保持不变。异常退出只记录固定、脱敏的诊断类别，不保存原始 stderr（其中可能含凭据或下载链接）。

浏览器打开 `http://127.0.0.1:4317/` 即可使用本地控制台。点击“开始同步”会创建一条覆盖三个栏目的今日快照任务并启动一次性 Worker；控制台通过 SSE 接收 Worker、候选、栏目/标签覆盖和批次状态，不做定时轮询。

同步和发布需要另一个已登录 Discord 的可见 Chrome。控制台打开时检查一次连接，也可点击“检查浏览器”重查；这些检查不创建任务。每次点击同步、发布或继续发布，服务会先探测本机 CDP `/json/version`，连接失败时返回明确提示，保留已有任务、榜单和选择，不启动 Worker。检查通过只表示浏览器可连接，Discord 登录和栏目权限仍由可见页面确认。

Linux 可用 [`deploy/aibar-discord-browser.service.example`](deploy/aibar-discord-browser.service.example) 管理专用浏览器：按实际 `DISPLAY`、`XAUTHORITY`、Chrome 路径和代理调整，使用原有的 `~/.config/aibar-discord-chrome` 配置目录，安装为 `~/.config/systemd/user/aibar-discord-browser.service` 后执行 `systemctl --user daemon-reload` 和 `systemctl --user enable --now aibar-discord-browser.service`。该服务仅维护可见浏览器，不启动同步或发布；意外退出会重启，主动关闭窗口后可用 `systemctl --user start aibar-discord-browser.service` 再打开。首次使用须在此窗口完成登录，不要复制其他浏览器的 Cookie 或 token。若从独立桌面 DBus 会话执行 systemctl 失败，可仅对该命令设置 `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus`。

默认浏览器连接地址为 `http://127.0.0.1:9223`，必须与 Codex `node_repl` MCP 的 `--cdp-endpoint` 一致。`required=true` 只要求 MCP 进程成功启动，不能证明其连接的 Chrome 在线；因此服务单独检查浏览器连接。CDP 仅监听本机回环地址。修改端口时同时更新浏览器启动参数、MCP 配置和下方环境变量。

可选环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `AIBAR_DISCORD_SERVICE_HOST` | `127.0.0.1` | 只接受 `127.0.0.1` 或 `::1` |
| `AIBAR_DISCORD_SERVICE_PORT` | `4317` | 本地 HTTP 端口 |
| `AIBAR_DISCORD_SERVICE_DATA` | `./data` | 状态目录 |
| `AIBAR_DISCORD_SERVICE_TOKEN` | 自动生成 | 覆盖本地 token，至少 32 字符 |
| `AIBAR_DISCORD_CODEX_BIN` | 自动发现 ChatGPT.app 内置 Codex | 覆盖一次性 Worker 使用的 Codex CLI 路径 |
| `AIBAR_DISCORD_BROWSER_CDP_URL` | `http://127.0.0.1:9223` | 可见 Chrome 的本机 CDP 地址，与 MCP 配置一致 |
| `AIBAR_DISCORD_AIBAR_URL` | 正式 AIBAR Discord 页面 | 浏览器 worker 的目标页面 |

## 本地操作

```bash
npm run client -- latest
npm run client -- get <jobId>
npm run client -- heartbeat codex-browser idle
npm run client -- claim <jobId> codex-browser
npm run client -- catalog <jobId> ./catalog.json
npm run client -- pass <jobId> ./pass-original.json
npm run client -- complete <jobId>
npm run client -- manifest <jobId>
npm run client -- delivered <jobId> <batchId>
npm run client -- workflow <jobId> waiting-selection
npm run client -- workflow <jobId> importing
npm run client -- workflow <jobId> complete
npm run client -- import-item <jobId> <cardId> <importing|imported|failed|skipped> [message]
npm run client -- import-items <jobId> ./results.json
npm run client -- heartbeat codex-browser waiting-selection <jobId>
```

`manifest` 返回 `{ batchId, batchIndex, batchCount, manifest }`。worker 读取每个批次并使用同一个 `batchId` 确认本地榜单已就绪；最后一批确认后任务进入 `workflowStatus: "waiting-selection"`，候选卡显示在本地控制台。用户点击“发布已选”后，worker 依次记录任务和每张卡的处理状态；只有目标实例的公共作品已发布或已按服务器 SHA-256 关联到现有公共作品才写 `imported`。明确需要人工处理时可标记 `blocked`。

catalog 与 pass JSON 都必须包含三个固定来源之一的 `sourceChannelId`。这些短期浏览器 worker 交接文件应放在系统临时目录；不得包含下载 URL、密码、Cookie 或 token。

## AI 风月互动剧本榜同步与搬运

本地控制台（`http://127.0.0.1:4317/?tab=fengyue`）内置「AI 风月互动剧本榜」标签页，与 AIBAR 主站 `#/import/script`（「互动剧本搬运工坊」）联动：

1. **同步榜单**：在控制台选择榜单类型（默认日榜 `daily_rank`，对应 `https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple`）与目标数量（5–100），点击「同步风月榜单」，由一次性可见浏览器 Worker 读取候选列表并自动过滤历史已成功搬运的 `appId`（状态独立持久化于 `data/fengyue-state.json`）。
2. **预设与勾选搬运**：在控制台选择转换预设——结构模板（`完整四件套：主持卡+世界书+MOD+<details>折叠大厅` 或 `轻量单故事卡`）、描写尺度（`保留原版成人向设定` 或 `日常温和化改写`）以及落库位置（`发布到公共社区` 或 `仅存入私人库`），勾选目标剧本后点击「搬运已选到 AIBAR」。
3. **单篇手动 / AI 拆解**：也可直接打开 AIBAR 主站「创作 → 互动剧本搬运」（`#/import/script`），粘贴原站可见资料或只读提取脚本输出的 JSON，使用站内大模型一键拆解四件套、实时点击预览 `<details>` 折叠菜单并原子落库或发布到公共社区。

## 验证

```bash
npm run check
```
