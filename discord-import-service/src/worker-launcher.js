import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import { provenanceAuthorizationPrompt } from './provenance.js';
import { deriveAibarScriptStudioUrl, fengyueExploreUrl } from './fengyue.js';

const PHASES = new Set(['sync', 'import', 'fengyue-sync', 'fengyue-import']);
const SAFE_JOB_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/;
const WORKER_ENV_EXACT_KEYS = new Set([
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'COLORTERM', 'NO_COLOR',
    'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XAUTHORITY',
    'SYSTEMROOT', 'COMSPEC', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
]);
const WORKER_ENV_PREFIXES = ['AIBAR_DISCORD_', 'CODEX_', 'OPENAI_', 'XDG_'];

function buildWorkerEnv(sourceEnv = process.env) {
    const filtered = {};
    for (const [key, value] of Object.entries(sourceEnv)) {
        if (typeof value !== 'string') continue;
        if (WORKER_ENV_EXACT_KEYS.has(key) || WORKER_ENV_PREFIXES.some(prefix => key.startsWith(prefix))) {
            filtered[key] = value;
        }
    }
    return filtered;
}

// stderr 可能包含模型输出、凭据和短期下载链接；只保留固定诊断文案。
function workerDiagnostics() {
    let pending = '';
    let diagnostic = '';
    const inspect = line => {
        if (!/(?:error|failed|failure|denied|read-only)/i.test(line)) return;
        if (/(?:permission denied|operation not permitted|read-only file system|EACCES|EROFS)/i.test(line)) {
            diagnostic = 'Worker 运行目录不可写或进程权限受限，请检查 Codex 目录权限和服务启动环境';
        } else if (/(?:mcp.*(?:failed|failure)|(?:failed|failure).*mcp)/i.test(line)) {
            diagnostic = '浏览器 MCP 启动失败，请检查浏览器连接与 node_repl 配置';
        } else if (/(?:unauthorized|authentication.*fail|invalid.*(?:api.key|token)|token.*expired|401)/i.test(line)) {
            diagnostic = 'Worker 认证失败，请检查 Codex 登录或模型服务凭据';
        } else if (/(?:rate.limit|quota|429)/i.test(line)) {
            diagnostic = '模型服务额度不足或请求受限，请检查服务额度后继续';
        } else if (/(?:unexpected argument|unrecognized (?:argument|option)|unknown option)/i.test(line)) {
            diagnostic = 'Codex CLI 不支持当前启动参数，请检查 CLI 版本';
        }
    };
    return {
        write(chunk) {
            // 按行识别并限制内存；错误关键词可跨流分块。
            for (const part of String(chunk).split(/(?<=\n)/)) {
                pending = (pending + part).slice(-8192);
                if (part.endsWith('\n')) {
                    inspect(pending);
                    pending = '';
                }
            }
        },
        finish() {
            inspect(pending);
            pending = '';
            return diagnostic;
        },
    };
}

function fengyueWorkerPrompt(workspaceDirectory, aibarUrl, jobId, phase, job = null) {
    const clientCommand = 'node discord-import-service/src/client.js';
    const studioUrl = deriveAibarScriptStudioUrl(aibarUrl);
    const exploreUrl = job?.exploreUrl || fengyueExploreUrl(job?.ranking || 'daily_rank');
    const shared = `
在 ${workspaceDirectory} 作为 AIBAR 风月互动剧本一次性可见浏览器 Worker 运行。

这是用户在本地控制台明确点击后启动的单次任务，jobId=${jobId}，phase=${phase}。只使用用户本机已登录的 Chrome 可见页面进行观察与操作；严禁读取、复制、输出或保存任何站点的密码、Cookie、token、Authorization 头或 localStorage 凭据。临时 JSON 只能放系统临时目录且不得包含上述敏感数据。不要修改仓库文件，不要轮询等待后续点击。`;

    if (phase === 'fengyue-sync') {
        return `${shared}

先确认 http://127.0.0.1:4317/health 可用，然后执行 ${clientCommand} fengyue-get ${jobId} 读取目标榜单 exploreUrl（默认 ${exploreUrl}）与目标数量 limit。执行 ${clientCommand} fengyue-claim ${jobId} codex-browser 声明任务，并用 ${clientCommand} heartbeat codex-browser scanning ${jobId} 上报状态。

在用户可见 Chrome 中打开 ${exploreUrl}。若遇到登录失效、人机验证或年龄确认门控需要用户本人操作，绝不尝试绕过或点击验证门控，直接执行 ${clientCommand} fengyue-fail ${jobId} <明确门控原因> 后结束进程。

页面正常可见时，从上往下收集互动应用榜单卡片（最多收集 limit 项），每项记录：appId（页面链接或卡片中的稳定 UUID/标识）、title、authorName（若可见）、sourceUrl（https://aifuck.cc/... 或 https://aigirlfriend.baby/... 的标准公开路径）、summary（可见简介）、tags（可见标签数组）、rank（榜单序号 1..N）、heatText（可见热度文本）。写入系统临时目录 JSON 文件 {"candidates":[...]} 后，执行 ${clientCommand} fengyue-candidates ${jobId} <临时JSON路径> 上报，再执行 ${clientCommand} fengyue-complete ${jobId} 完成榜单生成，最后执行 ${clientCommand} heartbeat codex-browser waiting-selection ${jobId} 并立即退出。`;
    }

    const preset = job?.importRequest?.preset || {
        structureMode: 'full_bundle',
        contentTone: 'original_adult',
        publishToCommunity: true,
    };
    return `${shared}

先确认 http://127.0.0.1:4317/health 可用，执行 ${clientCommand} fengyue-get ${jobId} 读取 candidates、importRequest.appIds 与 preset（本次预设：structureMode=${preset.structureMode}，contentTone=${preset.contentTone}，publishToCommunity=${preset.publishToCommunity}）。执行 ${clientCommand} fengyue-workflow ${jobId} importing 与 ${clientCommand} heartbeat codex-browser importing ${jobId}。

只处理 importRequest.appIds 中状态为 pending、failed 或 importing 的剧本：
1. 逐项在可见 Chrome 打开该项 sourceUrl，只读观察其可见界面入口（如大厅、人物详情卡片、消息、定制、预约、玩法说明与可见 MOD 名称），开始处理某项前执行 ${clientCommand} fengyue-import-item ${jobId} <appId> importing。若某项包含任何未满18岁/未成年角色与成人内容结合，立即以 ${clientCommand} fengyue-import-item ${jobId} <appId> skipped <原因> 跳过；成年18+剧本按 preset.contentTone（original_adult 保留成人向张力与成年自愿边界；campus_daily 改为非露骨日常活动协商）正常转换。
2. 按 preset.structureMode 重构为 AIBAR 剧本包对象：
   - externalSource: {"provider":"fengyue","appId":appId,"sourceUrl":sourceUrl,"title":title,"authorName":authorName,"ranking":"${job?.ranking || 'daily_rank'}"}
   - publishToCommunity: ${preset.publishToCommunity ? 'true' : 'false'}
   - hostCharacter: {"mode":"create","name":"<剧本名>-剧情主持人","description":"担任主持人和共同编剧，区分普通行动、【导演】指定结果与【修订】局部覆盖...","tags":["互动剧本","主持人"]}
   - world: structureMode 为 full_bundle 时生成 {"name":"<剧本名>｜世界书","entries":[常驻全局规则条目, 目录条目, 各人物关键词条目(注明资料加载不等于登场), 流程与场景条目]}；lightweight_story 时设为 null。
   - mods: 生成 position="system_append" 的场景摘要 MOD 与人物文风 MOD。
   - story: {"title":title,"summary":summary,"tags":tags,"scenario":"初始零接触状态...","openingUserMessage":...,"openingAssistantMessage":"无代码围栏的原生 <details open><summary>...</summary>...</details> 折叠互动大厅菜单（切勿包裹 \`\`\`html 代码块）","systemAppend":"..."}
3. 每凑齐最多 5-10 个剧本包，在可见 Chrome 打开或复用 ${studioUrl} 标签页，把 JSON 数组粘贴进 data-testid="script-bundle-batch-input" 文本框并点击 data-testid="script-bundle-batch-submit"。等待 data-testid="script-bundle-batch-status" 的 data-batch-state 变为 done 后，逐项读取 data-testid="script-bundle-batch-item" 的 data-app-id、data-install-status、data-work-id、data-story-id，通过 ${clientCommand} fengyue-import-items ${jobId} <临时JSON路径> 批量写回（published/duplicate/installed 记为 state="imported" 并带上 workId 与 storyId；failed 记为 state="failed" 及原因）。
4. 全部项目进入终态后执行 ${clientCommand} fengyue-workflow ${jobId} complete 与 ${clientCommand} heartbeat codex-browser idle 并立即退出。若遇到登录失效或验证门控阻塞，先写回已完成批次，再执行 ${clientCommand} fengyue-workflow ${jobId} blocked <原因> 后退出。`;
}

function workerPrompt(workspaceDirectory, aibarUrl, jobId, phase, job = null) {
    if (phase === 'fengyue-sync' || phase === 'fengyue-import') {
        return fengyueWorkerPrompt(workspaceDirectory, aibarUrl, jobId, phase, job);
    }
    // 直接启动 Node 客户端，省掉每次状态上报都重新启动 npm CLI 的额外开销。
    const clientCommand = 'node discord-import-service/src/client.js';
    const shared = `
在 ${workspaceDirectory} 作为 AIBAR Discord 一次性可见浏览器 Worker 运行。

这是用户在本地控制台明确点击后启动的单次任务，jobId=${jobId}，phase=${phase}。完整遵守 AGENTS.md、docs/local-discord-import-service.md、docs/discord-hot-import-runbook.md、docs/discord-browser-import.md。只使用用户已登录的 Chrome 可见操作；严禁 Discord 私有 API、self-bot 或后台绕过页面授权。

绝不调用 trigger，绝不处理其他 job，绝不轮询或等待未来操作。不要修改仓库。不得读取、复制、输出或保存 Discord/AIBAR 密码、Cookie、token、Authorization 头、localStorage 凭据、资源口令或短期签名 CDN URL。临时 JSON 只能放系统临时目录，且不得包含上述敏感数据。`;

    if (phase === 'sync') {
        return `${shared}

先确认 http://127.0.0.1:4317/health 可用，然后执行 ${clientCommand} get ${jobId}。确认状态为 queued 或 scanning 后，用 ${clientCommand} claim ${jobId} codex-browser，并用 ${clientCommand} heartbeat codex-browser scanning ${jobId} 上报状态。

本任务是热度榜采集：目标数量见 get 输出的 limit（默认 100），不限帖子发布日期。扫描纯文字、轻前端·美化、重前端·独立前端三个固定 Discord 栏目：每个栏目打开无标签视图并把“排序 & 查看”设为“最近活跃”，从上往下收集帖子（标题、作者、帖子 URL、可见标签、发布时间、回应数、回复数、资源判定），每个栏目最多收集 limit 个、栏目列表见底提前结束。为缩短总时长，可以在最多 3 个独立浏览器标签页里并行处理三个栏目（每栏目固定一个标签页）；不需要读取标签目录，也不需要逐标签遍历，卡片自带的标签会随 pass 上报。

每收集 100-150 个帖子就用 ${clientCommand} pass ${jobId} <临时JSON路径> 上报一批（单批不超过 200；pass.view 为 {"tags":[],"tagMatch":"any","sort":"recent-activity"}，携带对应 sourceChannelId，按 threadId 去重；同一栏目多次 pass 是安全的），每 10 个新帖子或每批结束时再用 ${clientCommand} progress ${jobId} scanning <全局已收集数> <limit> <当前栏目名> 上报进度。三个栏目全部收集完执行 ${clientCommand} complete ${jobId}（服务端会全局按回应数排序并截取前 limit 张），再逐批执行 ${clientCommand} manifest ${jobId} 读取信封，并用每个信封原 batchId 执行 ${clientCommand} delivered ${jobId} <batchId>。不得把 manifest 载入 AIBAR。

任务进入 delivered/waiting-selection 后，执行 ${clientCommand} heartbeat codex-browser waiting-selection ${jobId} 并立即结束本次进程。若结果为 empty，执行 ${clientCommand} heartbeat codex-browser idle 后结束。登录、成人内容确认等必须由用户处理时，使用 ${clientCommand} fail ${jobId} <原因> 记录明确原因后结束。不要等待“发布已选”，该点击会另行启动新的单次 Worker。`;
    }

    return `${shared}

先确认 http://127.0.0.1:4317/health 可用，然后执行 ${clientCommand} get ${jobId}。确认该 job 已持久化 importRequest 后，用 ${clientCommand} workflow ${jobId} importing 更新流程，并用 ${clientCommand} heartbeat codex-browser importing ${jobId} 上报状态。

本次发布目标为配置的 AIBAR 实例：${aibarUrl}。必须使用这个完整地址，不得擅自换到其他实例。配置为本机地址时使用本机服务；配置为远端地址时使用远端服务。

动态溯源授权（由本地服务读取用户持久化选择后传入）：${provenanceAuthorizationPrompt(job, aibarUrl)}
动态溯源不是缺少卡片 ID。没有此授权时，不得点击机器人中生成含 Discord ID 凭证的确认按钮；已有该原因的失败项直接保留待授权，不重复发 /下载。上报 reasonCode 时使用 import-items JSON。仅仅点击“发布已选”或其他任务曾经同意，均不代替本次溯源公开授权。不得自动在控制台替用户勾选。
授权范围内的动态溯源卡若返回 Cloudflare R2 等外部链接，必须通过可见浏览器下载原始卡体临时文件，再用带该卡来源参数的 AIBAR 单项文件入口 discord-card-file-input / discord-card-file-submit 发布；discord-card-file-result 的 data-publish-status 为 published/duplicate 且有真实 data-work-id、公共作品可见才算成功。文件上传前先排空并写回在途 CDN 批次；不要把外部链接提交到 Discord CDN 批量入口，不要放开服务器 URL 白名单。完成后删除临时卡体，不保存签名链接。

只处理 importItems 中 pending、failed 或 importing 的已选卡。使用流水线：固定一个 AIBAR 发布标签页、一个 Discord 下载交互标签页，以及最多一个仅预加载的 Discord 标签页。AIBAR 发布上一批时继续在 Discord 收集下一批，绝不等待上一批发布完成才开始采集。每批最多 10 项；首批取得 3 条有效链接即可提交，后续凑齐 10 条、最早链接等待约 60 秒或本轮采集结束就提交。只有一个 AIBAR 批次在途，下一批内存缓冲最多 10 项；缓冲满时先完成上一批结果写回再提交。不得启动多个 /下载 会话、修改任务选择或启动新的 job。

每轮阶段A（收集 CDN 链接）：逐项打开 Discord sourceUrl 执行 /下载，按 PNG > JSON > CHARX > BYAF > YAML 的优先级选择卡体文件（版本列表里同时有多种时选优先级最高的最新版）；ZIP/RAR、APK、安装器和普通图片不是卡体。/下载 bot 按用户只维护一个下载会话：同一时刻只允许一个帖子处于 /下载→版本选择→口令→取链接 的交互中，严禁并行发起多个 /下载（并行标签页只能用来预加载下一个帖子的页面，不得提前发命令）。bot 无响应时按退避处理：单项两次无响应先等 60 秒再试第三次；连续 2 项都无响应说明 bot 在冷却，暂停 3 分钟后从当前项继续，绝不能把后续项快速连环判失败。开始处理某项的 /下载 前先用 ${clientCommand} import-item ${jobId} <cardId> importing 标记，让控制台逐行显示进度；没有任何受支持卡体文件的项立即用 ${clientCommand} import-item ${jobId} <cardId> skipped <原因> 写回。每完成 10 项或一轮结束时用 ${clientCommand} progress ${jobId} importing <全局已处理数> <总数> 收集链接 上报一次。为每个取得链接的项记录：url（短期 CDN 链接）、cardId（即卡片 id）、threadId、channelId（即 sourceChannelId）、sourceUrl、title、authorName、tags。

每轮阶段B（批量提交本轮）：打开或复用 ${aibarUrl} 标签页（保持 source=discord），滚动到“批量发布”卡片。把本轮条目组装成 JSON 数组（字段名即上述八个），完整粘贴进 data-testid=discord-batch-input 的文本框（先清空旧内容），点击 data-testid=discord-batch-submit。服务器默认使用全局 8 路附件并发，导入与发布写入共用串行队列以保护同名文件、去重和版本。私人角色写入仅是目标 SillyTavern 解析所需的内部暂存，不能算完成。提交后立即回到阶段A收集下一批；每完成一个 Discord 下载交互或准备退避前，检查一次在途批次是否完成（只检查当前已授权任务，不做后台定时轮询）。data-testid=discord-batch-status 的 data-batch-state 变为 done 后，先逐项读取 data-testid=discord-batch-item 行的 data-card-id、data-publish-status、data-work-id，再处理任何下一次提交或单项回退，不能先覆盖页面结果。把本轮结果（只含 cardId、state、message，message 保留公共 workId，不要放入短期 CDN URL）写入临时 JSON 数组，并用一次 ${clientCommand} import-items ${jobId} <临时JSON路径> 批量写回：published 或 duplicate 且有真实 workId 对应 imported，failed 或缺少结果对应 failed。写回成功后清空页面批量输入，立即丢弃本轮短期 CDN URL，再提交已准备好的下一批。每完成 10 项或每轮结束时用 ${clientCommand} progress ${jobId} importing <全局已终态数> <总数> 下载与发布流水线 上报。采集结束必须排空缓冲和在途批次、写回全部结果后再进入试玩。全局条件受阻时，尽可能先写回已完成批次，再记录 blocked 退出。批量入口异常不可用时，先排空在途批次再按 runbook 退回单项入口：以 ${aibarUrl} 为基础在 hash 查询参数中带 discordGuildId=1380075940285124724、discordChannelId、discordThreadId、discordCardId、discordSourceUrl、discordTitle、discordAuthorName 和重复的 discordTag（URLSearchParams 编码），逐项粘贴链接发布并逐项立即写回。

单项障碍绝不阻塞整单：遇到密码表单时，先在帖子可见正文和剧透块里找口令并提交（不得输出或保存口令）；帖内找不到口令、口令无效、下载失败或版本缺失时，用 ${clientCommand} import-item ${jobId} <cardId> failed <具体原因> 写回该项后继续处理下一项。

这三个栏目是成人向论坛。成年人的色情、NSFW、R18 角色卡必须下载并发布，不得因“色情角色卡”“色情开场/世界书”“NSFW”或“R18”记 failed 或 skipped，也不得写“内容限制”或“不执行获取及公开分发”；服务会拒绝这种结果。只有帖子或卡体把未满 18 岁的人、儿童化角色、已知未成年角色或在读中小学生与性内容结合时，才用 skipped 写明该原因并继续其他项。年龄明确为成年人的性内容照常导入。

用户已明确要求 R18 卡只导入、不试玩：只核对公共作品可见，以 verification state=skipped、checks={publicWork:"passed"}、workId 和免试玩原因记录；不得标为试玩 passed，也不得仅因 R18 标签跳过导入。其他卡仍需实际试玩。

所有请求项进入发布终态后，对本次请求里已 imported 且 verification.status 不是 passed 或 skipped 的每张卡执行 docs/discord-hot-import-runbook.md 的“导入后逐卡试玩”：实际打开公共作品，启动独立测试聊天，检查开场，发送一轮简短非色情测试消息，确认回复并刷新核验存档；ST 兼容卡还要实际操作卡片控件并检查状态变化。每张卡用 ${clientCommand} verify-item ${jobId} <临时JSON路径> 写回真实检查结果（cardId、state、runtime、workId、checks、message），不得以导入成功或页面加载成功代替试玩，不保存测试对话正文、登录信息或签名 URL。逐卡隔离失败；模型不可用或全局登录阻塞时记录 verification blocked，再把 workflow 置为 blocked 并退出，让用户恢复后继续试玩，不虚报通过。完成这些检查后执行 ${clientCommand} workflow ${jobId} complete，再执行 ${clientCommand} heartbeat codex-browser idle 并立即结束。只有全局条件才允许 blocked：Discord 或 AIBAR 登录失效、成人内容确认页需要用户本人操作、批量与单项发布入口全部不可用。此时执行 ${clientCommand} workflow ${jobId} blocked <原因> 和 ${clientCommand} heartbeat codex-browser blocked ${jobId} <原因>，然后结束。不要等待新的请求，不要重试循环。`;
}

function workerError(message, statusCode = 503) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

export class CodexWorkerLauncher extends EventEmitter {
    constructor({ service, fengyueService = null, workspaceDirectory, aibarUrl, codexCommand, spawnProcess = spawn }) {
        super();
        this.service = service;
        this.fengyueService = fengyueService;
        this.workspaceDirectory = workspaceDirectory;
        this.aibarUrl = aibarUrl;
        this.codexCommand = codexCommand;
        this.spawnProcess = spawnProcess;
        this.active = null;
    }

    isBusy() {
        return Boolean(this.active);
    }

    // 心跳 90 秒过期只代表 Worker 没有上报，进程是否仍在运行以此为准。
    status() {
        return {
            busy: Boolean(this.active),
            jobId: this.active?.jobId || '',
            phase: this.active?.phase || '',
        };
    }

    assertAvailable() {
        if (this.active) throw workerError('Worker 正在处理另一项任务，请等待本次运行结束', 409);
    }

    async launch(jobId, phase) {
        if (!PHASES.has(phase)) throw new Error('Unknown worker phase');
        if (typeof jobId !== 'string' || !SAFE_JOB_ID_PATTERN.test(jobId)) {
            throw workerError('Invalid job id', 400);
        }
        this.assertAvailable();

        const args = [
            'exec',
            '--ephemeral',
            '--color', 'never',
            '--approve-for-me',
            '--cd', this.workspaceDirectory,
            '--add-dir', os.tmpdir(),
            '--config', 'mcp_servers.node_repl.required=true',
            '-',
        ];
        let child;
        try {
            child = this.spawnProcess(this.codexCommand, args, {
                cwd: this.workspaceDirectory,
                env: buildWorkerEnv(process.env),
                shell: false,
                stdio: ['pipe', 'ignore', 'pipe'],
                windowsHide: true,
            });
        } catch (error) {
            throw workerError(`无法启动一次性 Worker：${error.message}`);
        }

        this.active = { child, jobId, phase };
        const diagnostics = workerDiagnostics();
        child.stderr.on('data', chunk => diagnostics.write(chunk));
        this.service.reportWorker({
            workerId: 'codex-one-shot',
            state: 'starting',
            jobId,
            message: phase.endsWith('sync') ? '正在启动同步 Worker' : '正在启动发布 Worker',
        });
        this.emit('change');

        const started = new Promise((resolve, reject) => {
            let settled = false;
            child.once('spawn', () => {
                if (settled) return;
                settled = true;
                resolve({ jobId, phase });
            });
            child.once('error', (error) => {
                if (this.active?.child === child) this.active = null;
                this.service.clearWorker(jobId);
                this.emit('change');
                if (!settled) {
                    settled = true;
                    reject(workerError(`无法启动一次性 Worker：${error.message}`));
                }
            });
            child.stdin.once('error', (error) => {
                if (this.active?.child !== child) return;
                if (!settled) {
                    settled = true;
                    this.active = null;
                    this.service.clearWorker(jobId);
                    this.emit('change');
                    child.kill('SIGTERM');
                    reject(workerError(`无法写入一次性 Worker 指令：${error.message}`));
                    return;
                }
                child.kill('SIGTERM');
                void this.handleExit(child, jobId, phase, null, `指令写入失败：${error.message}`);
            });
            // close 在 stderr 排空后触发，避免丢失启动退出前的最后一条错误。
            child.once('close', (code, signal) => {
                void this.handleExit(child, jobId, phase, code, signal, diagnostics.finish());
            });
        });

        try {
            const jobContext = phase === 'import'
                ? this.service.getJob(jobId)
                : (phase === 'fengyue-sync' || phase === 'fengyue-import') && this.fengyueService
                    ? this.fengyueService.getJob(jobId)
                    : null;
            child.stdin.end(workerPrompt(this.workspaceDirectory, this.aibarUrl, jobId, phase, jobContext));
        } catch (error) {
            child.stdin.emit('error', error);
        }
        return started;
    }

    async handleExit(child, jobId, phase, code, signal, diagnostic = '') {
        if (this.active?.child !== child) return;
        this.active = null;
        this.service.clearWorker(jobId);
        try {
            const reason = `${signal || `退出码 ${code}`}${diagnostic ? `；${diagnostic}` : ''}`;
            if ((phase === 'fengyue-sync' || phase === 'fengyue-import') && this.fengyueService) {
                const fJob = this.fengyueService.getJob(jobId);
                if (phase === 'fengyue-sync' && !['empty', 'delivered', 'failed'].includes(fJob.status)) {
                    await this.fengyueService.fail(jobId, `一次性 Worker 未完成风月榜单同步（${reason}）`);
                }
                if (phase === 'fengyue-import' && fJob.status === 'delivered'
                    && !['complete', 'blocked'].includes(fJob.workflowStatus)) {
                    await this.fengyueService.updateWorkflow(jobId, {
                        state: 'blocked',
                        message: `一次性 Worker 未完成风月剧本搬运（${reason}）`,
                    });
                }
            } else {
                const job = this.service.getJob(jobId);
                if (phase === 'sync' && !['empty', 'delivered', 'failed'].includes(job.status)) {
                    await this.service.fail(jobId, `一次性 Worker 未完成同步（${reason}）`);
                }
                if (phase === 'import' && job.status === 'delivered'
                    && !['complete', 'blocked'].includes(job.workflowStatus)) {
                    await this.service.updateWorkflow(jobId, {
                        state: 'blocked',
                        message: `一次性 Worker 未完成发布（${reason}）`,
                    });
                }
            }
        } catch (error) {
            console.error(`Failed to record one-shot Worker exit for ${jobId}:`, error.message);
        }
        this.emit('change');
    }

    shutdown() {
        this.active?.child.kill('SIGTERM');
    }
}

export { workerPrompt };
