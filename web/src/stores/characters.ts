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
const SWR_CACHE_MAX_ITEMS = 1500

function currentAccountHandle(): string {
  try {
    return useSessionStore().user?.handle || ''
  } catch {
    return ''
  }
}

function toCompactSwrSummary(character: Character): Character {
  return {
    shallow: true,
    avatar: character.avatar,
    name: character.name,
    fav: character.fav,
    tags: Array.isArray(character.tags) ? character.tags.slice(0, 16) : [],
    ...(character.browse_summary ? { browse_summary: character.browse_summary } : {}),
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

function writeSwrCache(handle: string, items: Character[]): void {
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
  const fullRequests = new Map<string, Promise<Character>>()

  const characters = computed(() => list.value)
  const browseCharacters = computed(() => uniqueBrowseCharacters(list.value))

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
    const current = findCharacter(avatar)
    if (current && !current.shallow && current.data && current.json_data) return current
    const pending = fullRequests.get(avatar)
    if (pending) return pending
    const version = accountVersion
    const promise = fetchCharacter(avatar).then(character => {
      if (version !== accountVersion) throw new Error('Account changed')
      upsertCharacter(character)
      return character
    }).finally(() => {
      if (fullRequests.get(avatar) === promise) fullRequests.delete(avatar)
    })
    fullRequests.set(avatar, promise)
    return promise
  }

  function findCharacter(avatar: string): Character | undefined {
    return list.value.find((c) => c.avatar === avatar)
  }

  function upsertCharacter(character: Character) {
    const index = list.value.findIndex(item => item.avatar === character.avatar)
    if (index === -1) {
      list.value = [...list.value, character]
      return
    }
    list.value[index] = character
  }

  async function load(force = false) {
    // 多个页面会在挂载时并发调用 load，复用在途请求避免重复拉全量角色列表。
    if (loadPromise && !force) return loadPromise
    const handleAtStart = currentAccountHandle()
    if (!list.value.length && handleAtStart) {
      hydrateFromCache(handleAtStart)
    }
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    const promise = (async () => {
      try {
        const characters = await fetchCharacters()
        if (version === requestVersion) {
          list.value = characters
          if (handleAtStart && currentAccountHandle() === handleAtStart) {
            writeSwrCache(handleAtStart, characters)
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
      const handle = currentAccountHandle()
      if (handle) writeSwrCache(handle, list.value)
    } catch (e) {
      if (version === requestVersion) {
        const rollbackIdx = list.value.findIndex((c) => c.avatar === character.avatar)
        if (rollbackIdx !== -1) {
          list.value[rollbackIdx] = {
            ...list.value[rollbackIdx],
            fav: previousFav,
          }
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
      if (handle) writeSwrCache(handle, list.value)
    }
  }

  function reset() {
    accountVersion += 1
    fullRequests.clear()
    requestVersion += 1
    loadPromise = null
    list.value = []
    loading.value = false
    error.value = ''
  }

  return {
    list,
    loading,
    error,
    characters,
    browseCharacters,
    hydrateFromCache,
    ensureFullCharacter,
    prefetchCharacter,
    findCharacter,
    upsertCharacter,
    load,
    toggleFav,
    updateTags,
    reset,
  }
})
