import { apiGet, apiPost, apiPostForm, apiPostBlob } from './client'
import type { Character, ChatEntry } from './types'

export interface CharacterImportResponse {
  error?: boolean
  file_name?: string
  deduped?: boolean
  reused?: boolean
}

export interface CharacterSessionEntry {
  avatar: string
  file_name: string
  file_id: string
  chat_items: number
  mes: string
  last_mes: string | number
  file_size?: string
}

export interface DeduplicateCharactersResult {
  dryRun: boolean
  duplicateGroups: number
  redundantFiles: number
  reclaimedBytes: number
  migratedChats: number
  updatedStories: number
  groups: Array<{
    contentHash: string
    name: string
    primaryAvatar: string
    duplicates: string[]
    reclaimedBytes: number
    chatCountToMigrate: number
  }>
}

export interface CharacterSnapshotSummary {
  id: string
  avatar?: string
  label: string
  createdAt: string | number
  size?: number
}

export interface ExtractCharacterWorldbookResult {
  worldName: string
  fileId: string
  entryCount: number
}

export interface StorageCategoryStat {
  count: number
  bytes: number
}

export interface StorageSummary {
  totalBytes: number
  characters: StorageCategoryStat
  chats: StorageCategoryStat
  stories: StorageCategoryStat
  worlds: StorageCategoryStat
  images: StorageCategoryStat
  duplicateGroups: number
  redundantCharacterFiles: number
  reclaimableBytes: number
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function normalizeCharacter(character: Character): Character {
  // ST 新建卡返回布尔值，旧卡可能保存字符串；在 API 边界统一，避免刷新后收藏消失。
  const favorite = character.fav ?? character.data?.extensions?.fav
  return { ...character, fav: String(String(favorite) === 'true') }
}

export async function fetchCharacters(): Promise<Character[]> {
  const chars = await apiPost('/api/characters/all', { format: 'aibar-summary' })
  return Array.isArray(chars) ? chars.filter((c: Character) => c && c.name).map(normalizeCharacter) : []
}

export async function fetchCharacter(avatar: string): Promise<Character> {
  return normalizeCharacter(await apiPost<Character>('/api/characters/get', { avatar_url: avatar, format: 'aibar' }))
}

export async function createCharacter(data: Record<string, unknown>): Promise<unknown> {
  return apiPost('/api/characters/create', data)
}

export async function editCharacter(avatar: string, data: Record<string, unknown>): Promise<unknown> {
  return apiPost('/api/characters/edit', { avatar_url: avatar, ...data })
}

export async function editCharacterAvatar(avatar: string, file: Blob, fileName = 'avatar.png'): Promise<unknown> {
  const fd = new FormData()
  fd.append('avatar', file, fileName)
  fd.append('avatar_url', avatar)
  return apiPostForm('/api/characters/edit-avatar', fd)
}

export async function deleteCharacter(avatar: string): Promise<unknown> {
  return apiPost('/api/characters/delete', { avatar_url: avatar, delete_chats: true })
}

export async function mergeAttributes(avatar: string, attrs: Record<string, unknown>): Promise<unknown> {
  return apiPost('/api/characters/merge-attributes', { avatar, ...attrs })
}

export async function importCharacter(file: File): Promise<CharacterImportResponse> {
  const fmt = file.name.split('.').pop()?.toLowerCase() || 'png'
  const fd = new FormData()
  fd.append('avatar', file)
  fd.append('file_type', fmt)
  fd.append('user_name', 'User')
  fd.append('dedupe_by_hash', 'true')
  const result = await apiPostForm<CharacterImportResponse>('/api/characters/import', fd)
  if (result?.error) {
    const message = fmt === 'png'
      ? 'ST 没有从这张 PNG 里读到角色卡数据，请确认复制的是卡体 PNG，不是普通图片或预览图'
      : `ST 导入 ${fmt.toUpperCase()} 角色卡失败，请确认文件格式有效`
    throw new Error(message)
  }
  return result
}

export async function exportCharacter(avatar: string, format: string): Promise<Blob> {
  return apiPostBlob('/api/characters/export', { avatar_url: avatar, format })
}

export async function toggleFavorite(character: Character): Promise<boolean> {
  const next = character.fav !== 'true'
  await mergeAttributes(character.avatar, {
    fav: String(next),
    data: {
      extensions: {
        ...(character.data?.extensions || {}),
        fav: next,
      },
    },
  })
  return next
}

export async function fetchCharacterChats(avatar: string): Promise<ChatEntry[]> {
  const result = await apiPost('/api/characters/chats', { avatar_url: avatar, metadata: true })
  return Array.isArray(result)
    ? result
        .filter((item: any) => item && item.file_name)
        .map((item: any) => ({
          ...item,
          file_id: item.file_id || String(item.file_name).replace(/\.jsonl$/i, ''),
        }))
    : []
}

export async function fetchCharacterSessions(
  avatar: string,
  contentHash?: string,
): Promise<CharacterSessionEntry[]> {
  try {
    const res = await apiPost<{ sessions?: CharacterSessionEntry[] }>('/api/aibar/characters/sessions', {
      avatar,
      ...(contentHash ? { contentHash } : {}),
    })
    const sessions = Array.isArray(res?.sessions) ? res.sessions : []
    return sessions
      .filter((item) => item && item.file_name)
      .map((item) => ({
        ...item,
        avatar: item.avatar || avatar,
        file_id: item.file_id || String(item.file_name).replace(/\.jsonl$/i, ''),
        chat_items: Number(item.chat_items || 0),
        mes: item.mes || '',
        last_mes: item.last_mes ?? '',
      }))
  } catch {
    const chats = await fetchCharacterChats(avatar)
    return chats.map((item) => ({
      avatar: item.avatar || avatar,
      file_name: item.file_name,
      file_id: item.file_id || String(item.file_name).replace(/\.jsonl$/i, ''),
      chat_items: Number(item.chat_items || 0),
      mes: item.mes || '',
      last_mes: item.last_mes ?? '',
      ...(item.file_size ? { file_size: item.file_size } : {}),
    }))
  }
}

export async function deduplicateCharacters(dryRun = false): Promise<DeduplicateCharactersResult> {
  return apiPost<DeduplicateCharactersResult>('/api/aibar/characters/deduplicate', { dryRun })
}

function normalizeSnapshot(raw: unknown, fallbackAvatar?: string): CharacterSnapshotSummary {
  const obj = asObj(raw)
  const size = typeof obj.size === 'number'
    ? obj.size
    : (typeof obj.sizeBytes === 'number' ? obj.sizeBytes : undefined)
  return {
    id: String(obj.id ?? ''),
    ...(typeof obj.avatar === 'string' ? { avatar: obj.avatar } : fallbackAvatar ? { avatar: fallbackAvatar } : {}),
    label: String(obj.label ?? obj.note ?? '版本快照'),
    createdAt: (typeof obj.createdAt === 'string' || typeof obj.createdAt === 'number')
      ? obj.createdAt
      : (typeof obj.created_at === 'string' || typeof obj.created_at === 'number')
        ? obj.created_at
        : new Date().toISOString(),
    ...(size !== undefined ? { size } : {}),
  }
}

export async function listCharacterSnapshots(avatar: string): Promise<CharacterSnapshotSummary[]> {
  const res = await apiPost<unknown>('/api/aibar/characters/snapshots/list', { avatar })
  const list = Array.isArray(res)
    ? res
    : Array.isArray(asObj(res).snapshots)
      ? (asObj(res).snapshots as unknown[])
      : []
  return list
    .map((item) => normalizeSnapshot(item, avatar))
    .filter((item) => Boolean(item.id))
}

export async function createCharacterSnapshot(
  avatar: string,
  label?: string,
): Promise<CharacterSnapshotSummary> {
  const res = await apiPost<unknown>('/api/aibar/characters/snapshots/create', {
    avatar,
    ...(label ? { label } : {}),
  })
  const obj = asObj(res)
  return normalizeSnapshot(obj.snapshot ?? obj, avatar)
}

export async function restoreCharacterSnapshot(
  avatar: string,
  id: string,
): Promise<{ ok?: boolean; character?: Character }> {
  const res = await apiPost<Record<string, unknown>>('/api/aibar/characters/snapshots/restore', {
    avatar,
    id,
  })
  const restored = res?.character && typeof res.character === 'object'
    ? normalizeCharacter(res.character as Character)
    : undefined
  return {
    ok: res?.restored !== false && res?.ok !== false,
    ...(restored ? { character: restored } : {}),
  }
}

export async function deleteCharacterSnapshot(avatar: string, id: string): Promise<unknown> {
  return apiPost('/api/aibar/characters/snapshots/delete', { avatar, id })
}

export async function extractCharacterWorldbook(
  avatar: string,
  worldName?: string,
): Promise<ExtractCharacterWorldbookResult> {
  const res = await apiPost<Record<string, unknown>>('/api/aibar/characters/extract-worldbook', {
    avatar,
    ...(worldName ? { worldName } : {}),
  })
  const raw = asObj(res)
  const nestedWorld = asObj(raw.world)
  const resolvedName = String(
    raw.worldName ?? raw.name ?? nestedWorld.name ?? raw.file_id ?? raw.fileId ?? worldName ?? '',
  )
  const resolvedFileId = String(
    raw.fileId ?? raw.file_id ?? nestedWorld.file_id ?? resolvedName,
  )
  const entryCount = Number(
    raw.entryCount ?? raw.entriesCount ?? raw.extractedEntries ?? raw.count ?? 0,
  )
  return {
    worldName: resolvedName,
    fileId: resolvedFileId,
    entryCount: Number.isFinite(entryCount) ? entryCount : 0,
  }
}

function readCategoryStat(
  raw: Record<string, unknown>,
  pluralKey: string,
  singularKey: string,
): StorageCategoryStat {
  const nested = raw[pluralKey]
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const obj = nested as Record<string, unknown>
    return {
      count: Number(obj.count ?? obj.files ?? 0) || 0,
      bytes: Number(obj.bytes ?? obj.size ?? 0) || 0,
    }
  }
  return {
    count: Number(raw[`${singularKey}Count`] ?? raw[`${pluralKey}Count`] ?? (typeof nested === 'number' ? nested : 0)) || 0,
    bytes: Number(raw[`${singularKey}Bytes`] ?? raw[`${pluralKey}Bytes`] ?? 0) || 0,
  }
}

export async function fetchStorageSummary(): Promise<StorageSummary> {
  const res = await apiGet<Record<string, unknown>>('/api/aibar/storage/summary')
  const raw = asObj(res)
  const characters = readCategoryStat(raw, 'characters', 'character')
  const chats = readCategoryStat(raw, 'chats', 'chat')
  const stories = readCategoryStat(raw, 'stories', 'story')
  const worlds = raw.worlds !== undefined || raw.worldBytes !== undefined
    ? readCategoryStat(raw, 'worlds', 'world')
    : readCategoryStat(raw, 'worldbooks', 'worldbook')
  const images = readCategoryStat(raw, 'images', 'image')
  const dup = asObj(raw.duplicates)

  const duplicateGroups = Number(raw.duplicateGroups ?? dup.groups ?? dup.duplicateGroups ?? 0) || 0
  const redundantCharacterFiles = Number(
    raw.redundantCharacterFiles ?? raw.redundantFiles ?? dup.redundantFiles ?? dup.redundantCharacterFiles ?? 0,
  ) || 0
  const reclaimableBytes = Number(
    raw.reclaimableBytes ?? raw.reclaimableCharacterBytes ?? raw.reclaimedBytes ?? dup.reclaimableBytes ?? dup.reclaimedBytes ?? 0,
  ) || 0
  const totalBytes = Number(raw.totalBytes) || (
    characters.bytes + chats.bytes + stories.bytes + worlds.bytes + images.bytes
  )

  return {
    totalBytes,
    characters,
    chats,
    stories,
    worlds,
    images,
    duplicateGroups,
    redundantCharacterFiles,
    reclaimableBytes,
  }
}

export async function setCharacterChat(avatar: string, filename: string): Promise<unknown> {
  const chatName = filename.replace(/\.jsonl$/i, '')
  return mergeAttributes(avatar, { chat: chatName })
}
