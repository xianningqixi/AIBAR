import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeTelegramCard, createWebChatLink, normalizePublicUrl, telegramText, webChatMessage } from '../src/cardPresentation.js';

test('static card formatting becomes readable text without script, styles or interactive controls', () => {
  const original = '<style>.panel{color:red}</style><h2>状态</h2><p>体力 &amp; 精力：80</p><ul><li>前往城门</li><li>休息</li></ul><script>fetch("https://example.invalid/leak")</script><iframe srcdoc="秘密"></iframe><button>执行代码</button>';
  const text = telegramText(original);
  assert.match(text, /状态/);
  assert.match(text, /体力 & 精力：80/);
  assert.match(text, /前往城门/);
  assert.doesNotMatch(text, /<|fetch|panel|秘密|执行代码/);
  assert.match(original, /<script>/);
});

test('preserves ordinary prose and safe links but hides code fences and runtime updates', () => {
  assert.equal(telegramText('你好\n\n2 < 3，**继续**'), '你好\n\n2 < 3，**继续**');
  assert.equal(telegramText('```html\n<p>欢迎</p>\n```\n```js\nconst code = "<div>code</div>";\n```'), '欢迎');
  assert.equal(telegramText('剧情正文<UpdateVariable>stat_data.secret=1</UpdateVariable>'), '剧情正文');
  const links = telegramText('<a href="https://example.com/help">帮助</a> <a href="javascript:alert(1)">继续</a>');
  assert.match(links, /帮助 \(https:\/\/example.com\/help\)/);
  assert.doesNotMatch(links, /javascript|alert/);
  assert.equal(telegramText('<script>onlyCode()</script>'), '');
});

test('runtime detection uses card contents including legacy fields and MVU outside helper scripts', () => {
  assert.equal(analyzeTelegramCard({ first_mes: '<style>p{color:red}</style><p>你好</p>' }).requiresWeb, false);
  for (const character of [
    { first_mes: '<button>开始</button>' },
    { data: { first_mes: '<div onclick="run()">继续</div>' } },
    { data: { extensions: { regex_scripts: [{ findRegex: 'state' }] } } },
    { data: { first_mes: '{{getvar::stat_data}}' } },
    { data: { character_book: { entries: [{ keys: ['港口'], content: '设定' }] } } },
  ]) assert.equal(analyzeTelegramCard(character).requiresWeb, true);
});

test('web handoff keeps the exact account, avatar and chat without any credentials', () => {
  const url = new URL(createWebChatLink('https://aibar.example/aibar/', 'tg-user', '角色 50%.png', '周末 #1.jsonl'));
  const [route, query] = url.hash.slice(1).split('?');
  assert.equal(decodeURIComponent(route.split('/').at(-1)), '角色 50%.png');
  const parameters = new URLSearchParams(query);
  assert.equal(parameters.get('account'), 'tg-user');
  assert.equal(parameters.get('chat'), '周末 #1');
  assert.equal(url.username, '');
  assert.equal(createWebChatLink('', 'tg-user', 'a.png'), '');
  for (const value of ['http://aibar.example/', 'javascript:alert(1)', 'https://u:p@aibar.example/', 'https://aibar.example/?token=x', 'https://aibar.example/#/hub']) {
    assert.throws(() => normalizePublicUrl(value));
  }
  const message = webChatMessage({ name: '测试', avatar: 'test.png', first_mes: '<button>继续</button>' }, {}, { publicUrl: '', stUserHandle: 'tg-user' });
  assert.match(message.text, /填写 AIBAR 网页地址/);
  assert.equal(message.reply_markup, undefined);
});
