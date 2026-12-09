import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DISCORD_SOURCES } from '../src/config.js';
import { FengyueImportService, deriveAibarScriptStudioUrl, fengyueExploreUrl } from '../src/fengyue.js';
import { createHttpServer } from '../src/http.js';
import { JsonStateStore } from '../src/store.js';
import { workerPrompt } from '../src/worker-launcher.js';

async function listen(server) {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    return `http://127.0.0.1:${addr.port}`;
}

test('FengyueImportService normalizes daily_rank candidates, strips sensitive URL params, dedupes imported apps, and manages presets + resume', async (context) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aibar-fengyue-service-'));
    context.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const store = new JsonStateStore(path.join(tmpDir, 'fengyue-state.json'));
    const fy = new FengyueImportService({
        store,
        config: { aibarUrl: 'https://aibar.peakstar88.store/aibar/#/hub?source=discord' },
    });
    await fy.initialize();

    assert.equal(
        fengyueExploreUrl('daily_rank'),
        'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
    );
    assert.equal(
        deriveAibarScriptStudioUrl('https://aibar.peakstar88.store/aibar/#/hub?source=discord'),
        'https://aibar.peakstar88.store/aibar/#/import/script?mode=batch',
    );

    const job1 = await fy.trigger({ ranking: 'daily_rank', limit: 10 });
    assert.equal(job1.status, 'queued');
    assert.equal(job1.exploreUrl, 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple');

    await fy.claim(job1.id, 'codex-browser');
    await fy.recordCandidates(job1.id, {
        candidates: [
            {
                appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
                title: '亚朵｜双人互动大厅',
                authorName: '风月作者',
                sourceUrl: 'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a?session_token=secret#hash',
                summary: '两位常驻联系人的互动大厅',
                tags: ['都市', '多角色'],
                rank: 1,
                heatText: '9.8k',
            },
            {
                appId: '2bd4e5fd-7d79-4dd4-a3f3-d9581110c81b',
                title: '雾港深夜委托所',
                sourceUrl: 'https://aifuck.cc/zh/explore/apps?id=2bd4e5fd-7d79-4dd4-a3f3-d9581110c81b',
                tags: ['悬疑'],
                rank: 2,
            },
        ],
    });

    const completed1 = await fy.complete(job1.id);
    assert.equal(completed1.status, 'delivered');
    assert.equal(completed1.workflowStatus, 'waiting-selection');
    assert.equal(completed1.candidates.length, 2);
    assert.equal(
        completed1.candidates[0].sourceUrl,
        'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    );

    const requested = await fy.requestImport(job1.id, {
        appIds: ['1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a', '2bd4e5fd-7d79-4dd4-a3f3-d9581110c81b'],
        preset: {
            structureMode: 'full_bundle',
            contentTone: 'original_adult',
            publishToCommunity: true,
        },
    });
    assert.equal(requested.workflowStatus, 'importing');

    // 第1项成功，第2项失败 -> 模拟受阻后恢复
    await fy.updateImportItems(job1.id, {
        items: [
            { appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a', state: 'imported', workId: 'work-1', storyId: 'story-1', message: '已发布 v1' },
            { appId: '2bd4e5fd-7d79-4dd4-a3f3-d9581110c81b', state: 'failed', message: '页面加载超时' },
        ],
    });
    await fy.updateWorkflow(job1.id, { state: 'blocked', message: '网络波动中断' });

    const resumed = await fy.resumeImport(job1.id);
    assert.equal(resumed.workflowStatus, 'importing');
    await fy.updateImportItem(job1.id, {
        appId: '2bd4e5fd-7d79-4dd4-a3f3-d9581110c81b',
        state: 'imported',
        workId: 'work-2',
        storyId: 'story-2',
    });
    const done1 = await fy.updateWorkflow(job1.id, { state: 'complete' });
    assert.equal(done1.importedCount, 2);

    // 下一轮日榜同步自动硬去重已成功搬运过的 appId
    const job2 = await fy.trigger({ ranking: 'daily_rank', limit: 10 });
    await fy.recordCandidates(job2.id, {
        candidates: [
            {
                appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
                title: '亚朵｜双人互动大厅',
                sourceUrl: 'https://aifuck.cc/zh/explore/apps',
                rank: 1,
            },
            {
                appId: '3cd4e5fd-7d79-4dd4-a3f3-d9581110c81c',
                title: '新上榜互动剧本',
                sourceUrl: 'https://aifuck.cc/zh/explore/apps',
                rank: 2,
            },
        ],
    });
    const completed2 = await fy.complete(job2.id);
    assert.equal(completed2.dedupedImportedCount, 1);
    assert.equal(completed2.candidates.length, 1);
    assert.equal(completed2.candidates[0].appId, '3cd4e5fd-7d79-4dd4-a3f3-d9581110c81c');
});

test('HTTP server exposes Fengyue dashboard & bearer-protected worker routes and generates valid worker prompts', async (context) => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aibar-fengyue-http-'));
    context.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const fy = new FengyueImportService({
        store: new JsonStateStore(path.join(tmpDir, 'fengyue-state.json')),
        config: { aibarUrl: 'http://127.0.0.1:8001/aibar/#/hub?source=discord' },
    });
    await fy.initialize();

    const discordStub = {
        dashboardSnapshot: () => ({ latestJob: null, jobs: [], cards: [], worker: { online: false, state: 'offline' } }),
        reportWorker: (v) => v,
    };
    const launched = [];
    const launcher = new EventEmitter();
    launcher.assertAvailable = () => {};
    launcher.status = () => ({ busy: false, jobId: '', phase: '' });
    launcher.launch = async (jobId, phase) => { launched.push({ jobId, phase }); };

    const token = 't'.repeat(40);
    const server = createHttpServer(discordStub, {
        host: '127.0.0.1',
        port: 4317,
        token,
        sources: DISCORD_SOURCES,
        aibarUrl: 'http://127.0.0.1:8001/aibar/#/hub?source=discord',
    }, launcher, {
        checkBrowser: async () => ({ ok: true }),
        fengyueService: fy,
    });
    context.after(() => new Promise(resolve => server.close(resolve)));
    const baseUrl = await listen(server);

    // 1. 控制台触发风月日榜同步
    const trigRes = await fetch(`${baseUrl}/api/v1/dashboard/fengyue/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ranking: 'daily_rank', limit: 20 }),
    });
    assert.equal(trigRes.status, 201);
    const createdJob = await trigRes.json();
    assert.deepEqual(launched, [{ jobId: createdJob.id, phase: 'fengyue-sync' }]);

    // 2. Worker 接口需要 Bearer Token
    const unauth = await fetch(`${baseUrl}/api/v1/fengyue/jobs/${createdJob.id}`);
    assert.equal(unauth.status, 401);

    const authHeaders = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
    };
    assert.equal((await fetch(`${baseUrl}/api/v1/fengyue/jobs/${createdJob.id}/claim`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ workerId: 'codex-browser' }),
    })).status, 200);

    assert.equal((await fetch(`${baseUrl}/api/v1/fengyue/jobs/${createdJob.id}/candidates`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
            candidates: [{
                appId: 'app-daily-1',
                title: '日榜第一互动剧本',
                sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
                rank: 1,
            }],
        }),
    })).status, 200);

    assert.equal((await fetch(`${baseUrl}/api/v1/fengyue/jobs/${createdJob.id}/complete`, {
        method: 'POST',
        headers: authHeaders,
        body: '{}',
    })).status, 200);

    // 3. 控制台勾选并发起搬运
    const reqRes = await fetch(`${baseUrl}/api/v1/dashboard/fengyue/jobs/${createdJob.id}/import-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            appIds: ['app-daily-1'],
            preset: { structureMode: 'full_bundle', contentTone: 'campus_daily', publishToCommunity: true },
        }),
    });
    assert.equal(reqRes.status, 200);
    assert.equal(launched.length, 2);
    assert.deepEqual(launched[1], { jobId: createdJob.id, phase: 'fengyue-import' });

    const jobDetail = fy.getJob(createdJob.id);
    const syncPrompt = workerPrompt('/workspace/AIBAR', 'http://127.0.0.1:8001/aibar/#/hub?source=discord', createdJob.id, 'fengyue-sync', jobDetail);
    const importPrompt = workerPrompt('/workspace/AIBAR', 'http://127.0.0.1:8001/aibar/#/hub?source=discord', createdJob.id, 'fengyue-import', jobDetail);
    assert.match(syncPrompt, /fengyue-candidates/);
    assert.match(importPrompt, /script-bundle-batch-input/);
    assert.match(importPrompt, /contentTone=campus_daily/);
});
