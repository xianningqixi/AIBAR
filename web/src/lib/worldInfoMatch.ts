import type { Character, ChatMessage, WorldInfoEntry, WorldInfoFile } from '@/api/types'
import { getWorldInfo } from '@/api/worldInfo'
import { analyzeCharacterBook } from './characterBook'

const cache = new Map<string, WorldInfoFile>()
let cacheGeneration = 0
export const WORLD_INFO_CHAR_BUDGET = 12_000
const MAX_CUSTOM_REGEX_LENGTH = 256
const UNSAFE_NESTED_QUANTIFIER_RE = /(\+|\*|\{\d+,?\d*\})\s*\)[\s?]*(\+|\*|\?|\{\d+,?\d*\})/
const UNSAFE_ALTERNATION_QUANTIFIER_RE = /\([^()]*\|[^()]*\)\s*(?:\+|\*|\{\d+,?\d*\})/

interface PrecomputedText {
  raw: string
  lower: string
}

export interface WorldInfoTraceItem {
  comment: string
  source: 'world' | 'character_book'
  constant: boolean
  matchedByKey: string
  matchedLatest: boolean
  order: number
  chars: number
  included: boolean
  ignoreBudget?: boolean
}

export interface WorldInfoTraceResult {
  matchedEntries: WorldInfoTraceItem[]
  budgetChars: number
  usedChars: number
  renderedText: string
}

function toPrecomputedText(raw: string): PrecomputedText {
  return { raw, lower: raw.toLowerCase() }
}

function isSafeCustomRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_CUSTOM_REGEX_LENGTH) return false
  if (UNSAFE_NESTED_QUANTIFIER_RE.test(pattern)) return false
  if (UNSAFE_ALTERNATION_QUANTIFIER_RE.test(pattern)) return false
  return true
}

function entryList(file: WorldInfoFile): WorldInfoEntry[] {
  if (Array.isArray(file.entries)) return file.entries
  if (file.entries && typeof file.entries === 'object') {
    return Object.values(file.entries) as WorldInfoEntry[]
  }
  return []
}

export async function loadWorldInfoFile(name: string): Promise<WorldInfoFile | null> {
  if (!name) return null
  if (cache.has(name)) return cache.get(name) || null
  const generation = cacheGeneration
  try {
    const data = await getWorldInfo(name)
    if (generation !== cacheGeneration) return null
    cache.set(name, data)
    return data
  } catch (e) {
    console.warn(`World info "${name}" load failed:`, e)
    return null
  }
}

export function clearWorldInfoCache() {
  cacheGeneration += 1
  cache.clear()
}

function entryExtensions(entry: WorldInfoEntry): Record<string, unknown> | undefined {
  return entry.extensions && typeof entry.extensions === 'object' && !Array.isArray(entry.extensions)
    ? entry.extensions
    : undefined
}

function isEntryCaseSensitive(entry: WorldInfoEntry): boolean {
  const ext = entryExtensions(entry)
  const flag = entry.case_sensitive ?? ext?.case_sensitive
  return flag === true
}

function matchKey(target: PrecomputedText, key: string, caseSensitive = false): boolean {
  if (!key) return false
  if (/^\/.+\/[a-z]*$/.test(key)) {
    try {
      const m = key.match(/^\/(.+)\/([a-z]*)$/)
      if (m && isSafeCustomRegexPattern(m[1])) {
        const re = new RegExp(m[1], m[2] || (caseSensitive ? '' : 'i'))
        return re.test(target.raw)
      }
    } catch {
      /* fallthrough */
    }
  }
  const haystack = caseSensitive ? target.raw : target.lower
  const needle = caseSensitive ? key : key.toLowerCase()
  return haystack.includes(needle)
}

function evaluateEntryMatch(
  entry: WorldInfoEntry,
  target: PrecomputedText,
): { active: boolean; matchedKey: string } {
  if (entry.disable) return { active: false, matchedKey: '' }
  if (entry.constant) return { active: true, matchedKey: '' }
  const keys = Array.isArray(entry.key) ? entry.key : []
  if (!keys.length) return { active: false, matchedKey: '' }
  const caseSensitive = isEntryCaseSensitive(entry)
  const matchedPrimary = keys.find((k) => typeof k === 'string' && matchKey(target, k, caseSensitive))
  if (!matchedPrimary) return { active: false, matchedKey: '' }

  const secondary = Array.isArray(entry.keysecondary)
    ? entry.keysecondary.filter((key): key is string => typeof key === 'string' && Boolean(key))
    : []
  if (!secondary.length) return { active: true, matchedKey: matchedPrimary }
  const matches = secondary.map((key) => matchKey(target, key, caseSensitive))
  let ok: boolean
  switch (Number(entry.selectiveLogic) || 0) {
    case 1: // NOT ALL
      ok = !matches.every(Boolean)
      break
    case 2: // NOT ANY
      ok = !matches.some(Boolean)
      break
    case 3: // AND ALL
      ok = matches.every(Boolean)
      break
    default: // AND ANY
      ok = matches.some(Boolean)
      break
  }
  return ok ? { active: true, matchedKey: matchedPrimary } : { active: false, matchedKey: '' }
}

/**
 * 默认仅扫描角色名 + 最近 N 条聊天消息，防止 60~200 条目内嵌世界书在卡片自身万字描述上全量误触发；
 * 单条目可通过 extensions.match_character_description / match_character_personality / match_scenario 显式开启字段扫描。
 */
export function buildScanText(character: Character | null, messages: ChatMessage[], scanDepth = 4): string {
  const parts: string[] = []
  if (character?.name) {
    parts.push(character.name)
  }
  const recent = scanDepth > 0 ? messages.slice(-scanDepth) : []
  for (const m of recent) {
    if (m.content) parts.push(m.content)
  }
  return parts.filter(Boolean).join('\n')
}

function buildEntryScanTarget(
  entry: WorldInfoEntry,
  character: Character | null,
  messages: ChatMessage[],
  defaultBaseTarget: PrecomputedText,
  defaultDepth: number,
  targetCache: Map<string, PrecomputedText>,
): PrecomputedText {
  const ext = entryExtensions(entry)
  const wantDesc = ext?.match_character_description === true || entry.matchCharacterDescription === true
  const wantPers = ext?.match_character_personality === true || entry.matchCharacterPersonality === true
  const wantScen = ext?.match_scenario === true || entry.matchScenario === true
  const customDepth = typeof entry.scanDepth === 'number' && entry.scanDepth > 0
    ? entry.scanDepth
    : typeof ext?.scan_depth === 'number' && ext.scan_depth > 0
      ? ext.scan_depth
      : defaultDepth

  if (!wantDesc && !wantPers && !wantScen && customDepth === defaultDepth) {
    return defaultBaseTarget
  }

  const cacheKey = `${customDepth}:${wantDesc ? 1 : 0}:${wantPers ? 1 : 0}:${wantScen ? 1 : 0}`
  const existing = targetCache.get(cacheKey)
  if (existing) return existing

  const parts: string[] = [buildScanText(character, messages, customDepth)]
  if (character) {
    if (wantDesc) parts.push(character.data?.description || character.description || '')
    if (wantPers) parts.push(character.data?.personality || character.personality || '')
    if (wantScen) parts.push(character.data?.scenario || character.scenario || '')
  }
  const computedTarget = toPrecomputedText(parts.filter(Boolean).join('\n'))
  targetCache.set(cacheKey, computedTarget)
  return computedTarget
}

export function renderMatchedWorldInfo(
  entries: WorldInfoEntry[],
  scanText: string,
  charBudget = WORLD_INFO_CHAR_BUDGET,
): string {
  const target = toPrecomputedText(scanText)
  const matched = entries
    .filter((entry) => evaluateEntryMatch(entry, target).active)
    .sort((a, b) => (Number(b.order) || 0) - (Number(a.order) || 0))

  const included: string[] = []
  let used = 0
  for (const entry of matched) {
    const content = String(entry.content || '').trim()
    if (!content) continue
    const cost = content.length + (included.length ? 2 : 0)
    if (!entry.ignoreBudget && used + cost > charBudget) continue
    included.push(content)
    if (!entry.ignoreBudget) used += cost
  }
  return included.join('\n\n')
}

export async function traceMatchedWorldInfo(
  worldName: string | undefined,
  character: Character | null,
  messages: ChatMessage[],
  charBudget = WORLD_INFO_CHAR_BUDGET,
): Promise<WorldInfoTraceResult> {
  const taggedEntries: Array<{ entry: WorldInfoEntry; source: 'world' | 'character_book' }> = []
  if (worldName) {
    const file = await loadWorldInfoFile(worldName)
    if (file) {
      for (const entry of entryList(file)) {
        taggedEntries.push({ entry, source: 'world' })
      }
    }
  }

  const embeddedBook = analyzeCharacterBook(character)
  if (!embeddedBook.requiresCompatibility) {
    for (const entry of embeddedBook.entries) {
      taggedEntries.push({ entry, source: 'character_book' })
    }
  }

  if (!taggedEntries.length) {
    return {
      matchedEntries: [],
      budgetChars: charBudget,
      usedChars: 0,
      renderedText: '',
    }
  }

  const defaultDepth = 4
  const defaultBaseTarget = toPrecomputedText(buildScanText(character, messages, defaultDepth))
  const latestMsgContent = messages.length ? String(messages[messages.length - 1]?.content || '') : ''
  const latestTarget = latestMsgContent ? toPrecomputedText(latestMsgContent) : null
  const targetCache = new Map<string, PrecomputedText>()

  interface Candidate {
    entry: WorldInfoEntry
    source: 'world' | 'character_book'
    matchedKey: string
    matchedLatest: boolean
    order: number
    content: string
  }

  const candidates: Candidate[] = []
  for (const { entry, source } of taggedEntries) {
    const content = String(entry.content || '').trim()
    if (!content) continue
    const target = buildEntryScanTarget(
      entry,
      character,
      messages,
      defaultBaseTarget,
      defaultDepth,
      targetCache,
    )
    const match = evaluateEntryMatch(entry, target)
    if (!match.active) continue
    const matchedLatest = Boolean(
      !entry.constant && latestTarget && evaluateEntryMatch(entry, latestTarget).active,
    )
    candidates.push({
      entry,
      source,
      matchedKey: match.matchedKey,
      matchedLatest,
      order: Number(entry.order) || 0,
      content,
    })
  }

  // 最新一轮对话直接命中的关键词条目优先获得 12,000 字预算，同优先级内按 order 降序。
  candidates.sort((a, b) => (
    Number(b.matchedLatest) - Number(a.matchedLatest)
    || b.order - a.order
  ))

  const matchedEntries: WorldInfoTraceItem[] = []
  const includedTexts: string[] = []
  let usedChars = 0

  for (const item of candidates) {
    const cost = item.content.length + (includedTexts.length ? 2 : 0)
    const canInclude = Boolean(item.entry.ignoreBudget || usedChars + cost <= charBudget)
    if (canInclude) {
      includedTexts.push(item.content)
      if (!item.entry.ignoreBudget) usedChars += cost
    }
    const fallbackLabel = Array.isArray(item.entry.key) && item.entry.key.length
      ? item.entry.key.slice(0, 2).join(', ')
      : item.entry.constant
        ? '常驻条目'
        : '未命名条目'
    matchedEntries.push({
      comment: String(item.entry.comment || '').trim() || fallbackLabel,
      source: item.source,
      constant: Boolean(item.entry.constant),
      matchedByKey: item.matchedKey,
      matchedLatest: item.matchedLatest,
      order: item.order,
      chars: item.content.length,
      included: canInclude,
      ...(item.entry.ignoreBudget ? { ignoreBudget: true } : {}),
    })
  }

  return {
    matchedEntries,
    budgetChars: charBudget,
    usedChars,
    renderedText: includedTexts.join('\n\n'),
  }
}

export async function getMatchedWorldInfo(
  worldName: string | undefined,
  character: Character | null,
  messages: ChatMessage[],
): Promise<string> {
  const result = await traceMatchedWorldInfo(worldName, character, messages)
  return result.renderedText
}
