let csrfToken = ''
let csrfBootPromise: Promise<string> | null = null
let csrfGeneration = 0

export async function bootCsrf(): Promise<string> {
  if (csrfBootPromise) return csrfBootPromise
  const generation = csrfGeneration
  const promise = (async () => {
    const r = await fetch('/csrf-token', { credentials: 'same-origin' })
    if (!r.ok) throw new ApiError(r.status, await r.text())
    const data = await r.json() as { token?: unknown }
    if (typeof data.token !== 'string' || !data.token) {
      throw new ApiError(r.status, 'Missing CSRF token')
    }
    if (generation !== csrfGeneration) {
      throw new ApiError(409, 'CSRF bootstrap was invalidated')
    }
    csrfToken = data.token
    return csrfToken
  })()
  csrfBootPromise = promise
  try {
    return await promise
  } finally {
    if (csrfBootPromise === promise) csrfBootPromise = null
  }
}

export function getCsrfToken(): string {
  return csrfToken
}

export function setCsrfToken(token: string): void {
  if (typeof token === 'string' && token) {
    csrfToken = token
  }
}

export function resetCsrfToken(): void {
  csrfGeneration += 1
  csrfToken = ''
  csrfBootPromise = null
}

const BARE_ENGLISH_HTTP_STATUS = new Set([
  'bad request',
  'unauthorized',
  'forbidden',
  'not found',
  'payload too large',
  'too many requests',
  'internal server error',
  'bad gateway',
  'service unavailable',
  'gateway timeout',
])

function isUnfriendlyRawBody(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) return true
  if (BARE_ENGLISH_HTTP_STATUS.has(trimmed.toLowerCase())) return true
  return false
}

function apiErrorBodyMessage(body: string, fallback: string): string {
  try {
    const parsed: unknown = JSON.parse(body)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback

    const envelope = parsed as Record<string, unknown>
    const envelopeError = envelope.error
    if (typeof envelopeError === 'string' && envelopeError) return envelopeError
    if (envelopeError && typeof envelopeError === 'object' && !Array.isArray(envelopeError)) {
      const nestedMessage = (envelopeError as Record<string, unknown>).message
      if (typeof nestedMessage === 'string' && nestedMessage) return nestedMessage
    }
    if (typeof envelope.message === 'string' && envelope.message) return envelope.message
  } catch {
    if (!isUnfriendlyRawBody(body)) return body.trim()
  }
  return fallback
}

export class ApiError extends Error {
  status: number
  body: string

  constructor(status: number, body: string) {
    super(apiErrorBodyMessage(body, `请求失败 (HTTP ${status})`))
    this.status = status
    this.body = body
  }
}

export function getApiErrorMessage(error: unknown, fallback = '请求失败'): string {
  if (error instanceof ApiError) {
    return error.message || fallback
  }
  return error instanceof Error && error.message ? error.message : fallback
}

function headers(extra?: Record<string, string>): Record<string, string> {
  return {
    ...extra,
    'X-CSRF-Token': csrfToken,
  }
}

function isLikelyCsrfFailure(body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed) return false
  return /csrf/i.test(trimmed)
}

let unauthorizedHandler: ((status: number, url: string, body: string) => void) | null = null

export function setUnauthorizedHandler(
  handler: ((status: number, url: string, body: string) => void) | null,
): void {
  unauthorizedHandler = handler
}

function isLikelySessionExpired(status: number, url: string, body: string): boolean {
  if (/^\/api\/(?:users\/login|aibar\/public\/)/.test(url)) return false
  if (status === 401) return true
  if (status === 403 && /unauthorized|not authenticated|login required|未登录/i.test(body)) {
    return true
  }
  return false
}

// 仅当 403 明确属于 CSRF token 失效或并发会话轮换时才重新引导并重试一次，避免普通未登录/无权限 403 造成双倍请求
async function doFetch(url: string, init: RequestInit, allowCsrfRetry = true): Promise<Response> {
  if (!csrfToken) await bootCsrf()
  const usedToken = csrfToken
  const usedGeneration = csrfGeneration
  const requestHeaders = new Headers(init.headers)
  requestHeaders.set('X-CSRF-Token', csrfToken)
  const r = await fetch(url, { credentials: 'same-origin', ...init, headers: requestHeaders })
  if (r.ok) return r

  const body = await r.text()
  const alreadyRefreshed = csrfGeneration !== usedGeneration || (!!csrfToken && csrfToken !== usedToken)
  if (r.status !== 403 || !allowCsrfRetry || (!alreadyRefreshed && !isLikelyCsrfFailure(body))) {
    if (isLikelySessionExpired(r.status, url, body)) {
      unauthorizedHandler?.(r.status, url, body)
    }
    throw new ApiError(r.status, body)
  }

  if (!alreadyRefreshed) resetCsrfToken()
  if (!csrfToken) {
    try {
      await bootCsrf()
    } catch {
      throw new ApiError(403, body)
    }
  }
  return doFetch(url, init, false)
}

function postJson(
  url: string,
  body: unknown,
  init?: { accept?: string; signal?: AbortSignal },
): Promise<Response> {
  return doFetch(url, {
    method: 'POST',
    headers: headers({
      'Content-Type': 'application/json',
      ...(init?.accept ? { Accept: init.accept } : {}),
    }),
    body: JSON.stringify(body),
    signal: init?.signal,
  })
}

async function parseByContentType<T>(r: Response): Promise<T> {
  const ct = (r.headers.get('content-type') || '').toLowerCase()
  if (ct.includes('json')) return r.json()
  const text = await r.text()
  if (ct.includes('text/html') || /^<!doctype\s+html/i.test(text.trim())) {
    throw new ApiError(502, JSON.stringify({ error: '服务网关返回了非预期页面，请刷新或稍后重试' }))
  }
  return text as T
}

export async function apiPost<T = unknown>(
  url: string,
  body: unknown = {},
  init?: { signal?: AbortSignal },
): Promise<T> {
  return parseByContentType<T>(await postJson(url, body, init))
}

export async function apiGet<T = unknown>(url: string, init?: { signal?: AbortSignal }): Promise<T> {
  return parseByContentType<T>(await doFetch(url, {
    method: 'GET',
    headers: headers(),
    signal: init?.signal,
  }))
}

export async function apiPostBlob(url: string, body: unknown = {}): Promise<Blob> {
  return (await postJson(url, body)).blob()
}

// GET 静态资源（如生成图片）也走 doFetch：复用 same-origin 凭据、403 时的 CSRF 重试与 ApiError 语义，
// 避免页面里出现绕过封装的裸 fetch
export async function apiGetBlob(url: string): Promise<Blob> {
  return (await doFetch(url, { method: 'GET', headers: headers() })).blob()
}

export async function apiPostForm<T = unknown>(url: string, formData: FormData): Promise<T> {
  const r = await doFetch(url, {
    method: 'POST',
    headers: headers(),
    body: formData,
    cache: 'no-cache',
  })
  return parseByContentType<T>(r)
}

// 流式请求的空闲上限：超过这个时间没有任何新数据就主动断开，避免永远挂着的“生成中”
const STREAM_IDLE_TIMEOUT_MS = 90_000

export async function* apiStream(
  url: string,
  body: unknown,
  signal?: AbortSignal,
): AsyncGenerator<Record<string, unknown>> {
  // 内部 controller 同时承载调用方的中断信号和空闲超时
  const streamController = new AbortController()
  const abortFromCaller = () => streamController.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) streamController.abort(signal.reason)
    else signal.addEventListener('abort', abortFromCaller, { once: true })
  }

  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimedOut = false
  const armIdleTimer = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      streamController.abort()
    }, STREAM_IDLE_TIMEOUT_MS)
  }
  const idleError = () =>
    new Error(`流式响应超过 ${Math.round(STREAM_IDLE_TIMEOUT_MS / 1000)} 秒没有新内容，已中断。请稍后重试或更换模型。`)

  let reader: ReadableStreamDefaultReader<string> | null = null
  try {
    armIdleTimer()

    let r: Response
    try {
      r = await postJson(
        url,
        { ...(body as Record<string, unknown>), stream: true },
        { accept: 'text/event-stream', signal: streamController.signal },
      )
    } catch (e) {
      if (idleTimedOut) throw idleError()
      throw e
    }
    if (!r.body) throw new ApiError(r.status, 'Empty stream response body')

    const contentType = r.headers.get('content-type') || ''
    if (contentType.includes('json')) {
      const data = await r.json()
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        yield data as Record<string, unknown>
      }
      return
    }

    reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    while (true) {
      let chunk: ReadableStreamReadResult<string>
      try {
        chunk = await reader.read()
      } catch (e) {
        if (idleTimedOut) throw idleError()
        throw e
      }
      if (chunk.done) break
      armIdleTimer()
      buf += chunk.value
      const events = buf.split(/\r?\n\r?\n/)
      buf = events.pop() || ''
      for (const event of events) {
        const parsed = parseSseFrame(event)
        if (parsed.done) return
        if (parsed.data) yield parsed.data
      }
    }

    if (buf.trim()) {
      const parsed = parseSseFrame(buf)
      if (parsed.done) return
      if (parsed.data) yield parsed.data
    }
  } finally {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal?.removeEventListener('abort', abortFromCaller)
    void reader?.cancel().catch(() => {})
  }
}

function parseSseFrame(frame: string): { done: boolean; data?: Record<string, unknown> } {
  const lines = frame.split(/\r?\n/)
  const dataLines = lines
    .map((line) => line.match(/^data:\s?(.*)$/)?.[1])
    .filter((line): line is string => line !== undefined)
  if (!dataLines.length) {
    const hasControlFields = lines.some((line) => /^(?:event|id|retry):|^:/.test(line.trim()))
    if (hasControlFields) return { done: false }
  }
  const raw = (dataLines.length ? dataLines.join('\n') : frame).trim()
  if (!raw || raw.startsWith(':')) return { done: false }
  if (raw === '[DONE]') return { done: true }

  try {
    const data = JSON.parse(raw)
    return data && typeof data === 'object' && !Array.isArray(data)
      ? { done: false, data: data as Record<string, unknown> }
      : { done: false }
  } catch {
    console.warn('Skipped malformed SSE frame:', raw.slice(0, 200))
    return { done: false }
  }
}
