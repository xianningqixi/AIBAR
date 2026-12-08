import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { ImageAsset, ImageGenSettings } from '@/api/types'
import {
  generateImage,
  getImageProviderMeta,
  getSharedImageConfig,
  type SharedImageConfig,
  type ImageGenerateRequest,
  normalizeImageSettings,
  saveGeneratedImage,
  testImageProvider,
} from '@/api/imageGen'
import { loadAibarSettings, saveAibarSettings } from '@/api/settings'
import { notifyPersistFailure } from '@/stores/persistFeedback'
import { useSessionStore } from '@/stores/session'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { generateReply } from '@/api/generate'
import { buildImageGenDraftPayload, parseImageGenDraft, selectImageDraftProfile, type ImageGenDraft } from '@/lib/imageGenDraft'

export const useImageGenStore = defineStore('imageGen', () => {
  const session = useSessionStore()
  const settings = ref<ImageGenSettings>(normalizeImageSettings({}))
  const sharedConfig = ref<SharedImageConfig | null>(null)
  const loaded = ref(false)
  const generating = ref(false)
  const testing = ref(false)
  const lastAsset = ref<ImageAsset | null>(null)
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let storeVersion = 0
  let loadPromise: Promise<void> | null = null

  const providerMeta = computed(() => getImageProviderMeta(settings.value.provider))

  async function load() {
    if (loadPromise) return loadPromise
    if (loaded.value) return
    const version = storeVersion
    const promise = (async () => {
      try {
        const [stored, shared] = await Promise.all([
          loadAibarSettings<{ simple_ui_image_gen?: ImageGenSettings }>(),
          getSharedImageConfig().catch(() => null),
        ])
        if (version === storeVersion) {
          sharedConfig.value = shared
          settings.value = normalizeImageSettings(stored.simple_ui_image_gen)
          if (!session.isAdmin || (shared?.enabled && !stored.simple_ui_image_gen) || settings.value.provider === 'shared') {
            settings.value = normalizeImageSettings({ ...settings.value, provider: 'shared', model: shared?.model || '', width: 1024, height: 1024 })
          }
        }
      } catch (e) {
        if (version === storeVersion) console.warn('Load image generation settings failed', e)
      } finally {
        if (version === storeVersion) {
          loaded.value = true
          loadPromise = null
        }
      }
    })()
    loadPromise = promise
    return promise
  }

  function schedulePersist() {
    if (!loaded.value) return
    if (persistTimer) clearTimeout(persistTimer)
    const version = storeVersion
    persistTimer = setTimeout(() => {
      persistTimer = null
      if (version === storeVersion) void persistNow(version)
    }, 300)
  }

  async function persistNow(version = storeVersion) {
    if (version !== storeVersion) return
    try {
      await saveAibarSettings({ simple_ui_image_gen: settings.value })
    } catch (e) {
      if (version === storeVersion) notifyPersistFailure('绘图设置', e)
    }
  }

  function updateSettings(updates: Partial<ImageGenSettings>) {
    if (!session.isAdmin) updates = { ...updates, provider: 'shared', model: sharedConfig.value?.model || '' }
    settings.value = normalizeImageSettings({ ...settings.value, ...updates })
    schedulePersist()
  }

  function setProvider(provider: ImageGenSettings['provider']) {
    const meta = getImageProviderMeta(provider)
    updateSettings({
      provider,
      model: provider === 'shared' ? sharedConfig.value?.model || '' : meta.defaultModel,
    })
  }

  async function testCurrentProvider() {
    const version = storeVersion
    testing.value = true
    try {
      await testImageProvider(settings.value)
    } finally {
      if (version === storeVersion) testing.value = false
    }
  }

  async function optimizePrompt(prompt: string, contextType: string, direction = ''): Promise<ImageGenDraft> {
    const version = storeVersion
    const models = useModelProfilesStore()
    await models.load()
    if (version !== storeVersion) throw new DOMException('Account changed', 'AbortError')
    const profile = selectImageDraftProfile(models.profiles)
    if (!profile) throw new Error('未找到已启用的 Qwen3.8，请在模型连接中检查配置')
    const runSettings = { ...settings.value }
    const reply = await generateReply(buildImageGenDraftPayload(profile, prompt, runSettings, contextType, direction))
    if (version !== storeVersion) throw new DOMException('Account changed', 'AbortError')
    const draft = parseImageGenDraft(reply, runSettings)
    if (!draft.prompt) throw new Error('模型没有返回有效 Prompt')
    return draft
  }

  async function generateAndSave(
    request: ImageGenerateRequest,
    overrides?: Partial<ImageGenSettings>,
  ): Promise<ImageAsset> {
    const version = storeVersion
    generating.value = true
    try {
      const runSettings = overrides
        ? normalizeImageSettings({ ...settings.value, ...overrides })
        : settings.value
      if (!session.isAdmin) {
        runSettings.provider = 'shared'
        runSettings.model = sharedConfig.value?.model || ''
      }
      const result = await generateImage(runSettings, request)
      if (version !== storeVersion) {
        throw new DOMException('Account changed before image could be saved', 'AbortError')
      }
      const asset = await saveGeneratedImage(result, request)
      if (version === storeVersion) lastAsset.value = asset
      return asset
    } finally {
      if (version === storeVersion) generating.value = false
    }
  }

  function reset() {
    storeVersion += 1
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = null
    loadPromise = null
    settings.value = normalizeImageSettings({})
    sharedConfig.value = null
    loaded.value = false
    generating.value = false
    testing.value = false
    lastAsset.value = null
  }

  return {
    settings,
    sharedConfig,
    loaded,
    generating,
    testing,
    lastAsset,
    providerMeta,
    load,
    updateSettings,
    setProvider,
    testCurrentProvider,
    optimizePrompt,
    generateAndSave,
    reset,
  }
})
