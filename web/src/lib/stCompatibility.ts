import { fetchCharacter } from '@/api/characters'
import type { Character } from '@/api/types'
import { createCharacterChatName } from '@/lib/storyStart'

export const ST_COMPAT_APPROVAL_PREFIX = 'aibar.st-compat.approval.'
export const ST_COMPAT_APPROVAL_TTL_MS = 2 * 60 * 1000

export interface StCompatibilityApproval {
  version: 1
  avatar: string
  chat: string
  returnTo: string
  expiresAt: number
  modelId?: string
  characterName?: string
}

export async function fetchCharacterForRuntime(character: Character): Promise<Character> {
  if (!character.shallow && character.data && character.json_data) return character
  return fetchCharacter(character.avatar)
}

function safeReturnPath(value: string): string {
  const trimmed = String(value || '').trim()
  if (
    !trimmed.startsWith('/')
    || trimmed.startsWith('//')
    || trimmed.includes('\\')
    || Array.from(trimmed).some((ch) => ch.charCodeAt(0) <= 0x1f)
  ) {
    return '/aibar/'
  }
  // 避免从 /chat/:avatar 兼容拦截页进入后点“返回 AIBAR”再次回到拦截页形成死循环
  if (/#\/chat\/([^/?#]+)/.test(trimmed)) {
    return trimmed.replace(/#\/chat\/([^/?#]+).*$/, '#/character/$1')
  }
  return trimmed
}

export function createStCompatibilityApproval(
  character: Character,
  chat: string,
  returnTo: string,
  now = Date.now(),
  modelId?: string,
): StCompatibilityApproval {
  return {
    version: 1,
    avatar: character.avatar,
    chat: chat.replace(/\.jsonl$/i, ''),
    returnTo: safeReturnPath(returnTo),
    expiresAt: now + ST_COMPAT_APPROVAL_TTL_MS,
    ...(modelId ? { modelId, characterName: character.name } : {}),
  }
}

function createNonce(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    }
  }
  throw new Error('当前浏览器不支持安全随机数生成 (Web Crypto API)')
}

function purgeExpiredApprovals(now = Date.now()) {
  try {
    const staleKeys: string[] = []
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index)
      if (!key || !key.startsWith(ST_COMPAT_APPROVAL_PREFIX)) continue
      try {
        const parsed = JSON.parse(sessionStorage.getItem(key) || '{}') as { expiresAt?: unknown }
        if (typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= now) {
          staleKeys.push(key)
        }
      } catch {
        staleKeys.push(key)
      }
    }
    for (const key of staleKeys) sessionStorage.removeItem(key)
  } catch {
    // sessionStorage 受限场景静默忽略
  }
}

export async function launchStCompatibility(
  character: Character,
  options: { chat?: string; returnTo?: string; modelId?: string } = {},
): Promise<never> {
  const chat = (options.chat || createCharacterChatName(character)).replace(/\.jsonl$/i, '')

  const now = Date.now()
  purgeExpiredApprovals(now)
  const returnTo = options.returnTo || `${window.location.pathname}${window.location.search}${window.location.hash}`
  const nonce = createNonce()
  const approval = createStCompatibilityApproval(character, chat, returnTo, now, options.modelId)
  sessionStorage.setItem(`${ST_COMPAT_APPROVAL_PREFIX}${nonce}`, JSON.stringify(approval))

  const target = new URL('/st-compat/', window.location.origin)
  target.searchParams.set('aibar_approval', nonce)
  window.location.assign(target)
  return new Promise<never>(() => undefined)
}
