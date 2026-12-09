<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useCharactersStore } from '@/stores/characters'
import { useModsStore } from '@/stores/mods'
import { useCommunityCatalogStore } from '@/stores/communityCatalog'
import { useUiStore } from '@/stores/ui'
import { fetchCharacter } from '@/api/characters'
import { invalidateSettingsCache } from '@/api/settings'
import {
  addCommunityComment,
  completeCommunityLaunch,
  deleteCommunityComment,
  deleteCommunityWork,
  getCommunityWork,
  launchCommunityWork,
  rateCommunityWork,
  setCommunityFavorite,
  setCommunityWorkStatus,
  type CommunityLaunchResult,
  type CommunityWorkDetail,
} from '@/api/community'
import { createCharacterChatName, createChatFromCharacter, createChatFromStory } from '@/lib/storyStart'
import { formatDate } from '@/lib/format'
import { confirmDialog } from '@/composables/useDialog'
import CharacterStartDialog from '@/components/chat/CharacterStartDialog.vue'
import StCompatibilityDialog from '@/components/chat/StCompatibilityDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppEmpty from '@/components/ui/AppEmpty.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import ResourceCover from '@/components/ui/ResourceCover.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'
import { getApiErrorMessage } from '@/api/client'
import type { Character, CharacterStartSelection } from '@/api/types'
import { analyzeCharacterRuntime, type CharacterRuntimeAnalysis } from '@/lib/characterRuntime'
import { launchStCompatibility } from '@/lib/stCompatibility'
import { useModelProfilesStore } from '@/stores/modelProfiles'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const chars = useCharactersStore()
const mods = useModsStore()
const catalog = useCommunityCatalogStore()
const models = useModelProfilesStore()
const ui = useUiStore()
const work = ref<CommunityWorkDetail | null>(null)
const loading = ref(false)
const starting = ref(false)
const comment = ref('')
const commenting = ref(false)
const managing = ref(false)
const startDialogOpen = ref(false)
const selectedVersionId = ref('')
let pageEpoch = 0
const pendingCharacterLaunch = ref<{
  pageEpoch: number
  accountHandle: string
  character: Character
  launch: CommunityLaunchResult
} | null>(null)
const compatDialogOpen = ref(false)
const compatAnalysis = ref<CharacterRuntimeAnalysis | null>(null)
const pendingCompatLaunch = ref<{
  pageEpoch: number
  accountHandle: string
  character: Character
  launch: CommunityLaunchResult
} | null>(null)

const workId = computed(() => decodeURIComponent(String(route.params.id || '')))
const isOwner = computed(() => work.value?.authorHandle === session.user?.handle)
const isMod = computed(() => work.value?.type === 'mod')
const currentVersionId = computed(() => work.value?.versions.find(v => v.versionNumber === work.value?.versionNumber)?.id || '')

const positionLabels = {
  system_prepend: '系统前缀',
  system_append: '系统后缀',
  user_suffix: '用户后缀',
} as const

function typeLabel(type: CommunityWorkDetail['type']): string {
  if (type === 'story') return '故事作品'
  if (type === 'mod') return '提示词'
  return '角色卡'
}

async function load() {
  const epoch = ++pageEpoch
  work.value = null
  selectedVersionId.value = ''
  pendingCharacterLaunch.value = null
  pendingCompatLaunch.value = null
  startDialogOpen.value = false
  compatDialogOpen.value = false
  compatAnalysis.value = null
  starting.value = false
  managing.value = false
  commenting.value = false
  favoritePending = false
  comment.value = ''
  if (!session.user) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const result = await getCommunityWork(workId.value)
    if (epoch === pageEpoch) work.value = result
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`加载作品失败：${getApiErrorMessage(e)}`, 'error')
    router.replace('/hub')
  } finally {
    if (epoch === pageEpoch) loading.value = false
  }
}

// 收藏做乐观更新：失败回滚并提示，避免点了没反应导致连点。
let favoritePending = false
async function toggleFavorite() {
  if (!work.value || favoritePending) return
  const epoch = pageEpoch
  favoritePending = true
  const previous = work.value
  work.value = { ...work.value, favorite: !work.value.favorite }
  try {
    const updated = await setCommunityFavorite(previous.id, !previous.favorite)
    if (epoch !== pageEpoch) return
    work.value = { ...work.value, ...updated }
    catalog.syncWork(updated)
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    work.value = previous
    ui.addToast(`收藏失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    if (epoch === pageEpoch) favoritePending = false
  }
}

async function rate(score: number) {
  if (!work.value) return
  const epoch = pageEpoch
  try {
    const updated = await rateCommunityWork(work.value.id, score)
    if (epoch !== pageEpoch) return
    work.value = { ...work.value, ...updated }
    catalog.syncWork(updated)
    ui.addToast(`已评为 ${score} 星`, 'success')
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`评分失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function submitComment() {
  if (!work.value || commenting.value || !comment.value.trim()) return
  const epoch = pageEpoch
  commenting.value = true
  try {
    const created = await addCommunityComment(work.value.id, comment.value)
    if (epoch !== pageEpoch || !work.value) return
    work.value.comments.unshift(created)
    work.value.commentCount += 1
    catalog.syncWork({ id: work.value.id, commentCount: work.value.commentCount })
    comment.value = ''
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    // 评论正文保留在输入框里，用户可修改后重试
    ui.addToast(`评论失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    if (epoch === pageEpoch) commenting.value = false
  }
}

async function removeComment(id: string) {
  if (!work.value) return
  const epoch = pageEpoch
  if (!await confirmDialog({ title: '删除评论', message: '删除这条评论？', danger: true, confirmText: '删除' })) return
  if (epoch !== pageEpoch) return
  try {
    await deleteCommunityComment(id)
    if (epoch !== pageEpoch || !work.value) return
    work.value.comments = work.value.comments.filter(item => item.id !== id)
    work.value.commentCount = Math.max(0, work.value.commentCount - 1)
    catalog.syncWork({ id: work.value.id, commentCount: work.value.commentCount })
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`删除评论失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function toggleVisibility() {
  if (!work.value || managing.value) return
  const epoch = pageEpoch
  const hiding = work.value.status === 'published'
  if (hiding) {
    const confirmed = await confirmDialog({
      title: '下架社区作品',
      message: `下架后其他用户将无法在社区看到「${work.value.title}」（已克隆的私人副本不受影响），确认下架？`,
      confirmText: '确认下架',
    })
    if (!confirmed || epoch !== pageEpoch || !work.value) return
  }
  managing.value = true
  try {
    const status = hiding ? 'hidden' : 'published'
    const updated = await setCommunityWorkStatus(work.value.id, status)
    if (epoch !== pageEpoch) return
    work.value = { ...work.value, ...updated }
    catalog.syncWork(updated)
    ui.addToast(status === 'hidden' ? '作品已下架' : '作品已重新上架', 'success')
  } catch (error: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`操作失败：${getApiErrorMessage(error)}`, 'error')
  } finally {
    if (epoch === pageEpoch) managing.value = false
  }
}

async function resumeExistingCopy() {
  const avatar = work.value?.myLaunchedCopy?.avatar
  if (!avatar) return
  try {
    const character = await fetchCharacter(avatar)
    chars.upsertCharacter(character)
    const analysis = analyzeCharacterRuntime(character)
    if (analysis.requiresCompatibility) {
      await models.load()
      const modelId = models.activeProfile.id
      if (!modelId) throw new Error('暂无可用共享模型，请联系管理员配置模型')
      await launchStCompatibility(character, { chat: character.chat || undefined, modelId })
      return
    }
    await router.push(`/chat/${encodeURIComponent(avatar)}`)
  } catch (e: unknown) {
    ui.addToast(`继续对话失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function removeWork() {
  if (!work.value || managing.value) return
  const epoch = pageEpoch
  const target = work.value
  if (!await confirmDialog({ title: '删除社区作品', message: `永久删除社区作品「${work.value.title}」及其全部版本？`, danger: true, confirmText: '永久删除' })) return
  if (epoch !== pageEpoch) return
  managing.value = true
  try {
    await deleteCommunityWork(target.id)
    if (epoch !== pageEpoch) return
    catalog.removeWork(target.id)
    ui.addToast('社区作品已删除', 'success')
    await router.replace('/hub')
  } catch (error: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`删除失败：${getApiErrorMessage(error)}`, 'error')
  } finally {
    if (epoch === pageEpoch) managing.value = false
  }
}

async function finishLaunch(launch: CommunityLaunchResult, chatId: string, epoch: number) {
  try {
    await completeCommunityLaunch(launch.launchId, chatId)
  } catch (error) {
    console.warn('Community launch completion tracking failed', error)
  }
  if (epoch !== pageEpoch) return
  ui.addToast(launch.reused ? '已使用私人资料库中的角色卡并创建聊天' : '已复制到私人资料库并创建聊天', 'success')
  await router.push({
    path: `/chat/${encodeURIComponent(launch.avatar || '')}`,
    query: { chat: chatId },
  })
}

async function useWork(versionId?: string) {
  if (!work.value || starting.value) return
  const epoch = pageEpoch
  const accountHandle = session.user?.handle || ''
  const accountIsCurrent = () => epoch === pageEpoch && accountHandle && session.user?.handle === accountHandle
  starting.value = true
  try {
    const launched = await launchCommunityWork(work.value.id, versionId)
    if (!accountIsCurrent()) return
    const installedMods = [
      ...(launched.installedMods || []),
      ...(launched.mod ? [launched.mod] : []),
    ]
    if (installedMods.length) {
      invalidateSettingsCache()
      mods.reset()
      await mods.load()
      if (!accountIsCurrent()) return
      for (const installed of installedMods) {
        if (!mods.getMod(installed.id)) {
          mods.mergeImportedMod(installed, launched.type === 'story')
        }
      }
    }
    if (launched.type === 'mod') {
      if (!launched.mod) throw new Error('社区没有返回可导入的提示词')
      ui.addToast('提示词已导入私人资料库，默认未启用', 'success')
      router.push({ path: '/mods', query: { modId: launched.mod.id } })
      return
    }
    if (!launched.avatar) throw new Error('社区没有返回角色卡')
    const character = await fetchCharacter(launched.avatar)
    if (!accountIsCurrent()) return
    chars.upsertCharacter(character)
    if (!launched.story) {
      const analysis = analyzeCharacterRuntime(character)
      if (analysis.requiresCompatibility) {
        pendingCompatLaunch.value = { pageEpoch: epoch, accountHandle, character, launch: launched }
        compatAnalysis.value = analysis
        compatDialogOpen.value = true
        return
      }
      pendingCharacterLaunch.value = { pageEpoch: epoch, accountHandle, character, launch: launched }
      startDialogOpen.value = true
      return
    }
    const chatId = await createChatFromStory(launched.story, character)
    if (!accountIsCurrent()) return
    const { useStoriesStore } = await import('@/stores/stories')
    useStoriesStore().invalidate()
    await finishLaunch(launched, chatId, epoch)
  } catch (e: unknown) {
    if (epoch !== pageEpoch) return
    ui.addToast(`${isMod.value ? '导入提示词' : '开始聊天'}失败：${getApiErrorMessage(e)}`, 'error')
  } finally {
    if (epoch === pageEpoch) starting.value = false
  }
}

function selectVersion(id: string) {
  selectedVersionId.value = selectedVersionId.value === id ? '' : id
}

async function confirmUseVersion(versionId: string) {
  const epoch = pageEpoch
  if (!await confirmDialog({
    title: isMod.value ? '导入提示词' : '开始使用',
    message: isMod.value ? '将该版本提示词导入私人资料库？' : '复制该版本到私人资料库并开始聊天？',
    confirmText: isMod.value ? '导入' : '开始',
  })) return
  if (epoch !== pageEpoch) return
  await useWork(versionId)
}

async function confirmCompatibilityLaunch() {
  const pending = pendingCompatLaunch.value
  if (!pending || starting.value) return
  const accountIsCurrent = () => pending.pageEpoch === pageEpoch && pending.accountHandle && session.user?.handle === pending.accountHandle
  starting.value = true
  try {
    if (!accountIsCurrent()) {
      compatDialogOpen.value = false
      pendingCompatLaunch.value = null
      ui.addToast('登录账号已变化，请重新打开该作品', 'warning')
      return
    }
    const chatId = createCharacterChatName(pending.character)
    try {
      await completeCommunityLaunch(pending.launch.launchId, chatId)
    } catch (error) {
      console.warn('Community compatibility launch tracking failed', error)
    }
    if (!accountIsCurrent()) return
    await models.load()
    const modelId = models.activeProfile.id
    if (!modelId) throw new Error('暂无可用共享模型，请联系管理员配置模型')
    await launchStCompatibility(pending.character, { chat: chatId, modelId })
  } catch (error: unknown) {
    if (!accountIsCurrent()) return
    starting.value = false
    ui.addToast(`进入兼容模式失败：${getApiErrorMessage(error)}`, 'error')
  }
}

function abortCommunityStart(message: string) {
  pendingCharacterLaunch.value = null
  startDialogOpen.value = false
  ui.addToast(message, 'warning')
}

async function confirmCommunityStart(selection: CharacterStartSelection) {
  const pending = pendingCharacterLaunch.value
  if (!pending || starting.value) return
  const accountIsCurrent = () => pending.pageEpoch === pageEpoch && pending.accountHandle && session.user?.handle === pending.accountHandle
  starting.value = true
  try {
    if (!accountIsCurrent()) {
      abortCommunityStart('登录账号已变化，请重新打开该作品')
      return
    }
    const chatId = await createChatFromCharacter(pending.character, {
      greeting: selection.greeting,
      greetingIndex: selection.greetingIndex,
      persona: selection.persona,
      profileId: models.activeProfileId || undefined,
    })
    if (!accountIsCurrent()) {
      if (pending.pageEpoch !== pageEpoch) return
      abortCommunityStart('登录账号已变化，请重新打开该作品')
      return
    }
    startDialogOpen.value = false
    pendingCharacterLaunch.value = null
    await finishLaunch(pending.launch, chatId, pending.pageEpoch)
  } catch (error: unknown) {
    if (!accountIsCurrent()) return
    ui.addToast(`开始聊天失败：${getApiErrorMessage(error)}`, 'error')
  } finally {
    if (pending.pageEpoch === pageEpoch) starting.value = false
  }
}

// 取消开局对话框：若首次复制已落入私人资料库则提醒用户，复用已有副本则静默关闭
watch(startDialogOpen, (open) => {
  if (open || starting.value || !pendingCharacterLaunch.value) return
  const wasReused = Boolean(pendingCharacterLaunch.value.launch.reused)
  pendingCharacterLaunch.value = null
  if (!wasReused) {
    ui.addToast('角色已复制到私人资料库，可稍后在「角色」页开始聊天')
  }
})

watch([workId, () => session.user?.handle], load, { immediate: true })
onBeforeUnmount(() => { pageEpoch += 1 })
</script>

<template>
  <div class="min-h-[100dvh] bg-bg">
    <AppPageHeader
      :title="work?.title || '社区作品'"
      :subtitle="work ? `作者 ${work.authorName}` : ''"
      back-to="/hub"
      mobile-actions-below
      width="page"
    >
      <template #actions>
        <template v-if="work && (isOwner || session.isAdmin)">
          <AppButton size="sm" variant="secondary" :disabled="managing" @click="toggleVisibility">
            {{ work.status === 'published' ? '下架作品' : '重新上架' }}
          </AppButton>
          <AppButton v-if="isOwner" size="sm" variant="secondary" @click="router.push({ path: '/publish', query: { workId: work.id, type: work.type } })">发布新版本</AppButton>
          <AppButton size="sm" variant="danger" :disabled="managing" @click="removeWork">删除作品</AppButton>
        </template>
      </template>
    </AppPageHeader>

    <div v-if="loading" class="page-shell flex justify-center py-20"><AppSpinner size="lg" /></div>
    <main v-else-if="work" class="page-shell space-y-6 animate-fade-in-up">
      <div v-if="work.status === 'hidden'" class="rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-sm text-warning-strong" role="status">
        该作品已下架，仅作者和管理员可见。
      </div>

      <!-- hero：背景卡包裹 -->
      <section class="rounded-2xl bg-surface ring-1 ring-border-subtle shadow-sm">
        <div class="grid gap-6 p-5 md:p-7 sm:grid-cols-[12rem_minmax(0,1fr)] lg:grid-cols-[15rem_minmax(0,1fr)]">
          <ResourceCover :src="work.coverUrl" :title="work.title" :kind="work.type" eager class="w-full rounded-xl" :class="isMod ? 'h-28 lg:h-full lg:min-h-48' : 'aspect-[4/3] max-h-64 sm:aspect-[4/5] lg:max-h-none'" />

          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span class="rounded bg-brand-500/10 px-2 py-1 font-medium text-brand-300">{{ typeLabel(work.type) }}</span>
              <span>v{{ work.versionNumber }}</span>
              <span>{{ formatDate(work.publishedAt) }}</span>
            </div>
            <h1 class="mt-3 text-2xl font-semibold md:text-3xl text-ink-primary">{{ work.title }}</h1>
            <p class="mt-2 text-sm text-ink-muted">作者 {{ work.authorName }} · @{{ work.authorHandle }}</p>
            <p class="mt-5 max-w-3xl whitespace-pre-wrap text-sm leading-7 text-ink-secondary">{{ work.summary || '暂无简介' }}</p>
            <div class="mt-4 flex flex-wrap gap-2">
              <span v-for="tag in work.tags" :key="tag" class="rounded bg-surface-sunken px-2 py-1 text-xs text-ink-secondary">{{ tag }}</span>
            </div>
            <div class="mt-6 flex flex-wrap items-center gap-3">
              <template v-if="!isMod && work.myLaunchedCopy?.avatar">
                <AppButton size="lg" variant="gradient" :disabled="starting" @click="resumeExistingCopy">
                  继续上次对话
                </AppButton>
                <AppButton size="lg" variant="secondary" :disabled="starting" @click="useWork()">
                  {{ starting ? '正在创建…' : '新开一局' }}
                </AppButton>
              </template>
              <AppButton v-else size="lg" :disabled="starting" @click="useWork()">
                {{ starting ? (isMod ? '正在导入…' : '正在创建…') : (isMod ? '导入提示词' : '开始聊天') }}
              </AppButton>
              <AppButton variant="secondary" size="lg" @click="toggleFavorite">{{ work.favorite ? '已收藏' : '收藏' }} · {{ work.favoriteCount }}</AppButton>
            </div>

            <!-- 统计横排展示，移动端优先留出正文空间 -->
            <div class="mt-6 grid grid-cols-4 gap-2 border-t border-border-subtle pt-4">
              <div class="min-w-0 px-1">
                <p class="text-xs text-ink-muted">{{ isMod ? '导入' : '启动' }}</p>
                <p class="mt-1 text-lg font-semibold text-ink-primary">{{ work.launchCount }}</p>
              </div>
              <div class="min-w-0 px-1">
                <p class="text-xs text-ink-muted">评分</p>
                <p class="mt-1 text-lg font-semibold text-ink-primary">
                  {{ work.ratingCount > 0 ? work.ratingAverage.toFixed(1) : '暂无' }}
                  <span v-if="work.ratingCount > 0" class="text-xs font-normal text-ink-muted">({{ work.ratingCount }})</span>
                </p>
              </div>
              <div class="min-w-0 px-1">
                <p class="text-xs text-ink-muted">收藏</p>
                <p class="mt-1 text-lg font-semibold text-ink-primary">{{ work.favoriteCount }}</p>
              </div>
              <div class="min-w-0 px-1">
                <p class="text-xs text-ink-muted">评论</p>
                <p class="mt-1 text-lg font-semibold text-ink-primary">{{ work.commentCount }}</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div>
          <section v-if="isMod" class="mb-8 border-b border-border pb-8">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-lg font-semibold text-ink-primary">提示词内容</h2>
              <span v-if="work.mod" class="rounded bg-surface-sunken px-2 py-1 text-xs text-ink-secondary">{{ positionLabels[work.mod.position] }}</span>
            </div>
            <pre class="mt-4 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border-subtle bg-surface-sunken p-4 font-mono text-xs leading-relaxed text-ink-secondary">{{ work.mod?.content || '该版本没有可预览的提示词内容' }}</pre>
          </section>

          <section v-if="!isMod && work.preview && (work.preview.openingGreeting || work.preview.scenario)" class="mb-8 space-y-4 border-b border-border pb-8">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-lg font-semibold text-ink-primary">开局与设定预览</h2>
              <span v-if="work.preview.alternateGreetingCount" class="rounded bg-brand-500/10 px-2 py-1 text-xs text-brand-300">
                另有 {{ work.preview.alternateGreetingCount }} 个备选开局
              </span>
            </div>
            <div v-if="work.preview.scenario" class="rounded-xl border border-border-subtle bg-surface p-4">
              <p class="text-xs font-semibold text-ink-muted">故事场景</p>
              <p class="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-ink-secondary">{{ work.preview.scenario }}</p>
            </div>
            <div v-if="work.preview.openingGreeting" class="rounded-xl border border-border-subtle bg-surface-sunken p-4">
              <p class="text-xs font-semibold text-ink-muted">开场白预览{{ work.preview.characterName ? ` · ${work.preview.characterName}` : '' }}</p>
              <p class="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-ink-secondary">{{ work.preview.openingGreeting }}</p>
            </div>
          </section>

          <section>
            <div class="flex flex-wrap items-center justify-between gap-4">
              <h2 class="text-lg font-semibold text-ink-primary">评论</h2>
              <div class="flex items-center gap-1.5" aria-label="作品评分">
                <span class="text-xs text-ink-muted">{{ work.myRating ? `我的评分 ${work.myRating}★` : '点击评分：' }}</span>
                <button v-for="score in 5" :key="score" type="button" class="p-0.5 text-xl transition-transform hover:scale-110" :class="score <= work.myRating ? 'text-warning' : 'text-ink-muted/35 hover:text-warning/70'" :title="`评为 ${score} 分`" @click="rate(score)">★</button>
              </div>
            </div>
            <form class="mt-4 space-y-3" @submit.prevent="submitComment">
              <AppTextarea v-model="comment" :rows="3" placeholder="写下评论" />
              <div class="flex items-center justify-end gap-3"><AppButton type="submit" size="sm" :disabled="commenting || !comment.trim()">发表评论</AppButton></div>
            </form>
            <AppEmpty v-if="!work.comments.length" title="还没有评论" description="成为第一个发表评论的人。" />
            <div v-else class="mt-5 divide-y divide-border-subtle border-y border-border-subtle">
              <article v-for="item in work.comments" :key="item.id" class="group py-4">
                <div class="flex items-center justify-between gap-3">
                  <p class="text-sm font-medium text-ink-primary">{{ item.userName }} <span class="font-normal text-ink-muted">@{{ item.userHandle }}</span></p>
                  <button
                    v-if="item.mine || session.isAdmin"
                    class="rounded p-1 text-xs text-danger opacity-100 transition-colors hover:bg-danger/10 hover:text-danger-strong focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                    title="删除"
                    @click="removeComment(item.id)"
                  >
                    <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
                <p class="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink-secondary">{{ item.body }}</p>
                <p class="mt-2 text-xs text-ink-muted">{{ formatDate(item.createdAt) }}</p>
              </article>
            </div>
          </section>
        </div>

        <aside>
          <h2 class="text-sm font-semibold text-ink-primary">版本</h2>

          <!-- 桌面端：垂直列表（避免 <button> 内嵌 <button>） -->
          <div class="mt-3 hidden space-y-2 md:block">
            <div
              v-for="version in work.versions"
              :key="version.id"
              class="w-full rounded-xl border p-3 text-left transition-colors"
              :class="(selectedVersionId || currentVersionId) === version.id
                ? 'border-brand-500/50 bg-brand-500/10'
                : 'border-border bg-surface hover:border-brand-500/40'"
            >
              <button
                type="button"
                class="w-full text-left"
                :disabled="starting"
                @click="selectVersion(version.id)"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="text-sm font-semibold">
                    v{{ version.versionNumber }}
                    <span v-if="version.id === currentVersionId" class="ml-1.5 text-[11px] font-normal text-brand-300">最新</span>
                  </span>
                  <span class="text-[11px] text-ink-muted">{{ formatDate(version.createdAt) }}</span>
                </div>
                <p class="mt-1 line-clamp-2 text-xs text-ink-secondary">{{ version.versionNote || (version.versionNumber === 1 ? '初始发布' : '未填写版本说明') }}</p>
              </button>

              <div v-if="selectedVersionId === version.id" class="mt-3 flex items-center gap-2 border-t border-border-subtle pt-3">
                <AppButton size="sm" :disabled="starting" @click="confirmUseVersion(version.id)">{{ isMod ? '导入此版本' : '使用此版本' }}</AppButton>
                <AppButton size="sm" variant="secondary" @click="selectedVersionId = ''">收起</AppButton>
              </div>
            </div>
          </div>

          <!-- 移动端：横向滚动 chips -->
          <div class="relative -mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden">
            <button
              v-for="version in work.versions"
              :key="version.id"
              type="button"
              class="shrink-0 rounded-xl border px-3 py-2 text-left transition-colors"
              :class="(selectedVersionId || currentVersionId) === version.id
                ? 'border-brand-500 bg-brand-500/10'
                : 'border-border bg-surface hover:border-brand-500/40'"
              :disabled="starting"
              @click="selectVersion(version.id)"
            >
              <span class="text-sm font-semibold">
                v{{ version.versionNumber }}
                <span v-if="version.id === currentVersionId" class="ml-1 text-[11px] font-normal text-brand-300">最新</span>
              </span>
            </button>
          </div>

          <!-- 移动端：展开的版本详情 -->
          <div v-if="selectedVersionId" class="mt-3 rounded-xl border border-border-subtle bg-surface p-3 md:hidden">
            <template v-for="version in work.versions" :key="version.id">
              <div v-if="version.id === selectedVersionId">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-sm font-semibold">v{{ version.versionNumber }}</span>
                  <span class="text-[11px] text-ink-muted">{{ formatDate(version.createdAt) }}</span>
                </div>
                <p class="mt-1 text-xs text-ink-secondary">{{ version.versionNote || (version.versionNumber === 1 ? '初始发布' : '未填写版本说明') }}</p>
                <div class="mt-3 flex items-center gap-2">
                  <AppButton size="sm" :disabled="starting" @click="confirmUseVersion(version.id)">{{ isMod ? '导入此版本' : '使用此版本' }}</AppButton>
                  <AppButton size="sm" variant="secondary" @click="selectedVersionId = ''">收起</AppButton>
                </div>
              </div>
            </template>
          </div>
        </aside>
      </div>
    </main>
    <CharacterStartDialog
      v-model="startDialogOpen"
      :character="pendingCharacterLaunch?.character || null"
      :busy="starting"
      @start="confirmCommunityStart"
    />
    <StCompatibilityDialog
      v-model="compatDialogOpen"
      :character="pendingCompatLaunch?.character || null"
      :analysis="compatAnalysis"
      :busy="starting"
      @confirm="confirmCompatibilityLaunch"
    />
  </div>
</template>
