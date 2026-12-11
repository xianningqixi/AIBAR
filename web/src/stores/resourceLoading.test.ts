import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/characters', () => ({ fetchCharacters: vi.fn(), fetchCharacter: vi.fn(), toggleFavorite: vi.fn(), mergeAttributes: vi.fn() }))
vi.mock('@/api/stories', () => ({ listStories: vi.fn() }))
vi.mock('@/api/worldInfo', () => ({ listWorldInfo: vi.fn() }))

import { fetchCharacter, fetchCharacters } from '@/api/characters'
import { listStories } from '@/api/stories'
import { listWorldInfo } from '@/api/worldInfo'
import { useCharactersStore } from './characters'
import { useStoriesStore } from './stories'
import { useWorldInfoStore } from './worldInfo'
import { useSessionStore } from './session'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
})

describe.each([
  { name: '角色', create: useCharactersStore, fetch: fetchCharacters },
  { name: '故事', create: useStoriesStore, fetch: listStories },
  { name: '世界书', create: useWorldInfoStore, fetch: listWorldInfo },
])('$name列表请求隔离', ({ create, fetch }) => {
  it('切换账号后立即加载新账号，旧请求结束不影响新请求的合并和加载状态', async () => {
    const oldRequest = deferred<[]>()
    const newRequest = deferred<[]>()
    vi.mocked(fetch).mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise)
    const store = create()
    const oldLoad = store.load()
    store.reset()
    const newLoad = store.load()
    expect(fetch).toHaveBeenCalledTimes(2)
    oldRequest.resolve([])
    await oldLoad
    expect(store.loading).toBe(true)
    const concurrentLoad = store.load()
    expect(fetch).toHaveBeenCalledTimes(2)
    newRequest.resolve([])
    await Promise.all([newLoad, concurrentLoad])
    expect(store.loading).toBe(false)
  })
})

it('保存故事期间旧列表响应返回，不会把失效缓存重新标记为已加载', async () => {
  const oldRequest = deferred<Awaited<ReturnType<typeof listStories>>>()
  vi.mocked(listStories).mockReturnValueOnce(oldRequest.promise).mockResolvedValueOnce([])
  const store = useStoriesStore()
  const oldLoad = store.load()
  store.invalidate()
  oldRequest.resolve([{ id: 'deleted-story' } as Awaited<ReturnType<typeof listStories>>[number]])
  await oldLoad
  expect(store.loaded).toBe(false)
  await store.load()
  expect(listStories).toHaveBeenCalledTimes(2)
  expect(store.stories).toEqual([])
})

it('强制刷新世界书时，旧响应不能解除新请求的去重保护', async () => {
  const oldRequest = deferred<[]>()
  const newRequest = deferred<[]>()
  vi.mocked(listWorldInfo).mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise)
  const store = useWorldInfoStore()
  const oldLoad = store.load()
  const newLoad = store.load(true)
  oldRequest.resolve([])
  await oldLoad
  const concurrentLoad = store.load()
  expect(listWorldInfo).toHaveBeenCalledTimes(2)
  newRequest.resolve([])
  await Promise.all([newLoad, concurrentLoad])
})

it('角色导入后的强制刷新不会复用导入前的列表请求', async () => {
  const oldRequest = deferred<Awaited<ReturnType<typeof fetchCharacters>>>()
  const imported = { name: '新导入角色', avatar: 'new.png' } as Awaited<ReturnType<typeof fetchCharacters>>[number]
  vi.mocked(fetchCharacters).mockReturnValueOnce(oldRequest.promise).mockResolvedValueOnce([imported])
  const store = useCharactersStore()
  const oldLoad = store.load()
  await store.load(true)
  expect(store.characters).toEqual([imported])
  oldRequest.resolve([])
  await oldLoad
  expect(store.characters).toEqual([imported])
})

it('摘要按需补齐完整开场白和扩展，补齐后探索仍只展示一份但所有副本仍可查找', async () => {
  const store = useCharactersStore()
  store.list = [
    { name: '角色', avatar: 'a.png', shallow: true, content_hash: 'same' },
    { name: '角色', avatar: 'b.png', shallow: true, content_hash: 'same' },
  ]
  const full = { name: '角色', avatar: 'a.png', content_hash: 'same', data: { name: '角色', first_mes: '完整开场白', extensions: { script: 'keep' } }, json_data: '{}' }
  vi.mocked(fetchCharacter).mockResolvedValue(full)
  const [a, b] = await Promise.all([store.ensureFullCharacter('a.png'), store.ensureFullCharacter('a.png')])
  expect(a).toEqual(full)
  expect(b).toEqual(full)
  expect(fetchCharacter).toHaveBeenCalledTimes(1)
  expect(store.browseCharacters).toHaveLength(1)
  expect(store.findCharacter('b.png')?.avatar).toBe('b.png')
  await store.ensureFullCharacter('a.png')
  expect(fetchCharacter).toHaveBeenCalledTimes(1)
})

it('账号切换后旧角色详情不能写入新账号', async () => {
  const request = deferred<Awaited<ReturnType<typeof fetchCharacter>>>()
  vi.mocked(fetchCharacter).mockReturnValue(request.promise)
  const store = useCharactersStore()
  const operation = store.ensureFullCharacter('a.png')
  const rejected = expect(operation).rejects.toThrow('Account changed')
  store.reset()
  request.resolve({ name: '旧账号角色', avatar: 'a.png' })
  await rejected
  expect(store.characters).toEqual([])
})

it('按当前登录账号隔离本地 SWR 角色摘要缓存，刷新时 0ms 恢复且不串号', async () => {
  const storageMap = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => { storageMap.set(key, value) },
    removeItem: (key: string) => { storageMap.delete(key) },
    clear: () => { storageMap.clear() },
  })
  try {
    const session = useSessionStore()
    session.user = { handle: 'alice', name: 'Alice', avatar: '', admin: false, password: true, created: 0 }
    vi.mocked(fetchCharacters).mockResolvedValueOnce([
      { name: 'Alice专属角色', avatar: 'alice-hero.png', fav: 'true', tags: ['奇幻'], shallow: true },
    ])

    const storeA = useCharactersStore()
    await storeA.load()
    expect(storeA.characters).toHaveLength(1)

    // 模拟浏览器刷新（全新 Pinia 实例），同一账号同步水合 0ms 立即可见
    setActivePinia(createPinia())
    const refreshedSession = useSessionStore()
    refreshedSession.user = { handle: 'alice', name: 'Alice', avatar: '', admin: false, password: true, created: 0 }
    const refreshedStore = useCharactersStore()
    expect(refreshedStore.hydrateFromCache()).toBe(true)
    expect(refreshedStore.characters[0]?.name).toBe('Alice专属角色')

    // 切换到 Bob 账号绝不能读到 Alice 的本地缓存
    setActivePinia(createPinia())
    const bobSession = useSessionStore()
    bobSession.user = { handle: 'bob', name: 'Bob', avatar: '', admin: false, password: true, created: 0 }
    const bobStore = useCharactersStore()
    expect(bobStore.hydrateFromCache()).toBe(false)
    expect(bobStore.characters).toEqual([])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('悬停预取将完整卡体存入独立有界 LRU，不污染 list 摘要对象且 findCharacter 保持 O(1) 查找', async () => {
  const store = useCharactersStore()
  const summaryItem = { name: '角色A', avatar: 'a.png', shallow: true as const, fav: 'false' }
  store.list = [summaryItem]
  const refBefore = store.list[0]

  vi.mocked(fetchCharacter).mockResolvedValueOnce({
    name: '角色A',
    avatar: 'a.png',
    fav: 'false',
    data: { name: '角色A', description: '超长设定'.repeat(500) },
    json_data: '{"heavy":true}',
  })

  const full = await store.ensureFullCharacter('a.png')
  expect(full.json_data).toBe('{"heavy":true}')
  // list.value[0] 保持原本轻量摘要引用不变，避免悬停触发 2,000 卡重排
  expect(store.list[0]).toBe(refBefore)
  expect(store.list[0]?.json_data).toBeUndefined()
  expect(store.findCharacter('a.png')).toBe(refBefore)
})
