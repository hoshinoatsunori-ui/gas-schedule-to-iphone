const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas, plain } = require('./gas-mock');

const MONDAY = '2026-12-21T07:10';
const load = (events = []) => loadGas({ now: MONDAY, events });
const item = (id, start, title = id) => ({
  id, title, start: new Date(start), end: new Date(new Date(start).getTime() + 3600e3), allDay: false, location: '',
});
const rec = (g, it) => {
  const ev = plain(g.buildEvent_(it));
  return { id: it.id, base: ev, last: ev, touched: false, sent: [{ t: ev.t, s: ev.s }] };
};
/** 対応付けの結果を「前の開始日時 → 今の開始日時」で表す */
const pairs = list => plain(list).map(x => [x.rec.last && x.rec.last.s, x.now && x.now.s]);

test('照合用の開始日時は終日でも時刻まで持つ', () => {
  const { g } = load();
  assert.deepEqual(plain(g.toOld_({ t: '休暇', s: '2026/12/22' })), { t: '休暇', s: '2026/12/22 00:00' });
  assert.deepEqual(plain(g.toOld_({ t: '定例', s: '2026/12/22 10:00' })), { t: '定例', s: '2026/12/22 10:00' });
});

test('照合用の内容は重複して足さない', () => {
  const { g } = load();
  const once = g.addSent_([], { t: '定例', s: '2026/12/22 10:00' });
  assert.equal(g.addSent_(once, { t: '定例', s: '2026/12/22 10:00' }).length, 1);
  assert.equal(g.addSent_(once, { t: '定例', s: '2026/12/22 11:00' }).length, 2);
});

test('日時が変わった予定を同じ記録に対応付ける', () => {
  const { g } = load();
  const out = g.reconcile_([rec(g, item('a', '2026-12-22T10:00'))], [item('a', '2026-12-23T14:00')]);
  assert.deepEqual(pairs(out), [['2026/12/22 10:00', '2026/12/23 14:00']]);
});

test('繰り返し予定は変わっていない回を先に対応付ける', () => {
  const { g } = load();
  const records = [rec(g, item('r', '2026-12-22T10:00')), rec(g, item('r', '2026-12-24T10:00'))];
  // 火曜の回が金曜へ移動。日時順だけで対応付けると、火→木・木→金と誤る
  const out = g.reconcile_(records, [item('r', '2026-12-24T10:00'), item('r', '2026-12-25T10:00')]);
  assert.deepEqual(pairs(out), [
    ['2026/12/22 10:00', '2026/12/25 10:00'],
    ['2026/12/24 10:00', '2026/12/24 10:00'],
  ]);
});

test('同じIDで同じ日時の予定が2件あっても1対1で対応付ける', () => {
  const { g } = load();
  const a = item('r', '2026-12-22T10:00');
  const out = g.reconcile_([rec(g, a), rec(g, a)], [a]);
  assert.deepEqual(pairs(out), [['2026/12/22 10:00', '2026/12/22 10:00'], ['2026/12/22 10:00', null]]);
});

test('新しい予定には空の記録を作る', () => {
  const { g } = load();
  const out = plain(g.reconcile_([], [item('n', '2026-12-22T10:00')]));
  assert.deepEqual(out[0].rec, { id: 'n', base: null, last: null, touched: false, sent: [] });
});

test('中止した予定が復活したら元の記録に対応付ける', () => {
  const { g } = load();
  const r = { ...rec(g, item('a', '2026-12-22T10:00')), last: null, touched: true };
  const out = plain(g.reconcile_([r], [item('a', '2026-12-22T10:00')]));
  assert.equal(out.length, 1);
  assert.equal(out[0].rec.touched, true);
  assert.equal(out[0].now.s, '2026/12/22 10:00');
});

test('日本語の長い予定100件を保存して復元できる', () => {
  const { g } = load();
  const records = Array.from({ length: 100 }, (_, i) =>
    rec(g, item('id' + i, '2026-12-22T10:00', '長い件名の定例会議😀'.repeat(10) + i)));
  const state = { week: '2026/12/21', records };
  g.saveState_(state); // 1項目9KBを超えると模擬が例外を投げる
  assert.deepEqual(plain(g.loadState_()), state);
});

test('データが短くなったら余った分割データを消す', () => {
  const { g, props } = load();
  const records = Array.from({ length: 100 }, (_, i) => rec(g, item('id' + i, '2026-12-22T10:00')));
  g.saveState_({ week: 'w', records });
  assert.ok(props.size > 2);
  g.saveState_({ week: 'w', records: [] });
  assert.deepEqual([...props.keys()].sort(), ['WEEK_STATE_0', 'WEEK_STATE_COUNT']);
});

test('保存データがなければ null', () => {
  assert.equal(load().g.loadState_(), null);
});

test('保存データが壊れていたら記録なしとして扱い、次の月曜に復旧する', () => {
  for (const breakIt of [p => p.set('WEEK_STATE_0', 'eyJ3'), p => p.delete('WEEK_STATE_0')]) {
    const m = load([MEETING]);
    m.g.sendWeeklySchedule();
    breakIt(m.props);
    m.setNow('2026-12-22T07:10');
    m.g.sendWeeklyChanges();
    assert.equal(m.mails.length, 1);
    assert.match(m.logs.join('\n'), /記録を読み込めません/);
    m.setNow('2026-12-28T07:10');
    m.g.sendWeeklySchedule();
    assert.equal(plain(m.g.loadState_()).week, '2026/12/28');
  }
});

const MEETING = { id: 'a', title: '定例', start: '2026-12-22T10:00', end: '2026-12-22T11:00' };

test('月曜の送信後に送った内容を保存する', () => {
  const { g } = load([MEETING]);
  g.sendWeeklySchedule();
  const ev = { t: '定例', s: '2026/12/22 10:00', e: '2026/12/22 11:00', a: 0, l: '' };
  assert.deepEqual(plain(g.loadState_()), {
    week: '2026/12/21',
    records: [{ id: 'a', base: ev, last: ev, touched: false, sent: [{ t: '定例', s: '2026/12/22 10:00' }] }],
  });
});

test('予定が0件の週も保存する', () => {
  const { g } = load();
  g.sendWeeklySchedule();
  assert.deepEqual(plain(g.loadState_()), { week: '2026/12/21', records: [] });
});

test('翌週の月曜には前の週の記録を引き継がない', () => {
  const m = load([MEETING]);
  m.g.sendWeeklySchedule();
  m.setNow('2026-12-28T07:10');
  m.g.sendWeeklySchedule();
  assert.deepEqual(plain(m.g.loadState_()), { week: '2026/12/28', records: [] });
});

test('同じ週に再送したら、送った内容を足して翌朝の通知待ちにする', () => {
  const m = load([MEETING]);
  m.g.sendWeeklySchedule();
  const before = plain(m.g.loadState_()).records[0];
  m.setNow('2026-12-22T12:00');
  m.setEvents([
    { ...MEETING, start: '2026-12-23T14:00', end: '2026-12-23T15:00' },
    { id: 'n', title: '打合せ', start: '2026-12-24T13:00', end: '2026-12-24T14:00' },
  ]);
  m.g.sendWeeklySchedule();
  const [a, n] = plain(m.g.loadState_()).records;
  assert.deepEqual(a, { ...before, pending: true, sent: [...before.sent, { t: '定例', s: '2026/12/23 14:00' }] });
  assert.deepEqual(n, { id: 'n', base: null, last: null, touched: false, pending: true, sent: [{ t: '打合せ', s: '2026/12/24 13:00' }] });
});

test('送信に失敗したら保存しない', () => {
  const m = load([MEETING]);
  m.setFailMail(true);
  assert.throws(() => m.g.sendWeeklySchedule(), /送信失敗/);
  assert.equal(m.g.loadState_(), null);
});

test('テスト送信は保存データに触れない', () => {
  const { g, props } = load();
  g.sendTestMail();
  assert.equal(props.size, 0);
});
