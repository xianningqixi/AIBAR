import { beforeEach, expect, it, vi } from 'vitest'
vi.mock('./client', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPostForm: vi.fn(), apiPostBlob: vi.fn() }))
import { apiGet, apiPost, apiPostForm } from './client'
import {
  deduplicateCharacters,
  fetchCharacter,
  fetchCharacters,
  fetchCharacterSessions,
  fetchStorageSummary,
  importCharacter,
  toggleFavorite,
} from './characters'

beforeEach(() => vi.resetAllMocks())

it('列表兼容布尔值、旧字符串和扩展字段里的收藏状态', async () => {
  vi.mocked(apiPost).mockResolvedValue([
    { name: 'A', fav: true }, { name: 'B', fav: 'true' }, { name: 'C', fav: false },
    { name: 'D', data: { extensions: { fav: true } } },
  ])
  expect((await fetchCharacters()).map(c => c.fav)).toEqual(['true', 'true', 'false', 'true'])
  expect(apiPost).toHaveBeenCalledWith('/api/characters/all', { format: 'aibar-summary' })
})

it('已收藏卡片打开详情后，点击收藏会真正取消收藏', async () => {
  vi.mocked(apiPost).mockResolvedValueOnce({ name: 'A', avatar: 'a.png', fav: true }).mockResolvedValueOnce({})
  const character = await fetchCharacter('a.png')
  expect(await toggleFavorite(character)).toBe(false)
  expect(apiPost).toHaveBeenLastCalledWith('/api/characters/merge-attributes', expect.objectContaining({ fav: 'false' }))
})

it('本地导入角色卡时附带 dedupe_by_hash=true 以复用同哈希卡体', async () => {
  vi.mocked(apiPostForm).mockResolvedValueOnce({ file_name: 'hero' })
  const file = new File(['png'], 'hero.png', { type: 'image/png' })
  const res = await importCharacter(file)
  expect(res.file_name).toBe('hero')
  const fd = vi.mocked(apiPostForm).mock.calls[0]?.[1] as FormData
  expect(fd.get('dedupe_by_hash')).toBe('true')
  expect(fd.get('file_type')).toBe('png')
})

it('fetchCharacterSessions 聚合跨同哈希会话，并在新端点失败时平稳回退 fetchCharacterChats', async () => {
  vi.mocked(apiPost).mockResolvedValueOnce({
    sessions: [
      { avatar: 'a-copy.png', file_name: 'chat-1.jsonl', chat_items: 12, mes: '你好', last_mes: 200 },
    ],
  })
  const sessions = await fetchCharacterSessions('a.png', 'hash-1')
  expect(apiPost).toHaveBeenCalledWith('/api/aibar/characters/sessions', { avatar: 'a.png', contentHash: 'hash-1' })
  expect(sessions).toEqual([
    expect.objectContaining({ avatar: 'a-copy.png', file_id: 'chat-1', chat_items: 12 }),
  ])

  vi.mocked(apiPost)
    .mockRejectedValueOnce(new Error('404'))
    .mockResolvedValueOnce([{ file_name: 'fallback.jsonl', chat_items: 3, mes: '旧会话', last_mes: 100 }])
  const fallback = await fetchCharacterSessions('a.png')
  expect(fallback).toEqual([
    expect.objectContaining({ avatar: 'a.png', file_id: 'fallback', chat_items: 3 }),
  ])
})

it('deduplicateCharacters 与 fetchStorageSummary 正确解析返回结构', async () => {
  vi.mocked(apiPost).mockResolvedValueOnce({
    dryRun: true,
    duplicateGroups: 2,
    redundantFiles: 3,
    reclaimedBytes: 2048,
    migratedChats: 1,
    updatedStories: 0,
    groups: [],
  })
  const dry = await deduplicateCharacters(true)
  expect(apiPost).toHaveBeenCalledWith('/api/aibar/characters/deduplicate', { dryRun: true })
  expect(dry.redundantFiles).toBe(3)

  vi.mocked(apiGet).mockResolvedValueOnce({
    characters: { count: 100, bytes: 50_000 },
    chats: { count: 20, bytes: 10_000 },
    redundantCharacterFiles: 4,
    reclaimableBytes: 8_000,
  })
  const summary = await fetchStorageSummary()
  expect(summary.characters).toEqual({ count: 100, bytes: 50_000 })
  expect(summary.redundantCharacterFiles).toBe(4)
  expect(summary.totalBytes).toBe(60_000)
})
