import { expect, it } from 'vitest'
import {
  findLatestChatForCharacter,
  uniqueBrowseCharacters,
  uniqueBrowseStories,
  uniqueRecentChatsByCharacter,
} from './browseCharacters'
import type { Character, ChatEntry, StoryCard } from '@/api/types'

it('同名不同卡体及缺少指纹的卡片不会被合并', () => {
  const cards = ['a', 'b', undefined, undefined].map((hash, i) => ({ name: '角色', avatar: `${i}.png`, content_hash: hash }))
  expect(uniqueBrowseCharacters(cards)).toEqual(cards)
})

it('同一卡体只展示一次，保留收藏和全部聊天统计，不修改原始文件列表', () => {
  const cards: Character[] = [
    { name: '角色', avatar: 'a.png', content_hash: 'same', chat_size: 30, date_last_chat: 100 },
    { name: '角色', avatar: 'b.png', content_hash: 'same', fav: 'true', chat_size: 20, date_last_chat: 50 },
  ]
  const original = structuredClone(cards)
  expect(uniqueBrowseCharacters(cards)).toEqual([
    { ...cards[1], chat_size: 50, date_last_chat: 100 },
  ])
  expect(cards).toEqual(original)
  expect(uniqueBrowseCharacters([...cards].reverse())).toEqual(uniqueBrowseCharacters(cards))
})

it('没有收藏副本时优先显示最近聊过的卡片', () => {
  const cards: Character[] = [
    { name: '角色', avatar: 'a.png', content_hash: 'same', date_last_chat: 100 },
    { name: '角色', avatar: 'b.png', content_hash: 'same', date_last_chat: 200 },
  ]
  expect(uniqueBrowseCharacters(cards)[0].avatar).toBe('b.png')
})

it('最近在聊按角色身份去重，同一角色及历史副本只展示最新一条并统计总段数', () => {
  const characters: Character[] = [
    { name: '欲望地牢', avatar: 'dungeon.png', content_hash: 'h-dungeon' },
    { name: '欲望地牢', avatar: 'dungeon-2.png', content_hash: 'h-dungeon' },
    { name: '旅人', avatar: 'traveler.png', content_hash: 'h-traveler' },
  ]
  const chats: ChatEntry[] = [
    { file_name: 'c1.jsonl', avatar: 'dungeon.png', last_mes: 100, mes: '旧存档' },
    { file_name: 'c2.jsonl', avatar: 'dungeon-2.png', last_mes: 300, mes: '最新地牢对话' },
    { file_name: 'c3.jsonl', avatar: 'dungeon-2.png', last_mes: 200, mes: '中间地牢对话' },
    { file_name: 't1.jsonl', avatar: 'traveler.png', last_mes: 250, mes: '旅人对话' },
  ]

  const recent = uniqueRecentChatsByCharacter(chats, characters)
  expect(recent).toHaveLength(2)
  expect(recent[0]).toMatchObject({ file_name: 'c2.jsonl', avatar: 'dungeon-2.png', chatCount: 3 })
  expect(recent[1]).toMatchObject({ file_name: 't1.jsonl', avatar: 'traveler.png', chatCount: 1 })

  const lookup = findLatestChatForCharacter(characters[0], chats, characters)
  expect(lookup.count).toBe(3)
  expect(lookup.latest?.file_name).toBe('c2.jsonl')
})

it('故事开局合并历史上从社区重复复制的同内容故事卡，保留不同剧情或不同开场的故事', () => {
  const characters: Character[] = [
    { name: '主持', avatar: 'host.png', content_hash: 'h-host' },
    { name: '主持', avatar: 'host-2.png', content_hash: 'h-host' },
  ]
  const base: StoryCard = {
    id: 'story-old',
    title: '合欢宗养成计划',
    summary: '简介',
    characterAvatar: 'host.png',
    scenario: '宗门大殿',
    openingUserMessage: '',
    openingAssistantMessage: '欢迎来到宗门',
    systemAppend: '',
    world: '',
    modIds: [],
    tags: [],
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  }
  const stories: StoryCard[] = [
    base,
    {
      ...base,
      id: 'story-new',
      characterAvatar: 'host-2.png',
      updatedAt: '2026-11-26T00:00:00.000Z',
      sourceCommunityWorkId: 'work-1',
      sourceCommunityVersionId: 'ver-1',
    },
    {
      ...base,
      id: 'story-alt',
      scenario: '不同的支线场景',
    },
  ]

  const deduped = uniqueBrowseStories(stories, characters)
  expect(deduped.map(s => s.id)).toEqual(['story-new', 'story-alt'])
})
