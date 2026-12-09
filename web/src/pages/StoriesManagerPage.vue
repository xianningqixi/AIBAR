<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { deleteStory, saveStory } from '@/api/stories'
import type { StoryCard } from '@/api/types'
import { getApiErrorMessage } from '@/api/client'
import { useStoriesStore } from '@/stores/stories'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore } from '@/stores/ui'
import { confirmDialog } from '@/composables/useDialog'
import { formatRelative } from '@/lib/format'
import LibrarySubNav from '@/components/layout/LibrarySubNav.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import SearchInput from '@/components/ui/SearchInput.vue'
import ResourceCover from '@/components/ui/ResourceCover.vue'
import { characterCover } from '@/lib/characterMeta'

const router = useRouter()
const storiesStore = useStoriesStore()
const chars = useCharactersStore()
const ui = useUiStore()

const filter = ref('')
const importing = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const characterByAvatar = computed(() => {
  const map = new Map<string, { name: string; contentHash?: string }>()
  for (const c of chars.characters) {
    map.set(c.avatar, { name: c.name, contentHash: c.content_hash })
  }
  return map
})

const filteredStories = computed(() => {
  const q = filter.value.trim().toLowerCase()
  if (!q) return storiesStore.stories
  return storiesStore.stories.filter((story) => {
    const charName = characterByAvatar.value.get(story.characterAvatar)?.name || ''
    return (
      story.title.toLowerCase().includes(q)
      || (story.summary || '').toLowerCase().includes(q)
      || charName.toLowerCase().includes(q)
      || (story.tags || []).some((t) => t.toLowerCase().includes(q))
    )
  })
})

function storyCoverUrl(story: StoryCard): string {
  if (story.coverImage) return story.coverImage
  const bound = characterByAvatar.value.get(story.characterAvatar)
  if (bound) return characterCover(story.characterAvatar, 'cover', bound.contentHash)
  return ''
}

function triggerImport() {
  fileInput.value?.click()
}

async function onImportFile(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return

  importing.value = true
  let okCount = 0
  try {
    for (const file of files) {
      const raw = await file.text()
      const parsed = JSON.parse(raw) as Partial<StoryCard>
      if (!parsed || typeof parsed !== 'object' || !String(parsed.title || '').trim()) {
        throw new Error(`${file.name} 缺少有效的故事标题`)
      }
      const fallbackAvatar = parsed.characterAvatar || chars.characters[0]?.avatar || ''
      if (!fallbackAvatar) {
        throw new Error('请先至少拥有一张角色卡，再导入故事 JSON')
      }
      await saveStory({
        ...parsed,
        id: undefined,
        characterAvatar: fallbackAvatar,
      })
      okCount += 1
    }
    storiesStore.invalidate()
    await storiesStore.load(true)
    ui.addToast(`已成功导入 ${okCount} 张故事卡`, 'success')
  } catch (e: unknown) {
    ui.addToast(`导入失败：${getApiErrorMessage(e, '请检查故事 JSON 格式')}`, 'error', 5000)
  } finally {
    importing.value = false
  }
}

function exportStoryJson(story: StoryCard) {
  const blob = new Blob([JSON.stringify(story, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${story.title || story.id}.story.json`
  a.click()
  URL.revokeObjectURL(url)
}

async function removeStory(story: StoryCard) {
  const ok = await confirmDialog({
    title: '删除故事卡',
    message: `确定永久删除故事《${story.title}》吗？已开始的历史聊天存档不会被删除。`,
    confirmText: '确认删除',
    danger: true,
  })
  if (!ok) return
  try {
    await deleteStory(story.id)
    storiesStore.invalidate()
    await storiesStore.load(true)
    ui.addToast('故事卡已删除', 'success')
  } catch (e: unknown) {
    ui.addToast(`删除失败：${getApiErrorMessage(e)}`, 'error')
  }
}

onMounted(async () => {
  await Promise.all([chars.load(), storiesStore.load()])
})
</script>

<template>
  <div class="min-h-[100dvh] flex flex-col bg-bg">
    <input
      ref="fileInput"
      type="file"
      accept=".json,application/json"
      multiple
      class="hidden"
      @change="onImportFile"
    />

    <AppPageHeader
      title="故事卡库"
      :subtitle="`${storiesStore.stories.length} 个故事开局模板`"
      back-to="/browse"
      mobile-only-back
      mobile-actions-below
      width="page"
    >
      <template #actions>
        <AppButton variant="secondary" size="sm" @click="router.push('/import/script')">搬运剧本</AppButton>
        <AppButton variant="secondary" size="sm" :loading="importing" @click="triggerImport">
          导入 JSON
        </AppButton>
        <AppButton variant="secondary" size="sm" @click="router.push('/hub')">社区导入</AppButton>
        <AppButton variant="gradient" size="sm" @click="router.push('/story/new')">+ 新建故事</AppButton>
      </template>
    </AppPageHeader>

    <LibrarySubNav />

    <main class="page-shell flex-1 space-y-6 animate-fade-in-up">
      <div class="flex flex-wrap items-center gap-3">
        <div class="min-w-0 max-w-md flex-1">
          <SearchInput v-model="filter" placeholder="过滤故事标题 / 简介 / 绑定角色 / 标签" />
        </div>
        <p class="shrink-0 text-sm text-ink-muted">共 {{ filteredStories.length }} 张故事卡</p>
      </div>

      <div v-if="storiesStore.loading && !storiesStore.loaded" class="flex justify-center py-16">
        <AppSpinner size="lg" />
      </div>

      <AppEmpty
        v-else-if="storiesStore.stories.length === 0"
        title="暂无故事卡"
        description="故事卡可以为角色设定特定剧本场景、玩家开场白与挂载的世界书/MOD；支持本地导入 JSON 或从社区克隆。"
      >
        <template #actions>
          <AppButton variant="secondary" size="sm" :loading="importing" @click="triggerImport">导入故事 JSON</AppButton>
          <AppButton variant="secondary" size="sm" @click="router.push('/hub')">逛逛社区</AppButton>
          <AppButton size="sm" @click="router.push('/story/new')">+ 新建故事卡</AppButton>
        </template>
      </AppEmpty>

      <AppEmpty
        v-else-if="filteredStories.length === 0"
        title="没有匹配的故事卡"
        description="换个关键词试试，或清空搜索条件。"
      >
        <template #actions>
          <AppButton variant="secondary" size="sm" @click="filter = ''">清空筛选</AppButton>
        </template>
      </AppEmpty>

      <div v-else class="space-y-3">
        <AppCard
          v-for="story in filteredStories"
          :key="story.id"
          padding="sm"
          class="flex flex-col gap-4 sm:flex-row sm:items-center"
        >
          <div class="flex min-w-0 flex-1 items-start gap-3.5">
            <div class="h-16 w-12 shrink-0 overflow-hidden rounded-lg border border-border-subtle">
              <ResourceCover :src="storyCoverUrl(story)" :title="story.title" aspect="3/4" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="truncate text-left text-base font-semibold text-ink-primary hover:text-brand-300"
                  @click="router.push(`/story/${encodeURIComponent(story.id)}`)"
                >
                  {{ story.title }}
                </button>
                <span
                  v-if="characterByAvatar.has(story.characterAvatar)"
                  class="rounded-md bg-brand-500/10 px-2 py-0.5 text-xs text-brand-300"
                >
                  角色：{{ characterByAvatar.get(story.characterAvatar)?.name }}
                </span>
                <span
                  v-else
                  class="rounded-md bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning-strong"
                >
                  绑定角色已缺失（{{ story.characterAvatar }}）
                </span>
              </div>
              <p class="mt-1 line-clamp-2 text-xs text-ink-secondary">
                {{ story.summary || story.scenario || '暂无故事简介' }}
              </p>
              <div class="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                <span v-if="story.updatedAt">更新于 {{ formatRelative(story.updatedAt) }}</span>
                <span v-for="tag in (story.tags || []).slice(0, 4)" :key="tag" class="rounded bg-surface-sunken px-1.5 py-0.5">#{{ tag }}</span>
              </div>
            </div>
          </div>

          <div class="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <AppButton size="sm" variant="secondary" @click="router.push(`/story/${encodeURIComponent(story.id)}`)">
              详情 / 开聊
            </AppButton>
            <AppButton size="sm" variant="ghost" @click="router.push(`/story/${encodeURIComponent(story.id)}/edit`)">
              编辑
            </AppButton>
            <AppButton size="sm" variant="ghost" @click="exportStoryJson(story)">
              导出
            </AppButton>
            <AppButton size="sm" variant="danger" @click="removeStory(story)">
              删除
            </AppButton>
          </div>
        </AppCard>
      </div>
    </main>
  </div>
</template>
