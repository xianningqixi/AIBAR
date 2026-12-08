export class ChatConflictError extends Error {
  constructor() { super('聊天已在网页或另一会话中更新，请查看 /history 后再发送消息。'); }
}

export function replyForSnapshot(progress, revision) {
  const reply = typeof progress.reply === 'string' ? progress.reply.trim() : '';
  if (!reply) return '';
  // 崩溃恢复时，缓存回复也必须仍对应同一份历史，不能接到网页新增剧情后面。
  if (progress.replyRevision !== revision) throw new ChatConflictError();
  return reply;
}

export async function readChatSnapshot(client, character, fileName) {
  const result = await client.post('/api/chats/get', {
    ch_name: character.name, file_name: fileName, avatar_url: character.avatar,
    strict: true, with_revision: true,
  });
  if (!result || !Array.isArray(result.chat) || !/^[a-f0-9]{64}$/.test(result.revision || '')) {
    throw new Error('后端未提供带版本的聊天快照，请更新 AIBAR 后端后再使用 TG 聊天。');
  }
  return chatSnapshot(result.chat, result.revision);
}

function chatSnapshot(records, revision) {
  const header = records.find(item => item?.chat_metadata);
  return {
    revision,
    records,
    metadata: header?.chat_metadata || {},
    messages: records.filter(item => item && !item.chat_metadata && typeof item.mes === 'string').map(item => ({
      role: item.is_system || item.role === 'system' ? 'system' : item.is_user || item.role === 'user' ? 'user' : 'assistant',
      content: item.mes,
      date: item.send_date || item.date,
      telegramUpdateId: Number.isSafeInteger(item.extra?.aibar?.telegramUpdateId) ? item.extra.aibar.telegramUpdateId : null,
    })),
  };
}

export async function appendChatMessages(client, character, fileName, snapshot, messages, metadata = {}) {
  const records = snapshot.records.length ? snapshot.records : [{
    chat_metadata: { simple_ui: true, ...metadata }, user_name: 'Telegram', character_name: character.name,
  }];
  const additions = messages.map(message => ({
    name: message.role === 'user' ? 'Telegram' : character.name,
    is_user: message.role === 'user', is_system: message.role === 'system',
    send_date: message.date || new Date().toISOString(), mes: message.content,
    extra: { aibar: { ...(Number.isSafeInteger(message.telegramUpdateId) ? { telegramUpdateId: message.telegramUpdateId } : {}) } },
  }));
  return saveChatSnapshot(client, character, fileName, snapshot, [...records, ...additions]);
}

// 只重新回答最后一轮用户消息，不把旧回答放进生成上下文，也不重写开场白。
export function regenerationMessages(snapshot) {
  const messages = snapshot.messages;
  if (messages.at(-1)?.role !== 'assistant') return null;
  const context = messages.slice(0, -1);
  if (context.findLast(message => message.role !== 'system')?.role !== 'user') return null;
  return context;
}

export async function replaceLastAssistantMessage(client, character, fileName, snapshot, message) {
  if (!regenerationMessages(snapshot)) throw new Error('当前没有可重新生成的回答');
  if (!String(message.content || '').trim()) throw new Error('不能用空回答替换原回答');
  const index = snapshot.records.findLastIndex(item => item && !item.chat_metadata && typeof item.mes === 'string');
  const previous = snapshot.records[index];
  const swipes = Array.isArray(previous.swipes) ? [...previous.swipes] : [];
  let oldIndex = Number.isInteger(previous.swipe_id) ? previous.swipe_id : swipes.indexOf(previous.mes);
  if (swipes[oldIndex] !== previous.mes) {
    oldIndex = swipes.length;
    swipes.push(previous.mes);
  }
  const swipeInfo = swipes.map((_, i) => structuredClone(previous.swipe_info?.[i] || {}));
  swipeInfo[oldIndex] = {
    ...swipeInfo[oldIndex],
    send_date: previous.send_date,
    gen_started: previous.gen_started,
    gen_finished: previous.gen_finished,
    extra: structuredClone(previous.extra || {}),
  };
  const date = message.date || new Date().toISOString();
  const extra = structuredClone(previous.extra || {});
  extra.aibar = { ...extra.aibar, telegramUpdateId: message.telegramUpdateId };
  // 推理过程和 token 计数属于旧候选，已保存在 swipe_info 中。
  delete extra.reasoning;
  delete extra.token_count;
  swipes.push(message.content);
  swipeInfo.push({ send_date: date, extra: structuredClone(extra) });
  const replacement = {
    ...previous, mes: message.content, send_date: date, extra,
    swipes, swipe_id: swipes.length - 1, swipe_info: swipeInfo,
  };
  delete replacement.gen_started;
  delete replacement.gen_finished;
  const records = [...snapshot.records];
  records[index] = replacement;
  return saveChatSnapshot(client, character, fileName, snapshot, records);
}

async function saveChatSnapshot(client, character, fileName, snapshot, records) {
  try {
    const result = await client.post('/api/chats/save', {
      ch_name: character.name, file_name: fileName, avatar_url: character.avatar,
      chat: records, expected_revision: snapshot.revision,
    });
    if (!result?.ok || !/^[a-f0-9]{64}$/.test(result.revision || '')) throw new Error('聊天保存未得到后端确认');
    return chatSnapshot(records, result.revision);
  } catch (error) {
    if (error.status === 409) throw new ChatConflictError();
    throw error;
  }
}
