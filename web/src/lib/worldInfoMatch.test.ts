import { describe, expect, it } from 'vitest'
import type { Character, WorldInfoEntry } from '@/api/types'
import { getMatchedWorldInfo, renderMatchedWorldInfo, traceMatchedWorldInfo } from './worldInfoMatch'

function entry(overrides: Partial<WorldInfoEntry>): WorldInfoEntry {
  return {
    key: ['primary'],
    content: 'matched',
    ...overrides,
  }
}

describe('renderMatchedWorldInfo', () => {
  it('implements all four secondary-key logic modes', () => {
    const scan = 'primary alpha'
    const entries = [
      entry({ content: 'and-any', keysecondary: ['alpha', 'beta'], selectiveLogic: 0 }),
      entry({ content: 'not-all', keysecondary: ['alpha', 'beta'], selectiveLogic: 1 }),
      entry({ content: 'not-any', keysecondary: ['beta', 'gamma'], selectiveLogic: 2 }),
      entry({ content: 'and-all', keysecondary: ['primary', 'alpha'], selectiveLogic: 3 }),
      entry({ content: 'blocked-not-any', keysecondary: ['alpha'], selectiveLogic: 2 }),
      entry({ content: 'blocked-and-all', keysecondary: ['alpha', 'beta'], selectiveLogic: 3 }),
    ]

    expect(renderMatchedWorldInfo(entries, scan, 10_000).split('\n\n')).toEqual([
      'and-any',
      'not-all',
      'not-any',
      'and-all',
    ])
  })

  it('sorts by descending order and lets ignoreBudget entries bypass the budget', () => {
    const entries = [
      entry({ content: 'low', order: 1 }),
      entry({ content: 'highest', order: 30 }),
      entry({ content: 'too-large', order: 20 }),
      entry({ content: 'always-include', order: 10, ignoreBudget: true }),
    ]

    expect(renderMatchedWorldInfo(entries, 'primary', 8)).toBe('highest\n\nalways-include')
  })

  it('matches a basic embedded Tavern Card world book without an external world file', async () => {
    const result = await getMatchedWorldInfo('', {
      name: 'Harbor guide',
      avatar: 'harbor.png',
      data: {
        name: 'Harbor guide',
        character_book: {
          entries: [{
            keys: ['harbor'],
            content: 'The harbor closes at midnight.',
            insertion_order: 10,
            enabled: true,
            extensions: { probability: 100, useProbability: true, depth: 4, position: 0 },
          }],
        },
      },
    }, [])

    expect(result).toBe('The harbor closes at midnight.')
  })

  it('skips unsafe nested-quantifier custom regex keys instead of hanging the main thread', () => {
    const entries = [
      entry({ key: ['/(a+)+$/'], content: 'unsafe-redos' }),
      entry({ key: ['/harbor\\s+gate/i'], content: 'safe-regex' }),
    ]
    const result = renderMatchedWorldInfo(entries, `${'a'.repeat(40)}! harbor gate`)
    expect(result).toBe('safe-regex')
  })

  it('honors case_sensitive on entry and extensions', () => {
    const entries = [
      entry({ key: ['SecretKey'], content: 'strict-match', case_sensitive: true }),
      entry({ key: ['GuildTag'], content: 'ext-strict', extensions: { case_sensitive: true } }),
      entry({ key: ['GuildTag'], content: 'insensitive-match' }),
    ]
    expect(renderMatchedWorldInfo(entries, 'secretkey guildtag')).toBe('insensitive-match')
    expect(renderMatchedWorldInfo(entries, 'SecretKey GuildTag')).toBe('strict-match\n\next-strict\n\ninsensitive-match')
  })

  it('prevents self-triggering on character description unless entry explicitly opts in, and prioritizes latest message hits', async () => {
    const card: Character = {
      name: '艾琳',
      avatar: 'eilin.png',
      data: {
        name: '艾琳',
        description: '她曾在北境雪原与银月骑士团并肩作战。',
        character_book: {
          entries: [
            {
              comment: '雪原设定',
              keys: ['北境雪原'],
              content: '不该因角色自身描述而每轮误触发的雪原词条。',
              insertion_order: 90,
            },
            {
              comment: '骑士团设定（显式扫描描述）',
              keys: ['银月骑士团'],
              content: '骑士团徽记为白银弯月。',
              insertion_order: 80,
              extensions: { match_character_description: true },
            },
            {
              comment: '酒馆密道',
              keys: ['密道'],
              content: '吧台下方藏着通往港口的密道。',
              insertion_order: 10,
            },
          ],
        },
      },
    }

    const trace = await traceMatchedWorldInfo(
      '',
      card,
      [{ role: 'user', content: '我们去查查酒馆的密道吧。' }],
      26,
    )

    // 雪原词条未开启 match_character_description，不会在万字人设上自触发
    expect(trace.matchedEntries.map((e) => e.comment)).not.toContain('雪原设定')
    // 最新一轮用户消息命中的「酒馆密道」即使 order 较低，也优先获得预算注入，而静态描述命中被预算裁剪
    expect(trace.matchedEntries[0]).toMatchObject({
      comment: '酒馆密道',
      matchedByKey: '密道',
      matchedLatest: true,
      included: true,
    })
    expect(trace.matchedEntries[1]).toMatchObject({
      comment: '骑士团设定（显式扫描描述）',
      included: false,
    })
    expect(trace.renderedText).toBe('吧台下方藏着通往港口的密道。')
  })
})
