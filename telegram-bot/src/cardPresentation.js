import { compile } from 'html-to-text';
import { analyzeCharacterRuntime } from '../../shared/characterRuntime.mjs';

const convertHtml = compile({
  wordwrap: false,
  preserveNewlines: true,
  selectors: [
    ...['script', 'style', 'iframe', 'object', 'embed', 'svg', 'canvas', 'template', 'input', 'button', 'select', 'textarea'].map(selector => ({ selector, format: 'skip' })),
    { selector: 'img', format: 'skip' },
    { selector: 'a', format: 'safeLink' },
    { selector: 'h1', options: { uppercase: false } },
    { selector: 'h2', options: { uppercase: false } },
  ],
  formatters: {
    safeLink(element, walk, builder) {
      walk(element.children, builder);
      try {
        const url = new URL(element.attribs?.href || '');
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) builder.addInline(` (${url.href})`);
      } catch { /* Relative and executable links have no useful TG destination. */ }
    },
  },
});

// 仅生成显示文本，不修改存档，也不执行或加载卡片中的资源。
export function telegramText(value) {
  let text = String(value || '');
  text = text.replace(/```(html?|css|javascript|js|typescript|ts|vue|jsx|tsx)\b[^\n]*\n([\s\S]*?)(?:```|$)/gi,
    (_, language, body) => /^html?$/i.test(language) ? convertHtml(body) : '');
  text = text.replace(/<(?:UpdateVariable|StatusPlaceHolder|think|thinking)\b[^>]*>[\s\S]*?(?:<\/(?:UpdateVariable|StatusPlaceHolder|think|thinking)>|$)/gi, '');
  if (/<\/?[a-z][\w-]*(?:\s[^>]*|\s*\/?)>/i.test(text)) text = convertHtml(text);
  return text.replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function analyzeTelegramCard(character) {
  const analysis = analyzeCharacterRuntime(character);
  // Bot 没有世界书触发器；基础世界书可由 AIBAR 网页执行，高级能力由 ST 执行。
  const requiresWeb = analysis.requiresCompatibility || analysis.worldBookEntries > 0;
  return { ...analysis, requiresWeb };
}

export function normalizePublicUrl(value) {
  if (!String(value || '').trim()) return '';
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error('AIBAR 网页地址必须是 HTTPS URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('AIBAR 网页地址必须使用 HTTPS，且不包含账号、查询参数或 # 路由');
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/`;
  return url.toString();
}

export function createWebChatLink(publicUrl, handle, avatar, chat = '') {
  const base = normalizePublicUrl(publicUrl);
  if (!base || !handle || !avatar) return '';
  const url = new URL(base);
  const query = new URLSearchParams({ account: handle });
  if (chat) query.set('chat', chat.replace(/\.jsonl$/i, ''));
  url.hash = `/telegram/chat/${encodeURIComponent(avatar)}?${query}`;
  return url.toString();
}

export function webChatMessage(character, session, config, analysis = analyzeTelegramCard(character)) {
  const url = createWebChatLink(config.publicUrl, config.stUserHandle, character.avatar, session.chatFile);
  const lines = [
    `「${telegramText(character.name) || '当前角色'}」${analysis.requiresWeb ? '需要在网页中继续。' : '可以在网页中继续。'}`,
    analysis.requiresWeb ? `所需能力：${analysis.capabilities.map(item => item.label).join('、')}` : '',
    session.chatFile ? `聊天：${session.chatFile}` : '在网页中选择开场并开始聊天。',
    url ? `请在网页登录 AIBAR 账号 ${config.stUserHandle}，即可接续这份聊天。` : '请管理员在 Telegram Bot 设置中填写 AIBAR 网页地址，再发送 /web。',
  ].filter(Boolean);
  return {
    text: lines.join('\n'),
    ...(url ? { reply_markup: { inline_keyboard: [[{ text: analysis.requiresWeb ? '打开交互界面' : '在网页中继续', url }]] } } : {}),
  };
}
