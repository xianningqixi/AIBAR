// 从 LLM 输出中提取 JSON 对象的共享助手。
// LLM 常见的三种包装都要容忍：Markdown 围栏、前后散文、以及散文里出现的杂散花括号（如 {{char}}/{{user}} 宏）。
// 做法：先剥除外层围栏（匹配最后一个闭合 ```，防止 JSON 字符串内部包含代码块时被截断），
// 再从每个 '{' 起点做字符串感知的括号平衡扫描，回退支持原始文本扫描。

const MAX_CANDIDATE_STARTS = 32

function stripOuterFence(text: string): string {
  const body = text.trim()
  const openMatch = body.match(/```(?:json)?\s*/i)
  if (!openMatch || openMatch.index === undefined) return body
  const contentStart = openMatch.index + openMatch[0].length
  const lastClose = body.lastIndexOf('```')
  if (lastClose <= contentStart) return body
  return body.slice(contentStart, lastClose).trim()
}

function balancedObjectAt(body: string, start: number): string | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < body.length; i++) {
    const ch = body[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return body.slice(start, i + 1)
    }
  }
  return null
}

function tryExtractFromSource<T>(body: string): { ok: true; value: T } | { ok: false } {
  let attempts = 0
  for (let start = body.indexOf('{'); start !== -1 && attempts < MAX_CANDIDATE_STARTS; start = body.indexOf('{', start + 1)) {
    // 跳过连续的双花括号模板宏 {{...}} 的外层花括号，避免无谓消耗候选配额
    if (body[start + 1] === '{') {
      const macroClose = body.indexOf('}}', start + 2)
      if (macroClose !== -1 && macroClose - start < 40) {
        start = macroClose + 1
        continue
      }
    }
    attempts += 1
    const candidate = balancedObjectAt(body, start)
    if (candidate === null) continue
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: parsed as T }
      }
    } catch {
      // 该起点不是合法 JSON，继续扫描下一个起点。
    }
  }
  return { ok: false }
}

export function parseJsonObject<T>(text: string): T {
  const raw = String(text || '').trim()
  const stripped = stripOuterFence(raw)
  const firstTry = tryExtractFromSource<T>(stripped)
  if (firstTry.ok) return firstTry.value
  if (stripped !== raw) {
    const fallbackTry = tryExtractFromSource<T>(raw)
    if (fallbackTry.ok) return fallbackTry.value
  }
  throw new Error('模型没有返回可解析的 JSON')
}
