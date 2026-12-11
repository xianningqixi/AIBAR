import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiPost } from './client'
import { fetchChat, saveChat } from './chats'

vi.mock('./client', () => ({
  apiPost: vi.fn(),
  apiPostForm: vi.fn(),
}))

describe('ST chat round-trip', () => {
  beforeEach(() => vi.clearAllMocks())

  it('retains extension header and message fields when saving', async () => {
    vi.mocked(apiPost)
      .mockResolvedValueOnce([
        {
          chat_metadata: { integrity: 'keep', variables: { floor: 3 } },
          user_name: 'Player',
          character_name: 'Card',
          create_date: 'original',
        },
        {
          name: 'Card',
          is_user: false,
          is_system: false,
          send_date: 'original-date',
          mes: 'hello',
          variables: { hp: 7 },
          variables_initialized: true,
          is_ejs_processed: true,
          swipe_info: [{ send_date: 'swipe-date' }],
          extra: { extension_state: { step: 2 }, aibar: { keep: true } },
        },
      ])
      .mockResolvedValueOnce({})

    const result = await fetchChat('Card', 'chat', 'card.png')
    result.messages[0].content = 'edited'
    await saveChat('Card', 'chat', 'card.png', result.messages, result.metadata, result.serverHeader)

    const saveBody = vi.mocked(apiPost).mock.calls[1]?.[1] as {
      chat: Array<Record<string, unknown>>
    }
    expect(saveBody.chat[0]).toEqual(expect.objectContaining({
      create_date: 'original',
      user_name: 'Player',
      chat_metadata: expect.objectContaining({
        integrity: 'keep',
        variables: { floor: 3 },
      }),
    }))
    expect(saveBody.chat[1]).toEqual(expect.objectContaining({
      mes: 'edited',
      variables: { hp: 7 },
      variables_initialized: true,
      is_ejs_processed: true,
      swipe_info: [{ send_date: 'swipe-date' }],
      extra: expect.objectContaining({
        extension_state: { step: 2 },
        aibar: expect.objectContaining({ keep: true }),
      }),
    }))
  })

  it('loads ST system messages as system messages', async () => {
    vi.mocked(apiPost).mockResolvedValueOnce([
      { chat_metadata: {} },
      { mes: 'state update', is_system: true, variables: { ready: true } },
    ])

    const result = await fetchChat('Card', 'chat', 'card.png')
    expect(result.messages[0]).toEqual(expect.objectContaining({
      role: 'system',
      content: 'state update',
      serverData: expect.objectContaining({ variables: { ready: true } }),
    }))
  })

  it('persists and restores assistant reasoning across chat saves', async () => {
    vi.mocked(apiPost)
      .mockResolvedValueOnce([
        { chat_metadata: {} },
        {
          name: 'Card',
          is_user: false,
          is_system: false,
          mes: '最终回答',
          extra: { aibar: { keep: true, reasoning: '先分析线索再回答' } },
        },
      ])
      .mockResolvedValueOnce({})

    const loaded = await fetchChat('Card', 'chat', 'card.png')
    expect(loaded.messages[0]?.reasoning).toBe('先分析线索再回答')

    loaded.messages[0]!.reasoning = '更新后的思考过程'
    await saveChat('Card', 'chat', 'card.png', loaded.messages, loaded.metadata, loaded.serverHeader)

    const saveBody = vi.mocked(apiPost).mock.calls[1]?.[1] as {
      chat: Array<Record<string, unknown>>
    }
    expect(saveBody.chat[1]).toEqual(expect.objectContaining({
      extra: expect.objectContaining({
        aibar: expect.objectContaining({
          keep: true,
          reasoning: '更新后的思考过程',
        }),
      }),
    }))
  })

  it('omits duplicate mes and swipes from serverData in memory while preserving bookmarks on save', async () => {
    vi.mocked(apiPost)
      .mockResolvedValueOnce([
        { chat_metadata: {} },
        {
          name: 'Card',
          is_user: false,
          mes: '很长的正文',
          swipes: ['很长的正文', '候选二'],
          swipe_id: 0,
          extra: { aibar: { bookmarked: true } },
        },
      ])
      .mockResolvedValueOnce({})

    const loaded = await fetchChat('Card', 'chat', 'card.png')
    expect(loaded.messages[0]?.bookmarked).toBe(true)
    expect(loaded.messages[0]?.serverData).not.toHaveProperty('mes')
    expect(loaded.messages[0]?.serverData).not.toHaveProperty('swipes')

    await saveChat('Card', 'chat', 'card.png', loaded.messages, loaded.metadata, loaded.serverHeader)
    const saveBody = vi.mocked(apiPost).mock.calls[1]?.[1] as {
      chat: Array<Record<string, unknown>>
    }
    expect(saveBody.chat[1]).toEqual(expect.objectContaining({
      mes: '很长的正文',
      swipes: ['很长的正文', '候选二'],
      extra: expect.objectContaining({
        aibar: expect.objectContaining({ bookmarked: true }),
      }),
    }))
  })
})
