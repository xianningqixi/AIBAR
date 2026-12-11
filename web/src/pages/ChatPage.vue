<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { refThrottled } from '@vueuse/core'
import { useRoute, useRouter } from 'vue-router'
import { useChatStore } from '@/stores/chat'
import { useCharactersStore } from '@/stores/characters'
import { useUiStore } from '@/stores/ui'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { useModsStore } from '@/stores/mods'
import { usePresetsStore } from '@/stores/presets'
import { usePersonasStore } from '@/stores/personas'
import { useTtsStore } from '@/stores/tts'
import { useImageGenStore } from '@/stores/imageGen'
import { useSessionStore } from '@/stores/session'
import ChatTopBar from '@/components/chat/ChatTopBar.vue'
import MessageList from '@/components/chat/MessageList.vue'
import ChatInput from '@/components/chat/ChatInput.vue'
import ChatSettingsDrawer from '@/components/chat/ChatSettingsDrawer.vue'
import CharacterStartDialog from '@/components/chat/CharacterStartDialog.vue'
import StCompatibilityDialog from '@/components/chat/StCompatibilityDialog.vue'
import AppDrawer from '@/components/ui/AppDrawer.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppInput from '@/components/ui/AppInput.vue'
import AppTextarea from '@/components/ui/AppTextarea.vue'
import AppSpinner from '@/components/ui/AppSpinner.vue'
import SearchInput from '@/components/ui/SearchInput.vue'
import ImageGenerateBox from '@/components/image/ImageGenerateBox.vue'
import { getApiErrorMessage } from '@/api/client'
import { confirmDialog, promptDialog } from '@/composables/useDialog'
import { useStCompatibilityGate } from '@/composables/useStCompatibilityGate'
import { analyzeCharacterRuntime } from '@/lib/characterRuntime'
import { testConnection } from '@/api/generate'
import { useChatFilesStore } from '@/stores/chatFiles'
import { getChatDraftKey } from '@/lib/accountStorage'
import { formatRelative, stripJsonlName } from '@/lib/format'
import { getProviderLabel } from '@/lib/providers'
import { buildChatMessageImagePrompt } from '@/lib/imagePrompts'
import { formatModelPricing } from '@/lib/points'
import { createChatFromCharacter } from '@/lib/storyStart'
import type { CharacterStartSelection, ChatEntry, Character, ImageAsset, ModelProfile } from '@/api/types'
import type { ReplyDraftOption } from '@/lib/replyDraft'

const route = useRoute()
const router = useRouter()
const chat = useChatStore()
const chars = useCharactersStore()
const ui = useUiStore()
const models = useModelProfilesStore()
const modsStore = useModsStore()
const presets = usePresetsStore()
const personas = usePersonasStore()
const tts = useTtsStore()
const imageGen = useImageGenStore()
const session = useSessionStore()

const character = ref<Character | null>(null)
const chatFiles = useChatFilesStore()
const chatList = computed(() => chatFiles.entries)
const loadingChats = computed(() => chatFiles.loading)
const importing = computed(() => chatFiles.importing)
const importInput = ref<HTMLInputElement>()
const modelPickerOpen = ref(false)
const modelSearch = ref('')
const imageDrawerOpen = ref(false)
const imageMessageIndex = ref(-1)
const imagePrompt = ref('')
const inputDraft = ref('')
const newChatDialogOpen = ref(false)
const creatingNewChat = ref(false)
const chatListSearch = ref('')
const guidePanelOpen = ref(false)
const guideDraft = ref('')
const savingGuide = ref(false)
const bookmarksExpanded = ref(false)
const messageListRef = ref<InstanceType<typeof MessageList> | null>(null)
const compatibilityRequired = ref(false)

const GUIDE_PRESETS = [
  { label: '慢热细腻', text: '放慢叙事节奏，注重环境氛围、微表情与心理细节描写，不要急于推进结局。' },
  { label: '加快推进冲突', text: '加快剧情推进节奏，主动引入新的戏剧冲突、突发事件或关键线索。' },
  { label: '减少旁白多对白', text: '减少冗长的心理与环境旁白，以自然生动的角色对白和直接动作交互为主。' },
] as const
const {
  dialogOpen: compatibilityDialogOpen,
  launching: compatibilityLaunching,
  analysis: runtimeAnalysis,
  setGate: showCompatibilityGate,
  reset: resetCompatibilityGate,
  confirmLaunch: confirmCompatibilityLaunch,
} = useStCompatibilityGate()


interface ModelTestResult {
  ok: boolean
  message: string
  models?: number
}
const modelTesting = ref<Record<string, boolean>>({})
const modelTestResults = ref<Record<string, ModelTestResult>>({})

const routeAvatar = computed(() => (route.params.avatar as string) || '')
const routeChatFile = computed(() => (route.query.chat as string) || '')

// 流式内容在页面层 64ms (~15fps) 节流：既消除逐 token 重绘开销，又比旧版 150ms 顺滑一倍以上。
const throttledStreamingContent = refThrottled(
  computed(() => chat.streamingContent),
  64,
)
const throttledStreamingReasoning = refThrottled(
  computed(() => chat.streamingReasoning),
  64,
)
let initSeq = 0

// 未发送的草稿按账号+角色落到 localStorage，刷新或会话过期后不丢字。
const draftStorageKey = computed(() => getChatDraftKey(session.user?.handle || '', routeAvatar.value))
watch(draftStorageKey, (key) => {
  try {
    inputDraft.value = localStorage.getItem(key) || ''
  } catch {
    inputDraft.value = ''
  }
}, { immediate: true })
watch(inputDraft, (value) => {
  try {
    if (value) localStorage.setItem(draftStorageKey.value, value)
    else localStorage.removeItem(draftStorageKey.value)
  } catch {
    // 隐私模式等场景下 localStorage 不可用时静默降级为仅内存草稿。
  }
})

async function initChat() {
  const avatar = routeAvatar.value
  const requestedChatFile = routeChatFile.value
  if (
    chat.ready
    && chat.character?.avatar === avatar
    && requestedChatFile
    && chat.currentChatFile === stripJsonlName(requestedChatFile)
  ) {
    return
  }
  const seq = ++initSeq
  compatibilityRequired.value = false
  resetCompatibilityGate()
  // 切换路由时立即中断前一个会话的在途流式生成与记忆整理，防止晚到请求错写新文件或复活旧文件。
  chat.reset()
  character.value = chars.findCharacter(avatar) || null
  let fetched: Character
  try {
    // 复用浏览页悬停预取或已加载的完整角色对象，命中缓存时 0ms 完成，并并行等待模型/预设就绪。
    const [fullChar] = await Promise.all([
      chars.ensureFullCharacter(avatar),
      models.load().catch(() => undefined),
      presets.load().catch(() => undefined),
    ])
    if (seq !== initSeq) return
    fetched = fullChar
    character.value = fetched
  } catch (error: unknown) {
    if (seq !== initSeq) return
    ui.addToast(`角色加载失败：${getApiErrorMessage(error)}`, 'error')
    router.push('/browse')
    return
  }
  if (!fetched) {
    ui.addToast('角色未找到', 'error')
    router.push('/browse')
    return
  }
  const analysis = analyzeCharacterRuntime(fetched)
  if (analysis.requiresCompatibility) {
    compatibilityRequired.value = true
    showCompatibilityGate(fetched, analysis, requestedChatFile || fetched.chat)
    return
  }
  await chat.loadChat(fetched, requestedChatFile)
  if (seq !== initSeq) return
  // 聊天记录列表只服务于历史抽屉，不阻塞主对话渲染
  void loadChatList()
}

async function loadChatList() {
  if (!character.value) return
  await chatFiles.loadList(character.value)
}

function openChat(fileName: string) {
  if (!character.value) return
  router.push({
    path: `/chat/${encodeURIComponent(character.value.avatar)}`,
    query: { chat: fileName.replace(/\.jsonl$/i, '') },
  })
}

function createNewChat() {
  if (!character.value) return
  ui.sidePanelOpen = false
  newChatDialogOpen.value = true
}

async function confirmNewChat(selection: CharacterStartSelection) {
  if (!character.value || creatingNewChat.value) return
  creatingNewChat.value = true
  try {
    const fileName = await createChatFromCharacter(character.value, {
      greeting: selection.greeting,
      greetingIndex: selection.greetingIndex,
      persona: selection.persona,
      profileId: chat.selectedProfileId,
      world: chat.selectedWorld,
      modIds: chat.selectedModIds,
    })
    newChatDialogOpen.value = false
    ui.addToast('已创建新聊天', 'success')
    await router.push({
      path: `/chat/${encodeURIComponent(character.value.avatar)}`,
      query: { chat: fileName },
    })
  } catch (error: unknown) {
    ui.addToast(`创建聊天失败：${getApiErrorMessage(error)}`, 'error')
  } finally {
    creatingNewChat.value = false
  }
}

// 抽屉「身份」分组：查看/修改本聊天的玩家身份（写入聊天存档）

async function makeDefault(entry: ChatEntry) {
  if (!character.value) return
  await chatFiles.makeDefault(character.value, entry)
}

async function renameEntry(entry: ChatEntry) {
  if (!character.value || !entry.file_name) return
  const isActive = chat.currentChatFile === entry.file_name.replace(/\.jsonl$/i, '')
  if (isActive && chat.isStreaming) {
    ui.addToast('请先停止当前回复生成再重命名聊天', 'warning')
    return
  }
  const next = await promptDialog({ title: '新的聊天名称', defaultValue: entry.file_id || entry.file_name.replace(/\.jsonl$/i, '') })
  if (!next?.trim()) return
  const renamed = await chatFiles.rename(character.value, entry, next)
  if (renamed && isActive) {
    openChat(next.trim())
  }
}

async function deleteEntry(entry: ChatEntry) {
  if (!character.value || !entry.file_name) return
  const isActive = chat.currentChatFile === entry.file_name.replace(/\.jsonl$/i, '')
  if (!await confirmDialog({ title: '删除聊天', message: `删除聊天「${entry.file_id || entry.file_name}」？`, danger: true, confirmText: '删除' })) return
  if (isActive) chat.reset()
  const removed = await chatFiles.remove(character.value, entry)
  if (removed && isActive && character.value) {
    router.push(`/chat/${encodeURIComponent(character.value.avatar)}`)
  }
}

async function exportCurrent() {
  if (!character.value) return
  await chatFiles.exportChatFile(character.value, chat.currentChatFile)
}

function triggerImport() {
  importInput.value?.click()
}

async function onImportFile(e: Event) {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file || !character.value) return
  await chatFiles.importFile(character.value, file)
}

async function clearCurrent() {
  if (!character.value) return
  if (!await confirmDialog({ title: '清空聊天', message: '清空当前聊天的所有消息？文件会保留，但内容会全部删除。', danger: true, confirmText: '清空' })) return
  try {
    await chat.clearCurrentChat()
    ui.addToast('已清空当前聊天', 'success')
    await loadChatList()
  } catch (e: unknown) {
    ui.addToast(`清空失败：${getApiErrorMessage(e)}`, 'error')
  }
}

async function saveChatAsStory() {
  if (!character.value) {
    ui.addToast('没有当前角色', 'warning')
    return
  }
  if (!chat.messages.length) {
    ui.addToast('当前聊天没有任何消息，无法保存为故事', 'warning')
    return
  }
  const title = await promptDialog({ title: '故事标题', defaultValue: `${character.value.name} - 故事` })
  if (!title?.trim()) return
  const story = await chatFiles.saveCurrentChatAsStory(title)
  if (story) router.push(`/story/${encodeURIComponent(story.id)}`)
}

function handleSend(text: string) {
  inputDraft.value = ''
  void chat.sendMessage(text).then((accepted) => {
    // 消息被拒（未加载完成/无可用模型）时把用户打的字还回输入框，避免丢草稿。
    if (!accepted && !inputDraft.value) inputDraft.value = text
  })
}
function handleBack() {
  const back = typeof window !== 'undefined' ? window.history.state?.back : null
  if (typeof back === 'string' && back && !/^\/(?:login|register)(?:[/?#]|$)/i.test(back)) {
    router.back()
  } else {
    router.push('/browse')
  }
}

const activeAttachmentCount = computed(() => (
  (chat.selectedWorld ? 1 : 0)
  + chat.selectedModIds.length
  + (chat.chatPersona ? 1 : 0)
  + (chat.sessionGuide.trim() ? 1 : 0)
))

const filteredChatList = computed(() => {
  const q = chatListSearch.value.trim().toLowerCase()
  if (!q) return chatList.value
  return chatList.value.filter((entry) =>
    [entry.file_id, entry.file_name, entry.mes].some((field) => (field || '').toLowerCase().includes(q)),
  )
})

function isActiveChatEntry(entry: ChatEntry): boolean {
  const id = entry.file_id || stripJsonlName(entry.file_name)
  return Boolean(chat.currentChatFile && chat.currentChatFile === id)
}

const bookmarkedTurns = computed(() =>
  chat.messages
    .map((message, index) => ({ message, index }))
    .filter((item) => Boolean(item.message.bookmarked)),
)

function toggleGuidePanel() {
  if (!guidePanelOpen.value) {
    guideDraft.value = chat.sessionGuide
  }
  guidePanelOpen.value = !guidePanelOpen.value
}

function applyGuidePreset(presetText: string) {
  const cur = guideDraft.value.trim()
  if (cur.includes(presetText)) return
  guideDraft.value = (cur ? `${cur}\n${presetText}` : presetText).slice(0, 2000)
}

async function saveSessionGuide() {
  if (savingGuide.value) return
  savingGuide.value = true
  try {
    await chat.setSessionGuide(guideDraft.value)
    guidePanelOpen.value = false
    ui.addToast(guideDraft.value.trim() ? '本局剧情指引已生效' : '已清空本局指引', 'success')
  } finally {
    savingGuide.value = false
  }
}

async function clearSessionGuide() {
  guideDraft.value = ''
  await saveSessionGuide()
}

function applyActionSuggestion(suggestion: string) {
  inputDraft.value = suggestion
  chat.clearActionSuggestions()
  ui.addToast('已填入行动灵感，可直接发送或微调', 'info', 2000)
}

function handleStop() { chat.stopGeneration() }
function handleRegenerate() { chat.regenerateLast() }
function handleContinue() { chat.continueLastReply() }
function handleEdit(index: number, content: string) { chat.editMessage(index, content) }
async function handleGuidedRewrite(index: number) {
  const guidance = await promptDialog({
    title: '带意见重写',
    message: '告诉模型这轮哪里需要调整（例如：保留事件进展，但语气更冷淡、减少心理旁白）',
    placeholder: '输入本轮重写指导意见…',
    confirmText: '按意见重写',
  })
  if (!guidance?.trim()) return
  await chat.regenerateWithGuidance(index, guidance)
}
async function handleBranch(index: number) {
  try {
    const branchFile = await chat.branchFromMessage(index)
    if (!branchFile || !character.value) return
    ui.addToast('已从此处创建新分支会话', 'success')
    await router.replace({
      path: `/chat/${encodeURIComponent(character.value.avatar)}`,
      query: { chat: branchFile },
    })
    void loadChatList()
  } catch (e: unknown) {
    ui.addToast(`分支创建失败：${getApiErrorMessage(e)}`, 'error')
  }
}
async function handleToggleBookmark(index: number) {
  await chat.toggleBookmark(index)
}
function jumpToBookmark(index: number) {
  ui.sidePanelOpen = false
  void messageListRef.value?.scrollToMessage(index)
}
async function handleDelete(index: number) {
  const target = chat.messages[index]
  if (!target) return
  const ok = await confirmDialog({
    title: '删除消息',
    message: '确定永久删除这条消息吗？此操作无法撤销。',
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  await chat.deleteMessage(index)
}
function handleSwipe(index: number, direction: -1 | 1) { chat.applySwipe(index, direction) }

async function handleDraftReplies(hint: string) {
  ui.addToast('正在生成 5 个回复方向...', 'info', 1800)
  await chat.draftUserReplies(hint)
  if (chat.replyDraftOptions.length) {
    ui.addToast('已生成 5 个回复方向', 'success')
  } else if (chat.replyDraftError) {
    ui.addToast(`拟回复失败：${chat.replyDraftError}`, 'error')
  }
}

function handleDraftSelect(option: ReplyDraftOption) {
  inputDraft.value = option.message
  ui.addToast('已填入输入框，可以继续编辑', 'success')
}

function openMessageImagePanel(index: number) {
  const message = chat.messages[index]
  if (!message) return
  imageMessageIndex.value = index
  const start = Math.max(0, index - 3)
  const nearby = chat.messages.slice(start, index + 1)
  imagePrompt.value = buildChatMessageImagePrompt(message, nearby, chat.character)
  imageDrawerOpen.value = true
}

async function attachGeneratedImage(asset: ImageAsset) {
  if (imageMessageIndex.value < 0) return
  await chat.attachImageToMessage(imageMessageIndex.value, asset)
  ui.addToast('配图已写入当前聊天记录', 'success')
}




const noModelAvailable = computed(() => chat.ready && !chat.selectedProfile.id)

const chatInputBusyLabel = computed(() => {
  // 没有可用模型时直接禁用输入并说明原因，而不是等用户打完字再丢一条 toast
  if (noModelAvailable.value) return '暂无可用模型，无法发送。请联系管理员开通共享模型'
  // 记忆整理在后台进行，不再锁输入框，只作为状态提示
  if (chat.memoryUpdating) return '后台整理记忆中，可继续对话'
  if (chat.replyDraftLoading) return 'AI 正在拟回复...'
  return ''
})



const filteredProfiles = computed(() => {
  const q = modelSearch.value.trim().toLowerCase()
  const enabledProfiles = models.profiles.filter((profile) => profile.enabled !== false)
  if (!q) return enabledProfiles
  return enabledProfiles.filter((profile) => {
    return [
      profile.name,
      profile.model,
      profile.source,
      getProviderLabel(profile.source),
    ].some((item) => item.toLowerCase().includes(q))
  })
})

function profileStatusLabel(profile: ModelProfile): string {
  if (!session.isAdmin) return '可用'
  if (modelTesting.value[profile.id]) return '测试中'
  const result = modelTestResults.value[profile.id]
  if (result) return result.ok ? '通畅' : '异常'
  if (profile.source === 'custom') return profile.endpoint ? '可测' : '待配置'
  return models.hasSavedApiKey(profile) ? '可测' : '待配置'
}

function profileStatusClass(profile: ModelProfile): string {
  const label = profileStatusLabel(profile)
  if (label === '可用') return 'bg-success/15 text-success-strong'
  if (label === '通畅') return 'bg-success/10 text-success'
  if (label === '测试中') return 'bg-brand-500/15 text-brand-300'
  if (label === '异常') return 'bg-danger/15 text-danger'
  if (label === '可测') return 'bg-success/15 text-success-strong'
  return 'bg-warning/15 text-warning'
}

async function selectModelProfile(profile: ModelProfile) {
  await chat.setSelectedProfileId(profile.id)
  ui.addToast('本聊天的模型配置已更新', 'success')
  modelPickerOpen.value = false
}

async function testModelProfile(profile: ModelProfile) {
  modelTesting.value = { ...modelTesting.value, [profile.id]: true }
  try {
    const result = await testConnection(profile)
    modelTestResults.value = { ...modelTestResults.value, [profile.id]: result }
    ui.addToast(result.ok ? '模型连接正常' : `模型连接失败：${result.message}`, result.ok ? 'success' : 'error')
  } finally {
    modelTesting.value = { ...modelTesting.value, [profile.id]: false }
  }
}

function handleGlobalKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (modelPickerOpen.value) {
    modelPickerOpen.value = false
    e.preventDefault()
    return
  }
  // 有浮层打开时 Esc 交给浮层自己处理，不能顺带打断正在进行的生成。
  if (ui.sidePanelOpen || ui.modelDrawerOpen || imageDrawerOpen.value || newChatDialogOpen.value) return
  if (!chat.isStreaming) return
  e.preventDefault()
  chat.stopGeneration()
}


onMounted(async () => {
  window.addEventListener('keydown', handleGlobalKeydown)
  // 设置加载与聊天初始化互不依赖，并行执行缩短进入聊天的等待；普通用户不请求管理员专属接口。
  await Promise.all([
    modsStore.load(),
    presets.load(),
    personas.load(),
    imageGen.load(),
    ...(session.isAdmin ? [models.loadSecrets(), tts.load()] : []),
    initChat(),
  ])
})

onBeforeUnmount(() => {
  initSeq += 1
  window.removeEventListener('keydown', handleGlobalKeydown)
  chat.reset()
})

watch(() => route.fullPath, initChat)
</script>

<template>
  <div v-if="compatibilityRequired && character && runtimeAnalysis" class="min-h-[100dvh] bg-bg">
    <header class="border-b border-border-subtle bg-bg/95 px-4 py-3 backdrop-blur">
      <div class="mx-auto flex max-w-4xl items-center justify-between gap-3">
        <AppButton variant="ghost" size="sm" @click="router.push('/browse')">返回</AppButton>
        <span class="truncate text-sm font-semibold text-ink-primary">{{ character.name }}</span>
        <span class="rounded bg-warning/15 px-2 py-1 text-[11px] font-medium text-warning-strong ring-1 ring-warning/25">ST 兼容卡</span>
      </div>
    </header>
    <main class="mx-auto grid max-w-4xl gap-6 px-5 py-10 md:grid-cols-[12rem_minmax(0,1fr)] md:px-8">
      <img
        :src="`/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}`"
        :alt="character.name"
        class="aspect-[3/4] w-full max-w-48 rounded-md object-cover ring-1 ring-border"
      />
      <section class="min-w-0">
        <p class="text-xs font-semibold text-warning-strong">需要完整 SillyTavern 运行时</p>
        <h1 class="mt-2 text-2xl font-semibold text-ink-primary">这张卡不会在简版聊天中打开</h1>
        <p class="mt-3 max-w-2xl text-sm leading-7 text-ink-secondary">
          已在读取聊天存档前停止。进入兼容模式后，世界书、正则、TavernHelper、MVU、iframe 和消息事件会由 ST 原生内核处理。
        </p>
        <div class="mt-5 flex flex-wrap gap-2">
          <span
            v-for="capability in runtimeAnalysis.capabilities"
            :key="capability.id"
            class="rounded bg-surface-sunken px-2.5 py-1 text-xs text-ink-secondary ring-1 ring-border-subtle"
          >{{ capability.label }}<template v-if="capability.count"> · {{ capability.count }}</template></span>
        </div>
        <div class="mt-7 flex flex-wrap gap-3">
          <AppButton @click="compatibilityDialogOpen = true">进入 ST 兼容模式</AppButton>
          <AppButton variant="secondary" @click="router.push(`/character/${encodeURIComponent(character.avatar)}`)">查看角色详情</AppButton>
        </div>
      </section>
    </main>
    <StCompatibilityDialog
      v-model="compatibilityDialogOpen"
      :character="character"
      :analysis="runtimeAnalysis"
      :busy="compatibilityLaunching"
      @confirm="confirmCompatibilityLaunch"
    />
  </div>

  <div v-else-if="chat.character" class="h-[100dvh] flex flex-col bg-bg">
    <ChatTopBar
      :character="chat.character"
      :profile="chat.selectedProfile"
      :model-open="modelPickerOpen"
      :active-attachment-count="activeAttachmentCount"
      @back="handleBack"
      @toggle-sidebar="ui.toggleSidePanel()"
      @toggle-model-picker="modelPickerOpen = !modelPickerOpen"
      @open-settings="ui.toggleModelDrawer()"
    />

    <AppDialog v-model="modelPickerOpen" title="选择模型" size="lg">
      <div class="space-y-3">
        <p class="text-xs text-ink-muted">切换只影响当前聊天，不会改其他存档。</p>

        <AppInput v-model="modelSearch" placeholder="搜索模型名称" />

        <div class="max-h-[52vh] overflow-y-auto pr-1">
          <button
            v-for="profile in filteredProfiles"
            :key="profile.id"
            class="group w-full border-l-2 px-3 py-4 text-left transition-colors hover:bg-ink-primary/5"
            :class="chat.selectedProfileId === profile.id ? 'border-brand-400 bg-brand-500/5' : 'border-border-subtle'"
            @click="selectModelProfile(profile)"
          >
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <h4 class="truncate text-sm font-semibold text-ink-primary">{{ profile.name }}</h4>
                  <span v-if="chat.selectedProfileId === profile.id" class="rounded bg-brand-500/15 px-1.5 py-0.5 text-[11px] text-brand-300">当前模型</span>
                  <span
                    v-if="models.activeProfileId === profile.id"
                    class="rounded bg-success/15 px-1.5 py-0.5 text-[11px] text-success-strong"
                  >
                    默认
                  </span>
                </div>
                <p class="mt-2 text-sm text-ink-secondary">
                  <span class="inline-flex h-2 w-2 rounded-full bg-success" />
                  <span class="ml-2 font-medium">{{ profile.model || '未填写模型名' }}</span>
                  <span class="ml-2 text-xs text-ink-muted">{{ getProviderLabel(profile.source) }}</span>
                </p>
                <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                  <span>输出上限：{{ profile.maxTokens }}</span>
                  <span>T：{{ profile.temperature }}</span>
                  <span>{{ formatModelPricing(profile) }}</span>
                  <span v-if="session.isAdmin && profile.endpoint" class="max-w-[260px] truncate">端点：{{ profile.endpoint }}</span>
                </div>
                <p
                  v-if="modelTestResults[profile.id] && !modelTestResults[profile.id].ok"
                  class="mt-2 text-xs text-danger"
                >
                  {{ modelTestResults[profile.id].message }}
                </p>
              </div>
              <div class="flex shrink-0 flex-col items-end gap-3">
                <span class="rounded-full px-2.5 py-1 text-xs font-medium" :class="profileStatusClass(profile)">
                  {{ profileStatusLabel(profile) }}
                </span>
                <button
                  v-if="session.isAdmin"
                  class="rounded-lg px-2.5 py-1 text-xs text-brand-300 ring-1 ring-brand-500/30 hover:bg-brand-500/10"
                  @click.stop="testModelProfile(profile)"
                >
                  {{ modelTesting[profile.id] ? '测试中…' : '测试' }}
                </button>
              </div>
            </div>
          </button>

          <div v-if="!filteredProfiles.length" class="py-8 text-center text-sm text-ink-muted">
            没有匹配的模型 Profile。
          </div>
        </div>

        <div v-if="session.isAdmin" class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
          <p class="text-xs text-ink-muted">需要添加模型或修改连接时，前往模型设置。</p>
          <AppButton size="sm" variant="secondary" @click="router.push({ path: '/settings', query: { tab: 'model' } })">
            管理模型
          </AppButton>
        </div>
      </div>
    </AppDialog>

    <MessageList
      ref="messageListRef"
      :messages="chat.messages"
      :chat-key="`${chat.character?.avatar || ''}:${chat.currentChatFile}`"
      :loading="chat.loading"
      :streaming="throttledStreamingContent"
      :streaming-reasoning="throttledStreamingReasoning"
      :is-streaming="chat.isStreaming"
      :character-avatar="chat.character?.avatar"
      :character-name="chat.character?.name"
      :character-greeting="chat.character?.data?.first_mes"
      :media-actions="session.isAdmin"
      :image-actions="Boolean(imageGen.sharedConfig?.enabled)"
      @edit="handleEdit"
      @delete="handleDelete"
      @regenerate="handleRegenerate"
      @guided-rewrite="handleGuidedRewrite"
      @continue="handleContinue"
      @swipe="handleSwipe"
      @generate-image="openMessageImagePanel"
      @branch="handleBranch"
      @toggle-bookmark="handleToggleBookmark"
    />

    <!-- 与消息列同宽同边距，错误条不会比气泡更宽 -->
    <div
      v-if="!chat.loading && !chat.ready && chat.error"
      class="mx-auto w-full max-w-4xl px-4"
    >
      <div
        class="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger-strong"
        role="alert"
      >
        <span>{{ chat.error }}。为保护原聊天，本页已禁止保存和生成。</span>
        <AppButton size="sm" variant="secondary" @click="initChat">重新加载</AppButton>
      </div>
    </div>

    <!-- 402 积分不足快捷充值横幅 -->
    <div
      v-if="chat.insufficientPointsAlert"
      class="mx-auto w-full max-w-4xl px-4"
    >
      <div
        class="mb-2.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/35 bg-warning-soft px-4 py-2.5 text-sm text-warning-strong"
        role="alert"
      >
        <div class="min-w-0">
          <span class="font-medium">{{ chat.insufficientPointsAlert.message }}</span>
          <span
            v-if="typeof chat.insufficientPointsAlert.available === 'number' && typeof chat.insufficientPointsAlert.required === 'number'"
            class="ml-1.5 text-xs opacity-90"
          >
            （当前可用 {{ chat.insufficientPointsAlert.available }}，预估需要 {{ chat.insufficientPointsAlert.required }}）
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <AppButton size="sm" variant="gradient" @click="router.push('/account')">前往兑换额度卡</AppButton>
          <AppButton size="sm" variant="secondary" :disabled="chat.isStreaming" @click="chat.regenerateLast()">重试生成</AppButton>
          <button type="button" class="px-1 text-xs opacity-70 hover:opacity-100" aria-label="关闭提醒" @click="chat.dismissInsufficientPointsAlert()">✕</button>
        </div>
      </div>
    </div>

    <!-- 本局指引 + 行动灵感快捷栏 -->
    <div class="mx-auto w-full max-w-4xl px-4 pt-1.5 md:px-6">
      <div
        v-if="guidePanelOpen"
        class="mb-2.5 rounded-xl border border-brand-500/30 bg-surface-elevated p-3 shadow-lg ring-1 ring-brand-500/15"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-ink-primary">本局剧情与文风指引</p>
            <p class="text-[11px] text-ink-muted">仅对当前会话存档生效，不污染原始角色卡设定。</p>
          </div>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in GUIDE_PRESETS"
              :key="preset.label"
              type="button"
              class="rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-[11px] text-ink-secondary transition-colors hover:border-brand-500/40 hover:text-brand-300"
              @click="applyGuidePreset(preset.text)"
            >
              + {{ preset.label }}
            </button>
          </div>
        </div>
        <div class="mt-2">
          <AppTextarea
            v-model="guideDraft"
            :rows="3"
            auto-grow
            :max-height="160"
            placeholder="例如：放慢节奏，多描写环境与心理，每次回复不超过两段…"
          />
        </div>
        <div class="mt-2 flex items-center justify-between gap-2">
          <span class="text-[11px] tabular-nums text-ink-muted">{{ guideDraft.length }} / 2000</span>
          <div class="flex items-center gap-2">
            <AppButton
              v-if="chat.sessionGuide.trim() || guideDraft.trim()"
              size="sm"
              variant="ghost"
              :disabled="savingGuide"
              @click="clearSessionGuide"
            >
              清空
            </AppButton>
            <AppButton size="sm" variant="ghost" @click="guidePanelOpen = false">收起</AppButton>
            <AppButton size="sm" variant="gradient" :loading="savingGuide" @click="saveSessionGuide">保存指引</AppButton>
          </div>
        </div>
      </div>

      <div
        v-if="chat.actionSuggestions.length"
        class="mb-2 flex flex-wrap items-center gap-1.5"
        aria-label="下一步行动灵感"
      >
        <button
          v-for="(item, idx) in chat.actionSuggestions"
          :key="idx"
          type="button"
          class="max-w-full truncate rounded-full border border-brand-500/35 bg-brand-500/10 px-3 py-1 text-left text-xs text-brand-200 transition-colors hover:bg-brand-500/20"
          :title="item"
          @click="applyActionSuggestion(item)"
        >
          ⚡ {{ item }}
        </button>
        <button
          type="button"
          class="rounded-full p-1 text-xs text-ink-muted transition-colors hover:text-ink-primary"
          aria-label="清除行动灵感"
          @click="chat.clearActionSuggestions()"
        >
          ✕
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
          :class="chat.sessionGuide.trim() || guidePanelOpen
            ? 'border-brand-500/45 bg-brand-500/12 text-brand-300'
            : 'border-border-subtle bg-surface text-ink-secondary hover:border-brand-500/35 hover:text-ink-primary'"
          @click="toggleGuidePanel"
        >
          <span
            v-if="chat.sessionGuide.trim()"
            class="h-1.5 w-1.5 rounded-full bg-brand-400"
            aria-hidden="true"
          />
          <span>本局指引</span>
        </button>

        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:border-brand-500/35 hover:text-brand-300 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="chat.loading || !chat.ready || chat.isStreaming || noModelAvailable || chat.actionSuggestionsLoading"
          @click="chat.suggestNextActions()"
        >
          <span>⚡</span>
          <span>{{ chat.actionSuggestionsLoading ? '灵感生成中…' : '行动灵感' }}</span>
        </button>

        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:border-brand-500/35 hover:text-ink-primary"
          @click="ui.openModelDrawer('workbench')"
        >
          <span>透视台</span>
        </button>

        <button
          v-if="bookmarkedTurns.length > 0"
          type="button"
          class="inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning/10 px-2.5 py-1 text-xs font-medium text-warning-strong transition-colors hover:bg-warning/20"
          @click="bookmarksExpanded = true; ui.sidePanelOpen = true"
        >
          <span>★</span>
          <span>书签 ({{ bookmarkedTurns.length }})</span>
        </button>
      </div>
    </div>

    <ChatInput
      v-model="inputDraft"
      :disabled="chat.loading || !chat.ready || noModelAvailable"
      :is-streaming="chat.isStreaming"
      :busy-label="chatInputBusyLabel"
      :draft-loading="chat.replyDraftLoading"
      :draft-options="chat.replyDraftOptions"
      :draft-error="chat.replyDraftError"
      :draft-disabled="chat.loading || !chat.ready || chat.isStreaming || noModelAvailable"
      :character-name="chat.character?.name"
      @send="handleSend"
      @stop="handleStop"
      @request-drafts="handleDraftReplies"
      @select-draft="handleDraftSelect"
      @clear-drafts="chat.clearReplyDrafts"
    />

    <input
      ref="importInput"
      type="file"
      accept=".json,.jsonl"
      class="hidden"
      @change="onImportFile"
    />

    <AppDrawer
      :model-value="ui.sidePanelOpen"
      side="left"
      title="聊天管理"
      @update:model-value="ui.sidePanelOpen = $event"
    >
      <div class="p-4 space-y-5">
        <div class="grid grid-cols-2 gap-2">
          <AppButton size="sm" variant="gradient" class="col-span-2" @click="createNewChat">
            + 新聊天
          </AppButton>
          <AppButton size="sm" variant="secondary" @click="loadChatList">刷新</AppButton>
          <AppButton size="sm" variant="secondary" :disabled="importing" @click="triggerImport">
            {{ importing ? '导入中…' : '导入聊天' }}
          </AppButton>
          <AppButton size="sm" variant="secondary" @click="exportCurrent">导出当前</AppButton>
          <AppButton size="sm" variant="secondary" @click="saveChatAsStory">存为故事</AppButton>
          <AppButton size="sm" variant="danger" @click="clearCurrent">清空消息</AppButton>
        </div>

        <div v-if="bookmarkedTurns.length > 0" class="space-y-2">
          <button
            type="button"
            class="flex w-full items-center justify-between text-[11px] font-semibold text-warning-strong"
            @click="bookmarksExpanded = !bookmarksExpanded"
          >
            <span>★ 书签 ({{ bookmarkedTurns.length }})</span>
            <span class="text-ink-muted">{{ bookmarksExpanded ? '收起' : '展开跳转' }}</span>
          </button>
          <div v-if="bookmarksExpanded" class="max-h-52 space-y-1.5 overflow-y-auto pr-1">
            <button
              v-for="item in bookmarkedTurns"
              :key="item.index"
              type="button"
              class="w-full rounded-lg border border-warning/25 bg-warning/5 p-2.5 text-left transition-colors hover:border-warning/50 hover:bg-warning/10"
              @click="jumpToBookmark(item.index)"
            >
              <div class="flex items-center justify-between gap-2 text-[11px]">
                <span class="font-semibold text-warning-strong">
                  #{{ item.index + 1 }} · {{ item.message.role === 'user' ? '玩家' : (chat.character?.name || '角色') }}
                </span>
                <span class="text-ink-muted">点击定位 →</span>
              </div>
              <p class="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-secondary">
                {{ item.message.content }}
              </p>
            </button>
          </div>
        </div>

        <div>
          <div class="mb-2 flex items-center justify-between">
            <h4 class="text-[11px] font-semibold text-ink-muted">
              历史聊天 ({{ chatList.length }})
            </h4>
          </div>
          <div v-if="chatList.length > 5" class="mb-2.5">
            <SearchInput v-model="chatListSearch" placeholder="搜索会话名称或内容…" />
          </div>
          <div v-if="loadingChats" class="text-xs text-ink-muted py-3 text-center">加载中…</div>
          <div v-else class="space-y-2">
            <AppCard
              v-for="entry in filteredChatList"
              :key="entry.file_name"
              padding="none"
              hover
              :class="isActiveChatEntry(entry) ? 'ring-1 ring-brand-500/50 bg-brand-500/[0.06]' : ''"
            >
              <div class="p-3">
                <div class="flex items-center justify-between gap-2">
                  <button
                    class="min-w-0 flex-1 text-left text-sm font-medium text-ink-primary hover:text-brand-400 truncate transition-colors"
                    @click="openChat(entry.file_name)"
                  >
                    {{ entry.file_id || stripJsonlName(entry.file_name) }}
                  </button>
                  <span
                    v-if="isActiveChatEntry(entry)"
                    class="shrink-0 rounded-full bg-brand-500/15 px-2 py-0.5 text-[10px] font-medium text-brand-300 ring-1 ring-brand-500/30"
                  >
                    当前会话
                  </span>
                </div>
                <p class="mt-1 text-xs text-ink-muted line-clamp-2 leading-relaxed">
                  {{ entry.mes || '（暂无消息）' }}
                </p>
                <div class="mt-1.5 flex items-center justify-between text-[11px] text-ink-muted">
                  <span>{{ entry.chat_items || 0 }} 条消息</span>
                  <span>{{ formatRelative(entry.last_mes) }}</span>
                </div>
                <div class="mt-2 flex flex-wrap gap-3 text-xs">
                  <button class="text-ink-secondary hover:text-ink-primary transition-colors" @click="makeDefault(entry)">设默认</button>
                  <button class="text-ink-secondary hover:text-ink-primary transition-colors" @click="renameEntry(entry)">重命名</button>
                  <button class="text-danger transition-colors hover:text-danger-strong" @click="deleteEntry(entry)">删除</button>
                </div>
              </div>
            </AppCard>
            <p v-if="filteredChatList.length === 0" class="text-xs text-ink-muted py-2 text-center">
              {{ chatList.length === 0 ? '暂无聊天记录' : '没有匹配的会话' }}
            </p>
          </div>
        </div>
      </div>
    </AppDrawer>

      <ChatSettingsDrawer :character-avatar="character?.avatar || ''" />

    <AppDrawer
      v-model="imageDrawerOpen"
      side="right"
      title="消息配图"
      width="28rem"
    >
      <div class="p-4 space-y-4">
        <div class="rounded-lg bg-surface-sunken p-3 ring-1 ring-border-subtle">
          <p class="text-[11px] font-semibold text-ink-muted">选中消息</p>
          <p class="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-ink-secondary">
            {{ chat.messages[imageMessageIndex]?.content || '未选择消息' }}
          </p>
        </div>

        <ImageGenerateBox
          title="根据消息生成配图"
          description="默认会带入当前消息、最近上下文和角色设定；你可以先手改 Prompt 再生成。"
          :prompt="imagePrompt"
          context-type="chat"
          :context-id="`${chat.character?.avatar || 'chat'}:${chat.currentChatFile}:${imageMessageIndex}`"
          action-label="生成并写入消息"
          @generated="attachGeneratedImage"
        />
      </div>
    </AppDrawer>

    <CharacterStartDialog
      v-model="newChatDialogOpen"
      :character="character"
      :busy="creatingNewChat"
      @start="confirmNewChat"
    />
  </div>

  <!-- 载入占位：先撑出与真实布局一致的顶栏 + 内容区，避免打开聊天时整页跳动 -->
  <div v-else class="flex h-[100dvh] flex-col bg-bg">
    <div class="flex items-center gap-3 border-b border-border-subtle bg-bg/90 px-4 py-3">
      <div class="h-9 w-9 shrink-0 rounded-lg" />
      <div class="skeleton h-9 w-9 shrink-0 rounded-full" />
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="skeleton h-3.5 w-32 rounded" />
        <div class="skeleton h-2.5 w-20 rounded" />
      </div>
      <div class="skeleton h-9 w-28 shrink-0 rounded-lg" />
    </div>
    <div class="flex flex-1 items-center justify-center">
      <AppSpinner size="lg" />
    </div>
  </div>
</template>
