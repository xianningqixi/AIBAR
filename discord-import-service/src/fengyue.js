import { assertImportableContent } from './import-policy.js';
import { dateKeyInShanghai } from './time.js';

export const FENGYUE_ALLOWED_HOSTS = new Set(['aifuck.cc', 'www.aifuck.cc', 'aigirlfriend.baby', 'www.aigirlfriend.baby']);
export const FENGYUE_RANKINGS = new Map([
    ['daily_rank', '日榜'],
    ['weekly_rank', '周榜'],
    ['monthly_rank', '月榜'],
    ['new', '最新'],
]);
export const FENGYUE_DEFAULT_RANKING = 'daily_rank';
export const FENGYUE_DEFAULT_LIMIT = 30;
export const FENGYUE_MIN_LIMIT = 5;
export const FENGYUE_MAX_LIMIT = 100;

const STRUCTURE_MODES = new Set(['full_bundle', 'lightweight_story']);
const CONTENT_TONES = new Set(['original_adult', 'campus_daily']);
const WORKFLOW_STATES = new Set(['waiting-selection', 'importing', 'complete', 'blocked']);
const ITEM_STATES = new Set(['pending', 'importing', 'imported', 'failed', 'skipped']);
const TERMINAL_ITEM_STATES = new Set(['imported', 'failed', 'skipped']);
const APP_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

export function fengyueExploreUrl(ranking = FENGYUE_DEFAULT_RANKING) {
    const safeRanking = FENGYUE_RANKINGS.has(ranking) ? ranking : FENGYUE_DEFAULT_RANKING;
    return `https://aifuck.cc/zh/explore/apps?ranking=${encodeURIComponent(safeRanking)}&display=simple`;
}

export function deriveAibarScriptStudioUrl(aibarUrl) {
    try {
        const parsed = new URL(String(aibarUrl || 'http://127.0.0.1:8001/aibar/#/hub?source=discord'));
        parsed.search = '';
        parsed.hash = '#/import/script?mode=batch';
        return parsed.toString();
    } catch {
        return 'http://127.0.0.1:8001/aibar/#/import/script?mode=batch';
    }
}

function iso(clock) {
    const value = clock();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
        throw new Error('Clock returned an invalid date');
    }
    return value.toISOString();
}

function httpError(message, statusCode = 400) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function cleanText(value, label, maxLength, { allowEmpty = true } = {}) {
    if (value === undefined || value === null) {
        if (allowEmpty) return '';
        throw httpError(`${label} 不能为空`);
    }
    if (typeof value !== 'string') throw httpError(`${label} 必须是字符串`);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
        throw httpError(`${label} 包含非法控制字符`);
    }
    const text = value.trim();
    if (!allowEmpty && !text) throw httpError(`${label} 不能为空`);
    if (text.length > maxLength) throw httpError(`${label} 过长`);
    return text;
}

function sanitizeFengyueSourceUrl(raw) {
    const text = cleanText(raw, 'sourceUrl', 1024, { allowEmpty: false });
    let parsed;
    try {
        parsed = new URL(text);
    } catch {
        throw httpError('sourceUrl 不是有效的 URL');
    }
    if (
        parsed.protocol !== 'https:'
        || parsed.username
        || parsed.password
        || parsed.port
        || !FENGYUE_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
        throw httpError('sourceUrl 必须是允许的 AI 风月 HTTPS 页面地址');
    }
    parsed.hash = '';
    const allowedParams = new Set(['ranking', 'display', 'id', 'tab']);
    for (const key of [...parsed.searchParams.keys()]) {
        if (!allowedParams.has(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString();
}

function normalizeTriggerInput(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError('trigger 请求体无效');
    }
    const allowed = new Set(['ranking', 'limit']);
    const unsupported = Object.keys(raw).find(k => !allowed.has(k));
    if (unsupported) throw httpError(`不支持的 trigger 字段: ${unsupported}`);

    const ranking = raw.ranking === undefined ? FENGYUE_DEFAULT_RANKING : String(raw.ranking).trim();
    if (!FENGYUE_RANKINGS.has(ranking)) {
        throw httpError('ranking 参数无效');
    }
    let limit = FENGYUE_DEFAULT_LIMIT;
    if (raw.limit !== undefined) {
        limit = Number(raw.limit);
        if (!Number.isInteger(limit) || limit < FENGYUE_MIN_LIMIT || limit > FENGYUE_MAX_LIMIT) {
            throw httpError(`limit 必须是 ${FENGYUE_MIN_LIMIT} 到 ${FENGYUE_MAX_LIMIT} 之间的整数`);
        }
    }
    return {
        ranking,
        rankingLabel: FENGYUE_RANKINGS.get(ranking),
        exploreUrl: fengyueExploreUrl(ranking),
        limit,
    };
}

function normalizeCandidate(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(`candidates[${index}] 格式无效`);
    }
    const appId = cleanText(raw.appId, `candidates[${index}].appId`, 120, { allowEmpty: false });
    if (!APP_ID_PATTERN.test(appId)) {
        throw httpError(`candidates[${index}].appId 格式无效`);
    }
    const title = cleanText(raw.title, `candidates[${index}].title`, 200, { allowEmpty: false });
    const authorName = cleanText(raw.authorName ?? '', `candidates[${index}].authorName`, 120);
    const sourceUrl = sanitizeFengyueSourceUrl(raw.sourceUrl);
    const summary = cleanText(raw.summary ?? '', `candidates[${index}].summary`, 2000);
    const heatText = cleanText(raw.heatText ?? '', `candidates[${index}].heatText`, 80);
    const rankNum = raw.rank === undefined ? index + 1 : Number(raw.rank);
    const rank = Number.isInteger(rankNum) && rankNum >= 1 && rankNum <= 10000 ? rankNum : index + 1;
    let tags = [];
    if (raw.tags !== undefined) {
        if (!Array.isArray(raw.tags) || raw.tags.length > 24) {
            throw httpError(`candidates[${index}].tags 格式无效`);
        }
        tags = [...new Set(raw.tags.map((t, ti) => cleanText(String(t ?? ''), `tags[${ti}]`, 48)).filter(Boolean))];
    }
    return {
        appId,
        title,
        authorName,
        sourceUrl,
        summary,
        tags,
        rank,
        heatText,
    };
}

function normalizePreset(raw = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError('preset 格式无效');
    }
    const structureMode = raw.structureMode === undefined ? 'full_bundle' : String(raw.structureMode).trim();
    const contentTone = raw.contentTone === undefined ? 'original_adult' : String(raw.contentTone).trim();
    if (!STRUCTURE_MODES.has(structureMode)) throw httpError('preset.structureMode 无效');
    if (!CONTENT_TONES.has(contentTone)) throw httpError('preset.contentTone 无效');
    const publishToCommunity = raw.publishToCommunity === undefined ? true : Boolean(raw.publishToCommunity);
    return {
        structureMode,
        contentTone,
        publishToCommunity,
    };
}

function fengyueJobId(createdAt, jobs) {
    const base = `fengyue-${createdAt.replace(/\D/g, '')}`;
    const existing = new Set(jobs.map(j => j.id));
    let id = base;
    let suffix = 2;
    while (existing.has(id)) {
        id = `${base}-${suffix}`;
        suffix += 1;
    }
    return id;
}

export class FengyueImportService {
    #store;
    #config;
    #clock;

    constructor({ store, config, clock = () => new Date() }) {
        this.#store = store;
        this.#config = config;
        this.#clock = clock;
    }

    async initialize() {
        await this.#store.load();
    }

    listJobs() {
        return [...this.#store.read().jobs]
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
            .map(job => this.#jobSummary(job));
    }

    latestJob() {
        const jobs = [...this.#store.read().jobs]
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        return jobs[0] ? this.#jobDetail(jobs[0]) : null;
    }

    getJob(jobId) {
        const job = this.#store.read().jobs.find(item => item.id === jobId);
        if (!job) throw httpError(`Fengyue job not found: ${jobId}`, 404);
        return this.#jobDetail(job);
    }

    dashboardSnapshot() {
        const state = this.#store.read();
        const sorted = [...state.jobs].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        const latest = sorted[0] ? this.#jobDetail(sorted[0]) : null;
        return {
            exploreUrl: fengyueExploreUrl(FENGYUE_DEFAULT_RANKING),
            aibarStudioUrl: deriveAibarScriptStudioUrl(this.#config?.aibarUrl),
            rankings: [...FENGYUE_RANKINGS.entries()].map(([value, label]) => ({
                value,
                label,
                url: fengyueExploreUrl(value),
            })),
            latestJob: latest,
            recentJobs: sorted.slice(0, 10).map(job => this.#jobSummary(job)),
        };
    }

    async trigger(body = {}) {
        const trigger = normalizeTriggerInput(body);
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const active = state.jobs.find(j => (
                ['queued', 'scanning'].includes(j.status)
                || j.workflowStatus === 'importing'
            ));
            if (active) {
                throw httpError(`已有风月搬运任务正在运行 (${active.id})`, 409);
            }
            const id = fengyueJobId(now, state.jobs);
            const job = {
                id,
                source: 'fengyue',
                dateKey: dateKeyInShanghai(new Date(now)),
                ranking: trigger.ranking,
                rankingLabel: trigger.rankingLabel,
                exploreUrl: trigger.exploreUrl,
                limit: trigger.limit,
                status: 'queued',
                workflowStatus: '',
                workflowMessage: '',
                workerId: '',
                error: '',
                rawCandidates: [],
                candidates: [],
                dedupedImportedCount: 0,
                importRequest: null,
                importItems: {},
                createdAt: now,
                updatedAt: now,
            };
            state.jobs.push(job);
            return this.#jobDetail(job);
        });
    }

    async claim(jobId, workerId) {
        const cleanWorker = cleanText(workerId, 'workerId', 120, { allowEmpty: false });
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (!['queued', 'scanning'].includes(job.status)) {
                throw httpError(`任务状态不支持 claim: ${job.status}`, 409);
            }
            job.status = 'scanning';
            job.workerId = cleanWorker;
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async recordCandidates(jobId, body = {}) {
        if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.candidates)) {
            throw httpError('candidates 必须是数组');
        }
        if (body.candidates.length > 200) {
            throw httpError('单批上报 candidates 不能超过 200 项');
        }
        const incoming = body.candidates.map((c, idx) => normalizeCandidate(c, idx));
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (!['queued', 'scanning'].includes(job.status)) {
                throw httpError(`任务状态不支持上报候选: ${job.status}`, 409);
            }
            job.status = 'scanning';
            const byId = new Map((job.rawCandidates || []).map(item => [item.appId, item]));
            for (const candidate of incoming) {
                const prev = byId.get(candidate.appId);
                if (!prev) {
                    byId.set(candidate.appId, candidate);
                } else {
                    byId.set(candidate.appId, {
                        ...prev,
                        ...candidate,
                        rank: Math.min(prev.rank, candidate.rank),
                        tags: [...new Set([...(prev.tags || []), ...(candidate.tags || [])])].slice(0, 24),
                    });
                }
            }
            job.rawCandidates = [...byId.values()];
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async complete(jobId) {
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (!['queued', 'scanning'].includes(job.status)) {
                throw httpError(`任务状态不支持 complete: ${job.status}`, 409);
            }
            const importedBefore = new Set();
            const seenBefore = new Set();
            for (const oldJob of state.jobs) {
                if (oldJob.id === job.id) continue;
                for (const c of oldJob.candidates || []) {
                    seenBefore.add(c.appId);
                }
                for (const [appId, item] of Object.entries(oldJob.importItems || {})) {
                    if (item?.state === 'imported') importedBefore.add(appId);
                }
            }

            const sortedRaw = [...(job.rawCandidates || [])].sort((a, b) => a.rank - b.rank);
            let dedupedImportedCount = 0;
            const filtered = [];
            for (const item of sortedRaw) {
                if (importedBefore.has(item.appId)) {
                    dedupedImportedCount += 1;
                    continue;
                }
                filtered.push({
                    ...item,
                    previouslySeen: seenBefore.has(item.appId),
                });
                if (filtered.length >= job.limit) break;
            }

            job.dedupedImportedCount = dedupedImportedCount;
            job.candidates = filtered;
            if (!filtered.length) {
                job.status = 'empty';
                job.workflowStatus = '';
            } else {
                job.status = 'delivered';
                job.workflowStatus = 'waiting-selection';
            }
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async requestImport(jobId, body = {}) {
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw httpError('importRequest 格式无效');
        }
        if (!Array.isArray(body.appIds) || !body.appIds.length || body.appIds.length > 100) {
            throw httpError('请选择 1 到 100 个待搬运的互动剧本');
        }
        const appIds = body.appIds.map((id, i) => {
            const clean = cleanText(id, `appIds[${i}]`, 120, { allowEmpty: false });
            if (!APP_ID_PATTERN.test(clean)) throw httpError(`appIds[${i}] 无效`);
            return clean;
        });
        if (new Set(appIds).size !== appIds.length) {
            throw httpError('appIds 包含重复项');
        }
        const preset = normalizePreset(body.preset);
        const now = iso(this.#clock);

        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (job.status !== 'delivered') {
                throw httpError('只有榜单同步完成的任务才能发起搬运', 409);
            }
            if (job.workflowStatus === 'importing') {
                throw httpError('该任务正在搬运中', 409);
            }
            const validIds = new Set((job.candidates || []).map(c => c.appId));
            for (const id of appIds) {
                if (!validIds.has(id)) throw httpError(`appId 不在当前榜单候选内: ${id}`);
            }

            job.importRequest = {
                requestedAt: now,
                appIds,
                preset,
            };
            const nextItems = { ...(job.importItems || {}) };
            for (const id of appIds) {
                if (nextItems[id]?.state === 'imported') continue;
                nextItems[id] = {
                    state: 'pending',
                    message: '',
                    workId: '',
                    storyId: '',
                    updatedAt: now,
                };
            }
            job.importItems = nextItems;
            job.workflowStatus = 'importing';
            job.workflowMessage = '';
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async resumeImport(jobId) {
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (job.status !== 'delivered' || !job.importRequest?.appIds?.length) {
                throw httpError('没有可恢复的搬运请求', 409);
            }
            const remaining = job.importRequest.appIds.filter((id) => {
                const st = job.importItems?.[id]?.state || 'pending';
                return !['imported', 'skipped'].includes(st);
            });
            if (!remaining.length) {
                throw httpError('所选剧本已全部处理完毕', 409);
            }
            for (const id of remaining) {
                if (job.importItems[id]?.state === 'importing') {
                    job.importItems[id].state = 'pending';
                    job.importItems[id].updatedAt = now;
                }
            }
            job.workflowStatus = 'importing';
            job.workflowMessage = '已恢复搬运剩余项目';
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async updateWorkflow(jobId, body = {}) {
        const wfState = cleanText(body?.state, 'workflow.state', 40, { allowEmpty: false });
        if (!WORKFLOW_STATES.has(wfState)) throw httpError('workflow.state 无效');
        const message = cleanText(body?.message ?? '', 'workflow.message', 500);
        const now = iso(this.#clock);

        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (wfState === 'complete' && job.importRequest?.appIds?.length) {
                const unfinished = job.importRequest.appIds.some((id) => !TERMINAL_ITEM_STATES.has(job.importItems?.[id]?.state));
                if (unfinished) {
                    throw httpError('仍有已选剧本未进入终态，不能标记为 complete', 409);
                }
            }
            job.workflowStatus = wfState;
            job.workflowMessage = message;
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async updateImportItem(jobId, item = {}) {
        return this.updateImportItems(jobId, { items: [item] });
    }

    async updateImportItems(jobId, body = {}) {
        const list = Array.isArray(body) ? body : body?.items;
        if (!Array.isArray(list) || !list.length || list.length > 100) {
            throw httpError('importItems 必须包含 1 到 100 项');
        }
        const normalizedList = list.map((raw, idx) => {
            const appId = cleanText(raw?.appId, `items[${idx}].appId`, 120, { allowEmpty: false });
            const itemState = cleanText(raw?.state, `items[${idx}].state`, 32, { allowEmpty: false });
            if (!ITEM_STATES.has(itemState) || itemState === 'pending') {
                throw httpError(`items[${idx}].state 无效`);
            }
            const message = cleanText(raw?.message ?? '', `items[${idx}].message`, 500);
            assertImportableContent(itemState, message);
            const workId = cleanText(raw?.workId ?? '', `items[${idx}].workId`, 120);
            const storyId = cleanText(raw?.storyId ?? '', `items[${idx}].storyId`, 120);
            return { appId, state: itemState, message, workId, storyId };
        });

        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            if (!job.importRequest?.appIds?.length) {
                throw httpError('当前任务尚未发起搬运请求', 409);
            }
            const allowedIds = new Set(job.importRequest.appIds);
            for (const entry of normalizedList) {
                if (!allowedIds.has(entry.appId)) {
                    throw httpError(`appId 未包含在本次搬运请求中: ${entry.appId}`);
                }
                job.importItems[entry.appId] = {
                    state: entry.state,
                    message: entry.message,
                    workId: entry.workId,
                    storyId: entry.storyId,
                    updatedAt: now,
                };
            }
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    async fail(jobId, errorMessage) {
        const message = cleanText(errorMessage, 'error', 500, { allowEmpty: false });
        const now = iso(this.#clock);
        return this.#store.update((state) => {
            const job = this.#requireMutableJob(state, jobId);
            job.status = 'failed';
            job.error = message;
            job.updatedAt = now;
            return this.#jobDetail(job);
        });
    }

    #requireMutableJob(state, jobId) {
        const job = state.jobs.find(item => item.id === jobId);
        if (!job) throw httpError(`Fengyue job not found: ${jobId}`, 404);
        return job;
    }

    #jobSummary(job) {
        const requestedIds = job.importRequest?.appIds || [];
        let importedCount = 0;
        let failedCount = 0;
        let pendingCount = 0;
        for (const id of requestedIds) {
            const st = job.importItems?.[id]?.state || 'pending';
            if (st === 'imported') importedCount += 1;
            else if (st === 'failed') failedCount += 1;
            else if (st === 'pending' || st === 'importing') pendingCount += 1;
        }
        return {
            id: job.id,
            source: 'fengyue',
            dateKey: job.dateKey,
            ranking: job.ranking,
            rankingLabel: job.rankingLabel,
            exploreUrl: job.exploreUrl,
            limit: job.limit,
            status: job.status,
            workflowStatus: job.workflowStatus || '',
            workflowMessage: job.workflowMessage || '',
            error: job.error || '',
            candidateCount: (job.candidates || []).length,
            dedupedImportedCount: job.dedupedImportedCount || 0,
            importRequestedCount: requestedIds.length,
            importedCount,
            failedCount,
            pendingCount,
            preset: job.importRequest?.preset || null,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
        };
    }

    #jobDetail(job) {
        return {
            ...this.#jobSummary(job),
            candidates: (job.candidates || []).map(item => ({
                ...item,
                outcome: job.importItems?.[item.appId] || null,
            })),
            importRequest: job.importRequest || null,
            importItems: job.importItems || {},
        };
    }
}
