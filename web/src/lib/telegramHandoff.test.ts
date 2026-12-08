import { describe, expect, it } from 'vitest'
import { telegramChatTarget } from './telegramHandoff'

describe('Telegram chat handoff', () => {
  it('opens the exact original chat only in its owning account', () => {
    expect(telegramChatTarget('角色 50%.png', '存档 #1.jsonl', 'bot', 'bot')).toEqual({
      path: `/chat/${encodeURIComponent('角色 50%.png')}`, query: { chat: '存档 #1' },
    })
    expect(telegramChatTarget('a.png', undefined, 'bot', 'bot')).toEqual({ path: '/chat/a.png', query: {} })
  })
  it('does not open another account or a link missing its account', () => {
    expect(telegramChatTarget('a.png', 'same-name', 'bot', 'admin')).toBeNull()
    expect(telegramChatTarget('a.png', 'same-name', '', 'admin')).toBeNull()
  })
})
