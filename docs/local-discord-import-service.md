# 本地 Discord 手动公共发布编排服务

实现位于 [`../discord-import-service/`](../discord-import-service/)。

## 1. 目标与边界

本服务运行在 AIBAR 管理员自己的电脑上，把用户主动发起的一次 Discord 热门同步和公共发布变成可恢复、可审计的本地任务。它不是部署端容器，不是 Discord bot，也没有定时调度。本机只持有任务、热门榜、勾选请求和逐项结果；角色卡本体通过 `AIBAR_DISCORD_AIBAR_URL` 指定的正式 AIBAR 服务器解析并发布到公共社区；当前用户指定本机实例，卡体由本机 AIBAR 保存，导入服务不保存卡体。

| 能力 | 本地服务 | 可见浏览器 worker | 部署端 AIBAR |
| --- | --- | --- | --- |
| 用户触发后创建任务 | 是 | 发起调用 | 否 |
| 记录标签与扫描覆盖 | 是 | 执行并上报 | 否 |
| 读取 Discord 页面 | 否 | 是 | 否 |
| 使用 Discord 登录态 | 否 | 使用现有 Chrome 会话 | 否 |
| 生成并展示热门清单 | 是 | 提交观察结果 | 否 |
| 保存勾选与逐项结果 | 是 | 执行并上报 | 否 |
| 下载角色卡 | 否 | 授权后获取短期 PNG 链接 | 通过手动入口解析 |
| 发布公共作品 | 否 | 提交来源并核验结果 | 服务器计算哈希、去重并发布 |

明确不做：

- 不自动创建每日任务，不做 T+1 或跨日回补。
- 不读取 Cookie、Discord token、Authorization header、localStorage 或浏览器密码。
- 不调用 Discord 私有 API，不使用 self-bot。
- 不保存 `/下载` 产生的短期附件 URL 或帖子密码。
- 不绕过 AIBAR 管理员会话、CSRF 和页面授权。

## 2. 完整交互

```mermaid
flowchart LR
    U["用户点击开始同步"]
    S["本地服务 127.0.0.1:4317"]
    W["按钮启动的一次性浏览器 worker"]
    D["已登录的 Chrome / Discord"]
    A["远端 AIBAR 公共发布"]

    U -->|"创建一条任务"| S
    S -->|"queued job"| W
    W -->|"claim 后读取三栏目"| D
    W -->|"catalog + passes"| S
    S -->|"本地热门列表"| U
    U -->|"勾选并点击发布已选"| S
    S -->|"持久化 importRequest"| W
    W -->|"逐项取得 PNG 链接"| D
    W -->|"PNG + 帖子来源"| A
    A -->|"公共作品或重复关联"| W
    W -->|"逐项结果"| S
```

本地控制台创建任务后立即启动一条临时 `codex exec --ephemeral` 浏览器 worker；同步结束后进程退出，不等待也不轮询“发布已选”。用户点击“发布已选”时再启动第二条一次性 worker，只处理该次持久化请求并在完成或阻塞后退出。发布受阻或 worker 中途退出时，控制台会显示“继续发布”，点击后用同一份已持久化请求重启一条一次性发布 worker，剩余项（含 `failed` 重试）逐项处理；勾选内容不可更改。控制台状态通过 SSE 事件推送更新，没有定时任务或页面轮询；快照中的 `launcher` 字段反映一次性 worker 进程是否仍在运行，与 90 秒心跳窗口互补。

创建任务、保存发布选择和恢复发布前先检查可见浏览器连接。服务仅请求本机 CDP `/json/version`（总超时 2 秒），不读取页面或登录数据；失败返回 503，既有任务、清单和发布请求保持原样。控制台加载时检查一次，手动“检查浏览器”也只读，不自动建单或续跑。`AIBAR_DISCORD_BROWSER_CDP_URL` 默认 `http://127.0.0.1:9223`，必须与浏览器端口和 Worker MCP 的 `--cdp-endpoint` 一致。浏览器恢复及可选 Linux 用户服务见 [服务 README](../discord-import-service/README.md)。

## 3. 热度榜语义

- 服务启动后不会自动生成 job。
- 每次点击控制台“开始同步”都会通过 `POST /api/v1/dashboard/trigger` 创建一个新的 `manual-*` job（`mode: "hot-top"`），不复用旧任务。
- 服务启动、SSE 连接、Worker heartbeat 和 worker CLI 都不能创建任务或启动 Worker。
- 目标数量 `limit` 默认 100，可在控制台输入 10–300。
- 不限帖子发布日期：worker 在每个栏目按“最近活跃”排序收集最多 `limit` 个候选，服务端在 `complete` 时全局按回应数排序并截取前 `limit` 张。
- manifest 的 `period` 为 `hot-top`，`syncedAt` 为触发时刻。
- 两级去重：历史任务里已发布（`imported`）的卡在 `complete` 时被硬去重（`dedupedImportedCount` 记录数量，重发同帖新版本走 AIBAR 单项手动入口）；更早任务榜单里出现过但未发布的卡带 `previouslySeen` 标记，控制台默认隐藏、可切换显示。
- worker 通过带 `progress` 的 heartbeat 上报采集/发布进度，控制台渲染进度条（进度不持久化）。

可通过 `filters` 限制最终标签；不传时扫描全部标签并用无标签视图补漏。

## 4. 覆盖要求

热度榜不再要求读取标签目录或逐标签遍历：完成条件是每个栏目至少一个无标签“最近活跃”视图的 pass（指定 `filters` 时为与之完全一致的视图）。卡片自带的标签随 pass 上报，控制台据此提供标签筛选。多个视图中的帖子按 `threadId` 合并，回应数和回复数保留最大观察值。旧的今日快照任务仍按原全标签覆盖规则校验，保证历史 state 可读。

## 5. 状态与批次

```mermaid
stateDiagram-v2
    [*] --> queued: 用户主动 trigger
    queued --> scanning: claim / catalog / pass
    scanning --> ready: 覆盖完整且有候选
    scanning --> empty: 覆盖完整且无候选
    ready --> delivered: 所有 manifest 批次已发布到本地榜单
    delivered --> waiting-selection: 清单已展示
    waiting-selection --> importing: 用户点击发布已选
    importing --> complete: 所有勾选项有终态结果
    waiting-selection --> blocked: 需要人工处理
    importing --> blocked: 需要人工处理
    blocked --> importing: 点击“继续发布”重启一次性 Worker
    queued --> failed: 明确失败
    scanning --> failed: 明确失败
    ready --> failed: 交接失败
```

单个 manifest 最多 200 项，单个任务最多 1000 项。`GET manifest` 返回：

```json
{
  "batchId": "64-character-sha256",
  "batchIndex": 0,
  "batchCount": 2,
  "manifest": {
    "version": 1,
    "period": "today",
    "cards": []
  }
}
```

worker 逐批读取 `manifest`，确认本地榜单已可展示后向 `delivered` 提交同一个 `batchId`，不再把 manifest 载入 AIBAR。确认是幂等的：响应丢失时重复提交不会多前进一批；提交未来批次或其他任务的 ID 会返回 409。最后一批确认后 `workflowStatus` 自动设为 `waiting-selection`。用户在本地控制台点击发布后生成持久化 `importRequest`；worker 通过 `workflow` 和 `import-item` 记录单项进度，用 `import-items` 批量写回每轮结果。内部状态名为兼容旧任务继续使用 `importing/imported`，其中 `imported` 只表示公共作品发布或重复关联成功。`complete` 要求所有请求项均为 `imported`、`failed` 或 `skipped`，并且不允许回退。

`empty` 不提供 manifest，避免空清单覆盖 AIBAR 当前批次。状态保存在 `discord-import-service/data/state.json`，使用原子替换写入。

## 6. 本地 HTTP API

服务只绑定 `127.0.0.1` 或 `::1`，校验 loopback Host，不返回 CORS header。控制台只公开任务摘要、手动建单和发布触发/继续；详细 job、扫描上报、manifest 与 worker heartbeat 仍要求本地 bearer token。所有 POST 必须是 `application/json`，请求体上限 2 MB。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/health` | 存活检查 |
| `GET` | `/` | 本地控制台 |
| `GET` | `/api/v1/dashboard` | Worker 与最近任务摘要 |
| `GET` | `/api/v1/dashboard/browser` | 只读检查可见 Chrome 连接，成功 200、不可用 503，不确认登录态 |
| `GET` | `/api/v1/dashboard/events` | 以 SSE 推送 Worker 与任务状态，不轮询 |
| `POST` | `/api/v1/dashboard/trigger` | 创建手动任务并启动一次性同步 Worker |
| `POST` | `/api/v1/dashboard/jobs/:id/import-request` | 保存选择并启动一次性发布 Worker |
| `POST` | `/api/v1/dashboard/jobs/:id/import-resume` | 用已持久化的请求重启一次性发布 Worker（受阻或中断后） |
| `GET` | `/api/v1/config` | 固定来源、手动模式和 AIBAR 地址 |
| `GET` | `/api/v1/jobs` | 任务摘要列表 |
| `GET` | `/api/v1/jobs/latest` | 最新任务摘要 |
| `GET` | `/api/v1/jobs/:id` | 完整任务状态 |
| `POST` | `/api/v1/jobs/:id/claim` | 声明浏览器 worker |
| `POST` | `/api/v1/jobs/:id/catalog` | 按 `sourceChannelId` 上报某个 Discord 栏目的标签目录 |
| `POST` | `/api/v1/jobs/:id/passes` | 按 `sourceChannelId` 上报某个栏目筛选视图的结果 |
| `POST` | `/api/v1/jobs/:id/complete` | 检查覆盖并生成 manifest |
| `GET` | `/api/v1/jobs/:id/manifest` | 读取下一个批次信封 |
| `POST` | `/api/v1/jobs/:id/delivered` | 使用 `batchId` 幂等确认当前批次 |
| `POST` | `/api/v1/jobs/:id/workflow` | 更新等待勾选、发布中、完成或阻塞状态 |
| `POST` | `/api/v1/jobs/:id/import-item` | 更新单张卡的发布中、成功、失败或跳过状态 |
| `POST` | `/api/v1/jobs/:id/import-items` | 批量更新一轮卡片结果（最多 100 项） |
| `POST` | `/api/v1/jobs/:id/verify-item` | 保存已发布卡的实际试玩状态、检查项和诊断结论；需要本地 token |
| `POST` | `/api/v1/jobs/:id/fail` | 记录明确失败原因 |
| `POST` | `/api/v1/worker/heartbeat` | 上报 Worker 在线状态与当前阶段 |

控制台触发请求：

```json
{
  "limit": 100,
  "filters": {
    "tags": [],
    "tagMatch": "any"
  }
}
```

`limit`（10–300，默认 100）与 `filters` 均可省略。`sourceDate`、调度时间和历史回填参数均不再接受。

发布请求支持 `{ "cardIds": ["帖子ID"], "provenanceConsent": true }`，继续发布支持 `{ "provenanceConsent": true }`；该布尔值只能来自用户在控制台明确勾选“动态溯源公开授权”。省略或 `false` 表示不新增授权，不清除同一任务已有记录；字符串等类型拒绝。授权限定于点击时的待发布卡片（排除已发布、已跳过项）及当前目标 AIBAR 地址，保存到 `importRequest.provenanceConsent`，落盘后才启动 Worker。旧任务默认没有此授权，不自动迁移为同意。`import-item(s)` 可用 `reasonCode: "provenance-consent-required"` 标记缺少授权的失败项，其他状态不得使用该原因。

## 7. 浏览器 worker 流程

1. 用户点击“开始同步”后，本地服务为新建 job 启动一次性 worker；worker 只读取该 job ID 的 `queued/scanning` 状态，绝不调用 `trigger`，也不查找或等待其他任务。
2. `claim` 后打开“纯文字”“轻前端·美化”“重前端·独立前端”三个固定 Discord forum（可最多 3 个标签页并行），确认登录和成人内容状态正常。
3. 每个栏目把排序设为“最近活跃”，从无标签视图自上而下收集最多 `limit` 个候选；每 100-150 个帖子上报一次 `pass`（单批不超过 200，携带对应 `sourceChannelId`），每 10 个新帖子或每批结束时用 `progress` 命令上报全局进度。Worker 直接启动 Node 客户端，减少频繁 npm 启动开销。
4. 不需要读取标签目录；卡片可见标签随 pass 一起上报。
5. 三个栏目收集完调用 `complete`，服务端全局按回应数排序截取前 `limit` 张。
6. 服务按真实来源栏目分别生成 manifest v1 批次；逐批读取信封并用其中的 `batchId` 调用 `delivered`，使三个栏目的结果合并显示在本地热门榜。
7. 任务进入 `waiting-selection` 后立即结束同步 worker，不等待、不轮询发布请求。
8. 用户勾选并点击“发布已选”后，本地服务启动新的单次 worker；它用 `get <jobId>` 读取已持久化请求，把 workflow 更新为 `importing`，按 [`discord-hot-import-runbook.md`](./discord-hot-import-runbook.md) 流水线执行：一个 Discord 标签页串行完成 `/下载`（按 PNG > JSON > CHARX > BYAF > YAML 优先级），最多一个额外标签页预加载；固定 AIBAR 标签页批量发布上一批时继续收集下一批。首批 3 条即可提交，后续最多 10 条，最早链接等待约 60 秒或采集结束也应提交。一个发布批次在途，下一批缓冲最多 10 项，不允许多个 `/下载` 会话互相覆盖。
9. 目标 AIBAR 通过管理员专用的 `/api/aibar/works/publish-discord-batch` 在服务器端直接抓取附件（默认全局 8 并发，可通过 `aibar.discordImport.fetchConcurrency` 配置为 1–16）、串行导入并发布：计算 PNG SHA-256、复用同线程作品版本并去重，逐项返回 `published`/`duplicate`/`failed`。不同 HTTP 批次共享附件槽位，单项发布也共用写入队列。成年人的色情、NSFW、R18 角色卡必须进入该发布流程；`import-item(s)` 拒绝仅因成人色情或 R18 内容写下的 `failed` / `skipped`。未满 18 岁的性内容仍记 `skipped` 并写明原因。每轮结果必须先用 `import-items` 写回（只传 cardId、state、message，其中保留 workId，不保存短期 CDN URL），再覆盖 AIBAR 页面批次；全部缓冲和在途批次排空后按 runbook 完成逐卡验证，再把 workflow 更新为 `complete`。

## 8. 启动与验证

```bash
cd discord-import-service
npm start
```

服务可用 LaunchAgent 常驻，但 LaunchAgent 只保持 loopback API 运行；只有“开始同步”“发布已选”“继续发布”三个控制台按钮会启动临时 Codex Worker。模板位于 [`../discord-import-service/deploy/com.aibar.discord-import-service.plist.example`](../discord-import-service/deploy/com.aibar.discord-import-service.plist.example)。

验证：

```bash
npm run check
```
