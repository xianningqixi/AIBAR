// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'

const routeState = reactive({
  query: { q: '占星' } as Record<string, string>,
})

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

vi.mock('@/api/community', () => ({
  listCommunityWorks: vi.fn(),
  listCommunityWorkTags: vi.fn().mockResolvedValue({ tags: [] }),
  publishDiscordCommunityBatch: vi.fn(),
  publishDiscordCommunityWork: vi.fn(),
}))

import { listCommunityWorks, type CommunityWork } from '@/api/community'
import { useCommunityCatalogStore } from '@/stores/communityCatalog'
import CommunityHubPage from './CommunityHubPage.vue'

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  routeState.query = { q: '占星' }
})

it('当社区目录已有预热缓存时，通过 /hub?q=占星 进入仍会立即触发新关键词搜索', async () => {
  const catalog = useCommunityCatalogStore()
  // 模拟此前浏览过无筛选的社区列表（catalog.works 已处于 warm 状态）
  catalog.works = [
    {
      id: 'warm-1',
      type: 'character',
      title: '旧缓存作品',
      summary: '',
      authorHandle: 'a',
      authorName: '作者',
      latestVersionId: 'v1',
      versionNumber: 1,
      versionNote: '',
      tags: [],
      coverUrl: '',
      favorite: false,
      myRating: 0,
      favoriteCount: 0,
      ratingAverage: 0,
      ratingCount: 0,
      commentCount: 0,
      launchCount: 0,
      publishedAt: '',
      updatedAt: '',
      status: 'published',
      canManage: false,
    } satisfies CommunityWork,
  ]
  catalog.stale = false

  vi.mocked(listCommunityWorks).mockResolvedValueOnce({
    works: [{ ...catalog.works[0], id: 'match-1', title: '占星师艾琳' }],
    page: 1,
    pageSize: 20,
    hasMore: false,
  })

  const wrapper = mount(CommunityHubPage, {
    global: { stubs: { teleport: true } },
  })
  await flushPromises()

  expect(catalog.search).toBe('占星')
  expect(listCommunityWorks).toHaveBeenCalledWith(expect.objectContaining({
    search: '占星',
    page: 1,
  }))
  expect(wrapper.text()).toContain('占星师艾琳')
})
