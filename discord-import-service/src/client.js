import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { serviceTokenPath } from './auth.js';

const serviceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = process.env.AIBAR_DISCORD_SERVICE_URL || 'http://127.0.0.1:4317';
const [command = 'latest', ...args] = process.argv.slice(2);

async function serviceToken() {
    const envToken = process.env.AIBAR_DISCORD_SERVICE_TOKEN;
    if (envToken) return envToken.trim();
    const dataDirectory = path.resolve(process.env.AIBAR_DISCORD_SERVICE_DATA || path.join(serviceRoot, 'data'));
    try {
        return (await fs.readFile(serviceTokenPath(dataDirectory), 'utf8')).trim();
    } catch {
        throw new Error('Service token not found; start the service once or set AIBAR_DISCORD_SERVICE_TOKEN');
    }
}

async function request(method, pathname, body) {
    const response = await fetch(new URL(pathname, baseUrl), {
        method,
        headers: {
            Authorization: `Bearer ${await serviceToken()}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
}

async function fileBody(filePath) {
    if (!filePath) throw new Error('A JSON file path is required');
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

function required(value, label) {
    if (!value) throw new Error(`${label} is required`);
    return value;
}

let result;
if (command === 'latest') {
    result = await request('GET', '/api/v1/jobs/latest');
} else if (command === 'get') {
    result = await request('GET', `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}`);
} else if (command === 'list') {
    result = await request('GET', '/api/v1/jobs');
} else if (command === 'dashboard') {
    result = { url: new URL('/', baseUrl).toString() };
} else if (command === 'claim') {
    result = await request('POST', `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/claim`, {
        workerId: required(args[1], 'workerId'),
    });
} else if (command === 'catalog' || command === 'pass') {
    const action = command === 'pass' ? 'passes' : 'catalog';
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/${action}`,
        await fileBody(args[1]),
    );
} else if (command === 'complete') {
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/complete`,
        {},
    );
} else if (command === 'delivered') {
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/delivered`,
        { batchId: required(args[1], 'batchId') },
    );
} else if (command === 'workflow') {
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/workflow`,
        {
            state: required(args[1], 'state'),
            ...(args[2] ? { message: args.slice(2).join(' ') } : {}),
        },
    );
} else if (command === 'import-item') {
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/import-item`,
        {
            cardId: required(args[1], 'cardId'),
            state: required(args[2], 'state'),
            ...(args[3] ? { message: args.slice(3).join(' ') } : {}),
        },
    );
} else if (command === 'import-items') {
    result = await request(
        'POST',
        `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/import-items`,
        await fileBody(args[1]),
    );
} else if (command === 'verify-item') {
    result = await request('POST', `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/verify-item`, await fileBody(args[1]));
} else if (command === 'manifest') {
    result = await request('GET', `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/manifest`);
} else if (command === 'fail') {
    result = await request('POST', `/api/v1/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/fail`, {
        error: required(args.slice(1).join(' '), 'error'),
    });
} else if (command === 'progress') {
    // progress <jobId> <state> <done> <total> [label...]：带进度的心跳，控制台渲染进度条
    result = await request('POST', '/api/v1/worker/heartbeat', {
        workerId: 'codex-browser',
        state: required(args[1], 'state'),
        jobId: required(args[0], 'jobId'),
        progress: {
            done: Number(required(args[2], 'done')),
            total: Number(required(args[3], 'total')),
            ...(args[4] ? { label: args.slice(4).join(' ') } : {}),
        },
    });
} else if (command === 'heartbeat') {
    result = await request('POST', '/api/v1/worker/heartbeat', {
        workerId: required(args[0], 'workerId'),
        state: required(args[1], 'state'),
        ...(args[2] ? { jobId: args[2] } : {}),
        ...(args[3] ? { message: args.slice(3).join(' ') } : {}),
    });
} else if (command === 'fengyue-latest') {
    result = await request('GET', '/api/v1/fengyue/jobs/latest');
} else if (command === 'fengyue-list') {
    result = await request('GET', '/api/v1/fengyue/jobs');
} else if (command === 'fengyue-get') {
    result = await request('GET', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}`);
} else if (command === 'fengyue-claim') {
    result = await request('POST', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/claim`, {
        workerId: required(args[1], 'workerId'),
    });
} else if (command === 'fengyue-candidates') {
    result = await request(
        'POST',
        `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/candidates`,
        await fileBody(args[1]),
    );
} else if (command === 'fengyue-complete') {
    result = await request('POST', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/complete`, {});
} else if (command === 'fengyue-workflow') {
    result = await request('POST', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/workflow`, {
        state: required(args[1], 'state'),
        ...(args[2] ? { message: args.slice(2).join(' ') } : {}),
    });
} else if (command === 'fengyue-import-item') {
    result = await request('POST', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/import-item`, {
        appId: required(args[1], 'appId'),
        state: required(args[2], 'state'),
        ...(args[3] ? { message: args.slice(3).join(' ') } : {}),
    });
} else if (command === 'fengyue-import-items') {
    result = await request(
        'POST',
        `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/import-items`,
        await fileBody(args[1]),
    );
} else if (command === 'fengyue-fail') {
    result = await request('POST', `/api/v1/fengyue/jobs/${encodeURIComponent(required(args[0], 'jobId'))}/fail`, {
        error: required(args.slice(1).join(' '), 'error'),
    });
} else {
    throw new Error(`Unknown command: ${command}`);
}

console.log(JSON.stringify(result, null, 2));
