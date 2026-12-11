import type { Character, ChatMessage, ModelProfile } from '@/api/types'
import { buildChatCompletionPayload } from './buildPayload'
import { parseJsonObject } from './llmJson'

export interface ReplyDraftOption {
  id: string
  title: string
  direction: string
  message: string
}

const REPLY_CONTEXT_MESSAGES = 32
// 拟回复用的采样覆盖：直接叠加到 profile 上，这样才会真正进入请求体
const REPLY_DRAFT_OVERRIDES = {
  temperature: 0.85,
  topP: 0.95,
  maxTokens: 1800,
  presencePenalty: 0.2,
  frequencyPenalty: 0.1,
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function formatTranscript(messages: ChatMessage[], userName: string, characterName: string): string {
  return messages
    .slice(-REPLY_CONTEXT_MESSAGES)
    .map((message, index) => {
      const content = message.content.trim()
      if (!content) return ''
      const speaker =
        message.role === 'assistant'
          ? characterName
          : message.role === 'system'
            ? '系统'
            : userName
      return `${index + 1}. ${speaker}：${content}`
    })
    .filter(Boolean)
    .join('\n\n')
}

export function buildReplyDraftPayload(
  profile: ModelProfile,
  character: Character,
  messages: ChatMessage[],
  options: {
    userName: string
    personaDescription?: string
    memorySummary?: string
    worldInfoText?: string
    userNote?: string
  },
): Record<string, unknown> {
  const characterContext = {
    name: character.name,
    description: character.description || character.data?.description || '',
    personality: character.personality || character.data?.personality || '',
    scenario: character.scenario || character.data?.scenario || '',
  }
  const transcript = formatTranscript(messages, options.userName, character.name || '角色')
  const systemPrompt = [
    '你是 AIBAR 的玩家回复导演，负责帮用户在角色扮演聊天中拟定下一条“用户消息”。',
    '只站在用户/玩家一侧写回复，不要替角色继续说话，也不要写角色接下来的反应。',
    '生成 5 个明显不同的剧情推进方向：可以包含安抚关系、主动调查、制造冲突、坦白/试探、反差转折等，但要根据当前剧情自然调整。',
    '每个选项都要包含一个短标题、一个方向说明、以及一条可直接发送但仍方便用户编辑的回复。',
    '回复要能推动剧情，不要只是寒暄；保持自然口语，通常 1 到 3 句。',
    '只返回 JSON，不要 Markdown，不要解释。',
    'JSON schema: {"options":[{"title":"","direction":"","message":""}]}',
  ].join('\n')
  const userPrompt = [
    '角色设定：',
    JSON.stringify(characterContext, null, 2),
    '',
    `用户名称：${options.userName}`,
    options.personaDescription ? `用户身份：${options.personaDescription}` : '',
    options.memorySummary ? `长期记忆 / 背景信息：\n${options.memorySummary}` : '',
    options.worldInfoText ? `世界书命中信息：\n${options.worldInfoText}` : '',
    options.userNote ? `用户已有想法或想让你参考的方向：\n${options.userNote}` : '',
    '',
    `最近对话：\n${transcript || '暂无对话，请基于角色设定给出开局回复方向。'}`,
  ].filter(Boolean).join('\n')

  return buildChatCompletionPayload(
    { ...profile, ...REPLY_DRAFT_OVERRIDES },
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    character,
    options.userName,
  )
}

export function parseReplyDraftOptions(text: string): ReplyDraftOption[] {
  const raw = parseJsonObject<{ options?: unknown }>(text)
  const list = Array.isArray(raw.options) ? raw.options : []

  // 先过滤空消息再编号，保证 id 与展示位置连续对应
  return list
    .map((item) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {}
      return {
        title: asString(record.title),
        direction: asString(record.direction),
        message: asString(record.message),
      }
    })
    .filter((option) => option.message)
    .slice(0, 5)
    .map((option, index) => ({
      id: `reply-${index + 1}`,
      title: option.title || `方向 ${index + 1}`,
      direction: option.direction,
      message: option.message,
    }))
}

export function buildActionSuggestionsPayload(
  profile: ModelProfile,
  character: Character,
  messages: ChatMessage[],
  options: {
    userName: string
    personaDescription?: string
    sessionGuide?: string
  },
): Record<string, unknown> {
  const recentTurns = messages.slice(-8)
  const transcript = formatTranscript(recentTurns, options.userName, character.name || '角色')
  const systemPrompt = [
    '你是角色扮演下一步行动灵感助手。请根据最近 4 轮对话，站在玩家视角给出 3 条简短、差异鲜明的下一步行动或台词建议。',
    '只返回一个 JSON 字符串数组，格式如：["动作或台词1", "动作或台词2", "动作或台词3"]。',
    '每条建议控制在 12 到 45 个字，可直接作为玩家下一句输入发送，不要包含序号或任何额外解释。',
  ].join('\n')
  const userPrompt = [
    `角色：${character.name || '角色'}`,
    character.scenario || character.data?.scenario ? `场景：${(character.scenario || character.data?.scenario || '').slice(0, 400)}` : '',
    options.personaDescription ? `玩家身份：${options.personaDescription.slice(0, 240)}` : '',
    options.sessionGuide ? `本局剧情指引：${options.sessionGuide.slice(0, 300)}` : '',
    `最近对话：\n${transcript || (character.data?.first_mes || '故事刚开始')}`,
  ].filter(Boolean).join('\n\n')

  const payload = buildChatCompletionPayload(
    {
      ...profile,
      temperature: 0.85,
      maxTokens: 500,
    },
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    character,
    options.userName,
  )
  payload.aibar_purpose = 'reply_draft'
  return payload
}

export function parseActionSuggestions(text: string): string[] {
  const raw = String(text || '').trim()
  if (!raw) return []

  const stripped = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  const arrStart = stripped.indexOf('[')
  const arrEnd = stripped.lastIndexOf(']')
  if (arrStart !== -1 && arrEnd > arrStart) {
    try {
      const parsed = JSON.parse(stripped.slice(arrStart, arrEnd + 1)) as unknown
      if (Array.isArray(parsed)) {
        const items = parsed
          .map((item) => {
            if (typeof item === 'string') return item.trim()
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>
              return asString(rec.message || rec.text || rec.action || rec.title)
            }
            return ''
          })
          .filter(Boolean)
          .slice(0, 3)
        if (items.length) return items
      }
    } catch {
      // Fallback to object or line splitting below
    }
  }

  try {
    const obj = parseJsonObject<Record<string, unknown>>(stripped)
    const list = Array.isArray(obj.suggestions)
      ? obj.suggestions
      : Array.isArray(obj.actions)
        ? obj.actions
        : Array.isArray(obj.options)
          ? obj.options
          : []
    const items = list
      .map((item) => typeof item === 'string' ? item.trim() : asString((item as Record<string, unknown>)?.message || (item as Record<string, unknown>)?.text))
      .filter(Boolean)
      .slice(0, 3)
    if (items.length) return items
  } catch {
    // Fallback to line splitting
  }

  return stripped
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').replace(/^["「]|["」]$/g, '').trim())
    .filter((line) => line.length >= 2 && !line.startsWith('[') && !line.startsWith('{') && !line.startsWith(']'))
    .slice(0, 3)
}
