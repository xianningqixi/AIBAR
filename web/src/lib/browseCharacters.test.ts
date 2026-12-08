import { expect, it } from 'vitest'
import { uniqueBrowseCharacters } from './browseCharacters'
import type { Character } from '@/api/types'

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
