import http from 'node:http';

export const DEFAULT_BROWSER_CDP_URL = 'http://127.0.0.1:9223';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function normalizeBrowserEndpoint(value = DEFAULT_BROWSER_CDP_URL) {
    const endpoint = new URL(value);
    if (endpoint.protocol !== 'http:' || !LOOPBACK_HOSTS.has(endpoint.hostname)
        || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
        throw new Error('AIBAR_DISCORD_BROWSER_CDP_URL must be a loopback HTTP origin');
    }
    return endpoint.origin;
}

// 只探测浏览器版本，不读取页面、会话或凭据，也不启动浏览器/Worker。
export async function assertBrowserAvailable(endpoint = DEFAULT_BROWSER_CDP_URL, { timeoutMs = 2000 } = {}) {
    const origin = normalizeBrowserEndpoint(endpoint);
    try {
        await new Promise((resolve, reject) => {
            const request = http.get(new URL('/json/version', origin), response => {
                let size = 0;
                const chunks = [];
                response.on('error', reject);
                if (response.statusCode !== 200) {
                    request.destroy(new Error('Browser version unavailable'));
                    return;
                }
                response.on('data', chunk => {
                    size += chunk.length;
                    if (size > 64 * 1024) request.destroy(new Error('Browser version response too large'));
                    else chunks.push(chunk);
                });
                response.on('end', () => {
                    try {
                        const version = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                        const websocket = new URL(version.webSocketDebuggerUrl);
                        if (!version.Browser || websocket.protocol !== 'ws:'
                            || !LOOPBACK_HOSTS.has(websocket.hostname) || websocket.username || websocket.password
                            || websocket.port !== new URL(origin).port
                            || !websocket.pathname.startsWith('/devtools/browser/')) {
                            throw new Error('Not a local browser endpoint');
                        }
                        resolve();
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            // 总超时也覆盖持续返回少量数据的响应；直接 HTTP 请求不经过外部代理。
            const timer = setTimeout(() => request.destroy(new Error('Browser connection timed out')), timeoutMs);
            request.once('error', reject);
            request.once('close', () => clearTimeout(timer));
        });
    } catch {
        const error = new Error(`无法连接可见 Chrome（${origin}）。请启动专用浏览器并确认 Discord 已登录，再重试；浏览器连接地址需与 Worker MCP 配置一致。`);
        error.statusCode = 503;
        throw error;
    }
}
