import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { assertBrowserAvailable, normalizeBrowserEndpoint } from '../src/browser.js';

async function endpoint(context, handler) {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    context.after(() => {
        server.closeAllConnections();
        return new Promise(resolve => server.close(resolve));
    });
    return `http://127.0.0.1:${server.address().port}`;
}

test('browser endpoints must be local HTTP origins without credentials or URL data', () => {
    assert.equal(normalizeBrowserEndpoint(), 'http://127.0.0.1:9223');
    assert.equal(normalizeBrowserEndpoint('http://[::1]:9223/'), 'http://[::1]:9223');
    for (const value of ['https://example.com', 'http://192.168.1.2:9223', 'http://user:secret@localhost:9223',
        'http://localhost:9223/private', 'http://localhost:9223/?token=secret', 'http://localhost:9223/#secret']) {
        assert.throws(() => normalizeBrowserEndpoint(value), /loopback HTTP origin/);
    }
});

test('browser preflight reads only version metadata and requires a local browser websocket', async context => {
    const paths = [];
    const origin = await endpoint(context, (req, res) => {
        paths.push(req.url);
        res.end(JSON.stringify({ Browser: 'Chrome/155', webSocketDebuggerUrl: origin.replace('http:', 'ws:') + '/devtools/browser/test' }));
    });
    await assertBrowserAvailable(origin);
    assert.deepEqual(paths, ['/json/version']);
});

test('a closed browser reports an actionable 503 without disclosing raw errors', async context => {
    const origin = await endpoint(context, (_req, res) => res.end());
    // 使用不监听的端口复现现场 ECONNREFUSED。
    const closed = http.createServer();
    await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
    const port = closed.address().port;
    await new Promise(resolve => closed.close(resolve));
    await assert.rejects(assertBrowserAvailable(`http://127.0.0.1:${port}`), error => {
        assert.equal(error.statusCode, 503);
        assert.match(error.message, /启动专用浏览器/);
        assert.doesNotMatch(error.message, /ECONNREFUSED|stack/);
        return true;
    });
    await assert.rejects(assertBrowserAvailable(origin), { statusCode: 503 });
});

test('unrelated servers, remote websocket URLs and redirects never pass preflight', async context => {
    let body = { ok: true };
    let status = 200;
    const origin = await endpoint(context, (_req, res) => {
        res.writeHead(status, { Location: 'https://example.com/?secret=do-not-expose' });
        res.end(JSON.stringify(body));
    });
    for (const value of [{ ok: true }, { Browser: 'Chrome', webSocketDebuggerUrl: 'ws://example.com/devtools/browser/secret' },
        { Browser: 'Chrome', webSocketDebuggerUrl: origin.replace('http:', 'ws:') + '/unrelated' }]) {
        body = value;
        await assert.rejects(assertBrowserAvailable(origin), { statusCode: 503 });
    }
    status = 302;
    await assert.rejects(assertBrowserAvailable(origin), error => error.statusCode === 503 && !error.message.includes('secret'));
});

test('preflight bounds response size and total wait time', async context => {
    let slow = false;
    const origin = await endpoint(context, (_req, res) => {
        if (slow) res.write('{');
        else res.end('x'.repeat(65537));
    });
    await assert.rejects(assertBrowserAvailable(origin), { statusCode: 503 });
    slow = true;
    await assert.rejects(assertBrowserAvailable(origin, { timeoutMs: 30 }), { statusCode: 503 });
});
