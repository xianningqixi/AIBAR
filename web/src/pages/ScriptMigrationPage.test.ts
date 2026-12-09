// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: pushRoute, replace: vi.fn() }),
}))
vi.mock('@/stores/ui', () => ({
  useUiStore: () => ({ addToast: vi.fn() }),
}))
vi.mock('@/api/generate', () => ({
  generateReply: vi.fn(),
}))
vi.mock('@/api/scriptBundles', () => ({
  fetchScriptSourceUrl: vi.fn(),
  installScriptBundle: vi.fn(),
  installScriptBundleBatch: vi.fn(),
}))
vi.mock('@/api/characters', () => ({
  listCharacters: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/api/stories', () => ({
  listStories: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/api/worldInfo', () => ({
  listWorldInfo: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/api/settings', () => ({
  invalidateSettingsCache: vi.fn(),
  loadAibarSettings: vi.fn().mockResolvedValue({}),
  saveAibarSettings: vi.fn().mockResolvedValue({}),
}))

import { generateReply } from '@/api/generate'
import { fetchScriptSourceUrl, installScriptBundle } from '@/api/scriptBundles'
import { useModelProfilesStore } from '@/stores/modelProfiles'
import { useSessionStore } from '@/stores/session'
import ScriptMigrationPage from './ScriptMigrationPage.vue'

const route = reactive<{ query: Record<string, string> }>({ query: {} })
const pushRoute = vi.fn()
let wrapper: VueWrapper | undefined

beforeEach(() => {
  vi.clearAllMocks()
  route.query = {}
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.user = { handle: 'member', name: '普通用户', admin: false } as ReturnType<typeof useSessionStore>['user']
  const models = useModelProfilesStore()
  vi.spyOn(models, 'load').mockResolvedValue()
  models.profiles = [
    {
      id: 'shared-sonnet',
      name: 'Claude Sonnet 5',
      source: 'claude',
      model: 'claude-sonnet-5',
      temperature: 0.7,
      maxTokens: 4096,
      topP: 1,
      presencePenalty: 0,
      frequencyPenalty: 0,
      enabled: true,
    },
  ]
  models.activeProfileId = 'shared-sonnet'
})

afterEach(() => wrapper?.unmount())

it('仅输入一条风月卡片链接即可自动完成抓取、调用平台大模型生成四件套并自动落库', async () => {
  vi.mocked(fetchScriptSourceUrl).mockResolvedValueOnce({
    status: 'ok',
    kind: 'single',
    sourceUrl: 'https://aifuck.cc/zh/explore/apps/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    title: '亚朵｜双人互动大厅',
    authorName: '风月作者',
    summary: '两位联系人的都市互动大厅',
    tags: ['现代都市', '多角色'],
    coverDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    rawNotes: '林绵绵与李梦琪两位常驻联系人。',
  })
  vi.mocked(generateReply).mockResolvedValueOnce(JSON.stringify({
    hostCharacter: {
      name: '亚朵-剧情主持人',
      description: '主持多角色互动',
      tags: ['互动剧本'],
    },
    world: {
      name: '亚朵｜世界书',
      entries: [
        { comment: '全局｜规则', content: '常驻规则', constant: true, disable: false, key: [] },
      ],
    },
    mods: [
      { name: '亚朵｜摘要', description: '四栏摘要', position: 'system_append', content: '输出【场景摘要】' },
    ],
    story: {
      title: '亚朵｜双人互动大厅',
      summary: '自动生成的双人互动大厅剧本',
      tags: ['现代都市', '多角色'],
      scenario: '初始零接触',
      openingUserMessage: '',
      openingAssistantMessage: '## 亚朵大厅\n\n<details open><summary>大厅 · 两位联系人</summary><p>林绵绵</p></details>',
      systemAppend: '支持【导演】【修订】',
    },
  }))
  vi.mocked(installScriptBundle).mockResolvedValueOnce({
    status: 'published',
    storyId: 'story-auto-1',
    characterAvatar: '亚朵-剧情主持人.png',
    worldName: '亚朵｜世界书',
    modIds: ['mod-1'],
    installedMods: [],
    workId: 'work-auto-1',
    work: { id: 'work-auto-1', title: '亚朵｜双人互动大厅', versionNumber: 1 } as never,
    story: {
      id: 'story-auto-1',
      title: '亚朵｜双人互动大厅',
      characterAvatar: '亚朵-剧情主持人.png',
      openingAssistantMessage: '## 亚朵大厅',
    },
  })

  wrapper = mount(ScriptMigrationPage)
  await flushPromises()

  const input = wrapper.find('[data-testid="fengyue-oneclick-url-input"]')
  await input.setValue('https://aifuck.cc/zh/explore/apps/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a')
  await wrapper.find('form').trigger('submit')
  await flushPromises()

  expect(fetchScriptSourceUrl).toHaveBeenCalledWith(
    'https://aifuck.cc/zh/explore/apps/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
  )
  expect(generateReply).toHaveBeenCalledTimes(1)
  expect(installScriptBundle).toHaveBeenCalledTimes(1)
  expect(vi.mocked(installScriptBundle).mock.calls[0]?.[0]).toMatchObject({
    publishToCommunity: true,
    externalSource: {
      provider: 'fengyue',
      appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    },
  })
  expect(wrapper.find('[data-testid="fengyue-oneclick-result"]').exists()).toBe(true)
  expect(wrapper.find('[data-testid="fengyue-playtest-now"]').exists()).toBe(true)
})

it('当外站链接需登录时自动展开零字段全文粘贴框，粘贴后一键完成生成与落库', async () => {
  vi.mocked(fetchScriptSourceUrl).mockResolvedValueOnce({
    status: 'requires_paste',
    sourceUrl: 'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    reason: '需要浏览器登录态',
  })
  vi.mocked(generateReply).mockResolvedValueOnce(JSON.stringify({
    hostCharacter: { name: '主持卡', description: '规则' },
    world: null,
    mods: [],
    story: {
      title: '粘贴自动提炼剧本',
      summary: '无需填表单',
      tags: ['互动'],
      scenario: '初始状态',
      openingUserMessage: '',
      openingAssistantMessage: '<details open><summary>菜单</summary><p>内容</p></details>',
      systemAppend: '',
    },
  }))
  vi.mocked(installScriptBundle).mockResolvedValueOnce({
    status: 'installed',
    storyId: 'story-paste-1',
    characterAvatar: '主持卡.png',
    worldName: '',
    modIds: [],
    installedMods: [],
    workId: '',
    work: null,
    story: { id: 'story-paste-1', title: '粘贴自动提炼剧本', characterAvatar: '主持卡.png' },
  })

  wrapper = mount(ScriptMigrationPage)
  await flushPromises()

  await wrapper.find('[data-testid="fengyue-oneclick-url-input"]').setValue(
    'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
  )
  await wrapper.find('form').trigger('submit')
  await flushPromises()

  expect(wrapper.find('[data-testid="fengyue-paste-fallback"]').exists()).toBe(true)
  await wrapper.find('[data-testid="fengyue-paste-textarea"]').setValue('原页面复制的全文内容')
  await wrapper.find('[data-testid="fengyue-paste-submit"]').trigger('click')
  await flushPromises()

  expect(generateReply).toHaveBeenCalledTimes(1)
  expect(installScriptBundle).toHaveBeenCalledTimes(1)
  expect(wrapper.find('[data-testid="fengyue-oneclick-result"]').text()).toContain('粘贴自动提炼剧本')
})
