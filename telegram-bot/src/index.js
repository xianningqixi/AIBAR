import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUsableAdminToken, pollingReadiness } from './runtimeConfig.js';
import { StClient, normalizeBaseUrl } from './stClient.js';
import { createRuntimeCoordinator, supervisePolling } from './runtimeLifecycle.js';
import {
  appendRuntimeUpdates,
  createEmptyRuntimeState,
  createRuntimeIdentity,
  getRuntimeStateUpdateProgress,
  loadRuntimeState,
  markRuntimeStateUpdateProcessed,
  runtimeStatePath,
  saveRuntimeState,
  setRuntimeStateUpdateProgress,
  settleRuntimeStateUpdate,
  telegramUpdateId,
} from './runtimeState.js';
import { analyzeTelegramCard, normalizePublicUrl, telegramText, webChatMessage } from './cardPresentation.js';
import { appendChatMessages, ChatConflictError, readChatSnapshot, replyForSnapshot } from './chatStorage.js';
import { createRetryingUpdateHandler, createUpdatePipeline, updateActor, updateChat } from './updatePipeline.js';
import { handleRegenerationCallback, regenerateReply, regenerationKeyboard, RegenerationUnavailableError } from './replyRegeneration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const envPath = path.join(rootDir, '.env');

const ENV_WRITE_ORDER = [
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_ALLOWED_USER_IDS',
  'ST_BASE_URL',
  'AIBAR_PUBLIC_URL',
  'ST_USER_HANDLE',
  'ST_USER_PASSWORD',
  'AIBAR_MODEL_PROFILE_ID',
  'AIBAR_MAX_COMPLETION_TOKENS',
  'POLL_TIMEOUT_SECONDS',
  'DATA_DIR',
  'ADMIN_HOST',
  'ADMIN_PORT',
  'ADMIN_TOKEN',
];
const MAX_PENDING_UPDATES = 200;
const MAX_UPDATE_ATTEMPTS = 5;
const POLLING_RESTART_DELAY_MS = 1000;

let config = loadConfig();
let statePath = '';
let state = createEmptyRuntimeState(createRuntimeIdentity(config.token, config.stUserHandle));
let st;
let adminServer;
let adminServerInfo = null;
let pollAbortController = null;
let runtimeAbortController = null;

const activeUsers = new Set();
const polling = {
  desired: false,
  running: false,
  promise: null,
  startedAt: '',
  stoppedAt: '',
  lastUpdateAt: '',
  lastError: '',
  bot: null,
};

const runtimeCoordinator = createRuntimeCoordinator({
  stop: stopPolling,
  reload: reloadRuntime,
  start: startPolling,
});

async function main() {
  reloadRuntime();
  startAdminServer();
  startPolling();
}

async function handleUpdate(update) {
  try {
    await dispatchUpdate(update);
  } catch (error) {
    if (!(error instanceof ChatConflictError) && !(error instanceof RegenerationUnavailableError)) throw error;
    await sendMessage(updateChat(update).id, error.message);
  }
}

async function dispatchUpdate(update) {
  if (update.callback_query) {
    return handleRegenerationCallback(update.callback_query, {
      isAllowed, getSession,
      async answer(text) {
        // 已排队的回调可能超过 Telegram 的确认时限，确认失败不应重新触发模型。
        await telegram('answerCallbackQuery', { callback_query_id: update.callback_query.id, text }).catch(error => {
          console.warn('Callback acknowledgement failed:', error.message);
        });
      },
      regenerate: (session, from, callbackData) => regenerateLastAnswer(session, from, update, callbackData),
    });
  }
  const message = update.message;
  if (!message?.chat || !message.from) return;

  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const text = String(message.text || '').trim();
  const updateId = telegramUpdateId(update);

  if (message.chat.type !== 'private') {
    await sendMessage(chatId, '当前版本只支持私聊。');
    return;
  }
  if (!isAllowed(userId)) {
    await sendMessage(chatId, '未授权使用这个 AIBAR bot。请把你的 Telegram 数字 ID 加入 TELEGRAM_ALLOWED_USER_IDS。');
    return;
  }
  if (!text) {
    await sendMessage(chatId, '当前版本只处理文字消息。');
    return;
  }

  const session = getSession(userId, chatId);
  if (text.startsWith('/')) {
    await handleCommand(text, session, message.from, update);
    return;
  }

  if (activeUsers.has(userId)) {
    await sendMessage(chatId, '上一条消息还在生成中，请稍等。');
    return;
  }

  activeUsers.add(userId);
  try {
    await handleChatText(text, session, message.from, update, updateId);
  } finally {
    activeUsers.delete(userId);
  }
}

async function handleCommand(text, session, from, update) {
  const [rawCommand, ...rest] = text.split(/\s+/);
  const command = rawCommand.split('@')[0].toLowerCase();
  const arg = rest.join(' ').trim();

  switch (command) {
    case '/start':
    case '/help':
      return sendHelp(session.chatId);
    case '/characters':
      return listCharacters(session);
    case '/use':
      return useCharacter(session, arg);
    case '/chats':
      return listChats(session);
    case '/recent':
      return listRecentChats(session);
    case '/resume':
      return resumeChat(session, arg);
    case '/history':
      return showHistory(session, arg);
    case '/retry':
      return retryLastUserMessage(session, from, update);
    case '/regenerate':
    case '/regen':
      return regenerateLastAnswer(session, from, update);
    case '/web':
      return openWebChat(session);
    case '/current':
      return showCurrent(session);
    case '/new':
      return newChat(session);
    case '/reset':
      delete state.sessions[session.userId];
      return sendMessage(session.chatId, '已清空 Telegram 会话绑定。发送 /characters 重新选择角色。');
    default:
      return sendMessage(session.chatId, '未知命令。发送 /help 查看可用命令。');
  }
}

async function sendHelp(chatId) {
  await sendMessage(chatId, [
    'AIBAR Telegram Bot',
    '',
    '/characters - 列出角色',
    '/use 1 - 选择角色，并接续该角色最近聊天',
    '/chats - 当前角色的聊天记录',
    '/recent - 最近全部聊天',
    '/resume 1 - 接续 /chats 或 /recent 里的聊天',
    '/history - 查看当前聊天最近几条',
    '/retry - 重试当前聊天最后一条用户消息',
    '/regenerate - 重新生成最后一条回答，保留旧版本',
    '/current - 当前角色和聊天',
    '/web - 打开当前角色的网页聊天/交互界面',
    '/new - 当前角色新开聊天',
    '/reset - 清空绑定',
    '',
    '选择角色后，直接发送文字就会开始聊天。',
  ].join('\n'));
}

async function listCharacters(session) {
  const characters = await st.post('/api/characters/all');
  const list = Array.isArray(characters) ? characters.filter((item) => item?.name && item?.avatar) : [];
  session.lastCharacters = list.slice(0, 30).map((item) => ({ name: telegramText(item.name), avatar: item.avatar, requiresWeb: analyzeTelegramCard(item).requiresWeb }));
  if (!session.lastCharacters.length) {
    await sendMessage(session.chatId, '角色库为空。请先在 AIBAR/ST 里导入或创建角色。');
    return;
  }
  const lines = session.lastCharacters.map((item, index) => `${index + 1}. ${item.name}${item.requiresWeb ? ' · 网页交互' : ''}`);
  await sendMessage(session.chatId, `选择角色：\n\n${lines.join('\n')}\n\n发送 /use 编号，例如 /use 1`);
}

async function useCharacter(session, arg) {
  if (!arg) {
    await sendMessage(session.chatId, '用法：/use 1。先发送 /characters 获取编号。');
    return;
  }
  let selected;
  const index = Number(arg);
  if (Number.isInteger(index) && index >= 1) {
    selected = session.lastCharacters?.[index - 1];
  }
  if (!selected) {
    const characters = await st.post('/api/characters/all');
    selected = (Array.isArray(characters) ? characters : []).find((item) => (
      item?.name === arg || item?.avatar === arg
    ));
  }
  if (!selected?.avatar) {
    await sendMessage(session.chatId, '没有找到这个角色。发送 /characters 重新查看列表。');
    return;
  }

  const character = await st.post('/api/characters/get', { avatar_url: selected.avatar });
  session.characterAvatar = character.avatar;
  session.characterName = character.name;
  const chats = await fetchCharacterChatEntries(character);
  if (chats.length) {
    const entry = chats[0];
    session.chatFile = normalizeChatFileName(entry.fileName);
    session.lastChats = chats.slice(0, 30);
    if (await requireWebChat(character, session)) return;
    await setDefaultCharacterChat(character.avatar, session.chatFile);
    await sendMessage(session.chatId, [
      `已选择：${character.name}`,
      `接续最近聊天：${entryTitle(entry)}`,
      '',
      '直接发消息即可继续。发送 /chats 可切换其他记录，/new 可新开聊天。',
    ].join('\n'));
    return;
  }

  session.chatFile = '';
  if (await requireWebChat(character, session)) return;
  session.chatFile = createChatName(character, 'Telegram');
  const greeting = await saveNewChat(character, session.chatFile, session.userId);
  await setDefaultCharacterChat(character.avatar, session.chatFile);
  await sendMessage(session.chatId, `已选择：${character.name}\n还没有历史聊天，已新建一条。现在可以直接发消息。`);
  if (greeting) await sendLongMessage(session.chatId, telegramText(greeting) || '开场包含交互内容，请发送 /web 查看。');
}

async function showCurrent(session) {
  if (!session.characterAvatar) {
    await sendMessage(session.chatId, '还没有选择角色。发送 /characters 开始。');
    return;
  }
  await sendMessage(session.chatId, [
    `当前角色：${session.characterName || session.characterAvatar}`,
    `聊天：${session.chatFile || '(未创建)'}`,
    `Web 同步：保存在 ST JSONL，可在 Web 聊天记录里继续打开`,
  ].join('\n'));
}

async function newChat(session) {
  if (!session.characterAvatar) {
    await sendMessage(session.chatId, '还没有选择角色。发送 /characters 开始。');
    return;
  }
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  session.characterName = character.name;
  session.chatFile = '';
  if (await requireWebChat(character, session)) return;
  session.chatFile = createChatName(character, 'Telegram');
  const greeting = await saveNewChat(character, session.chatFile, session.userId);
  await setDefaultCharacterChat(character.avatar, session.chatFile);
  await sendMessage(session.chatId, `已为 ${character.name} 新开聊天。Web 端也能在聊天记录里看到。`);
  if (greeting) await sendLongMessage(session.chatId, telegramText(greeting) || '开场包含交互内容，请发送 /web 查看。');
}

async function listChats(session) {
  if (!session.characterAvatar) {
    await sendMessage(session.chatId, '还没有选择角色。发送 /recent 查看最近全部聊天，或发送 /characters 选择角色。');
    return;
  }
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  session.characterName = character.name;
  const chats = await fetchCharacterChatEntries(character);
  session.lastChats = chats.slice(0, 30);
  if (!session.lastChats.length) {
    await sendMessage(session.chatId, `「${character.name}」还没有聊天记录。发送 /new 新建一条。`);
    return;
  }
  await sendMessage(session.chatId, [
    `「${character.name}」的聊天记录：`,
    '',
    ...formatChatEntryLines(session.lastChats),
    '',
    '发送 /resume 编号 接续，例如 /resume 1。',
  ].join('\n'));
}

async function listRecentChats(session) {
  const chats = await fetchRecentChatEntries();
  session.lastChats = chats.slice(0, 30);
  if (!session.lastChats.length) {
    await sendMessage(session.chatId, '还没有聊天记录。先在 Web 或 TG 里开始一段对话。');
    return;
  }
  await sendMessage(session.chatId, [
    '最近聊天记录：',
    '',
    ...formatChatEntryLines(session.lastChats),
    '',
    '发送 /resume 编号 接续，例如 /resume 1。',
  ].join('\n'));
}

async function resumeChat(session, arg) {
  const entry = await resolveChatEntry(session, arg);
  if (!entry) {
    await sendMessage(session.chatId, '没有找到这条聊天。先发送 /chats 或 /recent，再发送 /resume 编号。');
    return;
  }

  const avatar = entry.avatar || session.characterAvatar;
  if (!avatar) {
    await sendMessage(session.chatId, '这条聊天缺少角色头像信息，无法恢复。请先 /use 选择角色后再试。');
    return;
  }

  const character = await st.post('/api/characters/get', { avatar_url: avatar });
  session.characterAvatar = character.avatar;
  session.characterName = character.name;
  session.chatFile = normalizeChatFileName(entry.fileName);
  if (await requireWebChat(character, session)) return;
  await setDefaultCharacterChat(character.avatar, session.chatFile);

  const current = await fetchChatSafe(character, session.chatFile);
  await sendMessage(session.chatId, [
    `已接续：${character.name}`,
    `聊天：${entryTitle(entry)}`,
    `消息数：${current.messages.length}`,
    '',
    '现在可以直接发消息。Web 端打开同一角色/聊天记录会看到同一份内容。',
  ].join('\n'));
}

async function showHistory(session, arg) {
  if (!session.characterAvatar || !session.chatFile) {
    await sendMessage(session.chatId, '还没有当前聊天。发送 /recent 后用 /resume 编号接续，或发送 /characters 选择角色。');
    return;
  }
  const count = Math.min(20, Math.max(1, Number(arg) || 8));
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  const current = await fetchChatSafe(character, session.chatFile);
  const recent = current.messages.slice(-count);
  if (!recent.length) {
    await sendMessage(session.chatId, '当前聊天还没有消息。');
    return;
  }
  const lines = recent.map((message, index) => {
    const role = message.role === 'assistant' ? (character.name || '角色') : '你';
    return `${index + 1}. ${role}：${compactText(telegramText(message.content) || '交互内容，请使用 /web 查看', 700)}`;
  });
  await sendLongMessage(session.chatId, [
    `最近 ${recent.length} 条：`,
    '',
    ...lines,
  ].join('\n\n'));
}

async function handleChatText(text, session, from, update, updateId) {
  if (!session.characterAvatar) {
    await sendMessage(session.chatId, '还没有选择角色。发送 /characters 开始。');
    return;
  }

  await telegram('sendChatAction', { chat_id: session.chatId, action: 'typing' });

  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  session.characterName = character.name;
  if (await requireWebChat(character, session)) return;
  const createdChatFile = !session.chatFile;
  if (!session.chatFile) {
    session.chatFile = createChatName(character, 'Telegram');
    setUpdateProgress(update, {
      characterAvatar: character.avatar,
      chatFile: session.chatFile,
    });
  }

  let current = await fetchChatSafe(character, session.chatFile);
  const existingAssistant = current.messages.find((message) => (
    message.role === 'assistant' && message.telegramUpdateId === updateId
  ));
  if (existingAssistant) {
    await deliverGeneratedReply(update, session, existingAssistant.content, current);
    return;
  }

  const progress = getRuntimeStateUpdateProgress(state, update);
  const cachedReply = replyForSnapshot(progress, current.revision);
  const now = new Date().toISOString();
  const existingUser = current.messages.some((message) => (
    message.role === 'user' && message.telegramUpdateId === updateId
  ));
  const messages = existingUser
    ? current.messages
    : [
      ...current.messages,
      { role: 'user', content: text, date: now, telegramUpdateId: updateId },
    ];
  if (!existingUser) {
    current = await appendChatMessages(st, character, session.chatFile, current, [messages.at(-1)]);
    setUpdateProgress(update, {
      userMessageSaved: true,
      characterAvatar: character.avatar,
      chatFile: session.chatFile,
    });
    if (createdChatFile) {
      await setDefaultCharacterChat(character.avatar, session.chatFile);
    }
  }

  const reply = cachedReply
    || await generateAssistantReply(character, messages, current.metadata, from);
  if (!reply) return;
  if (progress.reply !== reply) setUpdateProgress(update, { reply, replyRevision: current.revision });

  const saved = await appendChatMessages(st, character, session.chatFile, current, [{
    role: 'assistant', content: reply.trim(), date: new Date().toISOString(), telegramUpdateId: updateId,
  }]);
  setUpdateProgress(update, { assistantMessageSaved: true });
  await deliverGeneratedReply(update, session, reply.trim(), saved);
}

async function retryLastUserMessage(session, from, update) {
  if (!session.characterAvatar || !session.chatFile) {
    await sendMessage(session.chatId, '还没有当前聊天。发送 /recent 后用 /resume 编号接续，或发送 /characters 选择角色。');
    return;
  }
  await telegram('sendChatAction', { chat_id: session.chatId, action: 'typing' });
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  session.characterName = character.name;
  if (await requireWebChat(character, session)) return;
  const current = await fetchChatSafe(character, session.chatFile);
  const updateId = telegramUpdateId(update);
  const existingAssistant = current.messages.find((message) => (
    message.role === 'assistant' && message.telegramUpdateId === updateId
  ));
  if (existingAssistant) {
    await deliverGeneratedReply(update, session, existingAssistant.content, current);
    return;
  }
  const last = current.messages[current.messages.length - 1];
  if (!last || last.role !== 'user') {
    await sendMessage(session.chatId, '当前没有待回复的用户消息。要更换已有回答，请发送 /regenerate。');
    return;
  }

  const progress = getRuntimeStateUpdateProgress(state, update);
  const reply = replyForSnapshot(progress, current.revision)
    || await generateAssistantReply(character, current.messages, current.metadata, from);
  if (!reply) return;
  if (progress.reply !== reply) setUpdateProgress(update, { reply, replyRevision: current.revision });

  const saved = await appendChatMessages(st, character, session.chatFile, current, [{
    role: 'assistant', content: reply.trim(), date: new Date().toISOString(), telegramUpdateId: updateId,
  }]);
  setUpdateProgress(update, { assistantMessageSaved: true });
  await deliverGeneratedReply(update, session, reply.trim(), saved);
}

async function regenerateLastAnswer(session, from, update, callbackData = '') {
  if (!session.characterAvatar || !session.chatFile) {
    await sendMessage(session.chatId, '还没有当前聊天，请先选择角色并开始对话。');
    return;
  }
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  if (await requireWebChat(character, session)) return;
  const result = await regenerateReply({
    client: st, character, session, callbackData, updateId: telegramUpdateId(update),
    progress: getRuntimeStateUpdateProgress(state, update),
    saveProgress: patch => setUpdateProgress(update, patch),
    async generate(messages, metadata) {
      await telegram('sendChatAction', { chat_id: session.chatId, action: 'typing' });
      return generateAssistantReply(character, messages, metadata, from, '/regenerate');
    },
  });
  if (result) await deliverGeneratedReply(update, session, result.reply, result.snapshot);
}

async function deliverGeneratedReply(update, session, reply, snapshot) {
  const progress = getRuntimeStateUpdateProgress(state, update);
  if (progress.replyDelivered) return;
  const keyboard = snapshot.messages.at(-1)?.telegramUpdateId === telegramUpdateId(update)
    ? regenerationKeyboard(session, snapshot.revision) : undefined;
  await sendLongMessage(session.chatId, telegramText(reply) || '这条回复只有交互界面内容，请发送 /web 在网页中查看。', keyboard);
  setUpdateProgress(update, { replyDelivered: true });
}

async function generateAssistantReply(character, messages, metadata, from, retryCommand = '/retry') {
  try {
    const generationConfig = await loadAibarGenerationConfig(metadata);
    const payload = buildGeneratePayload(
      generationConfig.profile,
      character,
      messages,
      telegramUserName(from),
      metadata,
      generationConfig.preset,
    );
    const reply = await generateReply(payload);
    if (!reply.trim()) {
      await sendMessage(from.id, `模型没有返回内容。可以发送 ${retryCommand} 重试。`);
      return '';
    }
    return reply.trim();
  } catch (error) {
    await sendMessage(from.id, `模型生成失败：${error?.message || error}\n请检查积分余额或联系管理员，然后发送 ${retryCommand} 重试。`);
    return '';
  }
}

// 设置与共享模型列表对每条消息都是同一份，只有聊天元数据里的 profileId/presetId 因聊天而异。
// 用短 TTL 缓存共享部分，连续对话时避免每条消息都双请求 ST。
const GENERATION_CONFIG_TTL_MS = 30_000;
let generationConfigCache = null;
let generationConfigPromise = null;

async function fetchGenerationConfigSources() {
  if (generationConfigCache && Date.now() - generationConfigCache.fetchedAt < GENERATION_CONFIG_TTL_MS) {
    return generationConfigCache;
  }
  if (generationConfigPromise) return generationConfigPromise;
  generationConfigPromise = (async () => {
    const [raw, sharedModelResult] = await Promise.all([
      st.post('/api/settings/get'),
      st.post('/api/aibar/models/list'),
    ]);
    generationConfigCache = { fetchedAt: Date.now(), raw, sharedModelResult };
    return generationConfigCache;
  })().finally(() => {
    generationConfigPromise = null;
  });
  return generationConfigPromise;
}

async function loadAibarGenerationConfig(metadata = {}) {
  const { raw, sharedModelResult } = await fetchGenerationConfigSources();
  const settings = parseSettings(raw?.settings);
  const aibar = settings.aibar || {};
  const profiles = Array.isArray(sharedModelResult?.models)
    ? sharedModelResult.models.filter((item) => item?.enabled !== false)
    : [];
  const presets = Array.isArray(aibar.simple_ui_presets) ? aibar.simple_ui_presets : [];
  const metadataAibar = getMetadataAibar(metadata);
  const profileId = config.modelProfileId || stringValue(metadataAibar.profileId) || aibar.simple_ui_active_profile || '';
  const presetId = stringValue(metadataAibar.presetId) || aibar.simple_ui_active_preset || '';
  const selected = profileId
    ? profiles.find((item) => item.id === profileId) || profiles[0]
    : profiles[0];

  if (!selected) {
    throw new Error('没有可用的 AIBAR 共享模型。请联系管理员配置。');
  }
  return {
    profile: selected,
    preset: presetId ? presets.find((item) => item.id === presetId) || null : null,
  };
}

async function generateReply(payload) {
  const data = await st.post('/api/aibar/models/generate', payload);
  if (data?.error) {
    const message = typeof data.error === 'string'
      ? data.error
      : data.error?.message || data.message || '模型接口返回错误';
    throw new Error(message);
  }
  return String(
    data?.choices?.[0]?.message?.content ||
    data?.choices?.[0]?.text ||
    data?.content ||
    data?.response ||
    '',
  );
}

async function fetchChatSafe(character, fileName) {
  return readChatSnapshot(st, character, fileName);
}

async function saveNewChat(character, fileName, telegramUserId) {
  const snapshot = await fetchChatSafe(character, fileName);
  if (snapshot.records.length) throw new ChatConflictError();
  const greeting = String(character.data?.first_mes || character.first_mes || '')
    .replace(/\{\{char\}\}/gi, character.name).replace(/\{\{user\}\}/gi, 'Telegram');
  await appendChatMessages(st, character, fileName, snapshot,
    greeting ? [{ role: 'assistant', content: greeting }] : [], {
      aibar: { kind: 'telegram_session', telegramUserId, createdAt: new Date().toISOString() },
    });
  return greeting;
}

async function requireWebChat(character, session) {
  const analysis = analyzeTelegramCard(character);
  if (!analysis.requiresWeb) return false;
  const presentation = webChatMessage(character, session, config, analysis);
  await sendMessage(session.chatId, presentation.text, presentation.reply_markup);
  return true;
}

async function openWebChat(session) {
  if (!session.characterAvatar) return sendMessage(session.chatId, '请先用 /characters 和 /use 选择角色。');
  const character = await st.post('/api/characters/get', { avatar_url: session.characterAvatar });
  const presentation = webChatMessage(character, session, config);
  await sendMessage(session.chatId, presentation.text, presentation.reply_markup);
}

async function fetchCharacterChatEntries(character) {
  const result = await st.post('/api/characters/chats', {
    avatar_url: character.avatar,
    metadata: true,
  });
  const chats = Array.isArray(result) ? result : [];
  return chats
    .filter((entry) => entry?.file_name)
    .map((entry) => normalizeChatEntry(entry, character))
    .sort(compareChatEntries);
}

async function fetchRecentChatEntries() {
  const result = await st.post('/api/chats/recent', {
    max: 30,
    metadata: true,
    pinned: [],
  });
  const chats = Array.isArray(result) ? result : [];
  return chats
    .filter((entry) => entry?.file_name)
    .map((entry) => normalizeChatEntry(entry))
    .sort(compareChatEntries);
}

function normalizeChatEntry(entry, fallbackCharacter = null) {
  const fileName = normalizeChatFileName(entry.file_name || entry.fileName || '');
  return {
    fileName,
    fileId: String(entry.file_id || fileName),
    avatar: String(entry.avatar || fallbackCharacter?.avatar || ''),
    characterName: String(entry.character_name || fallbackCharacter?.name || ''),
    message: String(entry.mes || ''),
    itemCount: Number(entry.chat_items || 0),
    fileSize: String(entry.file_size || ''),
    lastMessageAt: entry.last_mes || entry.date || entry.updatedAt || '',
  };
}

function compareChatEntries(a, b) {
  return chatEntryTime(b) - chatEntryTime(a);
}

function chatEntryTime(entry) {
  const value = entry?.lastMessageAt;
  if (typeof value === 'number') return value;
  const date = new Date(value || 0);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}

function formatChatEntryLines(entries) {
  return entries.map((entry, index) => {
    const title = entryTitle(entry);
    const character = entry.characterName ? ` · ${entry.characterName}` : '';
    const count = entry.itemCount ? ` · ${entry.itemCount} 条` : '';
    const time = formatEntryTime(entry.lastMessageAt);
    const preview = entry.message ? `\n   ${compactText(telegramText(entry.message) || '交互内容', 90)}` : '';
    return `${index + 1}. ${title}${character}${count}${time ? ` · ${time}` : ''}${preview}`;
  });
}

async function resolveChatEntry(session, arg) {
  const text = String(arg || '').trim();
  if (!text) return null;
  const index = Number(text);
  if (Number.isInteger(index) && index >= 1) {
    return session.lastChats?.[index - 1] || null;
  }

  const candidates = session.lastChats?.length
    ? session.lastChats
    : session.characterAvatar
      ? await fetchCharacterChatEntries(await st.post('/api/characters/get', { avatar_url: session.characterAvatar }))
      : await fetchRecentChatEntries();

  const normalizedText = normalizeChatFileName(text);
  return candidates.find((entry) => (
    normalizeChatFileName(entry.fileName) === normalizedText
    || normalizeChatFileName(entry.fileId) === normalizedText
    || entry.fileName.includes(text)
    || entry.fileId.includes(text)
  )) || null;
}

function entryTitle(entry) {
  return String(entry.fileId || entry.fileName || '未命名聊天').replace(/\.jsonl$/i, '');
}

function normalizeChatFileName(fileName) {
  return String(fileName || '').replace(/\.jsonl$/i, '');
}

function formatEntryTime(value) {
  if (!value) return '';
  const date = typeof value === 'number' ? new Date(value) : new Date(String(value));
  if (Number.isNaN(date.getTime())) return '';
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function compactText(value, maxLength) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

async function setDefaultCharacterChat(avatar, fileName) {
  try {
    await st.post('/api/characters/merge-attributes', {
      avatar,
      chat: normalizeChatFileName(fileName),
    });
  } catch (error) {
    console.warn('Failed to set character default chat:', error?.message || error);
  }
}

// 提示词拼装的 Node 端实现：与 web/src/lib/buildPayload.ts（浏览器端，无法共享包）
// 平行存在。调整系统提示词结构、字段注入顺序时必须同步修改两边。
function buildGeneratePayload(profile, character, sourceMessages, userName, metadata = {}, preset = null) {  const recentMessages = sourceMessages.slice(-24).map((message) => ({
    role: message.role === 'system' ? 'system' : message.role === 'assistant' ? 'assistant' : 'user',
    content: message.content,
  }));
  const messages = [
    { role: 'system', content: getSystemPrompt(character, metadata, preset?.systemPrompt || '') },
    ...recentMessages,
  ];
  const payload = {
    type: 'normal',
    aibar_model_id: profile.id,
    messages,
    model: profile.model,
    temperature: preset?.temperature ?? profile.temperature ?? 0.7,
    max_tokens: resolveMaxCompletionTokens(preset?.maxTokens ?? profile.maxTokens),
    top_p: preset?.topP ?? profile.topP ?? 1,
    presence_penalty: preset?.presencePenalty ?? profile.presencePenalty ?? 0,
    frequency_penalty: preset?.frequencyPenalty ?? profile.frequencyPenalty ?? 0,
    chat_completion_source: profile.source,
    user_name: userName || 'Telegram',
    char_name: character.name || 'Character',
  };
  return payload;
}

function getSystemPrompt(character, metadata = {}, presetSystemPrompt = '') {
  const data = character.data || {};
  const aibar = getMetadataAibar(metadata);
  const storyParts = [
    stringValue(aibar.storyTitle) ? `故事标题：${stringValue(aibar.storyTitle)}` : '',
    stringValue(aibar.storySummary) ? `故事简介：${stringValue(aibar.storySummary)}` : '',
    stringValue(aibar.storyScenario) ? `故事场景：${stringValue(aibar.storyScenario)}` : '',
  ].filter(Boolean);
  const scenario = [
    data.scenario || character.scenario || '',
    ...storyParts,
  ].filter(Boolean).join('\n\n');
  const systemPrompt = [
    data.system_prompt || '',
    stringValue(aibar.storySystemAppend),
  ].filter(Boolean).join('\n\n');
  const memory = aibar.memory && typeof aibar.memory === 'object' ? aibar.memory : null;
  const memorySummary = memory ? stringValue(memory.summary) : '';
  const pieces = [
    memorySummary ? `长期记忆 / 背景信息：\n${memorySummary}` : '',
    `你正在扮演角色：${character.name || '未命名角色'}。`,
    textBlock('角色描述', character.description || data.description),
    textBlock('性格', data.personality || character.personality),
    textBlock('场景', scenario),
    textBlock('对话示例', data.mes_example || character.mes_example),
    presetSystemPrompt ? `额外指令：\n${presetSystemPrompt}` : '',
    systemPrompt || '保持角色口吻，直接回应用户，不要解释你是模型。',
  ].filter(Boolean);
  return pieces.join('\n\n');
}

function textBlock(label, value) {
  const text = String(value || '').trim();
  return text ? `${label}：\n${text}` : '';
}

function createChatName(character, source) {
  const stamp = new Date().toISOString().replace(/\D/g, '');
  const base = sanitizeFileBase(character.name || character.avatar || 'AIBAR Chat');
  return `${base} - ${source} - ${stamp}-${crypto.randomUUID().slice(0, 8)}`;
}

function sanitizeFileBase(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'AIBAR Chat';
}

function telegramUserName(from) {
  return [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || 'Telegram';
}

async function sendMessage(chatId, text, replyMarkup) {
  await telegram('sendMessage', {
    chat_id: chatId,
    text: String(text).slice(0, 4096),
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}

async function sendLongMessage(chatId, text, replyMarkup) {
  const chunks = chunkText(text, 3900);
  for (const [index, chunk] of chunks.entries()) {
    await sendMessage(chatId, chunk, index === chunks.length - 1 ? replyMarkup : undefined);
  }
}

function chunkText(text, maxLength) {
  const chunks = [];
  let rest = String(text || '');
  while (rest.length > maxLength) {
    let cut = rest.lastIndexOf('\n', maxLength);
    if (cut < maxLength * 0.5) cut = maxLength;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function telegram(method, body = {}, options = {}) {
  const token = String(options.token || config.token || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN 未配置');
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error(`Telegram ${method} failed: ${data.description || response.statusText}`);
  }
  return data.result;
}

export { StClient } from './stClient.js';

function startPolling() {
  const readiness = pollingReadiness(config);
  if (!readiness.ready) {
    polling.desired = false;
    polling.running = false;
    polling.bot = null;
    polling.lastError = readiness.message;
    console.log(`AIBAR Telegram admin API is ready at ${adminServerUrl()}`);
    console.log(`Telegram polling is idle: ${readiness.message}`);
    return;
  }
  if (polling.promise) return;
  polling.desired = true;
  polling.bot = null;
  polling.lastError = '';
  runtimeAbortController = new AbortController();
  const signal = runtimeAbortController.signal;
  const supervised = supervisePolling({
    restartDelayMs: POLLING_RESTART_DELAY_MS,
    isActive: () => polling.desired && !signal.aborted,
    run: () => pollingLoop(signal),
    sleep: (ms) => sleepWithSignal(ms, signal).catch(() => undefined),
    onRestart(error, delayMs) {
      polling.running = false;
      if (error) polling.lastError = error?.message || String(error);
      console.error(
        `Telegram polling stopped while still enabled; restarting in ${delayMs} ms:`,
        error?.message || polling.lastError || 'polling loop returned',
      );
    },
  });
  polling.promise = supervised.finally(() => {
    polling.promise = null;
    polling.running = false;
    polling.stoppedAt = new Date().toISOString();
    if (runtimeAbortController?.signal === signal) runtimeAbortController = null;
  });
}

async function stopPolling() {
  polling.desired = false;
  if (pollAbortController) {
    pollAbortController.abort();
    pollAbortController = null;
  }
  runtimeAbortController?.abort();
  const active = polling.promise;
  if (active) await active.catch(() => undefined);
}

function persistFetchedUpdates(updates) {
  const result = appendRuntimeUpdates(state, updates);
  const { accepted } = result;
  if (!accepted.length) return accepted;
  saveRuntimeState(statePath, result.state);
  state = result.state;
  return accepted;
}

function persistRuntimeState(nextState) {
  saveRuntimeState(statePath, nextState);
  state = nextState;
}

function setUpdateProgress(update, patch) {
  persistRuntimeState(setRuntimeStateUpdateProgress(state, update, patch));
}

function markRuntimeUpdateProcessed(update) {
  persistRuntimeState(markRuntimeStateUpdateProcessed(state, update));
}

function isRuntimeUpdateProcessed(update) {
  return state.processedUpdateIds.includes(telegramUpdateId(update));
}

function runtimeUpdateKeys(update, index) {
  const userId = updateActor(update)?.id;
  if (userId === undefined || userId === null) return [`update:${update?.update_id ?? index}`];
  const normalizedUserId = String(userId);
  const keys = [`user:${normalizedUserId}`];
  const session = state.sessions?.[normalizedUserId];
  if (session?.characterAvatar && session?.chatFile) {
    keys.push(`st-chat:${session.characterAvatar}:${normalizeChatFileName(session.chatFile)}`);
  }
  return keys;
}

function settleRuntimeUpdate(update) {
  const nextState = settleRuntimeStateUpdate(state, update);
  persistRuntimeState(nextState);
}

async function pollingLoop(signal) {
  polling.running = true;
  polling.startedAt = new Date().toISOString();
  polling.stoppedAt = '';

  let startupDelayMs = 1000;
  while (polling.desired && !signal.aborted) {
    try {
      const [me] = await Promise.all([
        telegram('getMe'),
        st.boot(),
      ]);
      polling.bot = normalizeTelegramBot(me);
      polling.lastError = '';
      console.log(`AIBAR Telegram bot started: @${me.username || me.first_name || 'unknown'}`);
      console.log(`ST backend: ${config.stBaseUrl}`);
      console.log(`Admin API: ${adminServerUrl()}`);
      break;
    } catch (error) {
      polling.lastError = error?.message || String(error);
      console.error(`Telegram startup check failed; retrying in ${startupDelayMs} ms:`, polling.lastError);
      await sleepWithSignal(startupDelayMs, signal).catch(() => undefined);
      startupDelayMs = Math.min(startupDelayMs * 2, 30_000);
    }
  }
  if (!polling.desired || signal.aborted) return;

  const handleWithRetry = createRetryingUpdateHandler({
    maxAttempts: MAX_UPDATE_ATTEMPTS,
    isActive: () => polling.desired && !signal.aborted,
    sleep: (ms) => sleepWithSignal(ms, signal),
    async handle(update) {
      await handleUpdate(update);
      polling.lastError = '';
    },
    onRetry(error, update, attempt, delayMs) {
      polling.lastError = error?.message || String(error);
      console.error(
        `Update ${update?.update_id} failed (attempt ${attempt}/${MAX_UPDATE_ATTEMPTS}); retrying in ${delayMs} ms:`,
        polling.lastError,
      );
    },
    async onGiveUp(error, update, attempt) {
      polling.lastError = error?.message || String(error);
      console.error(
        `Update ${update?.update_id} failed ${attempt} times; giving up and skipping it:`,
        polling.lastError,
      );
      const chatId = updateChat(update)?.id;
      if (chatId === undefined || chatId === null) return;
      try {
        await sendMessage(chatId, '这条消息处理失败了（已重试多次），已跳过。请稍后再发一次。');
      } catch (notifyError) {
        if (notifyError?.name === 'AbortError') throw notifyError;
        console.error('Failed to notify the Telegram user about a skipped update:', notifyError?.message || notifyError);
      }
    },
  });

  const pipeline = createUpdatePipeline({
    keys: runtimeUpdateKeys,
    isProcessed: isRuntimeUpdateProcessed,
    handle: handleWithRetry,
    onProcessed: markRuntimeUpdateProcessed,
    onError(error) {
      polling.lastError = error?.message || String(error);
      if (polling.desired && error?.name !== 'AbortError') console.error('Update pipeline failed:', error);
    },
    onSettled(update) {
      settleRuntimeUpdate(update);
      polling.lastUpdateAt = new Date().toISOString();
    },
  });
  pipeline.enqueue(state.pendingUpdates);

  let pollingDelayMs = 1000;
  let pipelineFailure = null;
  while (polling.desired && !signal.aborted) {
    try {
      await pipeline.waitForCapacity(MAX_PENDING_UPDATES);
    } catch (error) {
      // pipelineError 是粘性的：这个 pipeline 已经不可用，交给 supervisePolling 退避后用新的 pipeline 重启。
      if (error?.name !== 'AbortError' && polling.desired) pipelineFailure = error;
      break;
    }
    if (!polling.desired) break;

    const controller = new AbortController();
    pollAbortController = controller;
    try {
      const limit = Math.max(1, Math.min(100, MAX_PENDING_UPDATES - pipeline.pendingCount));
      const updates = await telegram('getUpdates', {
        offset: state.fetchOffset,
        limit,
        timeout: config.pollTimeoutSeconds,
        allowed_updates: ['message', 'callback_query'],
      }, { signal: controller.signal });
      const accepted = persistFetchedUpdates(updates);
      pipeline.enqueue(accepted);
      polling.lastError = '';
      pollingDelayMs = 1000;
    } catch (error) {
      if (!polling.desired || error?.name === 'AbortError') break;
      polling.lastError = error?.message || String(error);
      console.error(`Polling failed; retrying in ${pollingDelayMs} ms:`, polling.lastError);
      await sleepWithSignal(pollingDelayMs, signal).catch(() => undefined);
      pollingDelayMs = Math.min(pollingDelayMs * 2, 30_000);
    } finally {
      if (pollAbortController === controller) pollAbortController = null;
    }
  }

  try {
    await pipeline.drain();
  } catch (error) {
    if (polling.desired && error?.name !== 'AbortError') {
      polling.lastError = error?.message || String(error);
      console.error('Update pipeline drain failed:', polling.lastError);
      pipelineFailure ||= error;
    }
  }

  if (pipelineFailure && polling.desired && !signal.aborted) {
    polling.lastError = pipelineFailure?.message || String(pipelineFailure);
    throw pipelineFailure;
  }
}

function startAdminServer() {
  if (adminServer) return;
  adminServer = http.createServer((req, res) => {
    handleAdminRequest(req, res).catch((error) => {
      console.error('Admin API failed:', error);
      sendJson(req, res, 500, {
        ok: false,
        message: error?.message || 'Admin API failed',
      });
    });
  });
  adminServer.listen(config.adminPort, config.adminHost, () => {
    adminServerInfo = {
      host: config.adminHost,
      port: config.adminPort,
    };
    console.log(`AIBAR Telegram admin API listening on ${adminServerUrl()}`);
  });
}

async function handleAdminRequest(req, res) {
  setCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/health' && req.method === 'GET') {
    sendJson(req, res, 200, { ok: true });
    return;
  }

  if (!isUsableAdminToken(config.adminToken)) {
    sendJson(req, res, 503, {
      ok: false,
      message: 'ADMIN_TOKEN 未配置或仍为示例值，管理接口已锁定',
    });
    return;
  }

  if (!isAdminAuthorized(req)) {
    sendJson(req, res, 401, {
      ok: false,
      message: 'ADMIN_TOKEN 校验失败',
    });
    return;
  }

  if (url.pathname === '/api/status' && req.method === 'GET') {
    sendJson(req, res, 200, buildStatus());
    return;
  }
  if (url.pathname === '/api/config' && req.method === 'POST') {
    const body = await readJson(req);
    const updates = configUpdatesFromBody(body);
    if (Object.keys(updates).length) {
      await runtimeCoordinator.reconfigure(() => writeEnvFile(envPath, updates));
    }
    sendJson(req, res, 200, buildStatus());
    return;
  }
  if (url.pathname === '/api/polling/restart' && req.method === 'POST') {
    await runtimeCoordinator.reconfigure();
    sendJson(req, res, 200, buildStatus());
    return;
  }
  if (url.pathname === '/api/debug/telegram' && req.method === 'POST') {
    const body = await readJson(req);
    sendJson(req, res, 200, await debugTelegram(body));
    return;
  }
  if (url.pathname === '/api/debug/st' && req.method === 'POST') {
    const body = await readJson(req);
    sendJson(req, res, 200, await debugSt(body));
    return;
  }
  if (url.pathname === '/api/debug/full' && req.method === 'POST') {
    const body = await readJson(req);
    const [telegramResult, stResult] = await Promise.all([
      debugTelegram(body),
      debugSt(body),
    ]);
    sendJson(req, res, 200, {
      ok: telegramResult.ok && stResult.ok,
      telegram: telegramResult,
      st: stResult,
    });
    return;
  }

  sendJson(req, res, 404, {
    ok: false,
    message: 'Not found',
  });
}

function configUpdatesFromBody(body) {
  const updates = {};
  if (body.clearToken) {
    updates.TELEGRAM_BOT_TOKEN = '';
  } else if (typeof body.token === 'string' && body.token.trim()) {
    updates.TELEGRAM_BOT_TOKEN = body.token.trim();
  }
  if (typeof body.allowedUserIds === 'string') {
    updates.TELEGRAM_ALLOWED_USER_IDS = normalizeCsv(body.allowedUserIds);
  }
  if (typeof body.stUserHandle === 'string') {
    updates.ST_USER_HANDLE = body.stUserHandle.trim();
  }
  if (body.clearStUserPassword) {
    updates.ST_USER_PASSWORD = '';
  } else if (typeof body.stUserPassword === 'string' && body.stUserPassword) {
    updates.ST_USER_PASSWORD = body.stUserPassword;
  }
  if (typeof body.publicUrl === 'string') updates.AIBAR_PUBLIC_URL = normalizePublicUrl(body.publicUrl);
  if (typeof body.modelProfileId === 'string') {
    updates.AIBAR_MODEL_PROFILE_ID = body.modelProfileId.trim();
  }
  if (body.maxCompletionTokens !== undefined) {
    const tokens = Number(body.maxCompletionTokens);
    if (Number.isFinite(tokens) && tokens >= 256 && tokens <= 65536) {
      updates.AIBAR_MAX_COMPLETION_TOKENS = String(Math.round(tokens));
    }
  }
  if (body.pollTimeoutSeconds !== undefined) {
    const seconds = Number(body.pollTimeoutSeconds);
    if (Number.isFinite(seconds) && seconds >= 5 && seconds <= 60) {
      updates.POLL_TIMEOUT_SECONDS = String(Math.round(seconds));
    }
  }
  return updates;
}

async function debugTelegram(body = {}) {
  const startedAt = Date.now();
  const token = String(body.token || config.token || '').trim();
  if (!token) {
    return {
      ok: false,
      message: '未配置 Telegram Bot Token',
      latencyMs: 0,
    };
  }
  try {
    const bot = await telegram('getMe', {}, { token });
    return {
      ok: true,
      message: `Telegram Bot 可用：@${bot.username || bot.first_name || bot.id}`,
      latencyMs: Date.now() - startedAt,
      bot: normalizeTelegramBot(bot),
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || 'Telegram 检查失败',
      latencyMs: Date.now() - startedAt,
    };
  }
}

async function debugSt(body = {}) {
  const startedAt = Date.now();
  const baseUrl = config.stBaseUrl;
  try {
    const client = new StClient(baseUrl, {
      handle: String(body.stUserHandle || config.stUserHandle || '').trim(),
      password: typeof body.stUserPassword === 'string' ? body.stUserPassword : config.stUserPassword,
    });
    await client.boot();
    const [characters, rawSettings, sharedModelResult] = await Promise.all([
      client.post('/api/characters/all'),
      client.post('/api/settings/get'),
      client.post('/api/aibar/models/list'),
    ]);
    const settings = parseSettings(rawSettings?.settings);
    const aibar = settings.aibar || {};
    const profiles = Array.isArray(sharedModelResult?.models)
      ? sharedModelResult.models.filter((item) => item?.enabled !== false)
      : [];
    return {
      ok: true,
      message: 'ST 后端连接正常',
      latencyMs: Date.now() - startedAt,
      stBaseUrl: baseUrl,
      characters: Array.isArray(characters) ? characters.length : 0,
      modelProfiles: profiles.length,
      activeProfileId: aibar.simple_ui_active_profile || '',
    };
  } catch (error) {
    return {
      ok: false,
      message: error?.message || 'ST 检查失败',
      latencyMs: Date.now() - startedAt,
      stBaseUrl: baseUrl,
    };
  }
}

function buildStatus() {
  return {
    ok: true,
    config: {
      tokenConfigured: Boolean(config.token),
      tokenPreview: maskToken(config.token),
      allowedUserIds: [...config.allowedUserIds],
      stBaseUrl: config.stBaseUrl,
      publicUrl: config.publicUrl,
      stUserHandle: config.stUserHandle,
      stPasswordConfigured: Boolean(config.stUserPassword),
      modelProfileId: config.modelProfileId,
      maxCompletionTokens: config.maxCompletionTokens,
      pollTimeoutSeconds: config.pollTimeoutSeconds,
      dataDir: path.relative(rootDir, config.dataDir) || '.',
      admin: {
        host: adminServerInfo?.host || config.adminHost,
        port: adminServerInfo?.port || config.adminPort,
        tokenConfigured: isUsableAdminToken(config.adminToken),
      },
    },
    polling: {
      configured: pollingReadiness(config).ready,
      desired: polling.desired,
      running: polling.running,
      startedAt: polling.startedAt,
      stoppedAt: polling.stoppedAt,
      lastUpdateAt: polling.lastUpdateAt,
      lastError: polling.lastError,
      bot: polling.bot,
      offset: state.offset,
      pendingUpdates: state.pendingUpdates.length,
      sessions: Object.keys(state.sessions || {}).length,
      activeUsers: activeUsers.size,
    },
  };
}

function reloadRuntime() {
  const nextConfig = loadConfig();
  fs.mkdirSync(nextConfig.dataDir, { recursive: true });
  const identity = createRuntimeIdentity(nextConfig.token, nextConfig.stUserHandle);
  const nextStatePath = runtimeStatePath(nextConfig.dataDir, identity);
  const nextState = loadRuntimeState(nextStatePath, identity);
  const nextSt = new StClient(nextConfig.stBaseUrl, {
    handle: nextConfig.stUserHandle,
    password: nextConfig.stUserPassword,
  });

  config = nextConfig;
  statePath = nextStatePath;
  state = nextState;
  st = nextSt;
  generationConfigCache = null;
}

function getSession(userId, chatId) {
  state.sessions[userId] ||= {
    userId,
    chatId,
    lastCharacters: [],
    createdAt: new Date().toISOString(),
  };
  state.sessions[userId].chatId = chatId;
  state.sessions[userId].updatedAt = new Date().toISOString();
  return state.sessions[userId];
}

function isAllowed(userId) {
  return config.allowedUserIds.size > 0 && config.allowedUserIds.has(String(userId));
}

function parseSettings(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getMetadataAibar(metadata) {
  return metadata?.aibar && typeof metadata.aibar === 'object' ? metadata.aibar : {};
}

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function loadConfig() {
  const fileEnv = readEnvFile(envPath);
  const env = { ...process.env, ...fileEnv };
  return {
    token: String(env.TELEGRAM_BOT_TOKEN || '').trim(),
    allowedUserIds: setFromCsv(env.TELEGRAM_ALLOWED_USER_IDS || ''),
    stBaseUrl: normalizeBaseUrl(env.ST_BASE_URL || 'http://127.0.0.1:8001'),
    publicUrl: normalizePublicUrl(env.AIBAR_PUBLIC_URL || ''),
    stUserHandle: String(env.ST_USER_HANDLE || '').trim(),
    stUserPassword: String(env.ST_USER_PASSWORD || ''),
    modelProfileId: String(env.AIBAR_MODEL_PROFILE_ID || '').trim(),
    maxCompletionTokens: clampNumber(env.AIBAR_MAX_COMPLETION_TOKENS, 4096, 256, 65536),
    pollTimeoutSeconds: clampNumber(env.POLL_TIMEOUT_SECONDS, 25, 5, 60),
    dataDir: path.resolve(rootDir, env.DATA_DIR || './data'),
    adminHost: String(env.ADMIN_HOST || '127.0.0.1').trim(),
    adminPort: clampNumber(env.ADMIN_PORT, 8787, 1, 65535),
    adminToken: String(env.ADMIN_TOKEN || '').trim(),
  };
}

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const env = {};
  const text = fs.readFileSync(filePath, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.slice(1, -1);
      }
    } else {
      value = value.replace(/^'|'$/g, '');
    }
    env[key] = value;
  }
  return env;
}

function writeEnvFile(filePath, updates) {
  const lines = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, 'utf8').split(/\r?\n/)
    : [];
  const seen = new Set();
  const nextLines = lines.map((line) => {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (!match) return line;
    const key = match[1];
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line;
    seen.add(key);
    return `${key}=${formatEnvValue(updates[key])}`;
  });

  for (const key of ENV_WRITE_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(updates, key) || seen.has(key)) continue;
    nextLines.push(`${key}=${formatEnvValue(updates[key])}`);
  }

  fs.writeFileSync(filePath, `${nextLines.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

function formatEnvValue(value) {
  const text = String(value ?? '');
  return /^[A-Za-z0-9_./:@,\-]*$/.test(text) ? text : JSON.stringify(text);
}

function setFromCsv(value) {
  return new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean));
}

function normalizeCsv(value) {
  return [...setFromCsv(value)].join(',');
}

function resolveMaxCompletionTokens(value) {
  const tokens = Number(value);
  const fallback = config.maxCompletionTokens || 4096;
  if (!Number.isFinite(tokens) || tokens <= 0) return fallback;
  return Math.min(Math.round(tokens), fallback);
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function maskToken(token) {
  const text = String(token || '');
  if (!text) return '';
  const [prefix, rest = ''] = text.split(':');
  if (!rest) return text.length <= 8 ? '已配置' : `${text.slice(0, 4)}...${text.slice(-4)}`;
  return `${prefix}:...${rest.slice(-4)}`;
}

function normalizeTelegramBot(bot) {
  if (!bot) return null;
  return {
    id: bot.id,
    username: bot.username || '',
    firstName: bot.first_name || '',
    canJoinGroups: Boolean(bot.can_join_groups),
    canReadAllGroupMessages: Boolean(bot.can_read_all_group_messages),
    supportsInlineQueries: Boolean(bot.supports_inline_queries),
  };
}

function adminServerUrl() {
  const host = adminServerInfo?.host || config.adminHost;
  const port = adminServerInfo?.port || config.adminPort;
  return `http://${host}:${port}`;
}

function isAdminAuthorized(req) {
  if (!isUsableAdminToken(config.adminToken)) return false;
  const direct = req.headers['x-aibar-admin-token'];
  const authorization = req.headers.authorization || '';
  const bearer = authorization.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : '';
  return constantTimeEqual(direct, config.adminToken) || constantTimeEqual(bearer, config.adminToken);
}

function setCors(req, res) {
  res.setHeader('Vary', 'Origin');
}

function constantTimeEqual(left, right) {
  const leftDigest = crypto.createHash('sha256').update(String(left || '')).digest();
  const rightDigest = crypto.createHash('sha256').update(String(right || '')).digest();
  return crypto.timingSafeEqual(leftDigest, rightDigest) && Boolean(left) && Boolean(right);
}

function sendJson(req, res, statusCode, body) {
  setCors(req, res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timeout);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
