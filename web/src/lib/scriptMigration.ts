import type { Character, ModelProfile } from '@/api/types'
import type { CommunityModPosition } from '@/api/community'
import type {
  ScriptBundleExternalSource,
  ScriptBundleInstallInput,
  ScriptBundleModInput,
  ScriptBundleWorldEntryInput,
} from '@/api/scriptBundles'
import { buildChatCompletionPayload } from './buildPayload'
import { parseJsonObject } from './llmJson'

export type ScriptStructureMode = 'full_bundle' | 'lightweight_story'
export type ScriptContentTone = 'original_adult' | 'campus_daily'

export interface ScriptMigrationPreset {
  structureMode: ScriptStructureMode
  contentTone: ScriptContentTone
}

export interface ScriptSourceMaterial {
  title: string
  sourceUrl: string
  appId: string
  authorName: string
  tags: string[]
  rawNotes: string
}

export interface EditableScriptBundleDraft {
  hostName: string
  hostDescription: string
  hostSystemPrompt: string
  hostPostHistoryInstructions: string
  hostMesExample: string
  hostTags: string[]
  worldEnabled: boolean
  worldName: string
  worldEntries: ScriptBundleWorldEntryInput[]
  mods: ScriptBundleModInput[]
  storyTitle: string
  storySummary: string
  storyTags: string[]
  storyScenario: string
  storyOpeningUserMessage: string
  storyOpeningAssistantMessage: string
  storySystemAppend: string
}

export const DEFAULT_SCRIPT_HOST_RULES = '你担任主持人和共同编剧，描写环境，扮演非玩家角色。玩家发出台词或行动时，演出人物的回应，把下一项决定留给玩家。玩家说“让她……”“跳到……”或使用【导演】时，照指定的人物、地点、事件与结果直接写下一幕。玩家说“改成……”或使用【修订】时，只替换点名的事实，保留同一场景的其他条件，之后沿用修订版。不要把创作指令写成角色听到的台词。'

export const DEFAULT_SUMMARY_MOD_CONTENT = '每次故事或菜单回复结束后另起一段，写【场景摘要】，下一行写「时间／地点｜…」，再写「在场｜…」「已确认｜…」「待办｜…」。四项均以本轮结束时为准，未知写未定，无待办写无。翻资料、拟消息、拟邀约本身不改变关系或预约。区分讲述中已发生的事和可选下一步。用户修订的细节覆盖旧版，保留其他已确认事实。只保留一个摘要，避免复述上一段。待办只写尚待处理的具体动作；已取消或已完成的事项归入查询记录或正文，无需再列在待办。'

/**
 * 纯前端只读提取代码：在浏览器控制台运行即可把当前可见的标题、标签与正文整理为 JSON 复制到剪贴板。
 * 严格不访问 document.cookie、localStorage、sessionStorage 或任何网络凭据。
 */
export const READONLY_PAGE_CAPTURE_SNIPPET = `(() => {
  const url = new URL(location.href);
  url.hash = '';
  const uuidMatch = url.pathname.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  const title = (document.querySelector('h1, h2')?.textContent || document.title || '').trim();
  const tags = [...new Set([...document.querySelectorAll('[class*="tag"], [class*="badge"], [class*="chip"]')]
    .map((el) => (el.textContent || '').trim())
    .filter((t) => t.length >= 2 && t.length <= 16))].slice(0, 12);
  const bodyText = (document.querySelector('main')?.innerText || document.body?.innerText || '')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim()
    .slice(0, 18000);
  const payload = JSON.stringify({
    provider: 'fengyue',
    appId: uuidMatch ? uuidMatch[0] : '',
    sourceUrl: url.origin + url.pathname,
    title,
    tags,
    rawNotes: bodyText,
  }, null, 2);
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(payload).then(() => console.info('已复制可见剧本资料 JSON 到剪贴板'));
  }
  return payload;
})();`

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asStringArray(value: unknown, maxItems = 16): string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => asString(item)).filter(Boolean))].slice(0, maxItems)
  }
  if (typeof value === 'string') {
    return [...new Set(
      value
        .split(/[,，、\n]/)
        .map((item) => item.trim())
        .filter(Boolean),
    )].slice(0, maxItems)
  }
  return []
}

function normalizePosition(value: unknown): CommunityModPosition {
  const raw = asString(value)
  if (raw === 'system_prepend' || raw === 'user_suffix') return raw
  return 'system_append'
}

/**
 * 防止模型把 <details> 折叠菜单包在 ```html 或 ```markdown 代码围栏中（AIBAR 聊天会把带围栏的 HTML 渲染为源码文本）。
 */
export function stripHtmlCodeFencesFromOpening(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  // 整段被单个 ```html / ```markdown / ``` 包裹且内部含 <details> 时，直接剥除最外层围栏
  const outerFence = trimmed.match(/^```(?:html|markdown|md|xml)?\s*\n([\s\S]*?)\n```$/i)
  if (outerFence && /<details[\s>]/i.test(outerFence[1])) {
    return outerFence[1].trim()
  }
  // 局部 ```html ... <details> ... ``` 代码块同样解开围栏保留原生折叠块
  return trimmed.replace(/```(?:html|markdown|md|xml)?\s*\n([\s\S]*?<details[\s\S]*?<\/details>[\s\S]*?)\n```/gi, (_m, inner: string) => inner.trim())
}

export function extractFengyueAppId(urlOrText: string): string {
  const text = urlOrText.trim()
  if (!text) return ''
  const uuidMatch = text.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)
  if (uuidMatch) return uuidMatch[0].toLowerCase()
  try {
    const parsed = new URL(text)
    const segments = parsed.pathname.split('/').filter(Boolean)
    const appsIdx = segments.findIndex((seg) => seg === 'apps' || seg === 'installed')
    if (appsIdx >= 0 && segments[appsIdx + 1] && /^[A-Za-z0-9._:-]{4,120}$/.test(segments[appsIdx + 1])) {
      return segments[appsIdx + 1]
    }
  } catch {
    // 非 URL 文本忽略
  }
  return ''
}

export function sanitizeExternalSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return ''
    parsed.hash = ''
    const allowed = new Set(['ranking', 'display', 'id', 'tab'])
    for (const key of [...parsed.searchParams.keys()]) {
      if (!allowed.has(key)) parsed.searchParams.delete(key)
    }
    return parsed.toString()
  } catch {
    return ''
  }
}

/**
 * 解析用户粘贴的文本或提取脚本 JSON：若粘贴的是提取器 JSON，自动回填标题、URL、appId、标签与正文笔记。
 */
export function parsePastedSourceMaterial(rawInput: string): Partial<ScriptSourceMaterial> | null {
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    // 如果已经是完整剧本安装包 JSON（包含 story 对象），交由整包 JSON 导入逻辑处理
    if (parsed.story && typeof parsed.story === 'object') return null
    const sourceUrl = sanitizeExternalSourceUrl(asString(parsed.sourceUrl || parsed.url))
    const appId = asString(parsed.appId || parsed.id) || extractFengyueAppId(sourceUrl)
    const title = asString(parsed.title || parsed.name)
    const authorName = asString(parsed.authorName || parsed.author)
    const tags = asStringArray(parsed.tags)
    const rawNotes = asString(parsed.rawNotes || parsed.notes || parsed.description || parsed.bodyText)
    if (!title && !rawNotes && !sourceUrl) return null
    return {
      ...(title ? { title } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(appId ? { appId } : {}),
      ...(authorName ? { authorName } : {}),
      ...(tags.length ? { tags } : {}),
      ...(rawNotes ? { rawNotes } : {}),
    }
  } catch {
    return null
  }
}

export function createEmptyScriptDraft(preset: ScriptMigrationPreset): EditableScriptBundleDraft {
  return {
    hostName: '互动剧本-剧情主持人',
    hostDescription: DEFAULT_SCRIPT_HOST_RULES,
    hostSystemPrompt: '',
    hostPostHistoryInstructions: '',
    hostMesExample: '<START>\n{{user}}: 问她周六下午有没有空。\n{{char}}: 她翻了翻日程本，抬眼看向你：“周六两点之后我有空，你想去哪？”\n<START>\n{{user}}: 【导演】跳到周六下午三点，她已经推门走进书店。\n{{char}}: 门后的风铃轻响，她收起雨伞走进书店二楼，目光很快落在了你的桌边。',
    hostTags: ['互动剧本', '主持人'],
    worldEnabled: preset.structureMode === 'full_bundle',
    worldName: '未命名剧本｜世界书',
    worldEntries: preset.structureMode === 'full_bundle'
      ? [
        {
          comment: '全局｜世界与玩法规则',
          content: '定义大厅各功能入口边界；浏览资料与拟定草稿不改变实际关系；玩家【导演】【修订】指令优先作为本局剧情事实。',
          constant: true,
          disable: false,
          key: [],
          order: 100,
        },
      ]
      : [],
    mods: [
      {
        name: '剧本｜场景摘要',
        description: '每轮正文后显示时间地点、在场人物、已确认约定与待办，支持导演修订。',
        position: 'system_append',
        content: DEFAULT_SUMMARY_MOD_CONTENT,
      },
      {
        name: '剧本｜人物与文风',
        description: preset.contentTone === 'original_adult'
          ? '区分多角色口吻，保留原版成人向张力并遵守成年自愿边界。'
          : '区分多角色口吻，采用克制细腻的成年日常对白。',
        position: 'system_append',
        content: preset.contentTone === 'original_adult'
          ? '各角色保持截然不同的说话节奏与关注点，避免套用同一种腔调、无缘由的崇拜或绝望。所有登场角色均为18岁以上成年人，互动建立在明确自愿、可随时退出之上；保留成人向情感张力、关系推进与氛围描写，用户发出【导演】或【修订】指令时按指定走向落笔。'
          : '各角色保持截然不同的说话节奏与关注点，用具体动作与短对白表达差异，避免套用同一种腔调、无缘由的崇拜或绝望。用户指定剧情走向时执行，让人物以各自方式回应。写非露骨的成年日常互动。',
      },
    ],
    storyTitle: '',
    storySummary: '',
    storyTags: ['互动剧本', '多角色', '导演模式'],
    storyScenario: '',
    storyOpeningUserMessage: '',
    storyOpeningAssistantMessage: '',
    storySystemAppend: '',
  }
}

export function createAdourSampleMaterial(): ScriptSourceMaterial {
  return {
    title: '亚朵｜双人互动大厅',
    sourceUrl: 'https://aifuck.cc/zh/explore/apps?ranking=daily_rank&display=simple',
    appId: '1ad4e5fd-7d79-4dd4-a3f3-d9581110c81a',
    authorName: 'AI 风月迁移示例',
    tags: ['现代都市', '多角色', '互动大厅', '导演模式'],
    rawNotes: [
      '原版观察记录（六个主入口 + 两位核心人物）：',
      '1. 大厅与人物详情：',
      '   - 林绵绵（19岁，汉语言文学大一）：拘谨慢热，喜欢散文阅读与文字整理，家里突发经济压力，想找不耽误课表的兼职或周末活动。',
      '   - 李梦琪（20岁，舞蹈专业大二）：自信直接，重视仪表与专业评价，日常有排练与彩排安排，讨厌敷衍夸奖。',
      '2. 消息：可给指定联系人发私信，或按联系人查询本局收发记录。',
      '3. 定制：可先拟定活动草稿（对象/时间/地点/事项）暂不发送，或拟八项新人物草稿。',
      '4. 预约/订单：新局从零接触、零预约开始，区分待答复与已确认，取消一人安排不影响另一人。',
      '5. 更新/玩法：支持普通行动、【导演】直接指定下一幕结果、【修订】只替换点名事实。',
      '6. 我的：按人物汇总当前联系进度、已确认约定和待办事项。',
    ].join('\n'),
  }
}

export function createAdourSampleDraft(preset: ScriptMigrationPreset): EditableScriptBundleDraft {
  const isAdult = preset.contentTone === 'original_adult'
  const isFull = preset.structureMode === 'full_bundle'

  const storyTitle = isAdult ? '亚朵大厅：都市陪伴养成计划' : '亚朵｜双人互动大厅'
  const storySummary = isAdult
    ? '在成年实名陪伴平台亚朵浏览公开档案、发起私聊与邀约，自由推进多角色关系升级，支持【导演】指定情节与【修订】局部改写。'
    : '从两张联系人卡开始。和林绵绵聊读书会，或去看李梦琪彩排。你可以扮演自己，也可以直接指定下一幕、改写刚才的情节。每轮回复末尾可查看场景摘要。'

  const openingMenu = isFull
    ? [
      `## ${isAdult ? '亚朵 · 都市陪伴互动大厅' : '亚朵 · 双人互动大厅'}`,
      '',
      '周末，想和谁碰个面？点开资料或菜单，把喜欢的一句复制到聊天框，也可以自己写。',
      '',
      '<details open><summary>大厅 · 两位联系人</summary><details><summary>林绵绵 · 19 岁 · 汉语言文学</summary><p>她把书签夹进散文集，又翻回刚才那一页。她想参加周末活动，但得先看一眼课表。</p><p><strong>私聊</strong>　给林绵绵发消息：你最近读到过想分享的一篇短文吗？</p><p><strong>邀约</strong>　帮我拟一份邀请林绵绵周末到书店见面的草稿，先别发送。</p></details><details><summary>李梦琪 · 20 岁 · 舞蹈</summary><p>她把彩排录影停在转身的那一拍。说起舞步，她总能很快指出哪里还差一点。</p><p><strong>私聊</strong>　给李梦琪发消息：你排练的那段转身是怎么练的？</p><p><strong>邀约</strong>　邀请李梦琪周日下午两点在排练厅看彩排，等她回复。</p></details></details>',
      '',
      '<details><summary>消息 · 写给一个人</summary><p>在聊天框写「给林绵绵发消息：……」，或「给李梦琪发消息：……」。想翻记录时，发「按联系人列出本局已经收发的消息」。</p></details>',
      '',
      '<details><summary>定制 · 活动与人物草稿</summary><p>把括号换成你的想法再发出：「拟一个活动草稿。我想邀请〔人物〕在〔时间〕到〔地点〕一起〔做什么〕，先给我看草稿。」</p><p>想试做人物时，发「拟一个人物草稿：姓名〔〕、外貌〔〕、身份〔〕、背景〔〕、性格〔〕、人际关系〔〕、兴趣与边界〔〕、特殊设定〔〕。暂不登场」。</p></details>',
      '',
      '<details><summary>预约 · 查约或改期</summary><p>发「列出本局的预约，区分待答复和已确认」，或「我想把和林绵绵的约改到周日，请先问她是否方便」。</p></details>',
      '',
      '<details><summary>更新 · 导演与修订玩法</summary><p>直接写「【导演】跳到周六下午三点，林绵绵已经到了书店，从她进门写起」。要改上一幕，可以写「【修订】把见面地点改为排练厅，时间和人物不变」。</p></details>',
      '',
      '<details><summary>我的 · 本局进度</summary><p>发「按人物列出本局联系情况、已确认约定和待办」。每轮正文后的场景摘要也会显示最新进度。</p></details>',
      '',
      '**【场景摘要】**　亚朵大厅 · 两位联系人均未联系 · 暂无预约',
    ].join('\n')
    : [
      '亚朵首页刷新，两条推荐档案并排亮起：',
      '',
      '【人物目录】',
      '1. 林绵绵 · 19岁 · 汉语言文学：慢热细致，公开标签：阅读、安静、周末兼职。',
      '2. 李梦琪 · 20岁 · 舞蹈专业：自信直接，公开标签：彩排、穿搭、高品质约会。',
      '',
      '所有档案均标注“成年实名”。你可以查看某人资料、发私信、发起邀约，或随时用【导演】【修订】直接掌控剧情走向。',
    ].join('\n')

  return {
    hostName: '亚朵小故事-剧情主持人',
    hostDescription: DEFAULT_SCRIPT_HOST_RULES,
    hostSystemPrompt: '',
    hostPostHistoryInstructions: '',
    hostMesExample: '<START>\n{{user}}: 给林绵绵发消息：周末有空一起去书店吗？\n{{char}}: 手机屏幕亮起，林绵绵隔了一会儿才发来回复：“那个……可以先告诉我大概几点吗？我想核对一下选修课表。”\n<START>\n{{user}}: 【导演】周六下午三点，李梦琪已经如约来到排练厅。\n{{char}}: 推开排练厅的门，李梦琪正站在落地镜前活动脚腕，从镜子里瞥见你后扬了扬下巴：“挺准时嘛，先坐那边等我热完身。”',
    hostTags: ['互动剧本', '主持人', '多角色'],
    worldEnabled: isFull,
    worldName: '亚朵｜大厅与人物',
    worldEntries: isFull
      ? [
        {
          comment: '全局｜亚朵大厅',
          content: '亚朵是虚构的都市成年社交与邀约平台。大厅公开浏览；消息用于与选定对象交流；定制允许玩家拟定活动或人物草稿；预约记录区分待答复、已确认、已取消和已完成；我的显示本存档进度。初始联系人为林绵绵、李梦琪。查看资料、准备草稿不改变本局关系；导演已指定的结果和修订优先作为剧情事实。',
          constant: true,
          disable: false,
          key: [],
          order: 100,
        },
        {
          comment: '目录｜两位联系人',
          content: '林绵绵，19岁汉语言文学专业，喜欢阅读与文字整理。李梦琪，20岁舞蹈专业，重视排练与体面安排。仅介绍公开内容，点击或提及姓名不等于人物在同一场景。',
          constant: false,
          disable: false,
          key: ['大厅', '人物目录', '联系人', '人物列表'],
          order: 100,
        },
        {
          comment: '人物｜林绵绵',
          content: '【人物】林绵绵，19岁成年大学生，汉语言文学专业。初次交流拘谨轻声，面临一定经济压力，希望兼顾学业。遇到邀约会先确认具体事项与时间是否冲突；耐心尊重会让她逐步敞开心扉。资料被加载不代表她已经登场；示例台词不算实际发生过的对话。',
          constant: false,
          disable: false,
          key: ['林绵绵', '绵绵'],
          order: 100,
        },
        {
          comment: '人物｜李梦琪',
          content: '【人物】李梦琪，20岁成年大学生，舞蹈专业。自信直接，重视仪表与专业评价，有固定排练日程。面对邀约会直接确认内容、时间、地点；真诚具体的专业欣赏能赢得好感。资料被加载不代表她已经登场；示例台词不算实际发生过的对话。',
          constant: false,
          disable: false,
          key: ['李梦琪', '梦琪'],
          order: 100,
        },
        {
          comment: '流程｜消息与预约',
          content: '一次邀请只属于一个对象，按人分别记录待答复与已确认安排；取消或改期一人不影响另一人的预约。导演明确指定变更事实时，下一条摘要直接同步该修订。',
          constant: false,
          disable: false,
          key: ['消息', '预约', '邀请', '改期', '取消', '已确认'],
          order: 100,
        },
        {
          comment: '场景｜书店与排练厅',
          content: '书店可围绕挑选短文、安静交谈展开；舞蹈排练厅排练前留有热身与走位互动。进入某地点不会使另一位未约定的联系人自动在场。',
          constant: false,
          disable: false,
          key: ['书店', '读书会', '排练厅', '彩排'],
          order: 100,
        },
      ]
      : [],
    mods: [
      {
        name: '亚朵｜场景摘要',
        description: '每轮正文后显示场景、人物与约定，支持导演修订。',
        position: 'system_append',
        content: DEFAULT_SUMMARY_MOD_CONTENT,
      },
      {
        name: '亚朵｜人物与文风',
        description: isAdult
          ? '两位联系人保持独立口吻，保留成人向陪伴张力与合规自愿底线。'
          : '两位联系人保持自己的声音，采用克制的日常对白。',
        position: 'system_append',
        content: isAdult
          ? '林绵绵慢热细腻，李梦琪直接干练；用具体动作与对白体现性格反差，避免千篇一律的腔调。所有角色均为18岁以上成年人，关系推进建立在双方明确同意、可随时退出之上；私人隐情随约会与信任逐步揭示，支持玩家随时用【导演】【修订】推进关系。'
          : '林绵绵慢热，常从手头的小事或书里的一句话说起；李梦琪直接，遇到安排会先确认时间和地点。用具体动作和短对白表达差异，避免套用同一种腔调、无缘由的崇拜或绝望。用户指定剧情走向时执行，让人物以各自的方式回应。写非露骨的成年校园日常。',
      },
    ],
    storyTitle,
    storySummary,
    storyTags: isAdult
      ? ['现代都市', '成人向', '多角色', '互动叙事', '导演模式']
      : ['校园日常', '多角色', '导演模式', '互动大厅'],
    storyScenario: isAdult
      ? '现代都市虚构成年陪伴社交平台亚朵，所有登场角色均年满18岁。新局玩家刚进入大厅，与林绵绵、李梦琪均零接触、零预约。可浏览公开资料、私信、拟草稿、发起约会并推进关系升级；真实进度以本局聊天消息与最新修订为准。'
      : '这是虚构的成年校园社交故事。初始位置是亚朵大厅，玩家与林绵绵、李梦琪均未联系，无已发送的消息或预约。大厅可查看人物公开资料，消息可联系个人，定制可拟活动或人物草稿，预约可查改约，更新为玩法说明，我的可查本局进度。真实进度以本条聊天中的已发送消息和最新修订为准。',
    storyOpeningUserMessage: isFull ? '' : '我打开亚朵大厅，先看看今天的推荐联系人。',
    storyOpeningAssistantMessage: openingMenu,
    storySystemAppend: isAdult
      ? '所有可互动角色均为18岁以上成年人，禁止未成年、强迫、非自愿及违法内容。普通输入推进当前互动；问资料只答公开档案，私密背景随信任逐步解锁。用户写“让……”“跳到……”“改成……”或【导演】【修订】时视为创作指令，直接从指定结果落笔并同步摘要。私聊只出现对应联系人，一人邀约变动不影响他人。回复使用简体中文，不要重复输出网页 HTML 标签代码。'
      : '普通输入直接推进当前动作；问资料只答公开资料。用户说“让……”“跳到……”“改成……”或写【导演】【修订】时视为创作指令，直接从指定结果落笔，修订只覆盖指出的事实并更新摘要。普通邀约需双方确认；用户已设定的结果可直接成立。私聊只出现相应联系人，拟稿不算发送。回复使用简体中文纯文本，不重复输出网页代码。只写非露骨的成年校园日常、活动协作与相互自愿的交往。',
  }
}

export function buildScriptMigrationPayload(
  profile: ModelProfile,
  source: ScriptSourceMaterial,
  preset: ScriptMigrationPreset,
): Record<string, unknown> {
  const helperCharacter: Character = {
    name: 'AIBAR 剧本迁移架构师',
    avatar: 'assistant',
    data: { name: 'AIBAR 剧本迁移架构师' },
  }

  const toneDirective = preset.contentTone === 'original_adult'
    ? '【尺度策略：保留原版成人向设定】保留原剧本的成年情感/陪伴/欲望张力、关系推进节奏与角色隐藏设定；必须明确限定所有角色年满18岁且关系建立在自愿可退出基础上，严禁任何未成年或违法元素。'
    : '【尺度策略：日常温和化改写】将原剧本中可能存在的露骨身体描写、付费包养或数值交易改写为非露骨的成年校园/都市日常交往、活动协商与“兴趣与边界”档案，注重细腻性格差异与生活化对白。'

  const structureDirective = preset.structureMode === 'full_bundle'
    ? [
      '【结构策略：完整四件套 + 原生 <details> 折叠大厅】',
      '1. hostCharacter：创建「<剧本名>-剧情主持人」，description 写明主持人与共同编剧职责（区分玩家普通行动、【导演】指定结果、【修订】局部事实替换，绝不把导演指令当成角色听到的台词）。',
      '2. world：拆分为独立世界书条目（1 条 constant=true 的「全局｜...」常驻规则；1 条「目录｜...」关键词条目；每位主要人物独立 1 条「人物｜姓名」关键词条目，包含姓名/成年年龄/外貌/公开表现/背景目标/行为逻辑/表达示例，且末尾必须注明“资料被加载不代表人物已经登场；示例台词不算实际发生过的对话”；以及「流程｜...」「场景｜...」关键词条目）。',
      '3. mods：生成 2 条 position="system_append" 的提示词 MOD——第一条为「场景摘要」（每轮末尾输出【场景摘要】四栏：时间／地点、在场、已确认、待办），第二条为「人物与文风」（约束各角色差异化口吻与上述尺度策略）。',
      '4. story：openingUserMessage 留空字符串；openingAssistantMessage 使用 Markdown 标题 + 原生无代码围栏的 <details open><summary>...</summary>...</details> 嵌套折叠块（严禁外包 ```html 代码围栏！），把原站主入口（如大厅人物卡含可复制的<strong>私聊</strong>与<strong>邀约</strong>示例句、消息、定制、预约/状态、导演与修订玩法说明、本局进度查询）做成可点开折叠面板，并在末尾附一行初始 **【场景摘要】**。scenario 必须设定为新局初始零接触、零历史记录状态。',
    ].join('\n')
    : [
      '【结构策略：轻量单故事卡版（无独立世界书）】',
      '1. hostCharacter：创建「<剧本名>-剧情主持人」，负责多角色扮演与【导演】【修订】指令响应。',
      '2. world：设为 null（不生成独立世界书，核心人物公开档案与关系线索浓缩进 story.openingAssistantMessage 与 story.scenario）。',
      '3. mods：生成 1 到 2 条 position="system_append" 的精简提示词 MOD（控制人物口吻反差、避免跳出角色解释及上述尺度策略）。',
      '4. story：给出一句自然的 openingUserMessage（玩家打开大厅/进入场景的第一句），openingAssistantMessage 直接给出清晰的人物目录/可互动入口文本（无需复杂多层 HTML），并在 systemAppend 写明【人物目录】【当前进度】【导演】【修订】规则。',
    ].join('\n')

  const systemPrompt = [
    '你是 AIBAR 资深互动剧本迁移架构师，专门将 AI 风月（aifuck.cc）等平台的在线互动应用/多角色剧本，无损重构为 AIBAR 可直接开局试玩的资源包。',
    '只输出一个合法的 JSON 对象，不要使用 Markdown 代码块包裹整个 JSON，不要输出任何额外解释文字。',
    toneDirective,
    structureDirective,
    '严格遵循以下 JSON Schema：',
    JSON.stringify({
      hostCharacter: {
        name: '剧本名-剧情主持人',
        description: '',
        system_prompt: '',
        post_history_instructions: '',
        mes_example: '',
        tags: ['互动剧本', '主持人'],
      },
      world: preset.structureMode === 'full_bundle'
        ? {
          name: '剧本名｜世界书',
          entries: [
            { comment: '全局｜规则', content: '', constant: true, disable: false, key: [] },
            { comment: '人物｜角色名', content: '', constant: false, disable: false, key: ['角色全名', '简称'] },
          ],
        }
        : null,
      mods: [
        { name: '剧本名｜场景摘要', description: '', position: 'system_append', content: '' },
      ],
      story: {
        title: '',
        summary: '',
        tags: ['互动剧本', '多角色'],
        scenario: '',
        openingUserMessage: '',
        openingAssistantMessage: '',
        systemAppend: '',
      },
    }),
  ].join('\n\n')

  const userPrompt = [
    source.title ? `原剧本标题：${source.title}` : '',
    source.authorName ? `原作者：${source.authorName}` : '',
    source.sourceUrl ? `来源链接：${source.sourceUrl}` : '',
    source.tags.length ? `原标签：${source.tags.join('、')}` : '',
    '观察到的原站界面结构、人物资料与玩法说明：',
    source.rawNotes || '（仅提供了标题与标签，请据此补全合理的互动大厅、2-3位鲜明成年角色档案及完整玩法入口）',
  ].filter(Boolean).join('\n\n')

  return buildChatCompletionPayload(
    {
      ...profile,
      maxTokens: Math.max(2800, Math.min(profile.maxTokens || 4096, 8192)),
    },
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    helperCharacter,
  )
}

function normalizeWorldEntriesFromUnknown(rawEntries: unknown): ScriptBundleWorldEntryInput[] {
  let list: unknown[] = []
  if (Array.isArray(rawEntries)) {
    list = rawEntries
  } else if (rawEntries && typeof rawEntries === 'object') {
    const dict = rawEntries as Record<string, unknown>
    list = Object.keys(dict)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => dict[k])
  }
  return list
    .map((item, idx): ScriptBundleWorldEntryInput | null => {
      const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      const content = asString(rec.content)
      if (!content) return null
      return {
        comment: asString(rec.comment) || `条目 ${idx + 1}`,
        content,
        constant: Boolean(rec.constant),
        disable: Boolean(rec.disable),
        key: asStringArray(rec.key ?? rec.keys, 32),
        order: Number.isFinite(Number(rec.order)) ? Number(rec.order) : 100,
      }
    })
    .filter((entry): entry is ScriptBundleWorldEntryInput => entry !== null)
}

export function parseScriptMigrationDraft(
  llmText: string,
  preset: ScriptMigrationPreset,
  fallbackTitle = '',
): EditableScriptBundleDraft {
  const raw = parseJsonObject<Record<string, unknown>>(llmText)
  const fallback = createEmptyScriptDraft(preset)

  const rawHost = raw.hostCharacter && typeof raw.hostCharacter === 'object'
    ? (raw.hostCharacter as Record<string, unknown>)
    : {}
  const rawStory = raw.story && typeof raw.story === 'object'
    ? (raw.story as Record<string, unknown>)
    : {}
  const rawWorld = raw.world && typeof raw.world === 'object'
    ? (raw.world as Record<string, unknown>)
    : null
  const rawMods = Array.isArray(raw.mods) ? raw.mods : []

  const storyTitle = asString(rawStory.title) || fallbackTitle || '未命名互动剧本'
  const worldEntries = rawWorld ? normalizeWorldEntriesFromUnknown(rawWorld.entries) : []
  const worldEnabled = preset.structureMode === 'full_bundle' && worldEntries.length > 0

  const parsedMods: ScriptBundleModInput[] = rawMods
    .map((item, idx): ScriptBundleModInput | null => {
      const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      const content = asString(rec.content)
      if (!content) return null
      return {
        name: asString(rec.name) || `${storyTitle}｜规则 ${idx + 1}`,
        description: asString(rec.description),
        position: normalizePosition(rec.position),
        content,
      }
    })
    .filter((mod): mod is ScriptBundleModInput => mod !== null)

  return {
    hostName: asString(rawHost.name) || `${storyTitle}-剧情主持人`,
    hostDescription: asString(rawHost.description) || fallback.hostDescription,
    hostSystemPrompt: asString(rawHost.system_prompt ?? rawHost.systemPrompt),
    hostPostHistoryInstructions: asString(rawHost.post_history_instructions ?? rawHost.postHistoryInstructions),
    hostMesExample: asString(rawHost.mes_example ?? rawHost.mesExample) || fallback.hostMesExample,
    hostTags: asStringArray(rawHost.tags).length ? asStringArray(rawHost.tags) : fallback.hostTags,
    worldEnabled,
    worldName: asString(rawWorld?.name) || `${storyTitle}｜世界书`,
    worldEntries: worldEnabled ? worldEntries : [],
    mods: parsedMods.length ? parsedMods : fallback.mods,
    storyTitle,
    storySummary: asString(rawStory.summary),
    storyTags: asStringArray(rawStory.tags).length ? asStringArray(rawStory.tags) : fallback.storyTags,
    storyScenario: asString(rawStory.scenario),
    storyOpeningUserMessage: asString(rawStory.openingUserMessage ?? rawStory.opening_user_message),
    storyOpeningAssistantMessage: stripHtmlCodeFencesFromOpening(
      asString(rawStory.openingAssistantMessage ?? rawStory.opening_assistant_message),
    ),
    storySystemAppend: asString(rawStory.systemAppend ?? rawStory.system_append),
  }
}

export function buildInstallInputFromDraft(
  draft: EditableScriptBundleDraft,
  options: {
    hostMode: 'create' | 'reuse'
    existingAvatar?: string
    coverDataUrl?: string
    publishToCommunity?: boolean
    versionNote?: string
    source?: Partial<ScriptSourceMaterial>
  },
): ScriptBundleInstallInput {
  const cleanUrl = sanitizeExternalSourceUrl(options.source?.sourceUrl || '')
  const appId = (options.source?.appId || '').trim() || extractFengyueAppId(options.source?.sourceUrl || '')
  const externalSource: ScriptBundleExternalSource | null = (appId || cleanUrl)
    ? {
      provider: 'fengyue',
      ...(appId ? { appId } : {}),
      ...(cleanUrl ? { sourceUrl: cleanUrl } : {}),
      ...(draft.storyTitle.trim() ? { title: draft.storyTitle.trim() } : {}),
      ...(options.source?.authorName?.trim() ? { authorName: options.source.authorName.trim() } : {}),
    }
    : null

  const validWorldEntries = draft.worldEntries.filter((entry) => entry.content.trim().length > 0)
  const validMods = draft.mods.filter((mod) => mod.content.trim().length > 0)

  return {
    publishToCommunity: Boolean(options.publishToCommunity),
    versionNote: options.versionNote?.trim() || '从互动剧本搬运工坊导入',
    externalSource,
    hostCharacter: options.hostMode === 'reuse'
      ? {
        mode: 'reuse',
        existingAvatar: (options.existingAvatar || '').trim(),
      }
      : {
        mode: 'create',
        name: draft.hostName.trim() || `${draft.storyTitle.trim() || '互动剧本'}-剧情主持人`,
        description: draft.hostDescription.trim() || DEFAULT_SCRIPT_HOST_RULES,
        system_prompt: draft.hostSystemPrompt.trim(),
        post_history_instructions: draft.hostPostHistoryInstructions.trim(),
        mes_example: draft.hostMesExample.trim(),
        tags: draft.hostTags,
        ...(options.coverDataUrl ? { coverDataUrl: options.coverDataUrl } : {}),
      },
    world: draft.worldEnabled && validWorldEntries.length
      ? {
        name: draft.worldName.trim() || `${draft.storyTitle.trim() || '互动剧本'}｜世界书`,
        entries: validWorldEntries,
      }
      : null,
    mods: validMods,
    story: {
      title: draft.storyTitle.trim(),
      summary: draft.storySummary.trim(),
      tags: draft.storyTags,
      scenario: draft.storyScenario.trim(),
      openingUserMessage: draft.storyOpeningUserMessage.trim(),
      openingAssistantMessage: stripHtmlCodeFencesFromOpening(draft.storyOpeningAssistantMessage),
      systemAppend: draft.storySystemAppend.trim(),
      ...(options.hostMode === 'reuse' && options.coverDataUrl ? { coverDataUrl: options.coverDataUrl } : {}),
    },
  }
}

export function importDraftFromBundleJson(rawJson: string): EditableScriptBundleDraft {
  const parsed = parseJsonObject<Record<string, unknown>>(rawJson)
  return parseScriptMigrationDraft(
    JSON.stringify(parsed),
    {
      structureMode: parsed.world ? 'full_bundle' : 'lightweight_story',
      contentTone: 'original_adult',
    },
  )
}
