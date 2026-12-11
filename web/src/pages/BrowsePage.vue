<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore } from '@/stores/ui'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { useSessionStore } from '@/stores/session'
import type { Character, CharacterStartSelection, ChatEntry, ModelProfile, StoryCard } from '@/api/types'
import { fetchCharacterSessions, type CharacterSessionEntry } from '@/api/characters'
import { useStoriesStore } from '@/stores/stories'
import CharacterStartDialog from '@/components/chat/CharacterStartDialog.vue'
import StCompatibilityDialog from '@/components/chat/StCompatibilityDialog.vue'
import DefaultModelPicker from '@/components/browse/DefaultModelPicker.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import AppDrawer from '@/components/ui/AppDrawer.vue'
import AppCheckbox from '@/components/ui/AppCheckbox.vue'
import AppTabs from '@/components/ui/AppTabs.vue'
import BrowseCharacterCard from '@/components/browse/BrowseCharacterCard.vue'
import CharacterDetailDialog from '@/components/browse/CharacterDetailDialog.vue'
import BrowseStoryCard from '@/components/browse/BrowseStoryCard.vue'
import SearchInput from '@/components/ui/SearchInput.vue'
import { getApiErrorMessage } from '@/api/client'
import { useRecentChatsStore } from '@/stores/recentChats'
import { formatRelative, stripJsonlName } from '@/lib/format'
import { getCharacterBrowseSummary, getCharacterTags } from '@/lib/characterMeta'
import {
  findLatestChatForCharacter,
  uniqueBrowseStories,
  uniqueRecentChatsByCharacter,
  zhCollator,
} from '@/lib/browseCharacters'
import { createChatFromCharacter } from '@/lib/storyStart'
import { analyzeCharacterRuntime } from '@/lib/characterRuntime'
import { useStCompatibilityGate } from '@/composables/useStCompatibilityGate'

type BrowseTab = 'characters' | 'stories' | 'chats'

const router = useRouter()
const route = useRoute()
const store = useCharactersStore()
const ui = useUiStore()
const models = useModelProfilesStore()
const session = useSessionStore()
store.hydrateFromCache(session.user?.handle)

const storiesStore = useStoriesStore()
const stories = computed(() => uniqueBrowseStories(storiesStore.stories, store.list))
const recentStore = useRecentChatsStore()
const chatEntries = computed(() => recentStore.entries)
const chatsLoading = computed(() => recentStore.loading)
const loading = ref(store.list.length === 0)
const showCharacterSkeleton = computed(() => loading.value && store.list.length === 0)
const slowLoadingHint = ref(false)
let slowLoadingTimer: ReturnType<typeof setTimeout> | null = null
let prefetchTimer: ReturnType<typeof setTimeout> | null = null
const loadMoreSentinel = ref<HTMLElement | null>(null)
let loadMoreObserver: IntersectionObserver | null = null

function normalizeTab(value: unknown): BrowseTab {
  return value === 'stories' || value === 'chats' ? value : 'characters'
}

const activeTab = ref<BrowseTab>(normalizeTab(route.query.tab))
const charFilter = ref<'all' | 'recent' | 'favorites' | 'withChat'>('all')
const noImage = ref(false)
const displayOptionsOpen = ref(false)
const startingNewChat = ref(false)
const startDialogOpen = ref(false)
const startCharacter = ref<Character | null>(null)
const detailOpen = ref(false)
const detailCharacter = ref<Character | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailSessions = ref<CharacterSessionEntry[]>([])
const detailSessionsLoading = ref(false)
let detailRequest = 0
const detailAnalysis = computed(() => detailCharacter.value && !detailLoading.value && !detailError.value
  ? analyzeCharacterRuntime(detailCharacter.value) : null)
const detailLatestChatInfo = computed(() => findLatestChatForCharacter(detailCharacter.value, chatEntries.value, store.list))
const modelPickerOpen = ref(false)
const allTagsDrawerOpen = ref(false)
const allTagsSearch = ref('')
const searchQuery = ref(typeof route.query.q === 'string' ? route.query.q : '')
const debouncedSearch = ref(searchQuery.value)
const BROWSE_PAGE_BATCH = 24
const SECONDARY_TAB_BATCH = 36
const visibleCharCount = ref(BROWSE_PAGE_BATCH)
const visibleStoryCount = ref(SECONDARY_TAB_BATCH)
const visibleChatCount = ref(SECONDARY_TAB_BATCH)
const brokenChatThumbs = ref<Record<string, boolean>>({})
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null

watch(searchQuery, (next) => {
  visibleCharCount.value = BROWSE_PAGE_BATCH
  visibleStoryCount.value = SECONDARY_TAB_BATCH
  visibleChatCount.value = SECONDARY_TAB_BATCH
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  if (!next.trim()) {
    debouncedSearch.value = ''
    return
  }
  searchDebounceTimer = setTimeout(() => {
    debouncedSearch.value = next
  }, 140)
})

watch(() => route.query.q, (q) => {
  if (typeof q === 'string' && q !== searchQuery.value) {
    searchQuery.value = q
    debouncedSearch.value = q
  }
})
const {
  dialogOpen: compatDialogOpen,
  launching: compatLaunching,
  character: compatCharacter,
  analysis: compatAnalysis,
  gate: compatibilityGate,
  confirmLaunch: confirmCompatibilityLaunch,
  launchCharacter: launchCompatibilityCharacter,
} = useStCompatibilityGate()

const searchPlaceholder = computed(() => {
  if (activeTab.value === 'stories') return '搜索故事卡（标题、简介、标签）…'
  if (activeTab.value === 'chats') return '搜索聊天记录…'
  return '搜索角色（名称、简介、标签）…'
})

function includesQuery(fields: Array<string | undefined | null>): boolean {
  const q = debouncedSearch.value.trim().toLowerCase()
  if (!q) return true
  return fields.some((f) => (f || '').toLowerCase().includes(q))
}

watch(activeTab, (tab) => {
  if (route.query.tab !== tab) void router.replace({ query: { ...route.query, tab } })
  if (tab === 'chats') void recentStore.load(true)
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
})

function goTab(tab: BrowseTab) {
  activeTab.value = tab
}

function focusTab(tab: BrowseTab) {
  activeTab.value = tab
  if (typeof window === 'undefined') return
  window.setTimeout(() => {
    document.getElementById('browse-results')?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'start',
    })
  }, 0)
}

const tabs = computed(() => [
  { key: 'characters' as const, label: '选角色', badge: store.browseCharacters.length },
  { key: 'stories' as const, label: '故事开局', badge: stories.value.length || undefined },
  { key: 'chats' as const, label: '继续聊天', badge: chatEntries.value.length || undefined },
])

const characterVariantLabels = computed(() => {
  const groups = new Map<string, Character[]>()
  for (const character of store.browseCharacters) {
    const group = groups.get(character.name) || []
    group.push(character)
    groups.set(character.name, group)
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    group.sort((a, b) => zhCollator.compare(a.avatar, b.avatar))
    group.forEach((character, index) => labels.set(character.avatar, `同名版本 ${index + 1}`))
  }
  return labels
})

watch(() => route.query.tab, value => { activeTab.value = normalizeTab(value) })

function toTimestamp(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return new Date(value).getTime()
  return NaN
}

function isProfileUsable(profile: ModelProfile): boolean {
  return Boolean(profile.id && profile.model && profile.enabled !== false)
}

const hasUsableModel = computed(() => models.profiles.some(isProfileUsable))

const activeModelTitle = computed(() =>
  models.activeProfile.model || models.activeProfile.name || '选择模型',
)

const activeModelReady = computed(() => isProfileUsable(models.activeProfile))

type TabAction = {
  actionLabel: string
  variant: 'gradient' | 'secondary'
  action: () => void
}

const activeTabMeta = computed<TabAction>(() => {
  if (activeTab.value === 'stories') {
    return {
      actionLabel: '去创作',
      variant: 'gradient',
      action: () => router.push('/create?kind=story'),
    }
  }
  if (activeTab.value === 'chats') {
    return {
      actionLabel: '随机新聊天',
      variant: 'secondary',
      action: startNewChat,
    }
  }
  return {
    actionLabel: store.browseCharacters.length ? '随机角色' : '去创作',
    variant: store.browseCharacters.length ? 'secondary' : 'gradient',
    action: () => (store.browseCharacters.length ? pickRandom() : router.push('/create?kind=character')),
  }
})


// 角色卡标签多选筛选（“或”关系，与本地控制台一致）
const activeCharTags = ref<string[]>([])

function toggleCharTag(tag: string) {
  activeCharTags.value = activeCharTags.value.includes(tag)
    ? activeCharTags.value.filter(item => item !== tag)
    : [...activeCharTags.value, tag]
}

const allCharacterTags = computed(() => {
  const counter = new Map<string, number>()
  for (const c of store.browseCharacters) {
    const tags = c.tags?.length ? c.tags : c.data?.tags || []
    for (const t of tags) {
      const key = String(t || '').trim()
      if (!key) continue
      counter.set(key, (counter.get(key) || 0) + 1)
    }
  }
  return [...counter.entries()]
    .sort((a, b) => b[1] - a[1] || zhCollator.compare(a[0], b[0]))
    .map(([tag, count]) => ({ tag, count }))
})

const popularTags = computed(() => allCharacterTags.value.slice(0, 24))

const pinnedExtraTags = computed(() => {
  if (!activeCharTags.value.length) return []
  const popularSet = new Set(popularTags.value.map((item) => item.tag))
  const countMap = new Map(allCharacterTags.value.map((item) => [item.tag, item.count]))
  return activeCharTags.value
    .filter((tag) => !popularSet.has(tag))
    .map((tag) => ({ tag, count: countMap.get(tag) || 0 }))
})

const filteredDrawerTags = computed(() => {
  const q = allTagsSearch.value.trim().toLowerCase()
  if (!q) return allCharacterTags.value
  return allCharacterTags.value.filter((item) => item.tag.toLowerCase().includes(q))
})

async function resolveRuntime(character: Character, chat = ''): Promise<boolean> {
  const fullCharacter = await store.ensureFullCharacter(character.avatar)
  if (compatibilityGate(fullCharacter, chat)) return true
  startCharacter.value = fullCharacter
  return false
}

async function openCharacter(character: Character) {
  const request = ++detailRequest
  detailCharacter.value = character
  detailError.value = ''
  detailLoading.value = true
  detailSessions.value = []
  detailSessionsLoading.value = true
  detailOpen.value = true

  void fetchCharacterSessions(character.avatar, character.content_hash)
    .then((sessions) => {
      if (request === detailRequest && detailOpen.value) {
        detailSessions.value = sessions
      }
    })
    .catch(() => {
      if (request === detailRequest && detailOpen.value) {
        detailSessions.value = []
      }
    })
    .finally(() => {
      if (request === detailRequest) detailSessionsLoading.value = false
    })

  try {
    const fullCharacter = await store.ensureFullCharacter(character.avatar)
    if (request !== detailRequest || !detailOpen.value) return
    detailCharacter.value = fullCharacter
    if (!character.content_hash && fullCharacter.content_hash) {
      detailSessionsLoading.value = true
      void fetchCharacterSessions(fullCharacter.avatar, fullCharacter.content_hash)
        .then((sessions) => {
          if (request === detailRequest && detailOpen.value) {
            detailSessions.value = sessions
          }
        })
        .finally(() => {
          if (request === detailRequest) detailSessionsLoading.value = false
        })
    }
  } catch (e: unknown) {
    if (request === detailRequest && detailOpen.value) detailError.value = `读取角色卡失败：${getApiErrorMessage(e)}`
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}

watch(detailOpen, open => { if (!open) detailRequest += 1 }, { flush: 'sync' })
onBeforeUnmount(() => {
  detailRequest += 1
  if (prefetchTimer) clearTimeout(prefetchTimer)
  if (slowLoadingTimer) clearTimeout(slowLoadingTimer)
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  loadMoreObserver?.disconnect()
  loadMoreObserver = null
})

watch(loadMoreSentinel, (el) => {
  loadMoreObserver?.disconnect()
  loadMoreObserver = null
  if (!el || typeof IntersectionObserver === 'undefined') return
  loadMoreObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      visibleCharCount.value += BROWSE_PAGE_BATCH
    }
  }, { rootMargin: '480px 0px' })
  loadMoreObserver.observe(el)
})

function schedulePrefetch(character: Character) {
  if (prefetchTimer) clearTimeout(prefetchTimer)
  prefetchTimer = setTimeout(() => {
    store.prefetchCharacter(character.avatar)
  }, 120)
}

function cancelPrefetch() {
  if (prefetchTimer) {
    clearTimeout(prefetchTimer)
    prefetchTimer = null
  }
}

async function handleToggleFav(character: Character) {
  try {
    await store.toggleFav(character)
  } catch (e: unknown) {
    ui.addToast(`收藏操作失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function continueCharacterDetails() {
  const character = detailCharacter.value
  if (!character || !detailAnalysis.value || detailLoading.value || detailError.value || compatLaunching.value) return
  if (detailAnalysis.value.requiresCompatibility) {
    await launchCompatibilityCharacter(character)
    return
  }
  detailOpen.value = false
  startCharacter.value = character
  startDialogOpen.value = true
}

async function resumeCharacterDetails(entry: ChatEntry | CharacterSessionEntry) {
  const targetAvatar = entry.avatar || detailCharacter.value?.avatar || ''
  if (!targetAvatar || compatLaunching.value) return
  const targetChatId = entry.file_id || stripJsonlName(entry.file_name)
  if (detailAnalysis.value?.requiresCompatibility) {
    try {
      const target = targetAvatar === detailCharacter.value?.avatar
        ? detailCharacter.value!
        : await store.ensureFullCharacter(targetAvatar)
      await launchCompatibilityCharacter(target, targetChatId)
    } catch (e: unknown) {
      ui.addToast(`读取角色卡失败：${getApiErrorMessage(e)}`, 'error')
    }
    return
  }
  detailOpen.value = false
  router.push({
    path: `/chat/${encodeURIComponent(targetAvatar)}`,
    query: { chat: targetChatId },
  })
}

function retryCharacterDetails() {
  if (detailCharacter.value) void openCharacter(detailCharacter.value)
}

function getChatCharacter(entry: ChatEntry): Character | undefined {
  return entry.avatar ? store.findCharacter(entry.avatar) : undefined
}

function getChatCharacterName(entry: ChatEntry): string {
  return (
    getChatCharacter(entry)?.name ||
    entry.character_name ||
    entry.avatar?.replace(/\.png$/i, '') ||
    '未知角色'
  )
}

function chatThumbnail(entry: ChatEntry): string {
  if (!entry.avatar) return ''
  return `/thumbnail?type=avatar&file=${encodeURIComponent(entry.avatar)}`
}

function getChatTitle(entry: ChatEntry): string {
  return entry.file_id || stripJsonlName(entry.file_name)
}

async function openChatEntry(entry: ChatEntry) {
  if (!entry.avatar) {
    ui.addToast('暂不支持从简版 UI 打开群组聊天', 'warning')
    return
  }
  const entryCharacter = getChatCharacter(entry)
  if (entryCharacter) {
    try {
      if (await resolveRuntime(entryCharacter, entry.file_name)) return
    } catch (e: unknown) {
      ui.addToast(`读取角色卡失败：${getApiErrorMessage(e)}`, 'error')
      return
    }
  }
  router.push({
    path: `/chat/${encodeURIComponent(entry.avatar)}`,
    query: { chat: stripJsonlName(entry.file_name) },
  })
}

function pickRandom() {
  const pool = store.browseCharacters
  if (!pool.length) {
    ui.addToast('还没有角色,先导入或新建一个吧', 'warning')
    return
  }
  void openCharacter(pool[Math.floor(Math.random() * pool.length)])
}

function startNewChat() {
  const pool = store.browseCharacters
  if (!pool.length) {
    ui.addToast('先导入或新建一个角色，再开始新聊天', 'warning')
    router.push('/create?kind=character')
    return
  }

  void openCharacter(pool[Math.floor(Math.random() * pool.length)])
}

async function confirmCharacterStart(selection: CharacterStartSelection) {
  const character = startCharacter.value
  if (!character || startingNewChat.value) return
  startingNewChat.value = true
  try {
    const fileName = await createChatFromCharacter(character, {
      greeting: selection.greeting,
      greetingIndex: selection.greetingIndex,
      persona: selection.persona,
      profileId: models.activeProfileId,
    })
    startDialogOpen.value = false
    ui.addToast(`已为「${character.name}」创建新聊天`, 'success')
    router.push({
      path: `/chat/${encodeURIComponent(character.avatar)}`,
      query: { chat: fileName },
    })
  } catch (e: unknown) {
    ui.addToast(`创建聊天失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    startingNewChat.value = false
  }
}

function getStoryCharacter(story: StoryCard): Character | undefined {
  return store.findCharacter(story.characterAvatar)
}

function openStoryDetail(story: StoryCard) {
  router.push(`/story/${encodeURIComponent(story.id)}`)
}

const sortedChats = computed(() =>
  [...chatEntries.value].sort((a, b) => toTimestamp(b.last_mes) - toTimestamp(a.last_mes)),
)

const recentChats = computed(() => uniqueRecentChatsByCharacter(sortedChats.value, store.list, 12))

// 用 string 而非字面量联合：AppSelect 的 v-model 只回传 string
const charSort = ref<string>('smart')
const charSortOptions = [
  { key: 'smart' as const, label: '推荐' },
  { key: 'recent' as const, label: '最近' },
  { key: 'popular' as const, label: '最热' },
  { key: 'name' as const, label: '名称' },
]

function charLastChatMs(c: Character): number {
  const v = c.date_last_chat
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    const t = new Date(v).getTime()
    return Number.isFinite(t) ? t : 0
  }
  return 0
}

const sortedCharacters = computed(() => {
  const list = [...store.browseCharacters]
  if (charSort.value === 'recent') {
    list.sort((a, b) => charLastChatMs(b) - charLastChatMs(a) || zhCollator.compare(a.name, b.name))
  } else if (charSort.value === 'popular') {
    list.sort((a, b) => (Number(b.chat_size) || 0) - (Number(a.chat_size) || 0) || zhCollator.compare(a.name, b.name))
  } else if (charSort.value === 'name') {
    list.sort((a, b) => zhCollator.compare(a.name, b.name))
  } else {
    list.sort((a, b) => {
      const favDiff = (b.fav === 'true' ? 1 : 0) - (a.fav === 'true' ? 1 : 0)
      if (favDiff !== 0) return favDiff
      const ac = Number(a.chat_size) || 0
      const bc = Number(b.chat_size) || 0
      if (ac !== bc) return bc - ac
      return zhCollator.compare(a.name, b.name)
    })
  }
  return list
})

const filteredCharacters = computed(() => {
  let list = sortedCharacters.value
  const now = Date.now()
  const dayMs = 24 * 3600 * 1000
  if (charFilter.value === 'favorites') {
    list = list.filter((c) => c.fav === 'true')
  } else if (charFilter.value === 'withChat') {
    list = list.filter((c) => Number(c.chat_size || 0) > 0)
  } else if (charFilter.value === 'recent') {
    list = list.filter((c) => {
      const t = typeof c.date_last_chat === 'number' ? c.date_last_chat
        : typeof c.date_last_chat === 'string' ? new Date(c.date_last_chat).getTime()
        : 0
      return t && (now - t) < 7 * dayMs
    })
  }
  if (activeCharTags.value.length) {
    const wanted = new Set(activeCharTags.value)
    list = list.filter((c) => getCharacterTags(c).some((tag) => wanted.has(String(tag))))
  }
  if (debouncedSearch.value.trim()) {
    list = list.filter((c) =>
      includesQuery([c.name, getCharacterBrowseSummary(c), getCharacterTags(c).join(' ')]),
    )
  }
  return list
})

const visibleCharacters = computed(() => filteredCharacters.value.slice(0, visibleCharCount.value))

const detailIndex = computed(() => {
  if (!detailCharacter.value) return -1
  return filteredCharacters.value.findIndex((c) => c.avatar === detailCharacter.value!.avatar)
})
const hasPrevDetail = computed(() => detailIndex.value > 0)
const hasNextDetail = computed(() => (
  detailIndex.value >= 0 && detailIndex.value < filteredCharacters.value.length - 1
))

function flipDetailCharacter(delta: -1 | 1) {
  const nextIdx = detailIndex.value + delta
  if (nextIdx < 0 || nextIdx >= filteredCharacters.value.length) return
  if (nextIdx >= visibleCharCount.value) {
    visibleCharCount.value = Math.min(filteredCharacters.value.length, nextIdx + BROWSE_PAGE_BATCH)
  }
  void openCharacter(filteredCharacters.value[nextIdx])
}

watch([charFilter, charSort, activeCharTags], () => {
  visibleCharCount.value = BROWSE_PAGE_BATCH
})

function ensureViewportFilled() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  void nextTick(() => {
    if (
      activeTab.value === 'characters'
      && !loading.value
      && visibleCharCount.value < filteredCharacters.value.length
      && document.documentElement.scrollHeight <= window.innerHeight + 160
    ) {
      visibleCharCount.value = Math.min(
        filteredCharacters.value.length,
        visibleCharCount.value + BROWSE_PAGE_BATCH,
      )
    }
  })
}

watch([() => filteredCharacters.value.length, visibleCharCount, activeTab, loading], ensureViewportFilled)

const filteredStories = computed(() => {
  if (!debouncedSearch.value.trim()) return stories.value
  return stories.value.filter((s) =>
    includesQuery([s.title, s.summary, s.scenario, (s.tags || []).join(' '), getStoryCharacter(s)?.name]),
  )
})

const visibleStories = computed(() => filteredStories.value.slice(0, visibleStoryCount.value))

const filteredChats = computed(() => {
  if (!debouncedSearch.value.trim()) return sortedChats.value
  return sortedChats.value.filter((entry) =>
    includesQuery([getChatTitle(entry), getChatCharacterName(entry), entry.mes]),
  )
})

const visibleChats = computed(() => filteredChats.value.slice(0, visibleChatCount.value))

const charFilterOptions = [
  { value: 'all' as const, label: '全部' },
  { value: 'recent' as const, label: '最近' },
  { value: 'favorites' as const, label: '收藏' },
  { value: 'withChat' as const, label: '有聊天' },
]

const resultCount = computed(() => activeTab.value === 'characters'
  ? filteredCharacters.value.length : activeTab.value === 'stories'
    ? filteredStories.value.length : filteredChats.value.length)
const hasActiveFilters = computed(() => Boolean(searchQuery.value.trim() || (activeTab.value === 'characters' && (charFilter.value !== 'all' || activeCharTags.value.length))))
function resetFilters() {
  searchQuery.value = ''
  charFilter.value = 'all'
  activeCharTags.value = []
}

async function loadBrowseData(forceRefresh = false) {
  // 已有内存或本地 SWR 缓存时 0ms 瞬开不闪骨架屏，后台静默刷新最新列表。
  store.hydrateFromCache(session.user?.handle)
  loading.value = store.list.length === 0
  slowLoadingHint.value = false
  if (slowLoadingTimer) clearTimeout(slowLoadingTimer)
  if (loading.value) {
    slowLoadingTimer = setTimeout(() => {
      if (loading.value && store.list.length === 0) {
        slowLoadingHint.value = true
      }
    }, 3500)
  }
  void recentStore.load(activeTab.value === 'chats', true)
  if (session.isAdmin) {
    void models.loadSecrets().catch(() => undefined)
  }
  void storiesStore.load()
  try {
    await store.load(forceRefresh || Boolean(store.error))
  } finally {
    if (slowLoadingTimer) {
      clearTimeout(slowLoadingTimer)
      slowLoadingTimer = null
    }
    slowLoadingHint.value = false
    loading.value = false
  }
}
onMounted(() => { void loadBrowseData() })
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <header class="flex items-center justify-between border-b border-border-subtle px-4 py-3 md:hidden">
      <span class="flex items-center gap-2 text-lg font-semibold tracking-wide"><span class="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-gradient text-sm text-white">A</span>AIBAR</span>
      <div class="flex items-center gap-1.5">
        <button
          type="button"
          class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-ink-primary/[0.06] hover:text-ink-primary"
          :aria-label="ui.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'"
          @click="ui.setTheme(ui.theme === 'dark' ? 'light' : 'dark')"
        >
          <svg v-if="ui.theme === 'dark'" class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364-.707-.707M6.343 6.343l-.707-.707m12.728 0-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
          </svg>
          <svg v-else class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
          </svg>
        </button>
        <button
          type="button"
          class="flex h-9 w-9 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-ink-primary/[0.06] hover:text-ink-primary"
          aria-label="设置"
          @click="router.push('/settings')"
        >
          <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
        <AppButton variant="secondary" size="sm" @click="router.push('/create?kind=character')">创建角色</AppButton>
      </div>
    </header>
    <main class="page-shell">
      <div class="space-y-4">
        <section class="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight">今天想和谁聊？</h1>
            <p class="mt-1 text-sm leading-5 text-ink-secondary">遇见一个角色，开启一段属于你的故事。</p>
          </div>
          <div class="hidden items-center gap-2 md:flex">
            <AppButton variant="secondary" @click="router.push('/import/script')">
              一键搬运卡片
            </AppButton>
            <AppButton variant="secondary" @click="router.push('/hub')">
              逛社区找卡
            </AppButton>
            <AppButton variant="secondary" @click="router.push('/create?kind=character')">
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" d="M12 5v14M5 12h14" /></svg>
              创建角色
            </AppButton>
          </div>
        </section>

        <!-- 新手冷启动社区引导卡片：仅在私人库 <= 1 张默认卡且无搜索时展示 -->
        <section
          v-if="!showCharacterSkeleton && !store.loading && store.browseCharacters.length <= 1 && !searchQuery.trim()"
          class="flex flex-col gap-3 rounded-2xl border border-brand-500/25 bg-brand-500/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div class="min-w-0">
            <p class="text-sm font-semibold text-ink-primary">刚来到 AIBAR？去社区广场挑选现成的角色与故事开局</p>
            <p class="mt-0.5 text-xs text-ink-secondary">这里展示的是你的私人角色目录；社区中的角色卡点击「开始聊天」即可一键复制进你的私人空间。</p>
          </div>
          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <AppButton size="sm" variant="gradient" @click="router.push('/hub')">浏览社区作品 →</AppButton>
            <AppButton size="sm" variant="secondary" @click="router.push('/import/script')">链接一键搬运</AppButton>
            <AppButton size="sm" variant="secondary" @click="router.push('/characters')">本地导入</AppButton>
          </div>
        </section>
        <div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 md:flex md:flex-wrap md:gap-3">
          <SearchInput v-model="searchQuery" :placeholder="searchPlaceholder" class="col-span-2 min-w-0 md:min-w-[min(100%,16rem)] md:flex-1" />
          <button
            class="flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm text-ink-secondary transition-colors hover:border-brand-500/50"
            aria-label="选择默认模型"
            aria-haspopup="dialog"
            :aria-expanded="modelPickerOpen"
            @click="modelPickerOpen = true"
          >
            <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="activeModelReady ? 'bg-success' : 'bg-warning'" />
            <span class="min-w-0 max-w-[12rem] truncate" :title="activeModelTitle">{{ activeModelTitle }}</span>
            <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="m8 10 4 4 4-4" /></svg>
          </button>
          <AppButton :variant="activeTabMeta.variant" :loading="startingNewChat" @click="activeTabMeta.action">{{ activeTabMeta.actionLabel }}</AppButton>
        </div>
          <section
            v-if="models.loaded && !hasUsableModel"
            class="flex flex-col gap-3 rounded-xl border border-warning/25 bg-warning/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <p class="text-sm font-semibold text-warning-strong">暂无可用模型</p>
              <p class="mt-1 text-sm text-ink-secondary">{{ session.isAdmin ? '请先添加并启用一个共享模型。' : '管理员还没有提供可用的共享模型。' }}</p>
            </div>
            <AppButton v-if="session.isAdmin" size="sm" variant="secondary" @click="router.push({ path: '/settings', query: { tab: 'model' } })">去配置</AppButton>
          </section>

          <!-- 最近在聊 -->
          <section
            v-if="!loading && recentChats.length && activeTab !== 'chats' && !searchQuery.trim()"
            class="relative space-y-2"
          >
            <div class="hidden items-center justify-between md:flex">
              <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary">
                <span class="h-1.5 w-1.5 rounded-full bg-brand-gradient" />
                最近在聊
              </h3>
              <button class="text-xs text-brand-300 transition-colors hover:text-brand-200" @click="goTab('chats')">
                查看全部
              </button>
            </div>
            <div
              class="relative -mx-1 flex gap-3 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              aria-label="最近在聊"
            >
              <button
                v-for="entry in recentChats"
                :key="entry.avatar ? `${entry.avatar}:${entry.file_name}` : entry.file_name"
                class="group flex w-56 shrink-0 items-center gap-2.5 rounded-xl bg-surface p-2.5 text-left shadow-sm ring-1 ring-border-subtle transition-all duration-200 hover:-translate-y-0.5 hover:ring-brand-500/40 hover:shadow-glow"
                @click="openChatEntry(entry)"
              >
                <img
                  v-if="chatThumbnail(entry) && !brokenChatThumbs[entry.avatar || entry.file_name]"
                  :src="chatThumbnail(entry)"
                  loading="lazy"
                  decoding="async"
                  alt=""
                  class="h-10 w-10 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
                  :class="ui.privacyBlur ? 'blur-sm group-hover:blur-none' : ''"
                  @error="brokenChatThumbs[entry.avatar || entry.file_name] = true"
                />
                <div v-else class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500/30 to-accent-500/20 text-xl ring-1 ring-border-subtle">💬</div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <p class="min-w-0 flex-1 truncate text-sm font-semibold text-ink-primary">{{ getChatCharacterName(entry) }}</p>
                    <span
                      v-if="entry.chatCount > 1"
                      class="shrink-0 rounded-full bg-brand-500/12 px-1.5 py-0.5 text-[10px] font-medium text-brand-300"
                    >
                      {{ entry.chatCount }}段
                    </span>
                  </div>
                  <p class="truncate text-xs text-ink-muted"><span class="md:hidden">继续上次的对话</span><span class="hidden md:inline">{{ entry.mes || '继续上次的对话' }}</span></p>
                  <p class="mt-0.5 hidden text-[11px] text-ink-muted md:block">{{ formatRelative(entry.last_mes) }}</p>
                </div>
              </button>
            </div>
          </section>

          <!-- 结果区 -->
          <div id="browse-results" class="scroll-mt-20 space-y-3">
            <div class="flex items-center gap-4">
            <AppTabs v-model="activeTab" :tabs="tabs" aria-label="探索内容" class="min-w-0 flex-1" />
            <div class="hidden shrink-0 items-center gap-3 text-xs text-ink-muted md:flex" aria-live="polite" role="status">
              <span>{{ activeTab === 'characters' && loading || activeTab === 'chats' && chatsLoading || activeTab === 'stories' && storiesStore.loading ? '正在加载…' : `${resultCount} ${activeTab === 'chats' ? '条聊天记录' : activeTab === 'stories' ? '个故事' : '个角色'}` }}</span>
              <button v-if="hasActiveFilters" class="min-h-8 text-brand-300 hover:underline" @click="resetFilters">重置筛选</button>
            </div>
            </div>
            <!-- 加载骨架 -->
            <div v-if="activeTab === 'chats' && chatsLoading && !chatEntries.length" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div v-for="n in 6" :key="n" class="rounded-2xl bg-surface p-5 ring-1 ring-border-subtle">
                <div class="flex gap-4">
                  <div class="skeleton h-16 w-16 shrink-0 rounded-lg" />
                  <div class="min-w-0 flex-1 space-y-2">
                    <div class="skeleton h-4 w-2/3" />
                    <div class="skeleton h-3 w-1/3" />
                    <div class="skeleton h-3 w-full" />
                  </div>
                </div>
                <div class="skeleton mt-3 h-3 w-1/2" />
              </div>
            </div>
            <div v-else-if="activeTab === 'characters' && showCharacterSkeleton || activeTab === 'stories' && storiesStore.loading && !stories.length" class="space-y-4">
              <div
                v-if="slowLoadingHint && activeTab === 'characters'"
                class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-500/20 bg-brand-500/[0.06] px-4 py-2.5 text-xs text-ink-secondary"
              >
                <span>首次同步大量角色卡可能需要几秒，完成后下次打开将瞬间加载…</span>
                <AppButton size="sm" variant="secondary" @click="loadBrowseData(true)">立即刷新重试</AppButton>
              </div>
              <div class="resource-grid">
                <div v-for="n in 10" :key="n" class="overflow-hidden rounded-2xl bg-surface ring-1 ring-border-subtle">
                  <div class="skeleton aspect-square w-full" />
                  <div class="space-y-2 p-3">
                    <div class="skeleton h-3 w-3/4" />
                    <div class="skeleton h-3 w-1/2" />
                  </div>
                </div>
              </div>
            </div>

            <!-- 角色卡列表 -->
            <section v-if="!showCharacterSkeleton && activeTab === 'characters'">
              <!-- 筛选行：桌面端并排，移动端横向滚动 -->
              <div class="mb-3 flex flex-wrap items-center gap-2 md:flex-nowrap">
                <AppSegmentedControl v-model="charFilter" :options="charFilterOptions" size="sm" aria-label="角色筛选" />
                <div class="flex-1" />
                <button class="icon-button border border-border-subtle md:hidden" :class="noImage || charSort !== 'smart' ? 'bg-brand-500/10 text-brand-300' : ''" aria-label="显示与排序" @click="displayOptionsOpen = true">
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path stroke-linecap="round" d="M4 7h9m4 0h3M4 17h3m4 0h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
                </button>
                <button v-if="hasActiveFilters" class="min-h-8 text-xs text-brand-300 md:hidden" @click="resetFilters">重置</button>
                <AppSelect v-model="charSort" class="hidden w-36 shrink-0 md:block" aria-label="角色排序">
                  <option v-for="o in charSortOptions" :key="o.key" :value="o.key">排序 · {{ o.label }}</option>
                </AppSelect>
                <button
                  type="button"
                  :class="[
                    'hidden h-10 shrink-0 items-center rounded-xl px-3 md:inline-flex text-sm font-medium ring-1 transition-all',
                    ui.privacyBlur
                      ? 'bg-brand-500/20 text-brand-200 ring-brand-500/40'
                      : 'text-ink-secondary ring-border-subtle hover:bg-ink-primary/5 hover:text-ink-primary',
                  ]"
                  :aria-pressed="ui.privacyBlur"
                  @click="ui.togglePrivacyBlur()"
                >
                  隐私模糊
                </button>
                <button
                  :class="[
                    'hidden h-10 shrink-0 items-center rounded-xl px-3 md:inline-flex text-sm font-medium ring-1 transition-all',
                    noImage
                      ? 'bg-brand-500/20 text-brand-200 ring-brand-500/40'
                      : 'text-ink-secondary ring-border-subtle hover:bg-ink-primary/5 hover:text-ink-primary',
                  ]"
                  :aria-pressed="noImage"
                  @click="noImage = !noImage"
                >
                  无图模式
                </button>
              </div>

              <!-- 标签单行横滑 + 置顶已选标签 + 全部标签抽屉入口 -->
              <div
                v-if="popularTags.length"
                class="relative -mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                role="group"
                aria-label="标签筛选"
              >
                <button
                  v-if="activeCharTags.length"
                  class="shrink-0 rounded-full bg-brand-500/10 px-3.5 py-1.5 text-sm font-medium text-brand-300 ring-1 ring-brand-500/40 transition-all"
                  @click="activeCharTags = []"
                >
                  清除筛选 ({{ activeCharTags.length }})
                </button>
                <button
                  v-if="allCharacterTags.length > 24"
                  type="button"
                  class="shrink-0 rounded-full bg-surface px-3.5 py-1.5 text-sm font-medium text-brand-300 ring-1 ring-brand-500/35 transition-all hover:bg-brand-500/10"
                  @click="allTagsDrawerOpen = true"
                >
                  全部标签 ({{ allCharacterTags.length }})
                </button>
                <button
                  v-for="t in pinnedExtraTags"
                  :key="`pinned:${t.tag}`"
                  class="shrink-0 rounded-full bg-brand-500/15 px-3.5 py-1.5 text-sm font-medium text-brand-200 ring-1 ring-brand-500/60 transition-all"
                  :aria-pressed="true"
                  @click="toggleCharTag(t.tag)"
                >
                  #{{ t.tag }} <span v-if="t.count" class="ml-0.5 text-ink-muted">{{ t.count }}</span> ✕
                </button>
                <button
                  v-for="t in popularTags"
                  :key="t.tag"
                  :class="[
                    'shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium ring-1 transition-all',
                    activeCharTags.includes(t.tag)
                      ? 'bg-brand-500/10 text-brand-300 ring-brand-500/60'
                      : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary hover:ring-brand-500/40',
                  ]"
                  :aria-pressed="activeCharTags.includes(t.tag)"
                  @click="toggleCharTag(t.tag)"
                >
                  #{{ t.tag }} <span class="ml-0.5 text-ink-muted">{{ t.count }}</span>
                </button>
              </div>

              <!-- 空状态 -->
              <AppEmpty
                v-if="!store.browseCharacters.length && store.error"
                icon="box"
                title="角色列表加载失败"
                :description="store.error"
              >
                <template #actions>
                  <AppButton size="md" @click="loadBrowseData(true)">重试</AppButton>
                </template>
              </AppEmpty>
              <AppEmpty
                v-else-if="!store.browseCharacters.length"
                icon="box"
                title="私人空间还没有角色卡"
                description="可以去社区广场挑选现成的热门角色，或者本地导入 / 原创创建角色。"
              >
                <template #actions>
                  <AppButton size="md" variant="gradient" @click="router.push('/hub')">去社区挑角色</AppButton>
                  <AppButton size="md" variant="secondary" @click="router.push('/characters')">本地导入</AppButton>
                  <AppButton size="md" variant="secondary" @click="router.push('/create?kind=character')">原创角色</AppButton>
                </template>
              </AppEmpty>
              <AppEmpty
                v-else-if="!filteredCharacters.length"
                icon="search"
                title="私人库中没有匹配的角色"
                :description="searchQuery.trim() ? '换个关键词，或直接去社区广场搜索更多作品。' : '试试切换筛选条件。'"
              >
                <template #actions>
                  <AppButton v-if="searchQuery.trim()" size="md" variant="gradient" @click="router.push({ path: '/hub', query: { q: searchQuery.trim() } })">
                    去社区搜索「{{ searchQuery.trim() }}」
                  </AppButton>
                  <AppButton size="md" variant="secondary" @click="charFilter = 'all'; searchQuery = ''; activeCharTags = []">重置筛选</AppButton>
                </template>
              </AppEmpty>

              <template v-else>
                <div :class="noImage ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3' : 'resource-grid'">
                  <BrowseCharacterCard
                    v-for="(c, index) in visibleCharacters"
                    :key="c.avatar"
                    :character="c"
                    :variant-label="characterVariantLabels.get(c.avatar)"
                    :compact="noImage"
                    :eager="index < 4"
                    @click="openCharacter(c)"
                    @toggle-fav="handleToggleFav"
                    @prefetch="schedulePrefetch"
                    @cancel-prefetch="cancelPrefetch"
                  />
                </div>
                <div
                  v-if="filteredCharacters.length > visibleCharCount"
                  ref="loadMoreSentinel"
                  class="mt-6 flex justify-center"
                >
                  <AppButton variant="secondary" size="md" @click="visibleCharCount += BROWSE_PAGE_BATCH">
                    加载更多角色（已显示 {{ visibleCharacters.length }} / {{ filteredCharacters.length }}）
                  </AppButton>
                </div>
              </template>
            </section>

            <!-- 故事卡列表 -->
            <section v-if="!loading && activeTab === 'stories'">
              <AppEmpty v-if="storiesStore.error" icon="book" title="故事加载失败" :description="storiesStore.error">
                <template #actions><AppButton variant="secondary" @click="storiesStore.load(true)">重新加载</AppButton></template>
              </AppEmpty>
              <AppEmpty
                v-else-if="storiesStore.loaded && !stories.length"
                icon="book"
                title="还没有故事开局卡"
                description="故事卡是绑定角色、特定剧本场景与开场消息的可复用模板；可从社区克隆、导入 JSON 或自己创作。"
              >
                <template #actions>
                  <AppButton size="md" variant="gradient" @click="router.push('/hub')">逛社区故事</AppButton>
                  <AppButton size="md" variant="secondary" @click="router.push('/stories')">导入故事 JSON</AppButton>
                  <AppButton size="md" variant="secondary" @click="router.push('/create?kind=story')">原创故事</AppButton>
                </template>
              </AppEmpty>
              <AppEmpty
                v-else-if="storiesStore.loaded && !filteredStories.length"
                icon="search"
                title="没有匹配的故事卡"
                description="换个关键词试试。"
              >
                <template #actions>
                  <AppButton size="md" variant="secondary" @click="searchQuery = ''">清除搜索</AppButton>
                </template>
              </AppEmpty>

              <template v-else>
                <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <BrowseStoryCard v-for="(story, index) in visibleStories" :key="story.id" :story="story" :character="getStoryCharacter(story)" :eager="index < 3" @click="openStoryDetail(story)" />
                </div>
                <div v-if="filteredStories.length > visibleStoryCount" class="mt-6 flex justify-center">
                  <AppButton variant="secondary" size="md" @click="visibleStoryCount += SECONDARY_TAB_BATCH">
                    加载更多故事（已显示 {{ visibleStories.length }} / {{ filteredStories.length }}）
                  </AppButton>
                </div>
              </template>
            </section>

            <!-- 聊天记录列表 -->
            <section v-if="!loading && activeTab === 'chats'">
              <AppEmpty v-if="recentStore.error && !chatEntries.length" icon="chat" title="聊天记录加载失败" :description="recentStore.error">
                <template #actions><AppButton variant="secondary" @click="recentStore.load(true, true)">重新加载</AppButton></template>
              </AppEmpty>
              <div v-else-if="recentStore.error" class="mb-4 flex items-center justify-between gap-3 rounded-xl border border-warning/25 p-3 text-sm text-ink-secondary" role="alert">
                <span>未能加载完整记录，当前显示最近的聊天。</span>
                <AppButton size="sm" variant="secondary" @click="recentStore.load(true, true)">重试</AppButton>
              </div>
              <AppEmpty
                v-if="!chatsLoading && !recentStore.error && !sortedChats.length"
                icon="chat"
                title="还没有聊天记录"
                description="选一张角色卡或故事卡开始第一段对话吧。"
              >
                <template #actions>
                  <AppButton size="md" @click="focusTab('characters')">去选角色</AppButton>
                </template>
              </AppEmpty>
              <AppEmpty
                v-else-if="!chatsLoading && sortedChats.length && !filteredChats.length"
                icon="search"
                title="没有匹配的聊天"
                description="换个关键词试试。"
              >
                <template #actions>
                  <AppButton size="md" variant="secondary" @click="searchQuery = ''">清除搜索</AppButton>
                </template>
              </AppEmpty>

              <template v-else>
                <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <button
                    v-for="entry in visibleChats"
                    :key="entry.avatar ? `${entry.avatar}:${entry.file_name}` : entry.file_name"
                    style="content-visibility: auto; contain-intrinsic-size: 164px;"
                    class="group flex h-full flex-col rounded-2xl bg-surface p-5 text-left shadow-sm ring-1 ring-border-subtle transition-all duration-200 hover:-translate-y-0.5 hover:ring-brand-500/40 hover:shadow-glow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    @click="openChatEntry(entry)"
                  >
                    <div class="flex gap-4">
                      <img
                        v-if="chatThumbnail(entry) && !brokenChatThumbs[entry.avatar || entry.file_name]"
                        :src="chatThumbnail(entry)"
                        loading="lazy"
                        decoding="async"
                        alt=""
                        class="h-16 w-16 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
                        :class="ui.privacyBlur ? 'blur-md hover:blur-none group-hover:blur-none' : ''"
                        @error="brokenChatThumbs[entry.avatar || entry.file_name] = true"
                      />
                      <div v-else class="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500/30 to-accent-500/20 text-2xl ring-1 ring-border-subtle">💬</div>
                      <div class="min-w-0 flex-1">
                        <h4 class="truncate text-base font-semibold text-ink-primary">{{ getChatTitle(entry) }}</h4>
                        <p class="mt-1 truncate text-sm text-ink-muted">{{ getChatCharacterName(entry) }}</p>
                        <p class="mt-2 min-h-[2.75rem] text-sm text-ink-secondary line-clamp-2 leading-relaxed">
                          {{ entry.mes || '这条聊天还没有可预览的最后消息。' }}
                        </p>
                      </div>
                    </div>
                    <div class="mt-auto flex items-center justify-between pt-3 text-xs text-ink-muted">
                      <span>{{ entry.chat_items || 0 }} 条 · {{ entry.file_size || '未知大小' }}</span>
                      <span>{{ formatRelative(entry.last_mes) }}</span>
                    </div>
                  </button>
                </div>
                <div v-if="filteredChats.length > visibleChatCount" class="mt-6 flex justify-center">
                  <AppButton variant="secondary" size="md" @click="visibleChatCount += SECONDARY_TAB_BATCH">
                    加载更多聊天记录（已显示 {{ visibleChats.length }} / {{ filteredChats.length }}）
                  </AppButton>
                </div>
              </template>
            </section>
          </div>
      </div>

      <AppDrawer v-model="displayOptionsOpen" title="显示与排序" padded>
        <div class="space-y-5">
          <div><label for="browse-mobile-sort" class="mb-2 block text-sm font-medium">角色排序</label><AppSelect id="browse-mobile-sort" v-model="charSort"><option v-for="o in charSortOptions" :key="o.key" :value="o.key">{{ o.label }}</option></AppSelect></div>
          <AppCheckbox v-model="noImage">无图模式</AppCheckbox>
          <p class="text-xs leading-5 text-ink-muted">隐藏封面，以更紧凑的列表浏览角色。</p>
          <AppCheckbox :model-value="ui.privacyBlur" @update:model-value="ui.setPrivacyBlur($event)">隐私模糊封面</AppCheckbox>
          <p class="text-xs leading-5 text-ink-muted">将所有封面高斯模糊处理，鼠标悬停或进入详情时恢复清晰。</p>
        </div>
        <template #footer><AppButton class="w-full" @click="displayOptionsOpen = false">完成</AppButton></template>
      </AppDrawer>

      <AppDrawer v-model="allTagsDrawerOpen" :title="`全部角色标签 (${allCharacterTags.length})`" padded>
        <div class="space-y-4">
          <SearchInput v-model="allTagsSearch" placeholder="搜索标签名称…" />
          <div v-if="activeCharTags.length" class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span class="text-brand-300">已选 {{ activeCharTags.length }} 个标签（满足任一即可）</span>
            <button type="button" class="text-ink-muted hover:text-ink-primary" @click="activeCharTags = []">清空已选</button>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="item in filteredDrawerTags"
              :key="item.tag"
              type="button"
              :class="[
                'inline-flex items-center rounded-full px-3 py-1.5 text-xs font-medium ring-1 transition-colors',
                activeCharTags.includes(item.tag)
                  ? 'bg-brand-500/15 text-brand-300 ring-brand-500/60'
                  : 'bg-surface text-ink-secondary ring-border-subtle hover:text-ink-primary hover:ring-brand-500/35',
              ]"
              :aria-pressed="activeCharTags.includes(item.tag)"
              @click="toggleCharTag(item.tag)"
            >
              #{{ item.tag }} <span class="ml-1 text-ink-muted">{{ item.count }}</span>
            </button>
            <p v-if="!filteredDrawerTags.length" class="w-full py-6 text-center text-xs text-ink-muted">没有找到匹配的标签</p>
          </div>
        </div>
        <template #footer>
          <div class="flex gap-2">
            <AppButton v-if="activeCharTags.length" variant="secondary" class="flex-1" @click="activeCharTags = []">重置标签</AppButton>
            <AppButton class="flex-1" @click="allTagsDrawerOpen = false">查看 {{ filteredCharacters.length }} 个角色</AppButton>
          </div>
        </template>
      </AppDrawer>

      <DefaultModelPicker v-model="modelPickerOpen" />
      <CharacterDetailDialog
        v-model="detailOpen"
        :character="detailCharacter"
        :analysis="detailAnalysis"
        :latest-chat="detailLatestChatInfo.latest"
        :chat-count="detailLatestChatInfo.count"
        :sessions="detailSessions"
        :sessions-loading="detailSessionsLoading"
        :has-prev="hasPrevDetail"
        :has-next="hasNextDetail"
        :loading="detailLoading"
        :error="detailError"
        :busy="compatLaunching"
        @start="continueCharacterDetails"
        @resume="resumeCharacterDetails"
        @retry="retryCharacterDetails"
        @prev="flipDetailCharacter(-1)"
        @next="flipDetailCharacter(1)"
      />
      <CharacterStartDialog
        v-model="startDialogOpen"
        :character="startCharacter"
        :busy="startingNewChat"
        @start="confirmCharacterStart"
      />
      <StCompatibilityDialog
        v-model="compatDialogOpen"
        :character="compatCharacter"
        :analysis="compatAnalysis"
        :busy="compatLaunching"
        @confirm="confirmCompatibilityLaunch"
      />
    </main>
  </div>
</template>
