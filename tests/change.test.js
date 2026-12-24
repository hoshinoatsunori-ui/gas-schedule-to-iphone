const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, decode, plain } = require('./gas-mock');

const A = { id: 'a', title: '定例', start: '2026-12-22T10:00', end: '2026-12-22T11:00', location: '会議室' };
const B = { id: 'b', title: '面談', start: '2026-12-25T15:00', end: '2026-12-25T16:00' };
const N = { id: 'n', title: '打合せ', start: '2026-12-24T13:00', end: '2026-12-24T14:00' };
const A2 = { ...A, start: '2026-12-23T14:00', end: '2026-12-23T15:00' };

/** 月曜に events を送った状態を作る。day(日, 予定) でその日の朝の確認を実行し、届いたメールを返す */
function week(events) {
  const m = loadGas({ now: '2026-12-21T07:10', events });
  m.g.sendWeeklySchedule();
  m.day = (d, list) => {
    m.setNow(`2026-12-${d}T07:10`);
    if (list) m.setEvents(list);
    const before = m.mails.length;
    m.g.sendWeeklyChanges();
    return m.mails.slice(before);
  };
  return m;
}
const data = mail => decode(mail, 'WKCHANGE');
const entries = mail => { const d = data(mail); return d.labels.map(l => d.events[l]); };

test('変化がなければ送らない', () => {
  assert.equal(week([A, B]).day(22).length, 0);
});

test('月曜は確認しない', () => {
  assert.equal(week([A]).day(21, [A2]).length, 0);
});

test('保存データがなければ送らずログに残す', () => {
  const m = loadGas({ now: '2026-12-22T07:10', events: [A] });
  m.g.sendWeeklyChanges();
  assert.equal(m.mails.length, 0);
  assert.match(m.logs.join('\n'), /今週の記録がありません/);
});

test('前の週の保存データとは比べない', () => {
  assert.equal(week([A]).day(29, [N]).length, 0);
});

test('変更・追加・中止を1通で知らせる', () => {
  const mails = week([A, B]).day(22, [A2, N]);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, '【予定の変更】12/21〜12/27（3件）');
  assert.equal(mails[0].text.split('\n---- 登録データ')[0],
    '12/21〜12/27 の予定の変更（3件）\n'
    + '\n■ 変更：定例\n  日時: 12/22(火) 10:00-11:00 → 12/23(水) 14:00-15:00\n'
    + '\n■ 追加：打合せ\n  12/24(木) 13:00-14:00\n'
    + '\n■ 中止・週外へ移動：面談\n  12/25(金) 15:00-16:00\n');
  assert.deepEqual(data(mails[0]), {
    from: '2026/12/20', to: '2026/12/28',
    labels: ['01 変更 12/23(水) 14:00 定例', '02 追加 12/24(木) 13:00 打合せ', '03 中止 12/25(金) 15:00 面談'],
    events: {
      '01 変更 12/23(水) 14:00 定例': {
        t: '定例', s: '2026/12/23 14:00', e: '2026/12/23 15:00', a: 0, l: '会議室', d: 0,
        o: [{ t: '定例', s: '2026/12/22 10:00' }, { t: '定例', s: '2026/12/23 14:00' }],
      },
      '02 追加 12/24(木) 13:00 打合せ': {
        t: '打合せ', s: '2026/12/24 13:00', e: '2026/12/24 14:00', a: 0, l: '', d: 0,
        o: [{ t: '打合せ', s: '2026/12/24 13:00' }],
      },
      '03 中止 12/25(金) 15:00 面談': { t: '面談', d: 1, o: [{ t: '面談', s: '2026/12/25 15:00' }] },
    },
  });
});

test('メールに「予定変更」で開くボタンがある', () => {
  const [mail] = week([A]).day(22, [A2]);
  const token = mail.text.match(/WKCHANGE\w+/)[0];
  assert.ok(mail.html.includes(`href="https://example.com/#${token}"`));
  assert.match(mail.html, /iPhoneに反映（長押し）/);
  assert.match(mail.html, /「予定変更」/);
});

test('変更メールのデータは「予定追加」の目印に一致しない', () => {
  const [mail] = week([A]).day(22, [A2]);
  assert.equal(decode(mail, 'WKSCHED'), null);
});

test('同じ変更は翌日もう一度送らない', () => {
  const m = week([A, B]);
  assert.equal(m.day(22, [A2]).length, 1);
  assert.equal(m.day(23).length, 0);
});

test('別の日の変更も最新の1通にすべて載せる', () => {
  const m = week([A, B]);
  m.day(22, [A2, B]);
  const [mail] = m.day(23, [A2]);
  assert.deepEqual(data(mail).labels, ['01 変更 12/23(水) 14:00 定例', '02 中止 12/25(金) 15:00 面談']);
});

test('2回動いた予定は、途中の日時も探す対象にする', () => {
  const m = week([A]);
  m.day(22, [A2]);
  const [mail] = m.day(23, [{ ...A, start: '2026-12-25T09:00', end: '2026-12-25T10:00' }]);
  assert.deepEqual(entries(mail)[0].o.map(o => o.s), ['2026/12/22 10:00', '2026/12/23 14:00', '2026/12/25 09:00']);
});

test('元に戻った予定も知らせる', () => {
  const m = week([A]);
  m.day(22, [A2]);
  const [mail] = m.day(23, [A]);
  assert.match(mail.text, /■ 変更（元に戻りました）：定例\n  12\/22\(火\) 10:00-11:00 @会議室\n/);
  assert.equal(entries(mail)[0].s, '2026/12/22 10:00');
  assert.deepEqual(entries(mail)[0].o.map(o => o.s), ['2026/12/22 10:00', '2026/12/23 14:00']);
});

test('中止した予定が復活したら今の内容で知らせる', () => {
  const m = week([A]);
  m.day(22, []);
  const [mail] = m.day(23, [A2]);
  assert.equal(entries(mail).length, 1);
  assert.equal(entries(mail)[0].d, 0);
  assert.equal(entries(mail)[0].s, '2026/12/23 14:00');
});

test('知らせた追加が中止になったら消す対象にする', () => {
  const m = week([]);
  m.day(22, [N]);
  const [mail] = m.day(23, []);
  assert.deepEqual(entries(mail), [{ t: '打合せ', d: 1, o: [{ t: '打合せ', s: '2026/12/24 13:00' }] }]);
});

test('中止を知らせた後も、次の変更メールに日時付きで載せ続ける', () => {
  const m = week([A, B]);
  m.day(22, [A]);
  const [mail] = m.day(23, [A2]);
  assert.match(mail.text, /■ 中止・週外へ移動：面談\n  12\/25\(金\) 15:00-16:00\n/);
});

test('場所だけの変更を知らせる', () => {
  const [mail] = week([A]).day(22, [{ ...A, location: '' }]);
  assert.match(mail.text, /■ 変更：定例\n  場所: 会議室 → なし\n/);
});

test('タイトルだけの変更は、古いタイトルでも探す', () => {
  const [mail] = week([A]).day(22, [{ ...A, title: '月例' }]);
  assert.match(mail.text, /■ 変更：月例\n  タイトル: 定例 → 月例\n/);
  assert.deepEqual(entries(mail)[0].o.map(o => o.t), ['定例', '月例']);
});

test('終日に変わった予定は、開始時刻 00:00 で探せる', () => {
  const [mail] = week([A]).day(22, [{ ...A, start: '2026-12-22T00:00', end: '2026-12-24T00:00', allDay: true }]);
  assert.match(mail.text, /日時: 12\/22\(火\) 10:00-11:00 → 12\/22\(火\)-12\/23\(水\) 終日/);
  const [e] = entries(mail);
  assert.deepEqual([e.a, e.s, e.e, e.o[1].s], [1, '2026/12/22', '2026/12/23', '2026/12/22 00:00']);
});

test('日時の表示', () => {
  const { g } = loadGas({ now: '2026-12-21T07:10' });
  assert.equal(g.fmtRange_({ s: '2026/12/22', e: '2026/12/22', a: 1 }), '12/22(火) 終日');
  assert.equal(g.fmtRange_({ s: '2026/12/22 22:00', e: '2026/12/23 08:00', a: 0 }), '12/22(火) 22:00-12/23(水) 08:00');
});

test('送信に失敗したら記録を変えず、次の確認で送る', () => {
  const m = week([A]);
  const before = plain(m.g.loadState_());
  m.setFailMail(true);
  assert.throws(() => m.day(22, [A2]), /送信失敗/);
  assert.deepEqual(plain(m.g.loadState_()), before);
  m.setFailMail(false);
  assert.equal(m.day(23).length, 1);
});

test('記号を含むタイトルでも表示と一覧の選択が崩れない', () => {
  const [mail] = week([A]).day(22, [A, { ...N, title: '<b>&v1.0' }]);
  assert.match(mail.html, /&lt;b&gt;&amp;v1\.0/);
  assert.doesNotMatch(mail.html, /<b>&v/);
  // ショートカットの辞書は「.」を階層の区切りとして扱うので、キーには使わない
  assert.deepEqual(data(mail).labels, ['01 追加 12/24(木) 13:00 <b>&v1．0']);
  assert.equal(entries(mail)[0].t, '<b>&v1.0');
});

const KEPT_NOTE = '（同じタイトル・開始日時の予定がほかにもあるため、古い予定は自動で消えません。iPhoneで確認してください）';

test('同じ内容の予定が残っている変更は、自動で消えないことを知らせる', () => {
  const twin = { ...A, id: 'a2' };
  for (const moved of [A2, { ...A, location: '別室' }]) {
    const [mail] = week([A, twin]).day(22, [moved, twin]);
    assert.ok(mail.text.includes(KEPT_NOTE));
    assert.ok(mail.html.includes(KEPT_NOTE));
  }
  assert.ok(!week([A]).day(22, [A2])[0].text.includes(KEPT_NOTE));
});

test('同じ内容の予定が残っている中止は、消す対象にしない', () => {
  const [mail] = week([A, { ...A, id: 'a2' }]).day(22, [A]);
  assert.ok(mail.text.includes('■ 中止・週外へ移動：定例\n  12/22(火) 10:00-11:00 @会議室\n  ' + KEPT_NOTE));
  assert.equal(data(mail), null);
  assert.doesNotMatch(mail.html, /長押し/);
});

test('動いた予定の元の枠に別の同名予定があれば、その枠は探す対象から外す', () => {
  const [mail] = week([A, { ...A, id: 'a2' }]).day(22, [A2, { ...A, id: 'a2' }]);
  assert.deepEqual(entries(mail)[0].o, [{ t: '定例', s: '2026/12/23 14:00' }]);
});

test('同じ内容で作り直された予定は、1件に入れ替える', () => {
  const [mail] = week([A]).day(22, [{ ...A, id: 'new' }]);
  assert.deepEqual(entries(mail).map(e => [e.d, e.o]), [[0, [{ t: '定例', s: '2026/12/22 10:00' }]]]);
});

test('再送したメールの内容が翌朝までに消えたら知らせる', () => {
  const m = week([]);
  m.setNow('2026-12-22T12:00');
  m.setEvents([N]);
  m.g.sendWeeklySchedule();
  const [mail] = m.day(23, []);
  assert.deepEqual(entries(mail), [{ t: '打合せ', d: 1, o: [{ t: '打合せ', s: '2026/12/24 13:00' }] }]);
  assert.equal(m.day(24).length, 0);
});

test('前の週から始まる予定も探す期間に入れる', () => {
  const trip = { id: 't', title: '出張', start: '2026-12-18T00:00', end: '2026-12-23T00:00', allDay: true };
  const [mail] = week([trip]).day(22, [{ ...trip, location: '大阪' }]);
  assert.equal(data(mail).from, '2026/12/17');
});

test('テスト送信は、sendTestMail の予定に対する変更・追加・中止を送る', () => {
  const m = loadGas({ now: '2026-12-25T12:00' });
  m.g.sendTestMail();
  m.g.sendTestChangeMail();
  const first = decode(m.mails[0]);
  const d = data(m.mails[1]);
  const [a, b, c, e] = d.labels.map(l => d.events[l]);
  assert.equal(m.mails[1].subject, '【テスト】予定の変更（4件）');
  assert.deepEqual([a.t, a.s, a.d], ['テスト予定A', '2026/12/26 11:00', 0]);
  assert.equal(a.o[0].s, first.events[first.labels[0]].s);
  assert.deepEqual([b.t, b.d], ['テスト予定C', 0]);
  assert.deepEqual([c.t, c.d, c.o[0].s], ['テスト予定B', 1, first.events[first.labels[1]].s]);
  assert.deepEqual([e.t, e.d, e.o], ['テスト終日', 1, [{ t: 'テスト終日', s: '2026/12/27 00:00' }]]);
  assert.equal(m.props.size, 0);
});

test('テストの予定が来週にかかっても探す期間に入る', () => {
  const m = loadGas({ now: '2026-12-27T12:00' }); // 日曜 → 予定は翌週月曜
  m.g.sendTestChangeMail();
  assert.ok(data(m.mails[0]).to > '2026/12/28');
});

test('setupTrigger は月曜用と毎朝用を1つずつ作り、ほかのトリガーは残す', () => {
  const m = loadGas({ now: '2026-12-21T07:10' });
  m.g.ScriptApp.newTrigger('other').timeBased().everyDays(1).create();
  m.g.setupTrigger();
  m.g.setupTrigger();
  assert.deepEqual(m.triggers.map(t => [t.fn, t.weekDay, t.everyDays, t.hour]), [
    ['other', undefined, 1, undefined],
    ['sendWeeklySchedule', 'MONDAY', undefined, 7],
    ['sendWeeklyChanges', undefined, 1, 7],
  ]);
});
