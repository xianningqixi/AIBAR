import { describe, expect, it } from 'vitest'
import {
  buildInstallInputFromDraft,
  createAdourSampleDraft,
  extractFengyueAppId,
  parsePastedSourceMaterial,
  parseScriptMigrationDraft,
  sanitizeExternalSourceUrl,
  stripHtmlCodeFencesFromOpening,
} from './scriptMigration'

describe('scriptMigration', () => {
  it('剥除包裹 <details> 折叠块的 html/markdown 代码围栏，避免聊天显示源码', () => {
    const fenced = '```html\n## 亚朵大厅\n<details open><summary>林绵绵</summary><p>简介</p></details>\n```'
    expect(stripHtmlCodeFencesFromOpening(fenced)).toBe(
      '## 亚朵大厅\n<details open><summary>林绵绵</summary><p>简介</p></details>',
    )
  })

  it('提取风月 URL 中的 UUID appId 并清理敏感查询参数', () => {
    const url = 'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a?token=secret&ranking=daily_rank#top'
    expect(extractFengyueAppId(url)).toBe('1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a')
    expect(sanitizeExternalSourceUrl(url)).toBe(
      'https://aigirlfriend.baby/zh/explore/installed/1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a?ranking=daily_rank',
    )
  })

  it('识别浏览器提取脚本复制的只读来源资料 JSON', () => {
    const pasted = JSON.stringify({
      provider: 'fengyue',
      appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
      sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple&auth=dropme',
      title: '亚朵｜双人互动大厅',
      tags: ['现代都市', '多角色'],
      rawNotes: '大厅包含林绵绵与李梦琪两位常驻联系人。',
    })
    const parsed = parsePastedSourceMaterial(pasted)
    expect(parsed).toEqual({
      appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
      sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
      title: '亚朵｜双人互动大厅',
      tags: ['现代都市', '多角色'],
      rawNotes: '大厅包含林绵绵与李梦琪两位常驻联系人。',
    })
  })

  it('将 LLM 返回的四件套 JSON 规范化并兼容 SillyTavern 字典型世界书 entries', () => {
    const llmReply = JSON.stringify({
      hostCharacter: {
        name: '雾港大厅-剧情主持人',
        description: '主持多角色互动与导演指令。',
        tags: '悬疑，多角色',
      },
      world: {
        name: '雾港｜世界书',
        entries: {
          '0': { comment: '全局｜规则', content: '常驻全局规则', constant: true, disable: false, key: [] },
          '1': { comment: '人物｜苏晚晴', content: '角色设定，加载不等于登场', constant: false, disable: false, key: ['苏晚晴', '晚晴'] },
        },
      },
      mods: [
        { name: '雾港｜摘要', description: '状态摘要', position: 'system_append', content: '每轮末尾输出四栏摘要' },
      ],
      story: {
        title: '雾港委托大厅',
        summary: '多角色悬疑委托剧本',
        tags: ['悬疑', '互动大厅'],
        scenario: '初始零接触状态',
        openingUserMessage: '',
        openingAssistantMessage: '```html\n<details open><summary>大厅</summary><p>苏晚晴</p></details>\n```',
        systemAppend: '支持【导演】【修订】',
      },
    })

    const draft = parseScriptMigrationDraft(llmReply, {
      structureMode: 'full_bundle',
      contentTone: 'original_adult',
    })
    expect(draft.worldEnabled).toBe(true)
    expect(draft.worldEntries).toHaveLength(2)
    expect(draft.worldEntries[1]?.key).toEqual(['苏晚晴', '晚晴'])
    expect(draft.storyOpeningAssistantMessage).toBe('<details open><summary>大厅</summary><p>苏晚晴</p></details>')

    const installPayload = buildInstallInputFromDraft(draft, {
      hostMode: 'create',
      publishToCommunity: true,
      source: {
        sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
        appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
      },
    })
    expect(installPayload.publishToCommunity).toBe(true)
    expect(installPayload.externalSource?.appId).toBe('1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a')
    expect(installPayload.world?.name).toBe('雾港｜世界书')
    expect(installPayload.mods).toHaveLength(1)
  })

  it('内置亚朵样例支持切换完整四件套与轻量无世界书模板', () => {
    const full = createAdourSampleDraft({ structureMode: 'full_bundle', contentTone: 'campus_daily' })
    expect(full.worldEnabled).toBe(true)
    expect(full.worldEntries.length).toBeGreaterThanOrEqual(6)
    expect(full.storyOpeningAssistantMessage).toContain('<details open>')

    const light = createAdourSampleDraft({ structureMode: 'lightweight_story', contentTone: 'original_adult' })
    expect(light.worldEnabled).toBe(false)
    expect(light.worldEntries).toHaveLength(0)
    expect(light.storyOpeningUserMessage.length).toBeGreaterThan(0)
  })
})
