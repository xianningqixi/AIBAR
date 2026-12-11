import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type {
  ChatMessage,
  ChatPersonaSnapshot,
  StreamState,
  Character,
  ImageAsset,
  ModelProfile,
} from '@/api/types'
import { fetchChat, saveChat } from '@/api/chats'
import { generateReply, generateReplyStream } from '@/api/generate'
import { ApiError, getApiErrorMessage } from '@/api/client'
import { buildChatCompletionPayload, buildGeneratePayload, getCharacterChatName } from '@/lib/buildPayload'
import {
  buildActionSuggestionsPayload,
  buildReplyDraftPayload,
  parseActionSuggestions,
  parseReplyDraftOptions,
  type ReplyDraftOption,
} from '@/lib/replyDraft'
import { getMatchedWorldInfo } from '@/lib/worldInfoMatch'
import * as chatMeta from '@/lib/chatMetadata'
import {
  buildMemoryPromptMessages,
  formatMemoryTranscript,
  normalizeMemoryReply,
  shouldRefreshMemory,
  trimMemoryTranscript,
} from '@/lib/chatMemory'
import { useChatFilesStore } from './chatFiles'
import { useModelProfilesStore } from './modelProfiles'
import { useModsStore } from './mods'
import { usePresetsStore } from './presets'
import { usePersonasStore } from './personas'
import { useRecentChatsStore } from './recentChats'
import { useSessionStore } from './session'
import { useUiStore } from './ui'

const AUTO_MEMORY_STORAGE_KEY = 'aibar_auto_memory_enabled'

function readAutoMemoryPreference(): boolean {
  if (typeof window === 'undefined') return true
  try {
    return localStorage.getItem(AUTO_MEMORY_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

  type GenerationOptions = {
    contextMessages?: ChatMessage[]
    extraMessages?: ChatMessage[]
    appendToIndex?: number
    insertAtIndex?: number
    restoreSnapshot?: ChatMessage
    swipes?: string[]
    swipeReasonings?: Record<number, string>
    updateMemory?: boolean
    purpose?: 'chat' | 'regenerate' | 'memory' | 'draft' | 'reply_draft' | 'test'
  }

export const useChatStore = defineStore('chat', () => {
  let accountEpoch = 0
  let chatEpoch = 0
  let loadRequestId = 0
  let generationRequestId = 0
  let replyDraftRequestId = 0
  let actionSuggestionRequestId = 0
  // 记忆整理在回复后后台进行：切走聊天时中断请求，避免白扣积分
  let memoryRefreshController: AbortController | null = null
  const messages = ref<ChatMessage[]>([])
  const metadata = ref<Record<string, unknown>>({})
  const serverHeader = ref<Record<string, unknown> | undefined>()
  const character = ref<Character | null>(null)
  const currentChatFile = ref('')
  const selectedProfileId = ref('')
  const selectedPresetId = ref('')
  const selectedWorld = ref('')
  const selectedModIds = ref<string[]>([])
  const sessionGuide = ref('')
  const loading = ref(false)
  const ready = ref(false)
  const error = ref('')
  const memoryUpdating = ref(false)
  const replyDraftLoading = ref(false)
  const replyDraftOptions = ref<ReplyDraftOption[]>([])
  const replyDraftError = ref('')
  const actionSuggestions = ref<string[]>([])
  const actionSuggestionsLoading = ref(false)
  const autoMemoryEnabled = ref(readAutoMemoryPreference())
  const insufficientPointsAlert = ref<{ message: string; available?: number; required?: number } | null>(null)

  function setAutoMemoryEnabled(enabled: boolean) {
    autoMemoryEnabled.value = enabled
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(AUTO_MEMORY_STORAGE_KEY, enabled ? 'true' : 'false')
      } catch {
        // Ignore storage errors
      }
    }
  }

  function dismissInsufficientPointsAlert() {
    insufficientPointsAlert.value = null
  }

  const streaming = ref<StreamState>({
    active: false,
    controller: null,
    partial: { content: '' },
  })

  const isStreaming = computed(() => streaming.value.active)
  const streamingContent = computed(() => streaming.value.partial.content)
  const streamingReasoning = computed(() => streaming.value.partial.reasoning || '')
  const memorySummary = computed(() => getMemoryState().summary)
  const memoryUpdatedAt = computed(() => getMemoryState().updatedAt)
  const memoryMessageCount = computed(() => getMemoryState().messageCount)
  const selectedProfile = computed<ModelProfile>(() => {
    const profiles = useModelProfilesStore()
    return profiles.getProfile(selectedProfileId.value) || profiles.activeProfile
  })

  const selectedPreset = computed(() => {
    const presets = usePresetsStore()
    return presets.getPreset(selectedPresetId.value) || presets.activePreset || null
  })

  function clearState() {
    chatEpoch += 1
    generationRequestId += 1
    replyDraftRequestId += 1
    actionSuggestionRequestId += 1
    memoryRefreshController?.abort()
    memoryRefreshController = null
    streaming.value.controller?.abort()
    messages.value = []
    metadata.value = {}
    serverHeader.value = undefined
    character.value = null
    currentChatFile.value = ''
    selectedProfileId.value = ''
    selectedPresetId.value = ''
    selectedWorld.value = ''
    selectedModIds.value = []
    sessionGuide.value = ''
    loading.value = false
    ready.value = false
    streaming.value = { active: false, controller: null, partial: { content: '' } }
    memoryUpdating.value = false
    replyDraftLoading.value = false
    replyDraftOptions.value = []
    replyDraftError.value = ''
    actionSuggestions.value = []
    actionSuggestionsLoading.value = false
    error.value = ''
  }

  function reset() {
    accountEpoch += 1
    loadRequestId += 1
    persistRun = null
    clearState()
  }

  async function loadChat(char: Character, chatFile?: string) {
    const requestId = ++loadRequestId
    clearState()
    const epoch = chatEpoch
    character.value = char
    loading.value = true
    error.value = ''
    const requestedChatFile = getCharacterChatName(char, chatFile)
    currentChatFile.value = requestedChatFile

    try {
      const result = await fetchChat(char.name, requestedChatFile, char.avatar)
      if (requestId !== loadRequestId || epoch !== chatEpoch) return
      messages.value = result.messages.map(normalizeSwipeMessage)
      metadata.value = result.metadata
      serverHeader.value = result.serverHeader
      ready.value = true
    } catch (e) {
      if (requestId !== loadRequestId || epoch !== chatEpoch) return
      const message = getApiErrorMessage(e, '聊天加载失败')
      console.warn('Load chat failed:', message)
      ready.value = false
      error.value = `聊天加载失败：${message}`
    } finally {
      if (requestId === loadRequestId && epoch === chatEpoch) loading.value = false
    }

    if (requestId !== loadRequestId || epoch !== chatEpoch || !ready.value) return

    const profiles = useModelProfilesStore()
    const presets = usePresetsStore()
    const savedProfileId = getMetadataProfileId()
    const metadataProfile = profiles.getProfile(savedProfileId)
    if (metadataProfile && metadataProfile.enabled !== false) {
      selectedProfileId.value = metadataProfile.id
    } else if (!profiles.loaded && savedProfileId) {
      // 模型列表尚未加载完成时保留存档原有的 profileId，避免并发竞态将其抹空。
      selectedProfileId.value = savedProfileId
    } else {
      selectedProfileId.value = profiles.activeProfileId
    }
    selectedPresetId.value = getMetadataPresetId() || presets.activePresetId
    selectedWorld.value = getMetadataWorld() || resolveCharacterWorld(char)
    selectedModIds.value = getMetadataModIds()
    sessionGuide.value = chatMeta.getMetadataGuide(metadata.value)
    if (profiles.loaded || !savedProfileId) {
      writeMetadataProfileId(selectedProfileId.value)
    }
    writeMetadataPresetId(selectedPresetId.value)
    writeMetadataWorld(selectedWorld.value)
    writeMetadataModIds(selectedModIds.value)
  }

  function resolveCharacterWorld(char: Character): string {
    const data = char.data
    if (typeof data?.world === 'string' && data.world) return data.world
    const ext = data?.extensions as Record<string, unknown> | undefined
    if (ext && typeof ext.world === 'string') return ext.world
    return ''
  }

  async function persist(account = accountEpoch, chat = chatEpoch) {
    const currentCharacter = character.value
    if (account !== accountEpoch || chat !== chatEpoch || !ready.value || !currentCharacter) return
    const fileName = currentChatFile.value || getCharacterChatName(currentCharacter)
    await saveChat(
      currentCharacter.name,
      fileName,
      currentCharacter.avatar,
      messages.value,
      metadata.value,
      serverHeader.value,
    )
  }

  interface PersistRun {
    accountEpoch: number
    chatEpoch: number
    dirty: boolean
    promise: Promise<void>
  }
  let persistRun: PersistRun | null = null

  // 合并并发保存：写入进行中时新的请求只置脏标记，写完后补一次，避免重复 IO 与乱序覆盖
  function persistSafe(): Promise<void> {
    const account = accountEpoch
    const chat = chatEpoch
    if (!ready.value) return Promise.resolve()
    if (persistRun?.accountEpoch === account && persistRun.chatEpoch === chat) {
      persistRun.dirty = true
      return persistRun.promise
    }
    const run: PersistRun = {
      accountEpoch: account,
      chatEpoch: chat,
      dirty: false,
      promise: Promise.resolve(),
    }
    run.promise = (async () => {
      try {
        do {
          run.dirty = false
          if (account !== accountEpoch || chat !== chatEpoch) return
          await persist(account, chat)
        } while (run.dirty && account === accountEpoch && chat === chatEpoch)
        if (account === accountEpoch && chat === chatEpoch) error.value = ''
      } catch (e) {
        if (account !== accountEpoch || chat !== chatEpoch) return
        const message = getApiErrorMessage(e, '聊天保存失败')
        error.value = 'Save failed: ' + message
        useUiStore().addToast(`聊天保存失败：${message}`, 'error', 5000)
      } finally {
        if (persistRun === run) persistRun = null
      }
    })()
    persistRun = run
    return run.promise
  }

  // metadata 编解码是纯函数（lib/chatMetadata），这里只做响应式状态的读写接线。
  const getMetadataProfileId = () => chatMeta.getMetadataProfileId(metadata.value)
  const getMetadataPresetId = () => chatMeta.getMetadataPresetId(metadata.value)
  const getMetadataWorld = () => chatMeta.getMetadataWorld(metadata.value)
  const getMetadataModIds = () => chatMeta.getMetadataModIds(metadata.value)
  const getMetadataPersona = () => chatMeta.getMetadataPersona(metadata.value)
  const getMetadataAibar = () => chatMeta.getMetadataAibar(metadata.value)

  function mergeMetadataAibar(updates: Record<string, unknown>) {
    metadata.value = chatMeta.mergeMetadataAibar(metadata.value, updates)
  }

  function writeMetadataProfileId(profileId: string) {
    mergeMetadataAibar({ profileId })
  }

  function writeMetadataPresetId(presetId: string) {
    mergeMetadataAibar({ presetId })
  }

  function writeMetadataWorld(world: string) {
    mergeMetadataAibar({ world })
  }

  function writeMetadataModIds(ids: string[]) {
    mergeMetadataAibar({ mods: ids })
  }

  function getGenerationPersona(): ChatPersonaSnapshot {
    const stored = getMetadataPersona()
    if (stored) return stored
    const active = usePersonasStore().activePersona
    const accountName = useSessionStore().user?.name?.trim()
    return {
      id: active?.id || '',
      name: active?.name || accountName || 'User',
      description: active?.description || '',
    }
  }

  /** 本聊天冻结的玩家身份快照；null 表示未固定，生成时跟随全局 persona */
  const chatPersona = computed(() => getMetadataPersona())
  /** 生成实际使用的身份：优先快照，否则全局 persona */
  const generationPersona = computed(() => getGenerationPersona())

  async function setChatPersona(persona: { name: string; description: string }) {
    const stored = getMetadataPersona()
    mergeMetadataAibar({
      persona: {
        id: stored?.id || '',
        name: persona.name.trim() || 'User',
        description: persona.description.trim(),
      },
    })
    await persistSafe()
  }

  async function clearChatPersona() {
    mergeMetadataAibar({ persona: undefined })
    await persistSafe()
  }

  const getMemoryState = () => chatMeta.getMemoryState(metadata.value)

  function writeMemoryState(summary: string, messageCount: number) {
    mergeMetadataAibar({
      memory: {
        summary: summary.trim(),
        updatedAt: new Date().toISOString(),
        messageCount,
      },
    })
  }

  async function clearMemorySummary() {
    writeMemoryState('', 0)
    await persistSafe()
  }

  async function saveManualMemorySummary(summary: string) {
    const trimmed = summary.trim()
    const count = trimmed ? Math.max(getMemoryState().messageCount, Math.max(0, messages.value.length - 1)) : 0
    writeMemoryState(trimmed, count)
    await persistSafe()
  }

  async function triggerManualMemoryRefresh() {
    if (!character.value || memoryUpdating.value || streaming.value.active) return
    const effectiveCharacter = getEffectiveCharacter() || character.value
    const persona = getGenerationPersona()
    await refreshMemorySummary([...messages.value], selectedProfile.value, effectiveCharacter, persona.name)
  }

  function getEffectiveCharacter(): Character | null {
    if (!character.value) return null
    return chatMeta.applyStoryOverlay(character.value, getMetadataAibar())
  }

  async function setSelectedPresetId(presetId: string) {
    selectedPresetId.value = presetId
    writeMetadataPresetId(presetId)
    await persistSafe()
  }

  async function setSelectedProfileId(profileId: string) {
    const profiles = useModelProfilesStore()
    const profile = profiles.getProfile(profileId)
    if (!profile || profile.enabled === false) return
    selectedProfileId.value = profileId
    writeMetadataProfileId(profileId)
    await persistSafe()
  }

  async function setSelectedWorld(world: string) {
    selectedWorld.value = world
    writeMetadataWorld(world)
    await persistSafe()
  }

  async function setSelectedModIds(ids: string[]) {
    selectedModIds.value = [...ids]
    writeMetadataModIds(selectedModIds.value)
    await persistSafe()
  }

  async function setSessionGuide(guide: string) {
    const normalized = String(guide || '').slice(0, 2000)
    sessionGuide.value = normalized
    mergeMetadataAibar({ guide: normalized.trim() ? normalized : undefined })
    await persistSafe()
  }

  // 返回是否已接受这条消息：false 表示消息没有进入会话，调用方应保留用户草稿。
  async function sendMessage(text: string): Promise<boolean> {
    if (!text.trim() || !character.value) return false
    if (!ready.value) {
      useUiStore().addToast(error.value || '聊天尚未加载完成，请重试', 'error', 5000)
      return false
    }
    if (streaming.value.active) return false
    if (!selectedProfile.value.id) {
      useUiStore().addToast('当前没有可用模型，请联系管理员', 'warning')
      return false
    }
    clearReplyDrafts()
    clearActionSuggestions()
    const epoch = accountEpoch
    const activeChatEpoch = chatEpoch

    messages.value.push({
      role: 'user',
      content: text.trim(),
      date: new Date().toISOString(),
    })

    // 不在流式开始前并发上传全量历史 JSONL，统一在生成完成（或中断）的 finally 中落盘一次。
    if (epoch !== accountEpoch || activeChatEpoch !== chatEpoch) return true
    await runGeneration({ updateMemory: true, purpose: 'chat' })
    return true
  }

  async function refreshMemorySummary(
    sourceMessages: ChatMessage[],
    config: ModelProfile,
    effectiveCharacter: Character,
    userName: string,
    shouldCommit: () => boolean = () => true,
  ): Promise<string> {
    const epoch = accountEpoch
    const activeChatEpoch = chatEpoch
    const isSameChat = () => epoch === accountEpoch && activeChatEpoch === chatEpoch
    const historyMessages = sourceMessages.slice(0, Math.max(0, sourceMessages.length - 1))
    if (!historyMessages.length) {
      if (shouldCommit()) writeMemoryState('', 0)
      return ''
    }

    const previousMemory = getMemoryState().summary
    const transcript = trimMemoryTranscript(
      formatMemoryTranscript(historyMessages, userName, effectiveCharacter.name || '角色'),
    )
    if (!transcript) {
      if (shouldCommit()) writeMemoryState('', 0)
      return ''
    }

    memoryUpdating.value = true
    memoryRefreshController = new AbortController()
    const controller = memoryRefreshController
    try {
      const payload = buildChatCompletionPayload(
        config,
        buildMemoryPromptMessages(previousMemory, transcript),
        effectiveCharacter,
        userName,
      )
      payload.aibar_purpose = 'memory'
      if (!shouldCommit()) return previousMemory
      let reply: string
      try {
        reply = await generateReply(payload, controller.signal)
      } catch (e) {
        // 用户切走聊天（clearState abort）：静默放弃，不再请求也不再计费
        if (controller.signal.aborted) return previousMemory
        throw e
      }
      const summary = normalizeMemoryReply(reply)
      if (!shouldCommit()) return previousMemory
      writeMemoryState(summary, historyMessages.length)
      await persistSafe()
      return summary
    } finally {
      if (memoryRefreshController === controller) memoryRefreshController = null
      // 只要还停在同一个聊天就必须解除 busy 状态，否则输入框会被永久锁死
      if (isSameChat()) memoryUpdating.value = false
    }
  }

  // 记忆整理放在本轮回复之后异步进行，不占用用户可见的首字延迟
  function scheduleMemoryRefresh(
    config: ModelProfile,
    effectiveCharacter: Character,
    userName: string,
    shouldCommit: () => boolean,
  ) {
    if (!autoMemoryEnabled.value || memoryUpdating.value || !shouldCommit()) return
    const sourceMessages = [...messages.value]
    if (!shouldRefreshMemory(sourceMessages, getMemoryState().messageCount)) return

    void refreshMemorySummary(sourceMessages, config, effectiveCharacter, userName, shouldCommit)
      .catch((e: unknown) => {
        console.warn('Memory summary failed:', getApiErrorMessage(e, '记忆整理失败'))
      })
  }

  function clearReplyDrafts() {
    replyDraftRequestId += 1
    replyDraftLoading.value = false
    replyDraftOptions.value = []
    replyDraftError.value = ''
  }

  function clearActionSuggestions() {
    actionSuggestionRequestId += 1
    actionSuggestionsLoading.value = false
    actionSuggestions.value = []
  }

  async function suggestNextActions() {
    if (!character.value || streaming.value.active || actionSuggestionsLoading.value) return
    if (!selectedProfile.value.id) {
      useUiStore().addToast('当前没有可用模型，请联系管理员', 'warning')
      return
    }
    actionSuggestionsLoading.value = true
    const requestId = ++actionSuggestionRequestId
    const epoch = accountEpoch
    const activeChatEpoch = chatEpoch
    const isCurrent = () => (
      requestId === actionSuggestionRequestId
      && epoch === accountEpoch
      && activeChatEpoch === chatEpoch
    )
    try {
      const effectiveCharacter = getEffectiveCharacter() || character.value
      const persona = getGenerationPersona()
      const payload = buildActionSuggestionsPayload(
        selectedProfile.value,
        effectiveCharacter,
        messages.value,
        {
          userName: persona.name,
          personaDescription: persona.description,
          sessionGuide: sessionGuide.value,
        },
      )
      const reply = await generateReply(payload)
      if (!isCurrent()) return
      const suggestions = parseActionSuggestions(reply)
      if (!suggestions.length) {
        throw new Error('模型未返回可用的行动灵感')
      }
      actionSuggestions.value = suggestions
    } catch (e: unknown) {
      if (!isCurrent()) return
      useUiStore().addToast(`行动灵感生成失败：${getApiErrorMessage(e)}`, 'error')
    } finally {
      if (isCurrent()) actionSuggestionsLoading.value = false
    }
  }

  async function draftUserReplies(userNote = '') {
    if (!character.value) return
    if (streaming.value.active || replyDraftLoading.value) return

    replyDraftLoading.value = true
    replyDraftError.value = ''
    const requestId = ++replyDraftRequestId
    const epoch = accountEpoch
    const activeChatEpoch = chatEpoch
    const isCurrentRequest = () => (
      requestId === replyDraftRequestId
      && epoch === accountEpoch
      && activeChatEpoch === chatEpoch
    )

    try {
      const config = selectedProfile.value
      const effectiveCharacter = getEffectiveCharacter() || character.value
      const persona = getGenerationPersona()

      let worldInfoText = ''
      try {
        worldInfoText = await getMatchedWorldInfo(selectedWorld.value, effectiveCharacter, messages.value)
      } catch (e) {
        console.warn('World info scan failed for reply draft', e)
      }
      if (!isCurrentRequest()) return

      const payload = buildReplyDraftPayload(config, effectiveCharacter, messages.value, {
        userName: persona.name,
        personaDescription: persona.description,
        memorySummary: getMemoryState().summary,
        worldInfoText,
        userNote,
      })
      ;(payload as Record<string, unknown>).aibar_purpose = 'reply_draft'
      if (!isCurrentRequest()) return
      const reply = await generateReply(payload)
      if (!isCurrentRequest()) return
      const options = parseReplyDraftOptions(reply)
      if (!options.length) {
        throw new Error('模型没有返回可用的回复选项')
      }
      replyDraftOptions.value = options
    } catch (e: unknown) {
      if (!isCurrentRequest()) return
      replyDraftError.value = getApiErrorMessage(e, '拟回复失败')
      replyDraftOptions.value = []
    } finally {
      if (isCurrentRequest()) {
        replyDraftLoading.value = false
      }
    }
  }

  async function runGeneration(options: GenerationOptions = {}) {
    if (!character.value || streaming.value.active) return
    const requestId = ++generationRequestId
    const epoch = accountEpoch
    const activeChatEpoch = chatEpoch
    const isCurrentRequest = () => (
      requestId === generationRequestId
      && epoch === accountEpoch
      && activeChatEpoch === chatEpoch
    )

    // 同步加锁并注册 AbortController，消除加载 MOD / 世界书期间的双击竞态空窗。
    const controller = new AbortController()
    streaming.value = {
      active: true,
      controller,
      partial: { content: '' },
    }

    const config = selectedProfile.value
    let effectiveCharacter: Character = character.value
    let persona = getGenerationPersona()
    let reasoningContent = ''

    try {
      const baseMessages = options.contextMessages ?? messages.value
      const sourceMessages = options.extraMessages?.length
        ? [...baseMessages, ...options.extraMessages]
        : baseMessages

      const modsStore = useModsStore()
      if (!modsStore.loaded) await modsStore.load()
      if (!isCurrentRequest() || controller.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
      const globalEnabled = modsStore.mods.filter((m) => m.enabled)
      const localMods = modsStore.getModsByIds(selectedModIds.value).map((m) => ({ ...m, enabled: true }))
      const seen = new Set<string>()
      const allMods = [...globalEnabled, ...localMods].filter((m) => {
        if (seen.has(m.id)) return false
        seen.add(m.id)
        return true
      })

      effectiveCharacter = getEffectiveCharacter() || character.value

      let worldInfoText = ''
      try {
        worldInfoText = await getMatchedWorldInfo(selectedWorld.value, effectiveCharacter, sourceMessages)
      } catch (e) {
        console.warn('World info scan failed', e)
      }
      if (!isCurrentRequest() || controller.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' })

      persona = getGenerationPersona()
      // 本轮直接使用已存下来的记忆；新的整理在回复结束后异步进行
      const memorySummaryForPrompt = getMemoryState().summary

      const payload = buildGeneratePayload(
        config,
        effectiveCharacter,
        sourceMessages,
        worldInfoText,
        allMods,
        selectedPreset.value,
        persona.name,
        persona.description,
        memorySummaryForPrompt,
        sessionGuide.value,
      )
      payload.aibar_purpose = options.purpose || 'chat'
      insufficientPointsAlert.value = null

      for await (const evt of generateReplyStream(payload, controller.signal)) {
        if (!isCurrentRequest()) return
        if (evt.content) {
          streaming.value.partial.content += evt.content
        }
        if (evt.reasoning) {
          reasoningContent += evt.reasoning
          streaming.value.partial.reasoning = reasoningContent
        }
      }

      const content = streaming.value.partial.content.trim()
      if (content) {
        commitAssistantContent(content, options, reasoningContent)
      } else {
        throw new Error(
          reasoningContent
            ? '模型只返回了推理过程，没有返回正文。请提高最大输出长度后重试。'
            : '模型没有返回内容。请检查模型配置后重试。',
        )
      }
    } catch (e) {
      if (!isCurrentRequest()) return
      const aborted = e instanceof Error && e.name === 'AbortError'
      if (!aborted) {
        if (e instanceof ApiError && e.status === 402) {
          let available: number | undefined
          let required: number | undefined
          try {
            const parsed = JSON.parse(e.body) as { available?: number; required?: number }
            if (typeof parsed.available === 'number') available = parsed.available
            if (typeof parsed.required === 'number') required = parsed.required
          } catch {
            // Non-JSON 402 body
          }
          insufficientPointsAlert.value = {
            message: getApiErrorMessage(e, '积分不足，请先兑换额度卡'),
            available,
            required,
          }
        }
        useUiStore().addToast(
          `生成失败：${getApiErrorMessage(e, '请检查模型配置')}`,
          'error',
          5000,
        )
      }

      // 已收到的部分内容仍然保留；没有部分内容时按原位置与完整快照恢复重新生成前的消息
      const partial = streaming.value.partial.content.trim()
      if (partial) {
        commitAssistantContent(`${partial}\n\n[中断]`, options, reasoningContent)
      } else if (options.restoreSnapshot) {
        const insertAt = typeof options.insertAtIndex === 'number'
          ? Math.min(Math.max(0, options.insertAtIndex), messages.value.length)
          : messages.value.length
        messages.value.splice(insertAt, 0, options.restoreSnapshot)
      } else if (options.swipes?.length) {
        const restored = options.swipes[options.swipes.length - 1]
        messages.value.push({
          role: 'assistant',
          content: restored,
          date: new Date().toISOString(),
          swipes: options.swipes,
          swipe_id: options.swipes.length - 1,
        })
      }
    } finally {
      if (isCurrentRequest()) {
        streaming.value = { active: false, controller: null, partial: { content: '' } }
        await persistSafe()
        if (options.updateMemory) {
          scheduleMemoryRefresh(config, effectiveCharacter, persona.name, isCurrentRequest)
        }
      }
    }
  }

  function commitAssistantContent(content: string, options: GenerationOptions, reasoning = '') {
    if (
      typeof options.appendToIndex === 'number' &&
      messages.value[options.appendToIndex]?.role === 'assistant'
    ) {
      const prev = messages.value[options.appendToIndex]
      const nextContent = `${prev.content}\n\n${content}`
      const swipes = Array.isArray(prev.swipes) ? [...prev.swipes] : [prev.content]
      let swipeId = typeof prev.swipe_id === 'number' ? prev.swipe_id : swipes.indexOf(prev.content)
      if (swipeId < 0 || swipeId >= swipes.length) {
        swipeId = swipes.length
        swipes.push(nextContent)
      } else {
        swipes[swipeId] = nextContent
      }
      messages.value[options.appendToIndex] = {
        ...prev,
        content: nextContent,
        swipes,
        swipe_id: swipeId,
      }
      return
    }

    const message: ChatMessage = {
      role: 'assistant',
      content,
      date: new Date().toISOString(),
    }

    if (options.swipes?.length) {
      const swipes = [...options.swipes]
      const existingIdx = swipes.indexOf(content)
      if (existingIdx !== -1) {
        message.swipes = swipes
        message.swipe_id = existingIdx
        useUiStore().addToast('模型返回了与此前相同的回复', 'info', 2500)
      } else {
        swipes.push(content)
        message.swipes = swipes
        message.swipe_id = swipes.length - 1
      }
    } else {
      message.swipes = [content]
      message.swipe_id = 0
    }

    const swipeReasonings: Record<number, string> = { ...(options.swipeReasonings || {}) }
    if (reasoning) {
      message.reasoning = reasoning
      swipeReasonings[message.swipe_id ?? 0] = reasoning
    } else if (swipeReasonings[message.swipe_id ?? 0]) {
      message.reasoning = swipeReasonings[message.swipe_id ?? 0]
    }
    if (Object.keys(swipeReasonings).length) {
      message.swipe_reasonings = swipeReasonings
    }
    if (options.restoreSnapshot?.bookmarked) {
      message.bookmarked = true
    }
    if (options.restoreSnapshot?.images?.length) {
      message.images = [...options.restoreSnapshot.images]
    }
    if (options.restoreSnapshot?.serverData) {
      message.serverData = { ...options.restoreSnapshot.serverData }
    }

    const insertAt = typeof options.insertAtIndex === 'number'
      ? Math.min(Math.max(0, options.insertAtIndex), messages.value.length)
      : messages.value.length
    messages.value.splice(insertAt, 0, message)
  }

  function stopGeneration() {
    streaming.value.controller?.abort()
  }

  async function clearCurrentChat() {
    if (!character.value) return
    generationRequestId += 1
    replyDraftRequestId += 1
    memoryRefreshController?.abort()
    memoryRefreshController = null
    streaming.value.controller?.abort()
    streaming.value = { active: false, controller: null, partial: { content: '' } }
    memoryUpdating.value = false
    clearReplyDrafts()
    messages.value = []
    writeMemoryState('', 0)
    await persistSafe()
  }

  async function regenerateLast() {
    if (streaming.value.active || !messages.value.length) return
    const lastIdx = messages.value.length - 1
    const lastMsg = messages.value[lastIdx]

    // 当对话末尾是悬空的用户消息（例如 402 积分不足、网络中断或用户手动删掉了上一条 AI 回复）时，
    // 直接为这条用户消息补生成新回复，严禁往前 splice 误删开场白或上一轮 AI 消息！
    if (lastMsg?.role === 'user') {
      await runGeneration({ updateMemory: true, purpose: 'chat' })
      return
    }

    const idx = messages.value.map((m) => m.role).lastIndexOf('assistant')
    if (idx === -1) return

    const oldMsg = normalizeSwipeMessage(messages.value[idx])
    const oldContent = oldMsg.content
    const oldSwipes = oldMsg.swipes?.length ? [...oldMsg.swipes] : [oldContent]
    if (!oldSwipes.includes(oldContent)) {
      oldSwipes.push(oldContent)
    }
    const currentSwipeIdx = typeof oldMsg.swipe_id === 'number' ? oldMsg.swipe_id : Math.max(0, oldSwipes.indexOf(oldContent))
    const swipeReasonings: Record<number, string> = { ...(oldMsg.swipe_reasonings || {}) }
    if (oldMsg.reasoning && !swipeReasonings[currentSwipeIdx]) {
      swipeReasonings[currentSwipeIdx] = oldMsg.reasoning
    }
    const restoreSnapshot: ChatMessage = {
      ...oldMsg,
      swipes: [...oldSwipes],
      swipe_id: currentSwipeIdx,
      ...(Object.keys(swipeReasonings).length ? { swipe_reasonings: swipeReasonings } : {}),
    }

    messages.value.splice(idx, 1)
    await runGeneration({
      swipes: oldSwipes,
      swipeReasonings,
      insertAtIndex: idx,
      restoreSnapshot,
      purpose: 'regenerate',
    })
  }

  async function regenerateWithGuidance(index: number, guidance: string) {
    const trimmed = String(guidance || '').trim()
    if (!trimmed) {
      if (index === messages.value.length - 1) await regenerateLast()
      return
    }
    if (streaming.value.active || !character.value || !ready.value) return
    if (index < 0 || index >= messages.value.length) return
    const target = messages.value[index]
    if (!target || target.role !== 'assistant') return

    const oldMsg = normalizeSwipeMessage(target)
    const oldContent = oldMsg.content
    const oldSwipes = oldMsg.swipes?.length ? [...oldMsg.swipes] : [oldContent]
    if (!oldSwipes.includes(oldContent)) {
      oldSwipes.push(oldContent)
    }
    const currentSwipeIdx = typeof oldMsg.swipe_id === 'number'
      ? oldMsg.swipe_id
      : Math.max(0, oldSwipes.indexOf(oldContent))
    const swipeReasonings: Record<number, string> = { ...(oldMsg.swipe_reasonings || {}) }
    if (oldMsg.reasoning && !swipeReasonings[currentSwipeIdx]) {
      swipeReasonings[currentSwipeIdx] = oldMsg.reasoning
    }
    const restoreSnapshot: ChatMessage = {
      ...oldMsg,
      swipes: [...oldSwipes],
      swipe_id: currentSwipeIdx,
      ...(Object.keys(swipeReasonings).length ? { swipe_reasonings: swipeReasonings } : {}),
    }

    const historyBefore = messages.value.slice(0, index)
    messages.value.splice(index, 1)
    await runGeneration({
      contextMessages: historyBefore,
      extraMessages: [
        {
          role: 'user',
          content: `[本轮重写指导意见：${trimmed}]\n请严格参考上述指导意见重写角色在本轮的回复（原回复供对照：${oldContent.slice(0, 600)}）。直接输出重写后的角色回复正文，不要解释修改过程。`,
          date: new Date().toISOString(),
        },
      ],
      swipes: oldSwipes,
      swipeReasonings,
      insertAtIndex: index,
      restoreSnapshot,
      purpose: 'regenerate',
    })
  }

  // 流式生成期间消息下标随时可能变化，按下标改写会写错消息，一律拦下
  function blockedByStreaming(): boolean {
    if (!streaming.value.active) return false
    useUiStore().addToast('生成中，请先停止再操作', 'warning')
    return true
  }

  async function applySwipe(index: number, direction: -1 | 1) {
    if (blockedByStreaming()) return
    const msg = messages.value[index]
    if (!msg || msg.role !== 'assistant' || !msg.swipes?.length) return

    const currentIdx =
      typeof msg.swipe_id === 'number' && msg.swipe_id >= 0
        ? msg.swipe_id
        : msg.swipes.indexOf(msg.content)
    const nextIdx = currentIdx + direction
    if (nextIdx < 0 || nextIdx >= msg.swipes.length) return

    messages.value[index] = {
      ...msg,
      content: msg.swipes[nextIdx],
      swipe_id: nextIdx,
      reasoning: msg.swipe_reasonings?.[nextIdx],
    }

    await persistSafe()
  }

  function invalidateStaleMemoryOnRollback(affectedIndex: number) {
    const state = getMemoryState()
    if (state.messageCount > 0 && affectedIndex < state.messageCount) {
      writeMemoryState('', 0)
    }
  }

  async function editMessage(index: number, newContent: string) {
    if (blockedByStreaming()) return
    if (index < 0 || index >= messages.value.length) return
    const msg = messages.value[index]
    const next: ChatMessage = { ...msg, content: newContent }
    if (msg.role === 'assistant' && msg.swipes?.length) {
      const swipeIdx =
        typeof msg.swipe_id === 'number' && msg.swipe_id >= 0
          ? msg.swipe_id
          : msg.swipes.indexOf(msg.content)
      if (swipeIdx >= 0) {
        next.swipes = [...msg.swipes]
        next.swipes[swipeIdx] = newContent
      }
    }
    messages.value[index] = next
    invalidateStaleMemoryOnRollback(index)
    await persistSafe()
  }

  async function deleteMessage(index: number) {
    if (blockedByStreaming()) return
    if (index < 0 || index >= messages.value.length) return
    messages.value.splice(index, 1)
    invalidateStaleMemoryOnRollback(index)
    await persistSafe()
  }

  async function attachImageToMessage(index: number, asset: ImageAsset) {
    if (blockedByStreaming()) return
    if (index < 0 || index >= messages.value.length) return
    const msg = messages.value[index]
    const images = Array.isArray(msg.images) ? [...msg.images] : []
    if (!images.some((image) => image.id === asset.id)) {
      images.push(asset)
    }
    messages.value[index] = { ...msg, images }
    await persistSafe()
  }

  async function toggleBookmark(index: number) {
    if (blockedByStreaming()) return
    if (index < 0 || index >= messages.value.length) return
    const msg = messages.value[index]
    const nextBookmarked = !msg.bookmarked
    messages.value[index] = {
      ...msg,
      bookmarked: nextBookmarked ? true : undefined,
    }
    await persistSafe()
  }

  function cloneMessageForBranch(m: ChatMessage): ChatMessage {
    return {
      ...m,
      ...(m.swipes ? { swipes: [...m.swipes] } : {}),
      ...(m.swipe_reasonings ? { swipe_reasonings: { ...m.swipe_reasonings } } : {}),
      ...(m.images ? { images: m.images.map((img) => ({ ...img })) } : {}),
      ...(m.serverData ? { serverData: JSON.parse(JSON.stringify(m.serverData)) as Record<string, unknown> } : {}),
    }
  }

  function formatBranchTimestamp(now = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  }

  async function branchFromMessage(index: number): Promise<string | null> {
    if (blockedByStreaming()) return null
    const currentCharacter = character.value
    if (!currentCharacter || !ready.value) return null
    if (index < 0 || index >= messages.value.length) return null

    const clonedMessages = messages.value.slice(0, index + 1).map(cloneMessageForBranch)
    const safeBase = (currentCharacter.name || 'Chat')
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'Chat'
    const baseBranchName = `${safeBase} - 分支 ${formatBranchTimestamp()}`
    const chatFiles = useChatFilesStore()
    const existingIds = new Set(
      chatFiles.entries.map((e) => (e.file_id || e.file_name.replace(/\.jsonl$/i, ''))),
    )
    let branchFile = baseBranchName
    let suffix = 2
    while (existingIds.has(branchFile) || branchFile === currentChatFile.value) {
      branchFile = `${baseBranchName}-${suffix}`
      suffix += 1
    }

    const metadataCopy = JSON.parse(JSON.stringify(metadata.value || {})) as Record<string, unknown>
    const currentMemory = chatMeta.getMemoryState(metadataCopy)
    const nextAibarUpdates: Record<string, unknown> = {
      branchedFrom: currentChatFile.value || undefined,
      branchTurn: index + 1,
      createdAt: new Date().toISOString(),
    }
    if (currentMemory.messageCount > clonedMessages.length) {
      nextAibarUpdates.memory = { summary: '', updatedAt: '', messageCount: 0 }
    }
    const finalMetadata = chatMeta.mergeMetadataAibar(metadataCopy, nextAibarUpdates)

    await saveChat(
      currentCharacter.name,
      branchFile,
      currentCharacter.avatar,
      clonedMessages,
      finalMetadata,
      serverHeader.value,
    )

    clearReplyDrafts()
    clearActionSuggestions()
    messages.value = clonedMessages
    metadata.value = finalMetadata
    currentChatFile.value = branchFile

    const lastMsg = clonedMessages[clonedMessages.length - 1]
    chatFiles.entries = [
      {
        file_name: `${branchFile}.jsonl`,
        file_id: branchFile,
        avatar: currentCharacter.avatar,
        character_name: currentCharacter.name,
        chat_items: clonedMessages.length,
        mes: lastMsg?.content || '',
        last_mes: Date.now(),
      },
      ...chatFiles.entries.filter((e) => e.file_id !== branchFile && e.file_name !== `${branchFile}.jsonl`),
    ]
    useRecentChatsStore().reset()
    return branchFile
  }

  async function continueLastReply() {
    if (streaming.value.active) return
    const lastIndex = messages.value.length - 1
    const last = messages.value[lastIndex]
    if (!last || last.role !== 'assistant') return

    await runGeneration({
      appendToIndex: lastIndex,
      extraMessages: [
        {
          role: 'user',
          content: '请从上一条回复的结尾自然续写，不要重复已经说过的内容。',
          date: new Date().toISOString(),
        },
      ],
    })
  }

  function normalizeSwipeMessage(message: ChatMessage): ChatMessage {
    if (message.role !== 'assistant') return message

    const swipes = Array.isArray(message.swipes) ? [...message.swipes] : []
    if (!swipes.includes(message.content)) {
      swipes.push(message.content)
    }

    const rawSwipeId =
      typeof message.swipe_id === 'number' && message.swipe_id >= 0 && message.swipe_id < swipes.length
        ? message.swipe_id
        : swipes.indexOf(message.content)

    return {
      ...message,
      swipes,
      swipe_id: Math.max(0, rawSwipeId),
    }
  }

  return {
    messages,
    metadata,
    character,
    currentChatFile,
    selectedProfileId,
    selectedProfile,
    selectedPresetId,
    selectedPreset,
    selectedWorld,
    selectedModIds,
    sessionGuide,
    chatPersona,
    generationPersona,
    loading,
    ready,
    error,
    autoMemoryEnabled,
    insufficientPointsAlert,
    memoryUpdating,
    memorySummary,
    memoryUpdatedAt,
    memoryMessageCount,
    replyDraftLoading,
    replyDraftOptions,
    replyDraftError,
    actionSuggestions,
    actionSuggestionsLoading,
    streaming,
    isStreaming,
    streamingContent,
    streamingReasoning,
    getEffectiveCharacter,
    loadChat,
    sendMessage,
    stopGeneration,
    clearCurrentChat,
    regenerateLast,
    regenerateWithGuidance,
    persistSafe,
    editMessage,
    deleteMessage,
    attachImageToMessage,
    toggleBookmark,
    branchFromMessage,
    continueLastReply,
    applySwipe,
    clearMemorySummary,
    saveManualMemorySummary,
    triggerManualMemoryRefresh,
    setAutoMemoryEnabled,
    dismissInsufficientPointsAlert,
    draftUserReplies,
    clearReplyDrafts,
    suggestNextActions,
    clearActionSuggestions,
    setSelectedProfileId,
    setSelectedPresetId,
    setSelectedWorld,
    setSelectedModIds,
    setSessionGuide,
    setChatPersona,
    clearChatPersona,
    reset,
  }
})
