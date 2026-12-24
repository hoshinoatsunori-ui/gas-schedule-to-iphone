const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, decode } = require('./gas-mock');

const MONDAY = '2026-12-21T07:10';

test('テスト送信のトークンを復元できる', () => {
  const { g, mails } = loadGas({ now: MONDAY });
  g.sendTestMail();
  const data = decode(mails[0]);
  assert.equal(data.labels.length, 3);
  assert.deepEqual(data.events[data.labels[0]],
    { t: 'テスト予定A', s: '2026/12/22 10:00', e: '2026/12/22 11:00', a: 0, l: 'テスト会議室' });
  assert.deepEqual(data.events[data.labels[2]],
    { t: 'テスト終日', s: '2026/12/23', e: '2026/12/23', a: 1, l: '' });
});

test('予定がなければトークンなしで知らせる', () => {
  const { g, mails } = loadGas({ now: MONDAY });
  g.sendWeeklySchedule();
  assert.equal(mails[0].subject, '【今週の予定】12/21〜12/27');
  assert.equal(mails[0].text, '12/21〜12/27 の予定（0件）\n予定はありません。\n');
  assert.equal(mails[0].html, '<h3>12/21〜12/27 の予定（0件）</h3><p>予定はありません。</p>');
});

test('月曜メールの全文が変わらない', () => {
  const { g, mails } = loadGas({
    now: MONDAY,
    events: [
      { title: '定例 <A&B>', start: '2026-12-22T10:00', end: '2026-12-22T11:00', location: '会議室' },
      { title: '休暇', start: '2026-12-23T00:00', end: '2026-12-25T00:00', allDay: true },
    ],
  });
  g.sendWeeklySchedule();
  const token = mails[0].text.match(/WKSCHED\w+/)[0];
  assert.deepEqual(decode(mails[0]), {
    labels: ['01 12/22(火) 10:00 定例 <A&B>', '02 12/23(水) 終日 休暇'],
    events: {
      '01 12/22(火) 10:00 定例 <A&B>': { t: '定例 <A&B>', s: '2026/12/22 10:00', e: '2026/12/22 11:00', a: 0, l: '会議室' },
      '02 12/23(水) 終日 休暇': { t: '休暇', s: '2026/12/23', e: '2026/12/24', a: 1, l: '' },
    },
  });
  assert.equal(mails[0].html.replace(token, 'TOKEN'),
    '<h3>12/21〜12/27 の予定（2件）</h3>'
    + '<p style="margin:8px 0 4px"><a href="https://example.com/#TOKEN" style="display:inline-block;'
    + 'padding:8px 16px;border:1px solid #1a73e8;border-radius:16px;color:#1a73e8;text-decoration:none">'
    + 'iPhoneに登録（長押し）</a></p>'
    + '<p style="margin:0 0 12px;font-size:11px;color:#888">長押し →「共有…」→「予定追加」'
    + '（または「リンクをコピー」してショートカットを実行）</p>'
    + '<h4 style="margin:12px 0 4px">12/22（火）</h4><ul style="margin-top:0;padding-left:18px">'
    + '<li style="margin-bottom:6px">10:00-11:00 定例 &lt;A&amp;B&gt;<br><small>&#x1F4CD; 会議室</small></li></ul>'
    + '<h4 style="margin:12px 0 4px">12/23（水）</h4><ul style="margin-top:0;padding-left:18px">'
    + '<li style="margin-bottom:6px">終日 休暇</li></ul>');
  assert.equal(mails[0].text.replace(token, 'TOKEN'),
    '12/21〜12/27 の予定（2件）\n\n■ 12/22（火）\n  10:00-11:00 定例 <A&B> @会議室\n'
    + '\n■ 12/23（水）\n  終日 休暇\n\n---- 登録データ ----\nTOKEN\n');
});
