// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { Character } from '@/api/types'
import { analyzeCharacterRuntime } from '@/lib/characterRuntime'
import CharacterDetailDialog from './CharacterDetailDialog.vue'

enableAutoUnmount(afterEach)

const card: Character = {
  name: '雾海', avatar: 'fog.png',
  browse_summary: '在雾海港口寻找失踪的船长。\n' + '与伙伴探索古老航线。'.repeat(40) + '终点是灯塔。',
  description: '内部运行规则，不可用作介绍',
  tags: ['探索', '奇幻', '多路线', '经营', '群像'],
  data: {
    name: '雾海', creator: '航海者', character_version: '2.1',
    creator_notes: '<p>作者的完整说明 &amp; 开局建议</p><script>alert("do-not-run")</script><img src=x onerror=alert(1)>',
    first_mes: '<html><script>cardRuntime()</script></html>',
  },
}

function render(overrides: Record<string, unknown> = {}) {
  return mount(CharacterDetailDialog, {
    props: { modelValue: true, character: card, analysis: analyzeCharacterRuntime(card), ...overrides },
    global: { stubs: { teleport: true } },
  })
}

it('兼容卡先展示完整介绍和全部标签，作者说明只渲染文本，确认后才发起进入', async () => {
  const wrapper = render()
  expect(wrapper.get('[data-testid="character-introduction"]').text()).toBe(card.browse_summary)
  for (const tag of card.tags!) expect(wrapper.text()).toContain(tag)
  expect(wrapper.text()).toContain('航海者')
  expect(wrapper.text()).toContain('2.1')
  expect(wrapper.text()).toContain('作者的完整说明 & 开局建议')
  expect(wrapper.text()).toContain('兼容运行说明')
  expect(wrapper.text()).not.toContain('内部运行规则')
  expect(wrapper.text()).not.toContain('do-not-run')
  expect(wrapper.find('[onerror]').exists()).toBe(false)
  expect(wrapper.find('script').exists()).toBe(false)
  expect(wrapper.emitted('start')).toBeUndefined()
  await wrapper.findAll('button').find(button => button.text() === '确认并进入 ST 兼容模式')!.trigger('click')
  expect(wrapper.emitted('start')).toHaveLength(1)
})

it('详情读取期间可先看简介；失败时保留介绍并允许重试，不能启动不完整的卡', async () => {
  const wrapper = render({ loading: true, analysis: null, character: { ...card, shallow: true, data: undefined } })
  expect(wrapper.get('[data-testid="character-introduction"]').text()).toBe(card.browse_summary)
  const start = wrapper.findAll('button').find(button => button.text() === '正在读取卡片…')!
  expect(start.attributes('disabled')).toBeDefined()
  await start.trigger('click')
  expect(wrapper.emitted('start')).toBeUndefined()
  await wrapper.setProps({ loading: false, error: '读取失败，请重试' })
  expect(wrapper.get('[role="alert"]').text()).toBe('读取失败，请重试')
  await wrapper.findAll('button').find(button => button.text() === '重新读取')!.trigger('click')
  expect(wrapper.emitted('retry')).toHaveLength(1)
  expect(wrapper.emitted('start')).toBeUndefined()
})

it('普通卡通过选择开局继续；缺失简介时不会展示原始模型设定', async () => {
  const native = { ...card, browse_summary: '', data: { name: card.name, first_mes: '欢迎来到雾海。' } }
  const wrapper = render({ character: native, analysis: analyzeCharacterRuntime(native) })
  expect(wrapper.text()).toContain('暂无故事简介')
  expect(wrapper.text()).not.toContain('内部运行规则')
  expect(wrapper.text()).not.toContain('兼容运行说明')
  await wrapper.findAll('button').find(button => button.text() === '返回探索')!.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  expect(wrapper.emitted('start')).toBeUndefined()
  await wrapper.findAll('button').find(button => button.text() === '选择开局')!.trigger('click')
  expect(wrapper.emitted('start')).toHaveLength(1)
})

it('已有历史对话时优先提供继续上次对话并保留新建对话入口', async () => {
  const native = { ...card, browse_summary: '', data: { name: card.name, first_mes: '欢迎来到雾海。' } }
  const latestChat = { file_name: 'fog - 20261208.jsonl', avatar: 'fog.png', last_mes: Date.now() - 60_000 }
  const wrapper = render({
    character: native,
    analysis: analyzeCharacterRuntime(native),
    latestChat,
    chatCount: 3,
  })
  expect(wrapper.text()).toContain('已有 3 段对话')
  await wrapper.findAll('button').find(button => button.text() === '继续上次对话')!.trigger('click')
  expect(wrapper.emitted('resume')).toEqual([[latestChat]])
  await wrapper.findAll('button').find(button => button.text() === '新建对话')!.trigger('click')
  expect(wrapper.emitted('start')).toHaveLength(1)
})

it('展示历史会话记录面板（超过 6 条支持展开）并支持按行精确恢复存档与左右方向键翻卡', async () => {
  const native = { ...card, browse_summary: '', data: { name: card.name, first_mes: '欢迎来到雾海。' } }
  const sessions = Array.from({ length: 8 }, (_, idx) => ({
    avatar: idx === 2 ? 'fog-copy.png' : 'fog.png',
    file_name: `session-${idx + 1}.jsonl`,
    file_id: `session-${idx + 1}`,
    chat_items: (idx + 1) * 4,
    mes: `历史消息预览 ${idx + 1}`,
    last_mes: 1_700_000_000_000 - idx * 60_000,
  }))
  const wrapper = render({
    character: native,
    analysis: analyzeCharacterRuntime(native),
    sessions,
    hasPrev: true,
    hasNext: true,
  })

  const panel = wrapper.get('[data-testid="character-session-history"]')
  expect(panel.text()).toContain('历史会话记录')
  expect(panel.text()).toContain('展开全部 8 条历史会话')

  const rowContinueBtns = panel.findAll('button').filter(btn => btn.text() === '继续')
  expect(rowContinueBtns).toHaveLength(6)
  await rowContinueBtns[2]!.trigger('click')
  expect(wrapper.emitted('resume')?.[0]?.[0]).toMatchObject({
    avatar: 'fog-copy.png',
    file_id: 'session-3',
  })

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  expect(wrapper.emitted('prev')).toHaveLength(1)
  expect(wrapper.emitted('next')).toHaveLength(1)
})
