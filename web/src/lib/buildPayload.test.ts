import { describe, expect, it } from 'vitest'
import type { Character, ChatMessage, ModelProfile, Preset } from '@/api/types'
import { buildGeneratePayload, selectRecentMessages } from './buildPayload'

describe('selectRecentMessages', () => {
  it('keeps at most the newest 120 messages in chronological order', () => {
    const messages: ChatMessage[] = Array.from({ length: 125 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `message-${index}`,
    }))

    const selected = selectRecentMessages(messages, 100_000)

    expect(selected).toHaveLength(120)
    expect(selected[0].content).toBe('message-5')
    expect(selected[selected.length - 1]?.content).toBe('message-124')
  })

  it('trims an oversized newest message instead of returning an empty history', () => {
    const selected = selectRecentMessages([
      { role: 'user', content: 'prefix-keep-this-tail' },
    ], 9)

    expect(selected).toEqual([{ role: 'user', content: 'this-tail' }])
  })

  it('stops before adding an older message that exceeds the budget', () => {
    const selected = selectRecentMessages([
      { role: 'user', content: 'older' },
      { role: 'assistant', content: 'newer' },
    ], 22)

    expect(selected).toEqual([{ role: 'assistant', content: 'newer' }])
  })

  it('tags mid-chat system narration distinctly from player speech', () => {
    const selected = selectRecentMessages([
      { role: 'system', content: '午夜钟声响起。' },
    ])

    expect(selected).toEqual([{ role: 'user', content: '[系统旁白]\n午夜钟声响起。' }])
  })
})

describe('buildGeneratePayload', () => {
  const baseProfile: ModelProfile = {
    id: 'shared-1',
    name: 'DeepSeek',
    source: 'openai',
    model: 'deepseek-chat',
    endpoint: '',
    temperature: 0.7,
    maxTokens: 2048,
    topP: 1,
    presencePenalty: 0,
    frequencyPenalty: 0,
    enabled: true,
  }

  const baseCharacter: Character = {
    name: 'Seraphina',
    avatar: 'seraphina.png',
    data: {
      name: 'Seraphina',
      description: '星象师',
    },
  }

  it('forwards preset sampling parameters and prompt blocks into the generation payload', () => {
    const preset: Preset = {
      id: 'literary',
      name: '文学沉浸',
      systemPrompt: '注重感官与环境描写。',
      temperature: 0.95,
      maxTokens: 2048,
      topP: 0.92,
      presencePenalty: 0.3,
      frequencyPenalty: 0.2,
    }

    const payload = buildGeneratePayload(
      baseProfile,
      baseCharacter,
      [{ role: 'user', content: '抬头看星空' }],
      '',
      [],
      preset,
      '旅人',
      '星象学徒',
      '两人刚抵达观星塔。',
    )

    expect(payload.temperature).toBe(0.95)
    expect(payload.top_p).toBe(0.92)
    expect(payload.presence_penalty).toBe(0.3)
    expect(payload.frequency_penalty).toBe(0.2)
    const messages = payload.messages as Array<{ role: string; content: string }>
    const systemContent = String(messages[0]?.content || '')
    expect(systemContent).toContain('注重感官与环境描写。')
    expect(systemContent).toContain('星象学徒')
    expect(systemContent).toContain('两人刚抵达观星塔。')
  })
})
