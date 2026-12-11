<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore, sharedPrivacyBlur } from '@/stores/ui'
import { useStoriesStore } from '@/stores/stories'
import type { Character, StoryCard } from '@/api/types'
import { getCharacterBrowseSummary, getCharacterTags, storyThumbnail } from '@/lib/characterMeta'
import { zhCollator } from '@/lib/browseCharacters'
import AppButton from '@/components/ui/AppButton.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import SearchInput from '@/components/ui/SearchInput.vue'

type CreateMode = 'simple' | 'advanced'
type CreateKind = 'story' | 'character'

const PAGE_BATCH = 24

const route = useRoute()
const router = useRouter()
const chars = useCharactersStore()
const ui = useUiStore()

const storiesStore = useStoriesStore()
const stories = computed(() => storiesStore.stories)

function normalizeMode(value: unknown): CreateMode {
  return value === 'advanced' ? 'advanced' : 'simple'
}

function normalizeKind(value: unknown): CreateKind {
  return value === 'story' ? 'story' : 'character'
}

const activeMode = ref<CreateMode>(normalizeMode(route.query.mode))
const activeKind = ref<CreateKind>(normalizeKind(route.query.kind))
const searchQuery = ref('')
const visibleCount = ref(PAGE_BATCH)
const brokenThumbs = ref<Record<string, boolean>>({})

function formatChatFootprint(bytes?: number): string {
  const n = Number(bytes || 0)
  if (n <= 0) return '尚未对话'
  if (n < 1024) return `已对话 · ${n} B`
  if (n < 1024 * 1024) return `已对话 · ${(n / 1024).toFixed(1)} KB`
  return `已对话 · ${(n / (1024 * 1024)).toFixed(1)} MB`
}

const modeCards = [
  {
    key: 'simple' as const,
    title: '简易创作',
    description: '一句想法开始，AI 追问几个选项，再生成可手改的初稿。',
  },
  {
    key: 'advanced' as const,
    title: '高级创作',
    description: '直接进入完整表单，自己控制全部字段、世界书、模型和 MOD。',
  },
]

const kindTabs = [
  { key: 'character' as const, label: '角色卡' },
  { key: 'story' as const, label: '故事开局' },
]

watch([activeMode, activeKind], ([mode, kind]) => {
  router.replace({ query: { ...route.query, mode, kind } })
})

watch([activeKind, searchQuery], () => {
  visibleCount.value = PAGE_BATCH
})

const sortedStories = computed(() =>
  [...stories.value].sort((a, b) =>
    new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime(),
  ),
)

const sortedCharacters = computed(() =>
  [...chars.characters].sort((a, b) => {
    const favDiff = (b.fav === 'true' ? 1 : 0) - (a.fav === 'true' ? 1 : 0)
    if (favDiff !== 0) return favDiff
    return zhCollator.compare(a.name, b.name)
  }),
)

const filteredStories = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return sortedStories.value
  return sortedStories.value.filter((story) => {
    const charName = getStoryCharacter(story)?.name || ''
    return (
      story.title.toLowerCase().includes(q)
      || (story.summary || '').toLowerCase().includes(q)
      || (story.scenario || '').toLowerCase().includes(q)
      || charName.toLowerCase().includes(q)
      || (story.tags || []).some((t) => t.toLowerCase().includes(q))
    )
  })
})

const filteredCharacters = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return sortedCharacters.value
  return sortedCharacters.value.filter((c) => {
    const tags = getCharacterTags(c)
    return (
      c.name.toLowerCase().includes(q)
      || c.avatar.toLowerCase().includes(q)
      || getCharacterBrowseSummary(c).toLowerCase().includes(q)
      || tags.some((t) => t.toLowerCase().includes(q))
    )
  })
})

const visibleStories = computed(() => filteredStories.value.slice(0, visibleCount.value))
const visibleCharacters = computed(() => filteredCharacters.value.slice(0, visibleCount.value))

const activePlan = computed(() => {
  const modeLabel = activeMode.value === 'simple' ? '简易' : '高级'
  if (activeKind.value === 'character') {
    return {
      title: `${modeLabel}创建角色卡`,
      description: activeMode.value === 'simple'
        ? '适合先把灵感变成能聊天的角色，再慢慢补设定。'
        : '适合已有完整设定时，一次填好角色卡字段。',
      actionLabel: '开始创建角色',
    }
  }
  return {
    title: `${modeLabel}创建故事开局`,
    description: activeMode.value === 'simple'
      ? '适合把一个场景、事件或开局变成可复用的聊天模板。'
      : '适合已有剧本结构时，完整配置场景、开场、世界书和 MOD。',
    actionLabel: '开始创建故事',
  }
})

const starting = ref(false)
const quickImportUrl = ref('')

function jumpToOneClickImport() {
  const url = quickImportUrl.value.trim()
  if (!url) {
    void router.push('/import/script')
    return
  }
  void router.push({ path: '/import/script', query: { url, auto: '1' } })
}

async function createTarget() {
  if (activeKind.value === 'story' && !chars.characters.length) {
    ui.addToast('故事开局需要先有角色卡', 'warning')
    activeKind.value = 'character'
    return
  }
  starting.value = true
  try {
    const query = { mode: activeMode.value }
    if (activeKind.value === 'character') {
      await router.push({ path: '/character/new', query })
    } else {
      await router.push({ path: '/story/new', query })
    }
  } finally {
    starting.value = false
  }
}

function openCharacter(character: Character) {
  router.push(`/character/${encodeURIComponent(character.avatar)}`)
}

function getStoryCharacter(story: StoryCard): Character | undefined {
  return chars.findCharacter(story.characterAvatar)
}

function storyCover(story: StoryCard): string {
  return storyThumbnail(story, getStoryCharacter(story))
}

function openStory(story: StoryCard) {
  router.push(`/story/${encodeURIComponent(story.id)}`)
}

onMounted(async () => {
  await Promise.all([
    chars.characters.length ? Promise.resolve() : chars.load(),
    storiesStore.load().catch(() => undefined),
  ])
})
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader
      title="创作"
      subtitle="从一句想法开始，做成角色卡或故事开局"
      back-to="/browse"
      mobile-only-back
      width="page"
    >
      <template #actions>
        <AppButton size="sm" variant="secondary" @click="router.push('/import/script')">互动剧本搬运</AppButton>
        <AppButton size="sm" variant="secondary" @click="router.push('/characters')">本地导入</AppButton>
        <AppButton size="sm" variant="secondary" @click="router.push('/hub')">去社区找卡</AppButton>
      </template>
    </AppPageHeader>

    <main class="page-shell space-y-6 animate-fade-in-up">
      <!-- 创建向导：类型 + 方式 + 说明 + 主操作集中在一张卡里 -->
      <section class="rounded-2xl bg-surface p-5 ring-1 ring-border-subtle md:p-6">
        <div class="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div class="min-w-0 space-y-4">
            <div class="flex flex-col gap-4 md:flex-row md:flex-wrap md:gap-x-8">
              <div class="w-full md:w-auto">
                <p class="mb-1.5 text-[11px] font-semibold text-ink-muted">创作什么</p>
                <div class="inline-flex w-full rounded-xl bg-surface-sunken p-1 ring-1 ring-border-subtle md:w-auto">
                  <button
                    v-for="kind in kindTabs"
                    :key="kind.key"
                    class="rounded-lg px-4 py-1.5 text-sm font-semibold transition-all"
                    :class="activeKind === kind.key
                      ? 'bg-brand-gradient text-white shadow-glow'
                      : 'text-ink-secondary hover:text-ink-primary'"
                    @click="activeKind = kind.key"
                  >
                    {{ kind.label }}
                  </button>
                </div>
              </div>
              <div class="w-full md:w-auto">
                <p class="mb-1.5 text-[11px] font-semibold text-ink-muted">怎么开始</p>
                <div class="inline-flex w-full rounded-xl bg-surface-sunken p-1 ring-1 ring-border-subtle md:w-auto">
                  <button
                    v-for="mode in modeCards"
                    :key="mode.key"
                    class="rounded-lg px-4 py-1.5 text-sm font-semibold transition-all"
                    :class="activeMode === mode.key
                      ? 'bg-brand-gradient text-white shadow-glow'
                      : 'text-ink-secondary hover:text-ink-primary'"
                    :title="mode.description"
                    @click="activeMode = mode.key"
                  >
                    {{ mode.title }}
                  </button>
                </div>
              </div>
            </div>
            <p class="text-sm leading-relaxed text-ink-secondary">{{ activePlan.description }}</p>
          </div>
          <AppButton class="w-full shrink-0 md:w-auto" size="lg" variant="gradient" :loading="starting" @click="createTarget">
            {{ activePlan.actionLabel }}
          </AppButton>
        </div>
      </section>

      <!-- 外部互动剧本一键自动搬运入口 -->
      <section class="space-y-3 rounded-2xl border border-brand-500/25 bg-brand-500/[0.06] p-5">
        <div class="space-y-1">
          <p class="text-sm font-semibold text-ink-primary">输入风月卡片链接，一键自动搬运</p>
          <p class="text-xs leading-relaxed text-ink-secondary">
            粘贴卡片或榜单链接，由平台大模型自动完成拆解、生成世界书与 MOD 并直接入库。
          </p>
        </div>
        <form class="flex flex-col gap-2.5 sm:flex-row" @submit.prevent="jumpToOneClickImport">
          <AppInput
            v-model="quickImportUrl"
            class="min-w-0 flex-1"
            placeholder="粘贴 https://aifuck.cc/zh/explore/apps/... 链接"
          />
          <AppButton type="submit" class="shrink-0" variant="gradient">
            {{ quickImportUrl.trim() ? '一键自动搬运' : '进入一键搬运页 →' }}
          </AppButton>
        </form>
      </section>

      <section class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <span class="h-1.5 w-1.5 rounded-full bg-brand-gradient" />
            已有{{ activeKind === 'story' ? '故事开局' : '角色卡' }}
            <span class="text-xs font-normal text-ink-muted">
              {{ activeKind === 'story' ? filteredStories.length : filteredCharacters.length }}
            </span>
          </h3>
          <div
            v-if="(activeKind === 'story' ? sortedStories.length : sortedCharacters.length) > 0"
            class="w-full sm:w-72"
          >
            <SearchInput
              v-model="searchQuery"
              :placeholder="activeKind === 'story' ? '搜索已有故事开局…' : '搜索已有角色卡…'"
            />
          </div>
        </div>

        <div v-if="activeKind === 'story'">
          <div v-if="!sortedStories.length" class="rounded-2xl bg-surface p-10 text-center ring-1 ring-border-subtle">
            <p class="text-lg font-semibold text-ink-primary">还没有故事开局</p>
            <p class="mt-2 text-sm text-ink-muted">先从一个角色和场景开始。</p>
            <AppButton class="mt-5" size="md" @click="createTarget">开始创建故事</AppButton>
          </div>
          <div v-else-if="!filteredStories.length" class="rounded-2xl bg-surface p-8 text-center text-sm text-ink-muted ring-1 ring-border-subtle">
            没有匹配的故事开局
          </div>
          <template v-else>
            <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <button
                v-for="story in visibleStories"
                :key="story.id"
                style="content-visibility: auto; contain-intrinsic-size: 132px;"
                class="group flex h-full flex-col rounded-2xl bg-surface p-5 text-left ring-1 ring-border-subtle transition-all duration-200 hover:-translate-y-0.5 hover:ring-brand-500/40 hover:shadow-glow"
                @click="openStory(story)"
              >
                <div class="flex flex-1 gap-4">
                  <img
                    v-if="storyCover(story) && !brokenThumbs[`story:${story.id}`]"
                    :src="storyCover(story)"
                    class="h-20 w-14 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
                    :class="sharedPrivacyBlur ? 'blur-md hover:blur-none group-hover:blur-none' : ''"
                    loading="lazy"
                    alt=""
                    @error="brokenThumbs[`story:${story.id}`] = true"
                  />
                  <div v-else class="flex h-20 w-14 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-lg font-semibold text-brand-300 ring-1 ring-border-subtle">
                    S
                  </div>
                  <div class="flex min-w-0 flex-1 flex-col">
                    <h4 class="truncate text-base font-semibold text-ink-primary">{{ story.title }}</h4>
                    <p class="mt-1 truncate text-xs text-ink-muted">{{ getStoryCharacter(story)?.name || '角色已缺失' }}</p>
                    <p class="mt-auto line-clamp-2 min-h-[2.75rem] pt-2 text-sm leading-relaxed text-ink-secondary">
                      {{ story.summary || story.scenario || '这个故事开局还没有简介。' }}
                    </p>
                  </div>
                </div>
              </button>
            </div>
            <div v-if="filteredStories.length > visibleCount" class="mt-5 flex justify-center">
              <AppButton variant="secondary" size="sm" @click="visibleCount += PAGE_BATCH">
                加载更多（已显示 {{ visibleStories.length }} / {{ filteredStories.length }}）
              </AppButton>
            </div>
          </template>
        </div>

        <div v-else>
          <div v-if="!sortedCharacters.length" class="rounded-2xl bg-surface p-10 text-center ring-1 ring-border-subtle">
            <p class="text-lg font-semibold text-ink-primary">还没有角色卡</p>
            <p class="mt-2 text-sm text-ink-muted">先创建一个能聊天的角色。</p>
            <AppButton class="mt-5" size="md" @click="createTarget">开始创建角色</AppButton>
          </div>
          <div v-else-if="!filteredCharacters.length" class="rounded-2xl bg-surface p-8 text-center text-sm text-ink-muted ring-1 ring-border-subtle">
            没有匹配的角色卡
          </div>
          <template v-else>
            <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <button
                v-for="character in visibleCharacters"
                :key="character.avatar"
                style="content-visibility: auto; contain-intrinsic-size: 132px;"
                class="group flex h-full flex-col rounded-2xl bg-surface p-5 text-left ring-1 ring-border-subtle transition-all duration-200 hover:-translate-y-0.5 hover:ring-brand-500/40 hover:shadow-glow"
                @click="openCharacter(character)"
              >
                <div class="flex flex-1 gap-4">
                  <img
                    v-if="character.avatar && character.avatar !== 'none' && !brokenThumbs[character.avatar]"
                    :src="`/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}${character.content_hash ? `&v=${encodeURIComponent(character.content_hash.slice(0, 16))}` : ''}`"
                    class="h-20 w-14 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle transition"
                    :class="sharedPrivacyBlur ? 'blur-md hover:blur-none group-hover:blur-none' : ''"
                    loading="lazy"
                    alt=""
                    @error="brokenThumbs[character.avatar] = true"
                  />
                  <div v-else class="flex h-20 w-14 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-lg font-semibold text-brand-300 ring-1 ring-border-subtle">
                    {{ (character.name || 'C').slice(0, 1) }}
                  </div>
                  <div class="flex min-w-0 flex-1 flex-col">
                    <h4 class="truncate text-base font-semibold text-ink-primary">{{ character.name }}</h4>
                    <p class="mt-1 text-xs text-ink-muted">{{ formatChatFootprint(character.chat_size) }}</p>
                    <p class="mt-auto line-clamp-2 min-h-[2.75rem] pt-2 text-sm leading-relaxed text-ink-secondary">
                      {{ getCharacterBrowseSummary(character) || '暂无故事简介' }}
                    </p>
                  </div>
                </div>
              </button>
            </div>
            <div v-if="filteredCharacters.length > visibleCount" class="mt-5 flex justify-center">
              <AppButton variant="secondary" size="sm" @click="visibleCount += PAGE_BATCH">
                加载更多（已显示 {{ visibleCharacters.length }} / {{ filteredCharacters.length }}）
              </AppButton>
            </div>
          </template>
        </div>
      </section>
    </main>
  </div>
</template>
