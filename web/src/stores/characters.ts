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
    const version = ++requestVersion
    loading.value = true
    error.value = ''
    const promise = (async () => {
      try {
        const characters = await fetchCharacters()
        if (version === requestVersion) list.value = characters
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
