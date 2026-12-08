import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';

import { CodexWorkerLauncher, workerPrompt } from '../src/worker-launcher.js';
import { recordProvenanceConsent } from '../src/provenance.js';

function fakeChild() {
    const child = new EventEmitter();
    child.input = '';
    child.stdin = new Writable({
        write(chunk, _encoding, callback) {
            child.input += chunk.toString();
            callback();
        },
    });
    child.stderr = new PassThrough();
    child.kill = signal => child.emit('close', null, signal);
    return child;
}

function fixture(job = { id: 'manual-20260807090000000', status: 'delivered', workflowStatus: 'waiting-selection' }) {
    const calls = { reports: [], clears: [], failures: [], workflows: [], spawns: [] };
    const service = {
        reportWorker(value) {
            calls.reports.push(value);
            return { ...value, online: true };
        },
        clearWorker(jobId) {
            calls.clears.push(jobId);
            return { online: false, state: 'offline' };
        },
        getJob() {
            return job;
        },
        async fail(jobId, message) {
            calls.failures.push({ jobId, message });
        },
        async updateWorkflow(jobId, value) {
            calls.workflows.push({ jobId, ...value });
        },
    };
    let child;
    const launcher = new CodexWorkerLauncher({
        service,
        workspaceDirectory: '/workspace/AIBAR',
        aibarUrl: 'https://aibar.example/aibar/#/hub?source=discord',
        codexCommand: '/Applications/ChatGPT.app/Contents/Resources/codex',
        spawnProcess(command, args, options) {
            child = fakeChild();
            calls.spawns.push({ command, args, options });
            queueMicrotask(() => child.emit('spawn'));
            return child;
        },
    });
    return { launcher, calls, get child() { return child; } };
}

test('the dashboard launcher starts one ephemeral Codex process only after an explicit action', async () => {
    const state = fixture();
    assert.equal(state.launcher.isBusy(), false);
    assert.deepEqual(state.calls.spawns, []);

    await state.launcher.launch('manual-20260807090000000', 'sync');
    assert.equal(state.launcher.isBusy(), true);
    assert.equal(state.calls.spawns.length, 1);
    assert.equal(state.calls.spawns[0].command, '/Applications/ChatGPT.app/Contents/Resources/codex');
    assert.deepEqual(state.calls.spawns[0].args.slice(0, 3), ['exec', '--ephemeral', '--color']);
    assert.equal(state.calls.spawns[0].args.includes('--approve-for-me'), true);
    assert.equal(state.calls.spawns[0].args.includes('--sandbox'), false);
    assert.equal(state.calls.spawns[0].options.stdio[1], 'ignore');
    assert.match(state.child.input, /jobId=manual-20260807090000000/);
    assert.match(state.child.input, /node discord-import-service\/src\/client\.js get/);
    assert.match(state.child.input, /不要等待“发布已选”/);
    assert.doesNotMatch(state.child.input, /Authorization:/);
    await assert.rejects(
        state.launcher.launch('manual-20260807090000001', 'sync'),
        /正在处理另一项任务/,
    );

    state.child.emit('close', 0, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.launcher.isBusy(), false);
    assert.deepEqual(state.calls.clears, ['manual-20260807090000000']);
    assert.deepEqual(state.calls.failures, []);
});

test('an incomplete one-shot process leaves a recoverable failure instead of polling forever', async () => {
    const job = { id: 'manual-20260807090000002', status: 'scanning', workflowStatus: '' };
    const state = fixture(job);
    await state.launcher.launch(job.id, 'sync');
    state.child.emit('close', 1, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.calls.failures.length, 1);
    assert.match(state.calls.failures[0].message, /未完成同步/);
});

test('public-publish prompts are one-shot and never wait for future requests', () => {
    const prompt = workerPrompt(
        '/workspace/AIBAR',
        'https://aibar.example/aibar/#/hub?source=discord',
        'manual-20260807090000003',
        'import',
    );
    assert.match(prompt, /只处理 importItems/);
    assert.match(prompt, /不要等待新的请求/);
    assert.match(prompt, /不得读取、复制、输出或保存/);
    assert.match(prompt, /https:\/\/aibar\.example\/aibar\/#\/hub\?source=discord/);
    assert.match(prompt, /不得擅自换到其他实例/);
    assert.match(prompt, /R18 卡只导入、不试玩/);
    assert.match(prompt, /成年人的色情、NSFW、R18 角色卡必须下载并发布/);
    assert.match(prompt, /未满 18 岁/);
    assert.doesNotMatch(prompt, /已有内容限制和自动审批仍须遵守/);
    // 下载交互串行；采集与发布重叠，结果写回后才可覆盖页面。
    assert.match(prompt, /阶段A（收集 CDN 链接）/);
    assert.match(prompt, /严禁并行发起多个 \/下载/);
    assert.match(prompt, /bot 在冷却，暂停 3 分钟/);
    assert.match(prompt, /discord-batch-input/);
    assert.match(prompt, /discord-batch-submit/);
    assert.match(prompt, /data-batch-state 变为 done/);
    assert.match(prompt, /发布上一批时继续在 Discord 收集下一批/);
    assert.match(prompt, /下一批内存缓冲最多 10 项/);
    assert.match(prompt, /全局 8 路附件并发/);
    assert.match(prompt, /不能先覆盖页面结果/);
    assert.match(prompt, /排空缓冲和在途批次/);
    assert.match(prompt, /import-items/);
    assert.match(prompt, /discordChannelId/);
    assert.match(prompt, /私人角色写入仅是.*内部暂存，不能算完成/);
});

test('stdin failures reject startup and clear the one-shot worker without an unhandled stream error', async () => {
    const state = fixture();
    state.launcher.spawnProcess = (command, args, options) => {
        const child = fakeChild();
        child.stdin.end = () => child.stdin.emit('error', new Error('closed pipe'));
        state.calls.spawns.push({ command, args, options });
        return child;
    };

    await assert.rejects(
        state.launcher.launch('manual-20260807090000004', 'sync'),
        /无法写入一次性 Worker 指令/,
    );
    assert.equal(state.launcher.isBusy(), false);
    assert.deepEqual(state.calls.clears, ['manual-20260807090000004']);
});

test('import workers receive the saved disclosure and exact scope, never an inferred grant', async () => {
    const target = 'https://aibar.example/aibar/#/hub?source=discord';
    const job = {
        id: 'manual-20260807090000000', status: 'delivered', workflowStatus: 'waiting-selection',
        importRequest: { cardIds: ['1478612237869519902'] }, importItems: {},
    };
    const absent = workerPrompt('/workspace', target, job.id, 'import', job);
    assert.match(absent, /尚无适用于目标实例的动态溯源公开授权/);
    assert.match(absent, /reasonCode=provenance-consent-required/);
    recordProvenanceConsent(job, target, '2026-08-06T02:00:00.000Z');
    const state = fixture(job);
    await state.launcher.launch(job.id, 'import');
    assert.match(state.child.input, /cardIds=\["1478612237869519902"\]/);
    assert.match(state.child.input, /我当前 Discord 账号 ID/);
    assert.match(state.child.input, /discord-card-file-input/);
    assert.match(state.child.input, /不得自动在控制台替用户勾选/);
    assert.match(state.child.input, /溯源授权不能解除未满 18 岁性内容的停止条件/);
    assert.doesNotMatch(state.child.input, /已有内容限制和自动审批仍须遵守/);
    state.child.emit('close', 0, null);
    const otherTarget = workerPrompt('/workspace', 'https://other.example/', job.id, 'import', job);
    assert.match(otherTarget, /尚无适用于目标实例/);
    const sync = workerPrompt('/workspace', target, job.id, 'sync', job);
    assert.doesNotMatch(sync, /用户已在本地控制台明确勾选/);
});

test('startup failures expose a safe diagnostic after stderr drains, including split chunks', async () => {
    const state = fixture();
    await state.launcher.launch('manual-20260807090000000', 'import');
    assert.equal(state.calls.spawns[0].options.stdio[2], 'pipe');
    state.child.stderr.write('Error: Permis');
    state.child.emit('exit', 1, null);
    assert.equal(state.launcher.isBusy(), true);
    state.child.stderr.write('sion denied (os error 13): /private/secret-token\n');
    state.child.stderr.write('Authorization: Bearer secret-token\nhttps://cdn.discordapp.com/file?signature=secret\n');
    state.child.emit('close', 1, null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.launcher.isBusy(), false);
    assert.equal(state.calls.workflows.length, 1);
    assert.match(state.calls.workflows[0].message, /运行目录不可写或进程权限受限/);
    assert.doesNotMatch(JSON.stringify(state.calls.workflows), /secret|Authorization|cdn\.discordapp|\/private/);
});

test('unknown stderr stays private and an explicit workflow blocker is preserved', async () => {
    for (const blocked of [false, true]) {
        const state = fixture({ status: 'delivered', workflowStatus: blocked ? 'blocked' : 'importing' });
        await state.launcher.launch('manual-20260807090000000', 'import');
        state.child.stderr.write('Unexpected secret-card-content\n');
        state.child.emit('close', 1, null);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(state.calls.workflows.length, blocked ? 0 : 1);
        assert.doesNotMatch(JSON.stringify(state.calls.workflows), /secret-card-content/);
    }
});

test('MCP, authentication, quota and CLI failures receive fixed diagnostics', async () => {
    for (const [stderr, expected] of [
        ['Error: MCP server node_repl failed to initialize: secret', /浏览器 MCP 启动失败/],
        ['ERROR: 401 Unauthorized: secret', /Worker 认证失败/],
        ['Error: 429 rate limit: secret', /额度不足或请求受限/],
        ["error: unexpected argument '--secret'", /不支持当前启动参数/],
    ]) {
        const state = fixture();
        await state.launcher.launch('manual-20260807090000000', 'import');
        state.child.stderr.write(stderr);
        state.child.emit('close', 1, null);
        await new Promise(resolve => setImmediate(resolve));
        assert.match(state.calls.workflows[0].message, expected);
        assert.doesNotMatch(state.calls.workflows[0].message, /secret/);
    }
});

test('worker spawn strips unrelated host secrets from env and rejects unsafe job ids', async () => {
    const previousSecret = process.env.UNRELATED_HOST_SECRET;
    const previousDiscordToken = process.env.AIBAR_DISCORD_SERVICE_TOKEN;
    process.env.UNRELATED_HOST_SECRET = 'top-secret-host-key';
    process.env.AIBAR_DISCORD_SERVICE_TOKEN = 'a'.repeat(64);
    try {
        const state = fixture();
        await assert.rejects(
            state.launcher.launch('bad job\nid', 'sync'),
            /Invalid job id/,
        );
        await state.launcher.launch('manual-20260807090000000', 'sync');
        const spawnedEnv = state.calls.spawns[0].options.env;
        assert.equal(spawnedEnv.UNRELATED_HOST_SECRET, undefined);
        assert.equal(spawnedEnv.AIBAR_DISCORD_SERVICE_TOKEN, 'a'.repeat(64));
        state.child.emit('close', 0, null);
    } finally {
        if (previousSecret === undefined) delete process.env.UNRELATED_HOST_SECRET;
        else process.env.UNRELATED_HOST_SECRET = previousSecret;
        if (previousDiscordToken === undefined) delete process.env.AIBAR_DISCORD_SERVICE_TOKEN;
        else process.env.AIBAR_DISCORD_SERVICE_TOKEN = previousDiscordToken;
    }
});
