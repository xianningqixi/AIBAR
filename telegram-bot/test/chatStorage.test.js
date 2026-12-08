import assert from 'node:assert/strict';
import test from 'node:test';
import { appendChatMessages, ChatConflictError, readChatSnapshot, replyForSnapshot } from '../src/chatStorage.js';

const character = { name: '测试角色', avatar: 'test.png' };
const revision = 'a'.repeat(64);
const nextRevision = 'b'.repeat(64);

test('appending TG messages preserves every existing JSONL field, empty message and nonmessage record', async () => {
  const records = [
    { user_name: '原用户', chat_metadata: { variables: { hp: 42 }, integrity: 'keep' }, create_date: 'original' },
    { name: '系统', is_system: true, mes: '规则', extra: { custom: true } },
    { mes: '', is_user: false, swipe_id: 1, swipes: ['旧内容', ''], swipe_info: [{ extra: { stat_data: { hp: 40 } } }], extra: { stat_data: { hp: 42 }, aibar: { images: ['x'] } } },
    { extension_state: { persistent: true } },
  ];
  const original = structuredClone(records);
  let saved;
  const client = { async post(route, body) {
    if (route.endsWith('/get')) { assert.equal(body.strict, true); assert.equal(body.with_revision, true); return { chat: records, revision }; }
    saved = body;
    return { ok: true, revision: nextRevision };
  } };
  const snapshot = await readChatSnapshot(client, character, '存档');
  assert.equal(snapshot.messages[0].role, 'system');
  assert.equal(snapshot.messages[1].content, '');
  const updated = await appendChatMessages(client, character, '存档', snapshot, [{ role: 'user', content: '你好', telegramUpdateId: 123 }]);
  assert.deepEqual(saved.chat.slice(0, records.length), original);
  assert.deepEqual(records, original);
  assert.equal(saved.expected_revision, revision);
  assert.equal(saved.force, undefined);
  assert.equal(saved.chat.at(-1).extra.aibar.telegramUpdateId, 123);
  assert.equal(updated.revision, nextRevision);
});

test('rejects legacy or malformed reads instead of treating them as an empty chat', async () => {
  for (const result of [{}, [], { error: true }, { chat: [], revision: '' }]) {
    await assert.rejects(readChatSnapshot({ post: async () => result }, character, '存档'), /聊天快照/);
  }
});

test('a conflict aborts the save without retrying or force-overwriting the web chat', async () => {
  let saves = 0;
  const client = { async post() { saves++; throw Object.assign(new Error('changed'), { status: 409 }); } };
  await assert.rejects(appendChatMessages(client, character, '存档', { records: [], revision }, [{ role: 'assistant', content: '迟到的回复' }]), ChatConflictError);
  assert.equal(saves, 1);
});

test('crash recovery never attaches a cached reply to a newer conversation', () => {
  assert.equal(replyForSnapshot({}, revision), '');
  assert.equal(replyForSnapshot({ reply: '已生成', replyRevision: revision }, revision), '已生成');
  assert.throws(() => replyForSnapshot({ reply: '旧上下文的回复', replyRevision: revision }, nextRevision), ChatConflictError);
  assert.throws(() => replyForSnapshot({ reply: '旧版本无快照标记的缓存' }, revision), ChatConflictError);
});
