import crypto from 'node:crypto';
import { readChatSnapshot, regenerationMessages, replaceLastAssistantMessage, replyForSnapshot } from './chatStorage.js';

export class RegenerationUnavailableError extends Error {}

export function regenerationCallbackData(session, revision) {
  const target = [session.userId, session.chatId, session.characterAvatar, session.chatFile, revision];
  return `regen:${crypto.createHash('sha256').update(JSON.stringify(target)).digest('hex').slice(0, 32)}`;
}

export function regenerationKeyboard(session, revision) {
  return { inline_keyboard: [[{
    text: '🔄 重新生成', callback_data: regenerationCallbackData(session, revision),
  }]] };
}

export async function handleRegenerationCallback(query, { isAllowed, getSession, answer, regenerate }) {
  const chat = query?.message?.chat;
  const from = query?.from;
  if (!from || chat?.type !== 'private' || !isAllowed(String(from.id))) {
    await answer('此按钮仅限已授权用户在私聊中使用。');
    return;
  }
  if (!/^regen:[a-f0-9]{32}$/.test(query.data || '')) {
    await answer('这个按钮已失效，请发送 /regenerate。');
    return;
  }
  await answer('正在重新生成…');
  await regenerate(getSession(String(from.id), chat.id), from, query.data);
}

/** 保存成功之后才显示新回答；重启、保存确认丢失或投递重试不会重复生成。 */
export async function regenerateReply({ client, character, session, updateId, callbackData = '', progress = {}, saveProgress, generate }) {
  const snapshot = await readChatSnapshot(client, character, session.chatFile);
  const savedReply = snapshot.messages.find(message => message.role === 'assistant' && message.telegramUpdateId === updateId);
  if (savedReply) return { reply: savedReply.content, snapshot };
  if (callbackData && callbackData !== regenerationCallbackData(session, snapshot.revision)) {
    throw new RegenerationUnavailableError('这条回答或当前聊天已变化，请使用最新回答下的按钮，或发送 /regenerate。');
  }
  const messages = regenerationMessages(snapshot);
  if (!messages) {
    throw new RegenerationUnavailableError('当前没有可重新生成的回答。未收到回复时可以发送 /retry；只有开场白时请先发一条消息。');
  }
  const reply = (replyForSnapshot(progress, snapshot.revision) || await generate(messages, snapshot.metadata)).trim();
  if (!reply) return null;
  await saveProgress({ reply, replyRevision: snapshot.revision });
  const saved = await replaceLastAssistantMessage(client, character, session.chatFile, snapshot, {
    content: reply, telegramUpdateId: updateId,
  });
  await saveProgress({ assistantMessageSaved: true });
  return { reply, snapshot: saved };
}
