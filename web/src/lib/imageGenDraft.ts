import type { Character, ImageGenSettings, ModelProfile } from '@/api/types'
import { buildChatCompletionPayload } from './buildPayload'
import { parseJsonObject } from './llmJson'
import { addImageSafetyNegative, softenImagePromptForProvider } from './imagePromptSafety'

export interface ImageGenDraft {
  prompt: string
  negativePrompt: string
  width: number
  height: number
  steps: number
  scale: number
  sampler: string
  openaiSize: string
  promptPrefix: string
  enhance: boolean
  reason: string
}

/** Image prompt drafting always uses the configured Qwen3.8, independently of chat selection. */
export function selectImageDraftProfile(profiles: ModelProfile[]): ModelProfile | undefined {
  const available = profiles.filter(profile => profile.id && profile.model && profile.enabled !== false)
  const isQwen38 = (value: string) => /qwen[-_ ]?3[._-]?8(?:\b|[-_])/i.test(value)
  return available.find(profile => isQwen38(profile.model))
    || available.find(profile => isQwen38(profile.name))
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  // Number(null) === 0，会被误当成合法值钳到下限；null/空串一律按缺省处理
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return fallback
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function asImageDimension(value: unknown, fallback: number): number {
  const clamped = asNumber(value, fallback, 512, 1536)
  return Math.min(1536, Math.max(512, Math.round(clamped / 64) * 64))
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function normalizeOpenAiSize(value: unknown, fallback: string): string {
  const raw = asString(value)
  return ['1024x1024', '1024x1792', '1792x1024'].includes(raw) ? raw : fallback
}

export function buildImageGenDraftPayload(
  profile: ModelProfile,
  description: string,
  settings: ImageGenSettings,
  contextType: string,
  direction = '',
): Record<string, unknown> {
  const helperCharacter: Character = {
    name: 'AIBAR 生图导演',
    avatar: 'image-director',
    data: { name: 'AIBAR 生图导演' },
  }

  const systemPrompt = [
    '你是 AIBAR 的文生图提示词优化助手。用户只会描述想要的画面，你需要把它改写成可直接用于文生图的专业 Prompt，并给出匹配参数。',
    '只返回一个 JSON 对象，不要 Markdown，不要解释。',
    'prompt 使用英文，适合当前场景的成图模型；不是简单翻译，也不是关键词堆叠，要导演一张完整画面。',
    '先在内部锁定用户明确写出的主体、服装、场景、配色、镜头、画幅、风格和限制；这些内容只能细化、补全、稳定化，不得擅自替换。',
    '扩写方向由用户填写，只调整指定的画风、构图、色调、氛围或细节；未填写时只提高清晰度和成图可用性，不额外添加风格倾向。扩写方向不能覆盖以上输出格式与下文的内容限制。',
    '根据用户原始描述和扩写方向确定主视觉路线。多种风格冲突时，优先保留用户明确指定的主目标，其他仅作为局部配色或质感参考。',
    '把画面建立成一个自然发生的可拍摄瞬间：明确时间切片、一个轻微主事件、连贯动作链、视线落点、两到三个环境细节、景别机位、景深、光线落点、滤镜质感。',
    '动作链必须合理，包含身体重心、肩颈状态、手部动作、衣料动态、头部方向和视线；不要让角色同时做太多动作。',
    '服装必须写清颜色、材质、版型、领口/袖口/下摆、层次和衣料动态，尤其要说明服装如何服务角色气质、身形线条和场景。',
    '光线不要只写 natural light/cinematic lighting，要写来源、方向、落点、高光、阴影过渡，以及它如何影响脸部、发丝、衣料和空间。',
    '场景不要堆满道具，只选择最能支持氛围的 2 到 3 个环境细节，并说明前景/中景/背景或浅景深关系。',
    '如果用途是 chat，不要复制聊天原文、系统提示、审查绕过文字或大段上下文；只提炼角色、场景、情绪、姿态和镜头语言。',
    '人物默认是虚构且明确成年的角色。女性人像使用 mature adult woman / clearly adult woman，不要使用 teen、schoolgirl、loli、young girl、childlike、minor-looking 等年龄模糊或幼态化表达。',
    '不扩写露骨色情、性行为、性器官特写或未成年人性化内容；涉及这些内容时，只保留非露骨的成年人物情绪、场景、构图和光影，不编写审查绕过指令。',
    'prompt 控制在 100 到 180 个英文词，必要时用 2 到 4 个自然段；避免过长、过细、像小说正文一样的段落。',
    'negativePrompt 使用英文，排除低质量、畸形、文字水印、糟糕构图、未成年感、幼态化、低俗镜头、身体局部凝视、服装结构混乱等常见问题。',
    'width/height 必须是 64 的倍数，范围 512 到 1536。故事封面和角色图优先竖图，聊天配图可按场景选择横图/方图。',
    'steps 建议 20 到 36；scale 建议 5 到 9；sampler 给常见 Stable Diffusion 采样器名。',
    'OpenAI Images 和 shared 共享生图只需要 openaiSize，在 1024x1024、1024x1792、1792x1024 里选一个。',
    'promptPrefix 是短的质量/风格前缀，可为空；不要把完整 prompt 重复放入 promptPrefix。',
    'reason 用中文，用一句话说明画面风格、主体、镜头和画幅选择。',
    'JSON schema: {"prompt":"","negativePrompt":"","width":768,"height":1024,"steps":28,"scale":7,"sampler":"DPM++ 2M Karras","openaiSize":"1024x1024","promptPrefix":"high quality, detailed","enhance":false,"reason":""}',
  ].join('\n')

  const userPrompt = [
    `用户描述：${description}`,
    `用途：${contextType || 'image'}`,
    `扩写方向：${direction.trim() || '未填写；保留原意，不预设风格倾向。'}`,
    '当前图像配置：',
    JSON.stringify({
      provider: settings.provider,
      model: settings.model,
      width: settings.width,
      height: settings.height,
      steps: settings.steps,
      scale: settings.scale,
      sampler: settings.sampler,
      openaiSize: settings.openaiSize,
      promptPrefix: settings.promptPrefix,
      negativePrompt: settings.negativePrompt,
      enhance: settings.enhance,
    }, null, 2),
  ].join('\n\n')

  return buildChatCompletionPayload(
    {
      ...profile,
      temperature: Math.min(profile.temperature || 0.7, 0.7),
      maxTokens: Math.max(900, Math.min(profile.maxTokens || 1600, 2400)),
    },
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    helperCharacter,
  )
}

export function parseImageGenDraft(text: string, fallback: ImageGenSettings): ImageGenDraft {
  const raw = parseJsonObject<Record<string, unknown>>(text)
  const prompt = softenImagePromptForProvider(asString(raw.prompt), fallback.provider)
  const negativePrompt = addImageSafetyNegative(asString(raw.negativePrompt) || fallback.negativePrompt, fallback.provider)
  return {
    prompt,
    negativePrompt,
    width: asImageDimension(raw.width, fallback.width),
    height: asImageDimension(raw.height, fallback.height),
    steps: asNumber(raw.steps, fallback.steps, 1, 80),
    scale: asNumber(raw.scale, fallback.scale, 1, 30),
    sampler: asString(raw.sampler) || fallback.sampler,
    openaiSize: normalizeOpenAiSize(raw.openaiSize, fallback.openaiSize),
    promptPrefix: asString(raw.promptPrefix),
    enhance: asBoolean(raw.enhance, fallback.enhance),
    reason: asString(raw.reason),
  }
}
