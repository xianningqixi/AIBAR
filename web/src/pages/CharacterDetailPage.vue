<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore } from '@/stores/ui'
import { useModsStore } from '@/stores/mods'
import {
  createCharacter,
  deleteCharacter,
  editCharacterAvatar,
  exportCharacter,
  fetchCharacter,
  fetchCharacterSessions,
  mergeAttributes,
  type CharacterSessionEntry,
} from '@/api/characters'
import { useStoriesStore } from '@/stores/stories'
import { useRecentChatsStore } from '@/stores/recentChats'
import { useChatFilesStore } from '@/stores/chatFiles'
import { createChatFromCharacter, createChatFromStory } from '@/lib/storyStart'
import { characterGreetings, saveStoryFromCharacterGreeting } from '@/lib/storyFromCharacter'
import { formatDateTime, parseTags, stripJsonlName } from '@/lib/format'
import { characterCover } from '@/lib/characterMeta'
import { confirmDialog, promptDialog } from '@/composables/useDialog'
import { getApiErrorMessage } from '@/api/client'
import type { Character, CharacterStartSelection, ChatEntry, StoryCard } from '@/api/types'
import CharacterStartDialog from '@/components/chat/CharacterStartDialog.vue'
import StCompatibilityDialog from '@/components/chat/StCompatibilityDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import ModPicker from '@/components/mods/ModPicker.vue'
import { analyzeCharacterRuntime } from '@/lib/characterRuntime'
import { launchStCompatibility } from '@/lib/stCompatibility'
import { useModelProfilesStore } from '@/stores/modelProfiles'

const route = useRoute()
const router = useRouter()
const chars = useCharactersStore()
const ui = useUiStore()
const mods = useModsStore()
const models = useModelProfilesStore()

const avatar = computed(() => decodeURIComponent((route.params.avatar as string) || ''))
const character = ref<Character | null>(null)
const storiesStore = useStoriesStore()
const stories = computed(() => storiesStore.stories.filter(story => story.characterAvatar === avatar.value))
const chatList = ref<Array<ChatEntry | CharacterSessionEntry>>([])
const startModIds = ref<string[]>([])
const loading = ref(false)
const startingWithMods = ref(false)
const startDialogOpen = ref(false)
const savingGreetingIndex = ref<number | null>(null)
const compatDialogOpen = ref(false)
const compatLaunching = ref(false)
const pendingCompatChat = ref('')
const pendingCompatAvatar = ref('')
const modPanelOpen = ref(false)
const descExpanded = ref(false)
const greetingsExpanded = ref(false)
const moreMenuOpen = ref(false)

const runtimeAnalysis = computed(() => (
  character.value ? analyzeCharacterRuntime(character.value) : null
))

const tags = computed(() => {
  return character.value?.tags?.length
    ? character.value.tags
    : character.value?.data?.tags || []
})

const greetings = computed(() => {
  return characterGreetings(character.value)
})

const displayedGreetings = computed(() => {
  if (greetingsExpanded.value || greetings.value.length <= 3) return greetings.value
  return greetings.value.slice(0, 3)
})

const description = computed(() => (
  character.value?.description || character.value?.data?.description || ''
))

const descriptionLong = computed(() => description.value.length > 200)

const displayedDescription = computed(() => {
  if (descExpanded.value || !descriptionLong.value) return description.value
  return description.value.slice(0, 200)
})

function characterSubtitle(c: Character): string {
  const parts = ['角色详情']
  if (c.data?.creator) parts.push(c.data.creator)
  return parts.join(' / ')
}

async function loadData() {
  loading.value = true
  try {
    await Promise.all([
      mods.load(),
      models.load().catch(() => undefined),
    ])
    character.value = await fetchCharacter(avatar.value)
    const [, chatResult] = await Promise.all([
      storiesStore.load(),
      fetchCharacterSessions(avatar.value, character.value?.content_hash),
    ])
    chatList.value = chatResult
  } catch (e: unknown) {
    ui.addToast(`加载失败：${getApiErrorMessage(e)}`, 'error')
    router.push('/characters')
  } finally {
    loading.value = false
  }
}

function openChat(entryOrFile?: ChatEntry | CharacterSessionEntry | string) {
  if (!character.value) return
  const targetAvatar = typeof entryOrFile === 'object' && entryOrFile?.avatar
    ? entryOrFile.avatar
    : character.value.avatar
  const rawFile = typeof entryOrFile === 'string'
    ? entryOrFile
    : entryOrFile
      ? (entryOrFile.file_id || entryOrFile.file_name)
      : undefined
  const targetChatId = rawFile ? stripJsonlName(rawFile) : ''

  if (runtimeAnalysis.value?.requiresCompatibility) {
    pendingCompatAvatar.value = targetAvatar
    pendingCompatChat.value = targetChatId
    compatDialogOpen.value = true
    return
  }
  const query = targetChatId ? { chat: targetChatId } : undefined
  router.push({
    path: `/chat/${encodeURIComponent(targetAvatar)}`,
    query,
  })
}

function getChatTitle(entry: ChatEntry): string {
  return entry.file_id || stripJsonlName(entry.file_name)
}

function chatAvatar(entry: ChatEntry): string {
  if (!entry.avatar || entry.avatar === 'none') return ''
  return `/thumbnail?type=avatar&file=${encodeURIComponent(entry.avatar)}`
}

async function toggleFavorite() {
  if (!character.value) return
  await chars.toggleFav(character.value)
  character.value = { ...character.value, fav: chars.findCharacter(avatar.value)?.fav || character.value.fav }
}

function openStoryDetail(story: StoryCard) {
  router.push(`/story/${encodeURIComponent(story.id)}`)
}

async function startStory(story: StoryCard) {
  if (!character.value) return
  try {
    const fileName = await createChatFromStory(story, character.value)
    ui.addToast('已创建新的聊天存档', 'success')
    router.push({
      path: `/chat/${encodeURIComponent(character.value.avatar)}`,
      query: { chat: fileName },
    })
  } catch (e: unknown) {
    ui.addToast(`开始故事失败：${getApiErrorMessage(e)}`, 'error')
  }
}

function startCharacterWithMods() {
  if (runtimeAnalysis.value?.requiresCompatibility) {
    pendingCompatAvatar.value = character.value?.avatar || ''
    pendingCompatChat.value = ''
    compatDialogOpen.value = true
    return
  }
  startDialogOpen.value = true
}

function runMoreAction(action: () => void) {
  moreMenuOpen.value = false
  action()
}

async function confirmCompatibilityLaunch() {
  if (!character.value || compatLaunching.value) return
  compatLaunching.value = true
  try {
    await models.load()
    const modelId = models.activeProfile.id
    if (!modelId) throw new Error('暂无可用共享模型，请联系管理员配置模型')
    const targetCharacter = pendingCompatAvatar.value && pendingCompatAvatar.value !== character.value.avatar
      ? { ...character.value, avatar: pendingCompatAvatar.value }
      : character.value
    await launchStCompatibility(targetCharacter, {
      chat: pendingCompatChat.value || undefined,
      modelId,
    })
  } catch (e: unknown) {
    compatLaunching.value = false
    ui.addToast(`进入兼容模式失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function confirmCharacterStart(selection: CharacterStartSelection) {
  if (!character.value || startingWithMods.value) return
  startingWithMods.value = true
  try {
    const fileName = await createChatFromCharacter(character.value, {
      modIds: startModIds.value,
      profileId: models.activeProfileId || undefined,
      greeting: selection.greeting,
      greetingIndex: selection.greetingIndex,
      persona: selection.persona,
    })
    startDialogOpen.value = false
    ui.addToast(startModIds.value.length ? '已创建带 MOD 的新聊天' : '已创建新聊天', 'success')
    router.push({
      path: `/chat/${encodeURIComponent(character.value.avatar)}`,
      query: { chat: fileName },
    })
  } catch (e: unknown) {
    ui.addToast(`创建聊天失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    startingWithMods.value = false
  }
}

async function saveGreetingAsStory(greeting: string, index: number) {
  if (!character.value) return
  savingGreetingIndex.value = index
  try {
    const story = await saveStoryFromCharacterGreeting(character.value, greeting, index)
    storiesStore.invalidate()
    void storiesStore.load(true)
    ui.addToast('已从开场白生成故事卡', 'success')
    router.push(`/story/${encodeURIComponent(story.id)}`)
  } catch (e: unknown) {
    ui.addToast(`生成故事卡失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    savingGreetingIndex.value = null
  }
}

async function exportCard(format: 'png' | 'json') {
  if (!character.value) return
  try {
    const blob = await exportCharacter(character.value.avatar, format)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = character.value.avatar.replace(/\.png$/i, `.${format}`)
    link.click()
    URL.revokeObjectURL(url)
  } catch (e: unknown) {
    ui.addToast(`导出失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function removeCharacter() {
  if (!character.value) return
  if (!await confirmDialog({ title: '删除角色', message: `删除「${character.value.name}」及其所有聊天记录？此操作不可撤销。`, danger: true, confirmText: '删除' })) return
  try {
    await deleteCharacter(character.value.avatar)
    useRecentChatsStore().reset()
    useChatFilesStore().reset()
    storiesStore.invalidate()
    ui.addToast('角色已删除', 'success')
    await chars.load()
    router.push('/characters')
  } catch (e: unknown) {
    ui.addToast(`删除失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function duplicateCharacter() {
  if (!character.value) return
  const newName = await promptDialog({ title: '副本角色名', defaultValue: `${character.value.name} 副本` })
  if (!newName?.trim()) return
  try {
    const sourceAvatar = character.value.avatar
    const trimmed = newName.trim()
    const next = {
      ch_name: trimmed,
      description: character.value.description || character.value.data?.description || '',
      personality: character.value.personality || character.value.data?.personality || '',
      scenario: character.value.scenario || character.value.data?.scenario || '',
      first_mes: character.value.data?.first_mes || '',
      mes_example: character.value.mes_example || character.value.data?.mes_example || '',
      creator_notes: character.value.data?.creator_notes || '',
      tags: (character.value.tags || character.value.data?.tags || []).join(', '),
      creator: character.value.data?.creator || '',
      character_version: character.value.data?.character_version || '',
      system_prompt: character.value.data?.system_prompt || '',
      post_history_instructions: character.value.data?.post_history_instructions || '',
      alternate_greetings: character.value.data?.alternate_greetings || [],
      world: character.value.data?.world || '',
      json_data: character.value.json_data,
    }
    const result = await createCharacter(next)
    if (typeof result === 'string' && sourceAvatar && sourceAvatar !== 'none') {
      try {
        const pngBlob = await exportCharacter(sourceAvatar, 'png')
        await editCharacterAvatar(result, pngBlob, result)
      } catch {
        // Keep duplicated card even if source avatar stream fails
      }
    }
    ui.addToast('已创建副本', 'success')
    await chars.load()
    if (typeof result === 'string') {
      router.push(`/character/${encodeURIComponent(result)}`)
    }
  } catch (e: unknown) {
    ui.addToast(`复制失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function quickTagEdit() {
  if (!character.value) return
  const current = (character.value.tags || character.value.data?.tags || []).join(', ')
  const next = await promptDialog({ title: '编辑标签 (逗号分隔)', defaultValue: current })
  if (next === null) return
  const arr = parseTags(next)
  try {
    await mergeAttributes(character.value.avatar, { tags: arr, data: { tags: arr } })
    ui.addToast('标签已更新', 'success')
    await loadData()
    await chars.load()
  } catch (e: unknown) {
    ui.addToast(`保存失败：${getApiErrorMessage(e)}`, 'error')
  }
}

function storyCover(story: StoryCard): string {
  return story.coverImage || characterCover(story.characterAvatar, 'cover', character.value?.content_hash)
}

onMounted(loadData)
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader
      :title="character?.name || '角色详情'"
      :subtitle="character ? characterSubtitle(character) : ''"
      back-to="/browse"
      width="5xl"
    />

    <div v-if="loading" class="page-shell-narrow flex justify-center py-16">
      <AppSpinner size="lg" />
    </div>

    <main v-else-if="character" class="page-shell-narrow space-y-6 animate-fade-in-up">
      <!-- hero：背景卡 + 操作主次 -->
      <section class="relative overflow-hidden rounded-2xl bg-surface ring-1 ring-border-subtle shadow-sm">
        <div
          v-if="character.avatar && character.avatar !== 'none'"
          class="absolute inset-0 bg-cover bg-center opacity-20 blur-2xl pointer-events-none"
          :style="{ backgroundImage: `url(${characterCover(character.avatar, 'cover', character.content_hash)})` }"
        />
        <div class="absolute -top-16 -right-12 w-72 h-72 rounded-full bg-brand-500/25 blur-3xl pointer-events-none" />
        <div class="absolute -bottom-20 -left-8 w-72 h-72 rounded-full bg-accent-500/20 blur-3xl pointer-events-none" />
        <div class="relative flex flex-wrap items-start gap-6 p-5 md:p-7">
          <div class="relative shrink-0">
            <img
              v-if="character.avatar && character.avatar !== 'none'"
              :src="characterCover(character.avatar, 'cover', character.content_hash)"
              :alt="character.name"
              class="aspect-[3/4] w-40 rounded-2xl object-cover ring-2 ring-brand-500/40 shadow-glow"
            />
            <div
              v-else
              class="flex aspect-[3/4] w-40 items-center justify-center rounded-2xl bg-brand-soft text-brand-300 ring-2 ring-brand-500/40 shadow-glow"
            >
              <svg class="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </div>
            <button
              class="absolute -top-1 -right-1 w-10 h-10 rounded-full bg-surface-elevated ring-1 ring-border flex items-center justify-center transition-colors"
              :class="character.fav === 'true' ? 'text-accent-400 hover:text-accent-300 bg-accent-500/10' : 'text-ink-muted hover:text-ink-secondary'"
              :title="character.fav === 'true' ? '取消收藏' : '加入收藏'"
              @click="toggleFavorite"
            >
              <span class="text-lg">{{ character.fav === 'true' ? '★' : '☆' }}</span>
            </button>
          </div>
          <div class="min-w-0 flex-1 space-y-2.5">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-2xl md:text-3xl font-semibold text-ink-primary truncate">{{ character.name }}</h1>
              <span v-if="character.data?.character_version" class="text-[11px] text-ink-muted bg-surface/70 backdrop-blur ring-1 ring-border-subtle px-1.5 py-0.5 rounded">
                v{{ character.data.character_version }}
              </span>
              <span
                v-if="runtimeAnalysis?.requiresCompatibility"
                class="rounded bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning-strong ring-1 ring-warning/25"
              >ST 兼容卡</span>
            </div>
            <div class="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
              <span v-if="character.data?.creator">作者 · {{ character.data.creator }}</span>
              <span>{{ chatList.length }} 段聊天</span>
              <span>{{ stories.length }} 张故事卡</span>
            </div>
            <div class="text-sm text-ink-secondary leading-relaxed whitespace-pre-wrap max-w-2xl">
              <p :class="descExpanded || !descriptionLong ? '' : 'line-clamp-3'">{{ displayedDescription || '(没有描述)' }}</p>
              <button
                v-if="descriptionLong"
                class="mt-1 text-xs text-brand-300 hover:text-brand-200"
                @click="descExpanded = !descExpanded"
              >{{ descExpanded ? '收起' : '展开' }}</button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="tag in tags"
                :key="tag"
                class="text-[11px] px-2 py-0.5 rounded-full bg-brand-500/10 text-brand-300 hover:bg-brand-500/20 transition-colors ring-1 ring-brand-500/20"
                @click="router.push({ path: '/browse', query: { q: tag } })"
              >{{ tag }}</button>
              <button class="text-[11px] px-2 py-0.5 rounded-full ring-1 ring-border-subtle text-ink-secondary hover:text-ink-primary" @click="quickTagEdit">
                {{ tags.length ? '+ 编辑' : '+ 添加标签' }}
              </button>
            </div>

            <!-- 主操作区 -->
            <div class="flex flex-wrap items-center gap-2 pt-1">
              <AppButton variant="gradient" size="md" :loading="startingWithMods" @click="startCharacterWithMods">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                </svg>
                {{ runtimeAnalysis?.requiresCompatibility ? '进入兼容模式' : '开始对话' }}
              </AppButton>

              <!-- 桌面端：独立快捷入口 -->
              <div class="hidden md:flex items-center gap-2">
                <AppButton variant="secondary" size="md" @click="router.push(`/character/${encodeURIComponent(character.avatar)}/edit`)">编辑</AppButton>
                <AppButton variant="secondary" size="md" @click="router.push({ path: '/story/new', query: { avatar: character.avatar } })">新建故事</AppButton>
                <AppButton variant="secondary" size="md" @click="router.push({ path: '/publish', query: { type: 'character', sourceId: character.avatar } })">发布作品</AppButton>
              </div>

              <!-- 移动端 + 桌面端都显示的更多菜单 -->
              <div class="relative">
                <AppButton variant="secondary" size="md" @click="moreMenuOpen = !moreMenuOpen">
                  更多
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
                  </svg>
                </AppButton>
                <template v-if="moreMenuOpen">
                  <div class="fixed inset-0 z-30" @click="moreMenuOpen = false" />
                  <div class="absolute right-0 top-full z-40 mt-1 w-40 overflow-hidden rounded-lg border border-border bg-surface-elevated py-1 shadow-elevated">
                    <button class="detail-menu-item md:hidden" @click="runMoreAction(() => router.push(`/character/${encodeURIComponent(character!.avatar)}/edit`))">编辑角色</button>
                    <button class="detail-menu-item md:hidden" @click="runMoreAction(() => router.push({ path: '/story/new', query: { avatar: character!.avatar } }))">新建故事</button>
                    <button class="detail-menu-item md:hidden" @click="runMoreAction(() => router.push({ path: '/publish', query: { type: 'character', sourceId: character!.avatar } }))">发布作品</button>
                    <div class="md:hidden my-1 h-px bg-border-subtle" />
                    <button class="detail-menu-item" @click="runMoreAction(() => exportCard('png'))">导出 PNG</button>
                    <button class="detail-menu-item" @click="runMoreAction(() => exportCard('json'))">导出 JSON</button>
                    <button class="detail-menu-item" @click="runMoreAction(duplicateCharacter)">复制副本</button>
                    <div class="my-1 h-px bg-border-subtle" />
                    <button class="detail-menu-item text-danger hover:text-danger-strong" @click="runMoreAction(removeCharacter)">删除角色</button>
                  </div>
                </template>
              </div>
            </div>

            <!-- MOD 折叠面板 -->
            <div class="pt-2">
              <button
                class="inline-flex items-center gap-1.5 text-xs font-medium text-brand-300 hover:text-brand-200 transition-colors"
                @click="modPanelOpen = !modPanelOpen"
              >
                <svg class="w-4 h-4 transition-transform" :class="modPanelOpen ? 'rotate-180' : ''" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
                </svg>
                {{ modPanelOpen ? '收起 MOD' : `加载 MOD${startModIds.length ? ` (${startModIds.length})` : ''}` }}
              </button>
              <div v-show="modPanelOpen" class="mt-3 rounded-xl border border-border-subtle bg-surface-sunken p-3">
                <ModPicker
                  v-model="startModIds"
                  :mods="mods.mods"
                  title="本次加载 MOD"
                  description="选择本次聊天要加载的 MOD。创建后选择会写入该聊天存档，不影响其他聊天。"
                  compact
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <AppCard v-if="character.data?.creator_notes?.trim()" padding="md">
        <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary mb-3">
          <span class="w-1 h-4 rounded-full bg-brand-gradient" />
          作者说明
        </h3>
        <p class="text-sm text-ink-secondary whitespace-pre-wrap leading-relaxed">
          {{ character.data.creator_notes.trim() }}
        </p>
      </AppCard>

      <div class="grid md:grid-cols-2 gap-4">
        <AppCard padding="md">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary mb-3">
            <span class="w-1 h-4 rounded-full bg-brand-gradient" />
            性格
          </h3>
          <p class="text-sm text-ink-secondary whitespace-pre-wrap leading-relaxed">
            {{ character.data?.personality || character.personality || '(未填写)' }}
          </p>
        </AppCard>
        <AppCard padding="md">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary mb-3">
            <span class="w-1 h-4 rounded-full bg-brand-gradient" />
            场景
          </h3>
          <p class="text-sm text-ink-secondary whitespace-pre-wrap leading-relaxed">
            {{ character.data?.scenario || character.scenario || '(未填写)' }}
          </p>
        </AppCard>
      </div>

      <AppCard v-if="greetings.length" padding="md">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <span class="w-1 h-4 rounded-full bg-brand-gradient" />
            开场白 <span class="text-ink-muted font-normal">({{ greetings.length }})</span>
          </h3>
          <button
            v-if="greetings.length > 3"
            type="button"
            class="text-xs font-medium text-brand-300 transition-colors hover:text-brand-200"
            @click="greetingsExpanded = !greetingsExpanded"
          >
            {{ greetingsExpanded ? '收起开场白' : `展开全部 ${greetings.length} 个开场白` }}
          </button>
        </div>
        <div class="space-y-3">
          <div
            v-for="(g, i) in displayedGreetings"
            :key="i"
            class="text-sm text-ink-secondary whitespace-pre-wrap leading-relaxed bg-surface-sunken p-3 rounded-md ring-1 ring-border-subtle"
          >
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span class="text-[11px] text-brand-300 bg-brand-500/10 ring-1 ring-brand-500/20 px-1.5 py-0.5 rounded">#{{ i + 1 }}</span>
              <AppButton
                size="sm"
                variant="secondary"
                :disabled="savingGreetingIndex === i"
                @click="saveGreetingAsStory(g, i)"
              >
                {{ savingGreetingIndex === i ? '保存中…' : '存为故事' }}
              </AppButton>
            </div>
            {{ g }}
          </div>
          <button
            v-if="greetings.length > 3"
            type="button"
            class="w-full rounded-lg border border-border-subtle bg-surface-sunken py-2 text-xs font-medium text-brand-300 transition-colors hover:border-brand-500/35 hover:text-brand-200"
            @click="greetingsExpanded = !greetingsExpanded"
          >
            {{ greetingsExpanded ? '收起开场白' : `展开全部 ${greetings.length} 个开场白` }}
          </button>
        </div>
      </AppCard>

      <AppCard padding="md">
        <div class="flex items-center justify-between mb-3">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <span class="w-1 h-4 rounded-full bg-brand-gradient" />
            聊天记录 <span class="text-ink-muted font-normal">({{ chatList.length }})</span>
          </h3>
        </div>
        <AppEmpty
          v-if="!chatList.length"
          icon="chat"
          title="还没有聊天记录"
          description="聊天记录会保存在 ST 本地服务器，开始对话后会出现在这里。"
        />
        <div v-else class="space-y-2">
          <div
            v-for="entry in chatList"
            :key="`${entry.avatar || character.avatar}:${entry.file_name}`"
            class="grid grid-cols-1 items-center gap-x-3 gap-y-1.5 rounded-lg bg-surface-sunken px-3 py-2.5 ring-1 ring-border-subtle transition-colors hover:ring-brand-500/30 sm:grid-cols-[auto_1fr_auto_auto_auto]"
          >
            <img
              v-if="chatAvatar(entry)"
              :src="chatAvatar(entry)"
              class="hidden sm:block h-10 w-10 rounded-lg object-cover ring-1 ring-border-subtle"
              loading="lazy"
              alt=""
            />
            <div v-else class="hidden sm:flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500/30 to-accent-500/20 ring-1 ring-border-subtle text-lg">💬</div>
            <div class="min-w-0">
              <button
                class="block w-full truncate text-left text-sm font-medium text-ink-primary transition-colors hover:text-brand-400"
                @click="openChat(entry)"
              >{{ getChatTitle(entry) }}</button>
              <p class="mt-0.5 text-xs text-ink-muted line-clamp-1">{{ entry.mes || '(暂无消息)' }}</p>
            </div>
            <span class="text-[11px] tabular-nums text-ink-muted sm:text-right">{{ entry.chat_items || 0 }} 条</span>
            <span class="text-[11px] tabular-nums text-ink-muted sm:text-right">{{ formatDateTime(entry.last_mes) }}</span>
            <button class="justify-self-start text-xs text-brand-300 hover:text-brand-200 sm:justify-self-end" @click="openChat(entry)">继续</button>
          </div>
        </div>
      </AppCard>

      <AppCard padding="md">
        <div class="flex items-center justify-between mb-3">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-ink-primary">
            <span class="w-1 h-4 rounded-full bg-brand-gradient" />
            关联故事卡 <span class="text-ink-muted font-normal">({{ stories.length }})</span>
          </h3>
          <AppButton size="sm" variant="secondary" @click="router.push({ path: '/story/new', query: { avatar: character.avatar } })">
            + 新故事
          </AppButton>
        </div>
        <AppEmpty
          v-if="!stories.length"
          icon="chat"
          title="还没有故事"
          description="点击右上角创建一段新故事。"
        />
        <div v-else class="grid gap-3 sm:grid-cols-2">
          <button
            v-for="entry in stories"
            :key="entry.id"
            class="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-sunken p-3 text-left transition-colors hover:border-brand-500/40 hover:bg-surface"
            @click="openStoryDetail(entry)"
          >
            <img
              v-if="storyCover(entry)"
              :src="storyCover(entry)"
              class="h-16 w-16 shrink-0 rounded-lg object-cover ring-1 ring-border-subtle"
              loading="lazy"
              alt=""
            />
            <div v-else class="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500/30 to-accent-500/20 text-2xl ring-1 ring-border-subtle">📖</div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold text-ink-primary">{{ entry.title }}</p>
              <p class="mt-0.5 text-xs text-ink-muted line-clamp-1">{{ entry.summary || entry.scenario || '(无简介)' }}</p>
              <p class="mt-1 text-[11px] text-ink-muted">{{ entry.world ? `世界书 ${entry.world}` : '' }}</p>
            </div>
            <AppButton size="sm" variant="secondary" @click.stop="startStory(entry)">开始</AppButton>
          </button>
        </div>
      </AppCard>

      <CharacterStartDialog
        v-model="startDialogOpen"
        :character="character"
        :busy="startingWithMods"
        @start="confirmCharacterStart"
      />
      <StCompatibilityDialog
        v-model="compatDialogOpen"
        :character="character"
        :analysis="runtimeAnalysis"
        :busy="compatLaunching"
        @confirm="confirmCompatibilityLaunch"
      />
    </main>
  </div>
</template>

<style scoped>
.detail-menu-item {
  @apply block w-full px-3 py-2 text-left text-xs text-ink-secondary transition-colors hover:bg-ink-primary/5 hover:text-ink-primary;
}
</style>
