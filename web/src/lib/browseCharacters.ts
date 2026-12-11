import type { Character, ChatEntry, StoryCard } from '@/api/types'

export const zhCollator = new Intl.Collator('zh-CN')

export function compareZhName(a: string, b: string): number {
  return zhCollator.compare(a || '', b || '')
}

function toTimestamp(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function lastChat(character: Character): number {
  return toTimestamp(character.date_last_chat)
}

export function characterIdentityKey(character?: Character | null, fallbackAvatar = ''): string {
  if (character?.content_hash) return `hash:${character.content_hash}`
  const avatar = character?.avatar || fallbackAvatar
  return avatar ? `avatar:${avatar}` : ''
}

export interface RecentCharacterChat extends ChatEntry {
  chatCount: number
}

/** Merge only verified identical card bodies in browse; keep every file in the store. */
export function uniqueBrowseCharacters(characters: Character[]): Character[] {
  const groups = new Map<string, Character[]>()
  for (const character of characters) {
    const key = characterIdentityKey(character)
    const group = groups.get(key) || []
    group.push(character)
    groups.set(key, group)
  }
  return [...groups.values()].map(group => {
    if (group.length === 1) return group[0]
    const ordered = [...group].sort((a, b) =>
      Number(b.fav === 'true') - Number(a.fav === 'true')
      || lastChat(b) - lastChat(a)
      || Number(b.chat_size || 0) - Number(a.chat_size || 0)
      || zhCollator.compare(a.avatar, b.avatar),
    )
    return {
      ...ordered[0],
      chat_size: group.reduce((total, card) => total + Number(card.chat_size || 0), 0),
      date_last_chat: Math.max(...group.map(lastChat)),
    }
  })
}

/**
 * 探索页顶部“最近在聊”按角色身份聚合：同一角色（含历史同卡体副本）的多次聊天只展示最新一条，
 * 并附带总对话数，避免每开一次新聊就在顶部出现一张重复卡片。
 */
export function uniqueRecentChatsByCharacter(
  chats: ChatEntry[],
  characters: Character[],
  limit = 12,
): RecentCharacterChat[] {
  const byAvatar = new Map(characters.map((c) => [c.avatar, c]))
  const sorted = [...chats].sort((a, b) => toTimestamp(b.last_mes) - toTimestamp(a.last_mes))
  const groups = new Map<string, RecentCharacterChat>()

  for (const entry of sorted) {
    const key = entry.avatar
      ? characterIdentityKey(byAvatar.get(entry.avatar), entry.avatar)
      : `chat:${entry.file_name}`
    const existing = groups.get(key)
    if (existing) {
      existing.chatCount += 1
      continue
    }
    groups.set(key, { ...entry, chatCount: 1 })
  }

  return [...groups.values()].slice(0, limit)
}

/** 查找某个角色（含同 content_hash 历史副本）的最新一条聊天记录与总对话数。 */
export function findLatestChatForCharacter(
  character: Character | null | undefined,
  chats: ChatEntry[],
  characters: Character[],
): { latest: ChatEntry | null; count: number } {
  if (!character) return { latest: null, count: 0 }
  const targetKey = characterIdentityKey(character)
  if (!targetKey) return { latest: null, count: 0 }
  const byAvatar = new Map(characters.map((c) => [c.avatar, c]))
  let latest: ChatEntry | null = null
  let latestMs = -1
  let count = 0

  for (const entry of chats) {
    if (!entry.avatar) continue
    const entryKey = characterIdentityKey(byAvatar.get(entry.avatar), entry.avatar)
    if (entryKey !== targetKey) continue
    count += 1
    const ts = toTimestamp(entry.last_mes)
    if (!latest || ts > latestMs) {
      latest = entry
      latestMs = ts
    }
  }

  return { latest, count }
}

/**
 * 合并内容完全一致的故事卡副本（例如历史上从社区重复启动产生的多份故事 JSON），
 * 保留最近更新且带社区来源记录的一份，不修改原始故事文件。
 */
export function uniqueBrowseStories(stories: StoryCard[], characters: Character[]): StoryCard[] {
  const byAvatar = new Map(characters.map((c) => [c.avatar, c]))
  const groups = new Map<string, StoryCard[]>()

  for (const story of stories) {
    const charKey = characterIdentityKey(byAvatar.get(story.characterAvatar), story.characterAvatar)
    const contentKey = JSON.stringify([
      (story.title || '').trim(),
      charKey,
      (story.scenario || '').trim(),
      (story.openingUserMessage || '').trim(),
      (story.openingAssistantMessage || '').trim(),
      (story.systemAppend || '').trim(),
      (story.world || '').trim(),
      [...(story.modIds || [])].sort(),
    ])
    const group = groups.get(contentKey) || []
    group.push(story)
    groups.set(contentKey, group)
  }

  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0]
    const ordered = [...group].sort((a, b) =>
      toTimestamp(b.updatedAt || b.createdAt) - toTimestamp(a.updatedAt || a.createdAt)
      || Number(Boolean(b.sourceCommunityWorkId)) - Number(Boolean(a.sourceCommunityWorkId))
      || a.id.localeCompare(b.id),
    )
    return ordered[0]
  })
}
