function asFiniteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return undefined
  }
  if (typeof value === 'string' && !value.trim()) return undefined
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : undefined
}

function analyzeBook(book) {
  const entries = Object.values(asRecord(book).entries || {});
  const requiresCompatibility = entries.some(value => {
    const entry = asRecord(value);
    const ext = asRecord(entry.extensions);
    const position = asFiniteNumber(ext.position);
    const probability = asFiniteNumber(ext.probability);
    const entryPosition = entry.position;
    return (ext.useProbability === true && probability !== undefined && probability < 100)
      || (typeof ext.group === 'string' && Boolean(ext.group.trim()))
      || ext.group_override === true
      || (position !== undefined && ![0, 1].includes(position))
      || (entryPosition !== undefined && entryPosition !== null && entryPosition !== '' && ![0, 1, 'before_char', 'after_char'].includes(entryPosition));
  });
  return { entryCount: entries.length, requiresCompatibility };
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {}
}

function countCollection(value) {
  if (Array.isArray(value)) return value.length
  if (value && typeof value === 'object') return Object.keys(value).length
  return 0
}

function serializeForDetection(value) {
  try {
    return JSON.stringify(value) || ''
  } catch {
    return ''
  }
}

/**
 * AIBAR deliberately keeps its native runtime text-only. Cards that depend on
 * SillyTavern lifecycle hooks are handed to the existing ST runtime instead of
 * partially emulating those hooks and silently producing incorrect state.
 */
export function analyzeCharacterRuntime(character) {
  const data = { ...asRecord(character), ...asRecord(character?.data) }
  const extensions = asRecord(data.extensions)
  const characterBook = analyzeBook(data.character_book)
  const worldBookEntries = characterBook.entryCount
  const regexScripts = countCollection(extensions.regex_scripts)
  const tavernHelper = asRecord(extensions.tavern_helper)
  const helperScripts = countCollection(tavernHelper.scripts)
  const depthPrompt = asRecord(extensions.depth_prompt)
  const depthPromptText = typeof depthPrompt.prompt === 'string' ? depthPrompt.prompt.trim() : ''

  const promptAndRenderedText = serializeForDetection({
    first_mes: data.first_mes,
    alternate_greetings: data.alternate_greetings,
    mes_example: data.mes_example,
    system_prompt: data.system_prompt,
    post_history_instructions: data.post_history_instructions,
    extensions: data.extensions,
  })
  const templateAndCodeText = serializeForDetection({
    description: data.description,
    personality: data.personality,
    scenario: data.scenario,
    first_mes: data.first_mes,
    alternate_greetings: data.alternate_greetings,
    mes_example: data.mes_example,
    system_prompt: data.system_prompt,
    post_history_instructions: data.post_history_instructions,
    character_book: data.character_book,
    extensions: data.extensions,
  })
  const hasInteractiveHtml = /<(?:iframe|script|button|form|input|select|textarea|canvas|audio|video)\b/i.test(promptAndRenderedText)
  const hasEventHandler = /\bon[a-z]+\s*=|javascript\s*:/i.test(promptAndRenderedText)
  const hasAdvancedTemplate = /<%[=-]?[\s\S]*?%>/.test(templateAndCodeText)
  const usesMvu = /(?:^|[^a-z])mvu(?:[^a-z]|$)|stat_data|message_variables/i.test(promptAndRenderedText)
  const usesRemoteCode = (
    /(?:import\s*\(|<script\b[^>]*\bsrc\s*=|https?:\/\/[^\s"']+\.(?:m?js|ts)(?:[?#][^\s"']*)?)/i
      .test(promptAndRenderedText)
  )

  const capabilities = []
  if (worldBookEntries) {
    capabilities.push({
      id: 'world-book',
      label: characterBook.requiresCompatibility ? '高级内嵌世界书' : '内嵌世界书',
      count: worldBookEntries,
    })
  }
  if (regexScripts) capabilities.push({ id: 'regex', label: '角色正则', count: regexScripts })
  if (helperScripts) capabilities.push({ id: 'tavern-helper', label: 'TavernHelper 脚本', count: helperScripts })
  if (depthPromptText) capabilities.push({ id: 'depth-prompt', label: '深度提示词' })
  if (hasInteractiveHtml || hasEventHandler) capabilities.push({ id: 'interactive-html', label: '交互式 HTML / iframe' })
  if (hasAdvancedTemplate) capabilities.push({ id: 'template', label: 'ST 模板表达式' })
  if (usesMvu) capabilities.push({ id: 'mvu', label: 'MVU 变量运行时' })

  const requiresCompatibility = Boolean(
    characterBook.requiresCompatibility
    || regexScripts
    || helperScripts
    || depthPromptText
    || hasInteractiveHtml
    || hasEventHandler
    || usesMvu
    || hasAdvancedTemplate,
  )

  const hasLocalExecutableRisk = Boolean(
    helperScripts
    || regexScripts
    || hasInteractiveHtml
    || hasEventHandler,
  )

  return {
    runtime: requiresCompatibility ? 'st-compat' : 'aibar',
    requiresCompatibility,
    risk: usesRemoteCode ? 'remote-code' : hasLocalExecutableRisk ? 'local-scripts' : 'content',
    capabilities,
    worldBookEntries,
    regexScripts,
    helperScripts,
    usesRemoteCode,
  }
}
