import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { Character } from '@/api/types'
import { getApiErrorMessage } from '@/api/client'
import { uniqueBrowseCharacters } from '@/lib/browseCharacters'
import {
  fetchCharacters,
  fetchCharacter,
  toggleFavorite as toggleFavoriteApi,
  mergeAttributes,
} from '@/api/characters'
import { useSessionStore } from './session'

const SWR_CACHE_KEY_PREFIX = 'aibar:char-summaries:v1:'
const SWR_CACHE_MAX_ITEMS = 2000
const FULL_CHARACTER_LRU_MAX = 40
const SWR_WRITE_DEBOUNCE_MS = 300

function currentAccountHandle(): string {
  try {
    return useSessionStore().user?.handle || ''
  } catch {
    return ''
  }
}

export function toCompactSwrSummary(character: Character): Character {
  const tags = Array.isArray(character.tags) && character.tags.length
    ? character.tags
    : Array.isArray(character.data?.tags)
      ? character.data.tags
      : []
  const creatorNotes = (character.creator_notes || character.data?.creator_notes || '').slice(0, 300)
  const scenario = (character.scenario || character.data?.scenario || '').slice(0, 200)
  const creator = character.data?.creator

  return {
    shallow: true,
    avatar: character.avatar,
    name: character.name,
    fav: character.fav,
    tags: tags.slice(0, 32),
    ...(character.browse_summary ? { browse_summary: character.browse_summary } : {}),
    ...(creatorNotes ? { creator_notes: creatorNotes } : {}),
    ...(scenario ? { scenario } : {}),
    ...(creator ? { data: { name: character.name, creator } } : {}),
    ...(character.content_hash ? { content_hash: character.content_hash } : {}),
    ...(character.date_added ? { date_added: character.date_added } : {}),
    ...(character.create_date ? { create_date: character.create_date } : {}),
    ...(character.date_last_chat ? { date_last_chat: character.date_last_chat } : {}),
    ...(character.chat_size ? { chat_size: character.chat_size } : {}),
    ...(character.data_size ? { data_size: character.data_size } : {}),
  }
}

function readSwrCache(handle: string): Character[] | null {
  if (!handle || typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(`${SWR_CACHE_KEY_PREFIX}${handle}`)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    return parsed.filter((item): item is Character => (
      Boolean(item && typeof item === 'object' && typeof item.avatar === 'string' && typeof item.name === 'string')
    ))
  } catch {
    return null
  }
}

function writeSwrCacheNow(handle: string, items: Character[]): void {
  if (!handle || typeof localStorage === 'undefined') return
  try {
    const compact = items.slice(0, SWR_CACHE_MAX_ITEMS).map(toCompactSwrSummary)
    localStorage.setItem(`${SWR_CACHE_KEY_PREFIX}${handle}`, JSON.stringify(compact))
  } catch {
    // Ignore storage quota errors in private browsing or restricted contexts.
  }
}

export const useCharactersStore = defineStore('characters', () => {
  const list = ref<Character[]>([])
  const loading = ref(false)
  const error = ref('')
  let requestVersion = 0
  let loadPromise: Promise<void> | null = null
  let accountVersion = 0
  let swrDebounceTimer: ReturnType<typeof setTimeout> | null = null
  const fullRequests = new Map<string, Promise<Character>>()
  // 完整角色对象独立缓存在非响应式有界 LRU 中，杜绝鼠标悬停预取写回 list.value 触发 2,000 张卡全量重排。
  const fullCharacterLru = new Map<string, Character>()

  const characters = computed(() => list.value)
  const byAvatar = computed(() => new Map(list.value.map((c) => [c.avatar, c])))
  const browseCharacters = computed(() => uniqueBrowseCharacters(list.value))

  function scheduleWriteSwrCache(handle: string, items: Character[]) {
    if (!handle || typeof localStorage === 'undefined') return
    if (swrDebounceTimer) clearTimeout(swrDebounceTimer)
    swrDebounceTimer = setTimeout(() => {
      swrDebounceTimer = null
      if (currentAccountHandle() === handle) {
        writeSwrCacheNow(handle, items)
      }
    }, SWR_WRITE_DEBOUNCE_MS)
  }

  function getCachedFullCharacter(avatar: string): Character | undefined {
    const cached = fullCharacterLru.get(avatar)
    if (!cached) return undefined
    // Move to MRU tail
    fullCharacterLru.delete(avatar)
    fullCharacterLru.set(avatar, cached)
    const summary = byAvatar.value.get(avatar)
    if (!summary) return cached
    const favChanged = summary.fav !== undefined && summary.fav !== cached.fav
    const tagsChanged = summary.tags !== undefined && summary.tags !== cached.tags
    if (!favChanged && !tagsChanged) return cached
    return {
      ...cached,
      ...(favChanged ? { fav: summary.fav } : {}),
      ...(tagsChanged ? { tags: summary.tags } : {}),
    }
  }

  function setCachedFullCharacter(character: Character) {
    if (!character?.avatar) return
    fullCharacterLru.delete(character.avatar)
    fullCharacterLru.set(character.avatar, character)
    if (fullCharacterLru.size > FULL_CHARACTER_LRU_MAX) {
      const oldestKey = fullCharacterLru.keys().next().value
      if (oldestKey !== undefined) fullCharacterLru.delete(oldestKey)
    }
  }

  function invalidateFullCharacter(avatar?: string) {
    if (avatar) {
      fullCharacterLru.delete(avatar)
      fullRequests.delete(avatar)
    } else {
      fullCharacterLru.clear()
      fullRequests.clear()
    }
  }

  function hydrateFromCache(explicitHandle?: string): boolean {
    if (list.value.length > 0) return true
    const handle = explicitHandle || currentAccountHandle()
    if (!handle) return false
    const cached = readSwrCache(handle)
    if (cached && cached.length > 0) {
      list.value = cached
      return true
    }
    return false
  }

  async function ensureFullCharacter(avatar: string): Promise<Character> {
    const cached = getCachedFullCharacter(avatar)
    if (cached && !cached.shallow && cached.data && cached.json_data) return cached

    const current = findCharacter(avatar)
    if (current && !current.shallow && current.data && current.json_data) {
      setCachedFullCharacter(current)
      return current
    }
    const pending = fullRequests.get(avatar)
    if (pending) return pending
    const version = accountVersion
    const promise = fetchCharacter(avatar).then((character) => {
      if (version !== accountVersion) throw new Error('Account changed')
      setCachedFullCharacter(character)
      syncSummaryIfChanged(character)
      return character
    }).finally(() => {
      if (fullRequests.get(avatar) === promise) fullRequests.delete(avatar)
    })
    fullRequests.set(avatar, promise)
    return promise
  }

  function findCharacter(avatar: string): Character | undefined {
    return byAvatar.value.get(avatar)
  }

  /**
   * 仅当角色不在摘要列表中，或摘要展示字段（名称 / 收藏 / 标签）确实发生改变时才更新 list.value；
   * 绝不把完整 json_data / data 塞进 list.value，避免悬停预取引起大列表响应式重算。
   */
  function syncSummaryIfChanged(character: Character) {
    const existing = byAvatar.value.get(character.avatar)
    if (!existing) return
    const nextTags = character.tags?.length ? character.tags : existing.tags
    const favChanged = character.fav !== undefined && existing.fav !== undefined && character.fav !== existing.fav
    const nameChanged = Boolean(character.name && character.name !== existing.name)
    const tagsChanged = Boolean(
      nextTags
      && (!existing.tags || nextTags.length !== existing.tags.length || nextTags.some((t, i) => t !== existing.tags![i])),
    )
    if (!favChanged && !nameChanged && !tagsChanged) return
    const index = list.value.findIndex((item) => item.avatar === character.avatar)
    if (index !== -1) {
      list.value[index] = {
        ...existing,
        ...(nameChanged ? { name: character.name } : {}),
        ...(favChanged ? { fav: character.fav } : {}),
        ...(tagsChanged ? { tags: nextTags } : {}),
      }
    }
  }

  function upsertCharacter(character: Character) {
    if (!character.shallow && character.data) {
      setCachedFullCharacter(character)
    }
    const summary = toCompactSwrSummary(character)
    const index = list.value.findIndex((item) => item.avatar === character.avatar)
    if (index === -1) {
      list.value = [...list.value, summary]
      return
    }
    list.value[index] = { ...list.value[index], ...summary }
  }

  function removeCharactersLocally(avatars: string[]) {
    if (!avatars.length) return
    const removed = new Set(avatars)
    for (const av of removed) {
      fullCharacterLru.delete(av)
      fullRequests.delete(av)
    }
    list.value = list.value.filter((item) => !removed.has(item.avatar))
    const handle = currentAccountHandle()
    if (handle) scheduleWriteSwrCache(handle, list.value)
  }

  async function load(force = false) {
    // 多个页面会在挂载时并发调用 load，复用在途请求避免重复拉全量角色列表。
    if (loadPromise && !force) return loadPromise
    const handleAtStart = currentAccountHandle()
    if (!list.value.length && handleAtStart) {
      hydrateFromCache(handleAtStart)
    }
    if (force) {
      fullCharacterLru.clear()
    }
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    const promise = (async () => {
      try {
        const fetched = await fetchCharacters()
        if (version === requestVersion) {
          list.value = fetched
          if (handleAtStart && currentAccountHandle() === handleAtStart) {
            if (swrDebounceTimer) {
              clearTimeout(swrDebounceTimer)
              swrDebounceTimer = null
            }
            writeSwrCacheNow(handleAtStart, fetched)
          }
        }
      } catch (e: unknown) {
        if (version === requestVersion) error.value = getApiErrorMessage(e, '角色列表加载失败')
      } finally {
        if (version === requestVersion) {
          loading.value = false
          loadPromise = null
        }
      }
    })()
    loadPromise = promise
    return promise
  }

  function prefetchCharacter(avatar: string): void {
    if (!avatar || avatar === 'none') return
    if (fullCharacterLru.has(avatar) || fullRequests.has(avatar)) return
    const current = findCharacter(avatar)
    if (current && !current.shallow && current.data && current.json_data) return
    void ensureFullCharacter(avatar).catch(() => undefined)
  }

  async function toggleFav(character: Character) {
    const version = requestVersion
    const idx = list.value.findIndex((c) => c.avatar === character.avatar)
    const previousFav = idx !== -1 ? list.value[idx].fav : character.fav
    const optimisticNext = previousFav !== 'true'
    if (idx !== -1) {
      list.value[idx] = {
        ...list.value[idx],
        fav: String(optimisticNext),
      }
    }
    const cachedFull = fullCharacterLru.get(character.avatar)
    if (cachedFull) {
      fullCharacterLru.set(character.avatar, { ...cachedFull, fav: String(optimisticNext) })
    }
    try {
      const next = await toggleFavoriteApi({ ...character, fav: previousFav })
      if (version !== requestVersion) return
      const currentIdx = list.value.findIndex((c) => c.avatar === character.avatar)
      if (currentIdx !== -1) {
        list.value[currentIdx] = {
          ...list.value[currentIdx],
          fav: String(next),
        }
      }
      const latestCached = fullCharacterLru.get(character.avatar)
      if (latestCached) {
        fullCharacterLru.set(character.avatar, { ...latestCached, fav: String(next) })
      }
      const handle = currentAccountHandle()
      if (handle) scheduleWriteSwrCache(handle, list.value)
    } catch (e) {
      if (version === requestVersion) {
        const rollbackIdx = list.value.findIndex((c) => c.avatar === character.avatar)
        if (rollbackIdx !== -1) {
          list.value[rollbackIdx] = {
            ...list.value[rollbackIdx],
            fav: previousFav,
          }
        }
        const rollbackCached = fullCharacterLru.get(character.avatar)
        if (rollbackCached) {
          fullCharacterLru.set(character.avatar, { ...rollbackCached, fav: previousFav })
        }
      }
      throw e
    }
  }

  async function updateTags(character: Character, tags: string[]) {
    const version = requestVersion
    await mergeAttributes(character.avatar, { tags, data: { tags } })
    if (version !== requestVersion) return
    const idx = list.value.findIndex((c) => c.avatar === character.avatar)
    if (idx !== -1) {
      list.value[idx] = { ...list.value[idx], tags, content_hash: undefined }
      const handle = currentAccountHandle()
      if (handle) scheduleWriteSwrCache(handle, list.value)
    }
    const cachedFull = fullCharacterLru.get(character.avatar)
    if (cachedFull) {
      fullCharacterLru.set(character.avatar, {
        ...cachedFull,
        tags,
        content_hash: undefined,
        ...(cachedFull.data ? { data: { ...cachedFull.data, tags } } : {}),
      })
    }
  }

  function reset() {
    accountVersion += 1
    if (swrDebounceTimer) {
      clearTimeout(swrDebounceTimer)
      swrDebounceTimer = null
    }
    fullCharacterLru.clear()
    fullRequests.clear()
    requestVersion += 1
    loadPromise = null
    list.value = []
    loading.value = false
    error.value = ''
  }

  return {
    list,
    byAvatar,
    loading,
    error,
    characters,
    browseCharacters,
    hydrateFromCache,
    ensureFullCharacter,
    invalidateFullCharacter,
    prefetchCharacter,
    findCharacter,
    upsertCharacter,
    removeCharactersLocally,
    load,
    toggleFav,
    updateTags,
    reset,
  }
})
