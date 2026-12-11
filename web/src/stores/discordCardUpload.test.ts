import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
vi.mock('@/api/characters', () => ({ importCharacter: vi.fn() }))
vi.mock('@/api/community', () => ({ publishDiscordCommunityWork: vi.fn() }))
vi.mock('@/stores/session', () => ({ useSessionStore: () => session }))
import { importCharacter } from '@/api/characters'
import { publishDiscordCommunityWork, type DiscordCommunitySource, type CommunityWork } from '@/api/community'
import { useDiscordCardUploadStore } from './discordCardUpload'

const session = reactive({ user: { handle: 'admin' }, isAdmin: true, sessionEpoch: 0 })
const source: DiscordCommunitySource = {
  guildId: '1380075940285124724', channelId: '1478601664838766723',
  threadId: '1525371845497327686', cardId: '1525371845497327686',
  sourceUrl: 'https://discord.com/channels/1380075940285124724/1525371845497327686',
  title: '测试卡', authorName: '作者', tags: [],
}
const file = () => new File(['card'], 'card.png', { type: 'image/png' })
beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  session.user = { handle: 'admin' }
  session.sessionEpoch = 0
})

it('普通图片解析失败时不发布、不报告公共作品成功', async () => {
  vi.mocked(importCharacter).mockResolvedValue({ error: true })
  const store = useDiscordCardUploadStore()
  store.selectFile(file())
  await store.publish(source)
  expect(publishDiscordCommunityWork).not.toHaveBeenCalled()
  expect(store.workId).toBe('')
  expect(store.error).toContain('有效角色卡')
})

it('公共发布失败不算导入成功，重试复用已解析的卡并保留来源', async () => {
  vi.mocked(importCharacter).mockResolvedValue({ file_name: '角色' })
  vi.mocked(publishDiscordCommunityWork).mockRejectedValueOnce(new Error('网络中断'))
    .mockResolvedValueOnce({ status: 'duplicate', versionId: 'v1', work: { id: 'public-work' } as CommunityWork })
  const store = useDiscordCardUploadStore()
  store.selectFile(file())
  await store.publish(source)
  expect(store.workId).toBe('')
  expect(store.error).toContain('网络中断')
  await store.publish(source)
  expect(importCharacter).toHaveBeenCalledTimes(1)
  expect(publishDiscordCommunityWork).toHaveBeenLastCalledWith({
    sourceId: '角色.png',
    source,
    cleanupStagedSource: true,
  })
  expect(store.workId).toBe('public-work')
  expect(store.status).toBe('duplicate')
  expect(store.file).toBeNull()
})

it('命中私人库已有角色卡（reused: true）时不清理既有私人角色文件', async () => {
  vi.mocked(importCharacter).mockResolvedValue({ file_name: '已有角色', reused: true })
  vi.mocked(publishDiscordCommunityWork).mockResolvedValueOnce({
    status: 'published',
    versionId: 'v1',
    work: { id: 'public-work-2' } as CommunityWork,
  })
  const store = useDiscordCardUploadStore()
  store.selectFile(file())
  await store.publish(source)
  expect(publishDiscordCommunityWork).toHaveBeenCalledWith({
    sourceId: '已有角色.png',
    source,
    cleanupStagedSource: false,
  })
  expect(store.workId).toBe('public-work-2')
})

it('上传期间切换账号，不用旧账号的暂存角色继续发布', async () => {
  let resolve!: (value: { file_name: string }) => void
  vi.mocked(importCharacter).mockReturnValue(new Promise(done => { resolve = done }))
  const store = useDiscordCardUploadStore()
  store.selectFile(file())
  const running = store.publish(source)
  session.user = { handle: 'another' }
  resolve({ file_name: 'old-account-card' })
  await running
  expect(publishDiscordCommunityWork).not.toHaveBeenCalled()
  expect(store.file).toBeNull()
  expect(store.busy).toBe(false)
})
