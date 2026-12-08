import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useImageGenStore } from './imageGen'
import { getSharedImageConfig, generateImage, saveGeneratedImage, normalizeImageSettings } from '@/api/imageGen'
import { loadAibarSettings } from '@/api/settings'
import { generateReply } from '@/api/generate'
import type { ModelProfile } from '@/api/types'

const modelStore = vi.hoisted(() => ({ load: vi.fn(), profiles: [] as ModelProfile[] }))
vi.mock('@/stores/modelProfiles', () => ({ useModelProfilesStore: () => modelStore }))
vi.mock('@/api/generate', () => ({ generateReply: vi.fn() }))

vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ isAdmin: false }) }))
vi.mock('@/api/settings', () => ({ loadAibarSettings: vi.fn(), saveAibarSettings: vi.fn() }))
vi.mock('@/api/imageGen', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/imageGen')>(),
  getSharedImageConfig: vi.fn(), generateImage: vi.fn(), saveGeneratedImage: vi.fn(),
}))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  modelStore.profiles = [{ id: 'qwen38', name: 'Qwen3.8', model: 'Huihui-Qwen3.8-27B-abliterated', source: 'custom', enabled: true } as ModelProfile]
  vi.mocked(loadAibarSettings).mockResolvedValue({ simple_ui_image_gen: normalizeImageSettings({ provider: 'openai', model: 'old-private-model' }) })
  vi.mocked(getSharedImageConfig).mockResolvedValue({ enabled: true, model: 'qwen-image-2.1', sizes: ['1024x1024'], defaultSize: '1024x1024' })
})

it('普通用户可用共享 Qwen3.8 优化并传入自定义扩写方向', async () => {
  vi.mocked(generateReply).mockResolvedValue('{"prompt":"watercolor rainy city"}')
  const store = useImageGenStore()
  await store.load()
  const result = await store.optimizePrompt('雨中的城市', 'settings', '水彩风格')
  expect(result.prompt).toBe('watercolor rainy city')
  expect(generateReply).toHaveBeenCalledWith(expect.objectContaining({ aibar_model_id: 'qwen38' }))
  expect(JSON.stringify(vi.mocked(generateReply).mock.calls[0][0].messages)).toContain('扩写方向：水彩风格')
})

it('账号切换后丢弃旧账号的优化响应', async () => {
  let finish!: (value: string) => void
  vi.mocked(generateReply).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const store = useImageGenStore()
  const operation = store.optimizePrompt('雨中的城市', 'settings')
  const rejected = expect(operation).rejects.toThrow('Account changed')
  await vi.waitFor(() => expect(generateReply).toHaveBeenCalledTimes(1))
  store.reset()
  finish('{"prompt":"old response"}')
  await rejected
})

it('普通账号旧设置和生成覆盖参数都不能切换到私有模型渠道', async () => {
  const store = useImageGenStore()
  await store.load()
  expect(store.settings).toMatchObject({ provider: 'shared', model: 'qwen-image-2.1' })
  await store.generateAndSave({ prompt: 'a cat' }, { provider: 'openai', model: 'private-model' })
  expect(generateImage).toHaveBeenCalledWith(expect.objectContaining({ provider: 'shared', model: 'qwen-image-2.1' }), { prompt: 'a cat' })
})

it('账号切换后旧生图响应不能写入新账号的图片库', async () => {
  let finish!: (value: Awaited<ReturnType<typeof generateImage>>) => void
  vi.mocked(generateImage).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const store = useImageGenStore()
  await store.load()
  const operation = store.generateAndSave({ prompt: 'a cat' })
  const rejected = expect(operation).rejects.toThrow('Account changed')
  store.reset()
  finish({ image: 'base64', format: 'png', provider: 'shared', model: 'qwen-image-2.1', prompt: 'a cat', negativePrompt: '', width: 1024, height: 1024, seed: -1 })
  await rejected
  expect(saveGeneratedImage).not.toHaveBeenCalled()
  expect(store.sharedConfig).toBeNull()
})
