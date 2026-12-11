// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const pushMock = vi.fn()
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return {
    ...actual,
    useRoute: () => ({ params: { avatar: 'lin-yue.png' }, query: {} }),
    useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
    onBeforeRouteLeave: vi.fn(),
  }
})

vi.mock('@/api/characters', () => ({
  createCharacter: vi.fn(),
  createCharacterSnapshot: vi.fn(),
  deleteCharacterSnapshot: vi.fn(),
  editCharacter: vi.fn().mockResolvedValue({}),
  editCharacterAvatar: vi.fn(),
  extractCharacterWorldbook: vi.fn(),
  fetchCharacter: vi.fn(),
  fetchCharacters: vi.fn().mockResolvedValue([]),
  listCharacterSnapshots: vi.fn().mockResolvedValue([]),
  restoreCharacterSnapshot: vi.fn(),
  toggleFavorite: vi.fn(),
  mergeAttributes: vi.fn(),
}))

vi.mock('@/api/worldInfo', () => ({
  listWorldInfo: vi.fn().mockResolvedValue([]),
  getWorldInfo: vi.fn(),
}))

vi.mock('@/api/settings', () => ({
  loadAibarSettings: vi.fn().mockResolvedValue({}),
  saveAibarSettings: vi.fn().mockResolvedValue(undefined),
  invalidateSettingsCache: vi.fn(),
}))

vi.mock('@/api/secrets', () => ({
  readSecretState: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/api/imageGen', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/imageGen')>()
  return {
    ...actual,
    fetchSharedImageConfig: vi.fn().mockResolvedValue({ enabled: false }),
  }
})

import { editCharacter, fetchCharacter } from '@/api/characters'
import CharacterEditorPage from './CharacterEditorPage.vue'

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('无损加载并保存包含多段落换行的多条备用开场白，绝不按换行符切碎', async () => {
  const greetingOne = '第一段：雨夜推开图书馆木门。\n\n第二段：「你比约定的时间晚了半小时。」'
  const greetingTwo = '清晨阳光洒在星盘上。\n她抬起头微笑：\n「早安，旅人。」'

  vi.mocked(fetchCharacter).mockResolvedValueOnce({
    name: '林月',
    avatar: 'lin-yue.png',
    json_data: '{"spec":"chara_card_v3"}',
    data: {
      name: '林月',
      first_mes: '主开场白',
      alternate_greetings: [greetingOne, greetingTwo],
    },
  })

  const wrapper = mount(CharacterEditorPage, {
    global: { stubs: { teleport: true, RouterLink: true } },
  })
  await flushPromises()

  const items = wrapper.findAll('[data-testid="alternate-greeting-item"]')
  expect(items).toHaveLength(2)

  // 新增第 3 条多段备用开场白
  await wrapper.get('[data-testid="add-alternate-greeting-btn"]').trigger('click')
  const updatedItems = wrapper.findAll('[data-testid="alternate-greeting-item"]')
  expect(updatedItems).toHaveLength(3)
  const thirdTextarea = updatedItems[2]!.get('textarea')
  await thirdTextarea.setValue('第三条第一行\n\n第三条第二行')

  // 点击顶部保存按钮
  const saveBtn = wrapper.findAll('button').find((b) => b.text().trim() === '保存')!
  await saveBtn.trigger('click')
  await flushPromises()

  expect(editCharacter).toHaveBeenCalledTimes(1)
  const savedPayload = vi.mocked(editCharacter).mock.calls[0]?.[1] as {
    alternate_greetings: string[]
  }
  expect(savedPayload.alternate_greetings).toEqual([
    greetingOne,
    greetingTwo,
    '第三条第一行\n\n第三条第二行',
  ])
})
