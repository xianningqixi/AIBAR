import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { ChatConflictError } from '../src/chatStorage.js';
import { handleRegenerationCallback, regenerateReply, regenerationCallbackData, regenerationKeyboard, RegenerationUnavailableError } from '../src/replyRegeneration.js';

const character = { name: '向导', avatar: 'guide.png' };
const session = { userId: '10', chatId: 10, characterAvatar: character.avatar, chatFile: 'TG 测试存档' };
const header = { chat_metadata: { aibar: { modelProfileId: 'shared' }, variables: { keep: true } }, create_date: 'original' };
const user = { is_user: true, mes: '介绍一下图书馆', extra: { custom: 'user-data' } };
const assistant = {
  is_user: false, mes: '旧回答', send_date: 'old-date', gen_started: 'old-start', gen_finished: 'old-end',
  swipe_id: 1, swipes: ['候选一', '旧回答'],
  swipe_info: [{ extra: { keep: 'first-swipe' } }, { extra: { keep: 'second-swipe' } }],
  extra: { variables: { preserved: true }, reasoning: '旧推理', token_count: 42, aibar: { telegramUpdateId: 1 } },
};

function fixture(initial = [header, user, assistant, { extension_state: { keep: true } }]) {
  let records = structuredClone(initial);
  const progress = {};
  const generations = [];
  let saves = 0;
  const revision = () => crypto.createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const client = { async post(route, body) {
    if (route === '/api/chats/get') return { chat: structuredClone(records), revision: revision() };
    assert.equal(route, '/api/chats/save');
    if (body.expected_revision !== revision()) throw Object.assign(new Error('conflict'), { status: 409 });
    saves++;
    records = structuredClone(body.chat);
    return { ok: true, revision: revision() };
  } };
  const options = {
    client, character, session, updateId: 2, progress,
    saveProgress(patch) { Object.assign(progress, patch); },
    async generate(messages, metadata) { generations.push({ messages, metadata }); return '新回答'; },
  };
  return { options, revision, generations, progress, get records() { return records; }, get saves() { return saves; } };
}

test('regeneration replaces only the last answer, excludes it from the prompt and keeps all previous swipes and JSONL records', async () => {
  const f = fixture();
  const original = structuredClone(f.records);
  const result = await regenerateReply(f.options);
  assert.deepEqual(f.generations[0].messages.map(x => [x.role, x.content]), [['user', user.mes]]);
  assert.deepEqual(f.generations[0].metadata, header.chat_metadata);
  assert.equal(f.records.length, original.length);
  for (const i of [0, 1, 3]) assert.deepEqual(f.records[i], original[i]);
  const reply = f.records[2];
  assert.equal(reply.mes, '新回答');
  assert.deepEqual(reply.swipes, ['候选一', '旧回答', '新回答']);
  assert.equal(reply.swipe_id, 2);
  assert.deepEqual(reply.swipe_info[0], assistant.swipe_info[0]);
  assert.deepEqual(reply.swipe_info[1].extra, assistant.extra);
  assert.equal(reply.swipe_info[1].gen_started, assistant.gen_started);
  assert.deepEqual(reply.extra.variables, assistant.extra.variables);
  assert.equal(reply.extra.reasoning, undefined);
  assert.equal(reply.extra.token_count, undefined);
  assert.equal(reply.extra.aibar.telegramUpdateId, 2);
  assert.equal(result.snapshot.messages.at(-1).content, '新回答');
  assert.equal(result.snapshot.revision, f.revision());
  assert.deepEqual(assistant, original[2], 'input snapshot must not be mutated');
});

test('an edited answer outside the existing swipe list is retained as a separate candidate', async () => {
  const f = fixture([header, user, { ...assistant, mes: '网页编辑过的回答' }]);
  await regenerateReply(f.options);
  assert.deepEqual(f.records[2].swipes, ['候选一', '旧回答', '网页编辑过的回答', '新回答']);
  assert.equal(f.records[2].swipe_id, 3);
});

test('empty output or model failure leaves the original answer and file untouched', async () => {
  for (const generate of [async () => '', async () => { throw new Error('模型不可用'); }]) {
    const f = fixture();
    const original = structuredClone(f.records);
    try { assert.equal(await regenerateReply({ ...f.options, generate }), null); }
    catch (error) { assert.match(error.message, /模型不可用/); }
    assert.equal(f.saves, 0);
    assert.deepEqual(f.records, original);
  }
});

test('a greeting alone or a pending user message cannot be regenerated', async () => {
  for (const initial of [[header, assistant], [header, assistant, user], [header]]) {
    const f = fixture(initial);
    await assert.rejects(regenerateReply(f.options), RegenerationUnavailableError);
    assert.equal(f.generations.length, 0);
    assert.equal(f.saves, 0);
  }
});

test('web edits during generation reject the write without losing either the edit or the old answer', async () => {
  const f = fixture();
  const original = structuredClone(f.records);
  await assert.rejects(regenerateReply({ ...f.options, async generate() {
    f.records.push({ is_user: true, mes: '网页新消息' });
    return '来自旧上下文的回答';
  } }), ChatConflictError);
  assert.equal(f.saves, 0);
  assert.deepEqual(f.records.slice(0, -1), original);
  assert.equal(f.records.at(-1).mes, '网页新消息');
});

test('replaying a saved update after lost delivery does not generate or append another swipe', async () => {
  const f = fixture();
  const callbackData = regenerationCallbackData(session, f.revision());
  const first = await regenerateReply({ ...f.options, callbackData });
  const recovered = await regenerateReply({ ...f.options, callbackData });
  assert.equal(recovered.reply, first.reply);
  assert.equal(f.generations.length, 1);
  assert.equal(f.saves, 1);
  assert.deepEqual(f.records[2].swipes, ['候选一', '旧回答', '新回答']);
  assert.ok(f.progress.assistantMessageSaved);
});

test('a cached generation is reused on recovery only for the original snapshot', async () => {
  const f = fixture();
  f.progress.reply = '已生成尚未保存';
  f.progress.replyRevision = f.revision();
  await regenerateReply(f.options);
  assert.equal(f.generations.length, 0);
  assert.equal(f.records[2].mes, '已生成尚未保存');

  const changed = fixture();
  changed.progress.reply = '旧缓存';
  changed.progress.replyRevision = '0'.repeat(64);
  await assert.rejects(regenerateReply(changed.options), ChatConflictError);
  assert.equal(changed.generations.length, 0);
  assert.equal(changed.saves, 0);
});

test('double clicks and buttons from a different user or chat cannot regenerate a newer answer', async () => {
  const f = fixture();
  const callbackData = regenerationCallbackData(session, f.revision());
  assert.ok(Buffer.byteLength(callbackData) <= 64);
  assert.equal(regenerationKeyboard(session, f.revision()).inline_keyboard[0][0].callback_data, callbackData);
  for (const changed of [{ ...session, userId: '20' }, { ...session, chatFile: 'other' }, { ...session, characterAvatar: 'other.png' }]) {
    await assert.rejects(regenerateReply({ ...f.options, session: changed, callbackData }), RegenerationUnavailableError);
  }
  assert.equal(f.generations.length, 0);
  await regenerateReply({ ...f.options, callbackData });
  await assert.rejects(regenerateReply({ ...f.options, updateId: 3, callbackData }), RegenerationUnavailableError);
  assert.equal(f.generations.length, 1);
});

test('callbacks authorize the clicking user, acknowledge first and reject nonprivate or unknown buttons', async () => {
  const query = {
    from: { id: 10 }, message: { from: { id: 999, is_bot: true }, chat: { id: 10, type: 'private' } },
    data: regenerationCallbackData(session, 'a'.repeat(64)),
  };
  const events = [];
  const handlers = {
    isAllowed: id => id === '10', getSession: (id, chatId) => ({ userId: id, chatId }),
    async answer(text) { events.push(['ack', text]); },
    async regenerate(value, from, data) { events.push(['generate', value, from.id, data]); },
  };
  await handleRegenerationCallback(query, handlers);
  assert.equal(events[0][0], 'ack');
  assert.deepEqual(events[1], ['generate', { userId: '10', chatId: 10 }, 10, query.data]);
  for (const denied of [
    { ...query, from: { id: 20 } },
    { ...query, message: { chat: { id: -1, type: 'group' } } },
    { ...query, message: undefined },
    { ...query, data: 'other-action' },
  ]) {
    events.length = 0;
    await handleRegenerationCallback(denied, handlers);
    assert.equal(events.length, 1);
    assert.equal(events[0][0], 'ack');
  }
});
