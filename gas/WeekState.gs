/**
 * 今週の予定の記録（週の途中の変更を見つけるため）
 *
 * 月曜の送信後にスクリプトプロパティへ保存し、火〜日の朝に今の予定と比べる。
 *
 * 記録の形式
 *   {week:"2026/12/21", records:[{id, base, last, touched, pending, sent}, ...]}
 *   - base    : 月曜の内容（途中で増えた予定は null）
 *   - last    : 最後に知らせた内容（中止を知らせた予定は null）
 *   - touched : 変更メールに一度でも載せたか（載せた予定は週末まで載せ続ける）
 *   - pending : 今週のメールを再送したとき、変更メールで知らせる前の内容を送った
 *   - sent    : メールで知らせたことのある内容 [{t, s}, ...]（iPhoneで古い予定を探すのに使う）
 *   base / last は buildEvent_() と同じ {t, s, e, a, l}
 */

const STATE_KEY = 'WEEK_STATE_';
const STATE_CHUNK = 8000; // スクリプトプロパティは1項目9KBまでなので分割する

/* ========== 保存と読み込み ========== */

function saveState_(state) {
  const props = PropertiesService.getScriptProperties();
  // 英数字だけにして、文字数＝バイト数で分割できるようにする
  const data = Utilities.base64Encode(JSON.stringify(state), Utilities.Charset.UTF_8);
  const count = Math.ceil(data.length / STATE_CHUNK);
  for (let i = 0; i < count; i++) {
    props.setProperty(STATE_KEY + i, data.substr(i * STATE_CHUNK, STATE_CHUNK));
  }
  props.setProperty(STATE_KEY + 'COUNT', String(count));
  for (let i = count; props.getProperty(STATE_KEY + i) !== null; i++) {
    props.deleteProperty(STATE_KEY + i);
  }
}

/** 保存した記録を返す。ない・壊れている場合は null（次の月曜の送信で作り直される） */
function loadState_() {
  const props = PropertiesService.getScriptProperties();
  const count = Number(props.getProperty(STATE_KEY + 'COUNT'));
  if (!count) return null;
  let data = '';
  for (let i = 0; i < count; i++) data += props.getProperty(STATE_KEY + i);
  try {
    return JSON.parse(Utilities.newBlob(Utilities.base64Decode(data)).getDataAsString('UTF-8'));
  } catch (err) {
    // 保存の途中で失敗すると、新旧の分割データが混ざって読めなくなる
    Logger.log('⚠ 今週の記録を読み込めません: ' + err.message);
    return null;
  }
}

/** 月曜のメールで送った内容を保存する */
function recordWeeklyMail_(monday, items) {
  const week = fmt_(monday, 'yyyy/MM/dd');
  const old = loadState_();
  const resend = !!old && old.week === week; // 週の途中の再送。変更の記録は引き継ぐ

  const records = reconcile_(resend ? old.records : [], items).map(({ rec, now }) => {
    if (!now) return rec;
    const sent = addSent_(rec.sent, now);
    if (!resend) return { ...rec, base: now, last: now, sent };
    return sameEvent_(rec.last, now) ? { ...rec, sent } : { ...rec, pending: true, sent };
  });
  saveState_({ week, records });
}

/* ========== 予定の対応付け ========== */

/**
 * 記録と今の予定を対応付ける。戻り値は [{rec, now}]（now=null は今週からなくなった予定）
 * 繰り返し予定は各回のIDが同じなので、同じIDの中で次の順に対応付ける
 *   1. 開始日時が変わっていない回
 *   2. 残りを日時順
 *   3. 中止を知らせた予定（復活した場合）
 */
function reconcile_(records, items) {
  const result = records.map(rec => ({ rec, now: null }));
  const rest = items
    .map(it => ({ id: it.id, ev: buildEvent_(it) }))
    .sort((x, y) => compareText_(x.ev.s, y.ev.s));

  const assign = (targets, matches) => targets.forEach(r => {
    if (r.now) return;
    const i = rest.findIndex(x => x.id === r.rec.id && matches(r.rec, x.ev));
    if (i >= 0) r.now = rest.splice(i, 1)[0].ev;
  });
  const live = result.filter(r => r.rec.last)
    .sort((x, y) => compareText_(x.rec.last.s, y.rec.last.s));
  assign(live, (rec, ev) => rec.last.s === ev.s);
  assign(live, () => true);
  assign(result.filter(r => !r.rec.last), () => true);

  return result.concat(rest.map(({ id, ev }) => ({
    rec: { id, base: null, last: null, touched: false, sent: [] },
    now: ev,
  })));
}

/** iPhoneで古い予定を探すときの {タイトル, 開始日時}。終日の開始時刻は 00:00 */
function toOld_(ev) {
  return { t: ev.t, s: ev.s.length === 10 ? ev.s + ' 00:00' : ev.s };
}

function addSent_(sent, ev) {
  const old = toOld_(ev);
  return sent.some(o => sameOld_(o, old)) ? sent : sent.concat([old]);
}

function sameOld_(x, y) {
  return x.t === y.t && x.s === y.s;
}

function sameEvent_(x, y) {
  if (!x || !y) return !x && !y;
  return ['t', 's', 'e', 'a', 'l'].every(k => x[k] === y[k]);
}

function compareText_(x, y) {
  return x < y ? -1 : x > y ? 1 : 0;
}
