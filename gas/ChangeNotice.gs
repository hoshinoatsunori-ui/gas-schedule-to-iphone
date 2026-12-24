/**
 * 週の途中の変更メール（火〜日の朝）＋ iPhoneショートカット「予定変更」
 *
 * 流れ
 *  1. 月曜に保存した予定（WeekState.gs）と今の予定を比べる
 *  2. 前回の通知から変化があれば、月曜からの変更をすべて載せたメールを送る
 *  3. メールのボタンを長押し →「共有…」→「予定変更」→ 反映したいものにチェック
 *
 * 関数
 *  - sendWeeklyChanges  : 本番（setupTrigger で毎朝のトリガーを作成）
 *  - sendTestChangeMail : 動作確認用（sendTestMail の予定に対する変更・追加・中止）
 *
 * 登録データは月曜のメールと同じ変換で、目印だけを WKCHANGE にする
 *   {"from":"2026/12/20", "to":"2026/12/28",
 *    "labels":["01 変更 12/23(水) 14:00 定例", ...],
 *    "events":{"01 変更 ...":{"t","s","e","a","l", "d":0, "o":[{"t":"定例","s":"2026/12/22 10:00"}, ...]}, ...}}
 *   - o         : iPhoneから消す予定のタイトルと開始日時（過去に知らせた内容すべて）
 *   - d=1       : 中止（登録しない。s / e / a / l は入れない）
 *   - from / to : o の予定を探す期間
 */

// 「予定追加」（WKSCHED）で誤って登録されないよう、目印を分ける
const CHANGE_TOKEN_PREFIX = 'WKCHANGE';

function sendWeeklyChanges() {
  const now = new Date();
  if (now.getDay() === 1) return; // 月曜は sendWeeklySchedule が送る

  const monday = getMondayStart_(now);
  const state = loadState_();
  if (!state || state.week !== fmt_(monday, 'yyyy/MM/dd')) {
    Logger.log('今週の記録がありません（次の月曜の送信後から変更を確認します）');
    return;
  }

  const list = reconcile_(state.records, fetchWeekItems_(monday)).map(({ rec, now: ev }) => {
    const changed = !!rec.pending || !sameEvent_(rec.last, ev);
    return { rec: { ...rec, touched: rec.touched || changed }, ev, changed };
  });
  if (!list.some(x => x.changed)) return;

  const active = list.filter(x => x.ev);
  const changes = list.filter(x => x.rec.touched).map(x =>
    buildChange_(x.rec, x.ev, active.filter(y => y !== x).map(y => toOld_(y.ev))));
  const rangeLabel = weekLabel_(monday);
  sendChangeMail_(`【予定の変更】${rangeLabel}`, `${rangeLabel} の予定の変更`, monday, changes);

  // 送信できてから通知済みにする（失敗したら次の確認でもう一度送る）
  saveState_({
    week: state.week,
    records: list.map(({ rec, ev }) => {
      const { pending, ...rest } = rec;
      return ev
        ? { ...rest, last: ev, sent: addSent_(rec.sent, ev) }
        : { ...rest, last: null, gone: lastKnown_(rec) };
    }),
  });
}

/** 動作確認用：sendTestMail を「予定追加」で登録した後、同じ日に実行する */
function sendTestChangeMail() {
  const [a, b, allDay] = testItems_();
  const later = (d, hours) => new Date(d.getTime() + hours * 60 * 60 * 1000);
  const moved = { ...a, start: later(a.start, 1), end: later(a.end, 1) };
  const added = { ...b, title: 'テスト予定C', start: later(a.start, 3), end: later(a.end, 3) };
  const sentRec = it => {
    const ev = buildEvent_(it);
    return { base: ev, last: ev, sent: [toOld_(ev)] };
  };
  sendChangeMail_('【テスト】予定の変更', 'テスト送信（変更）', getMondayStart_(a.start), [
    buildChange_(sentRec(a), buildEvent_(moved), []),
    buildChange_(sentRec(b), null, []),
    buildChange_(sentRec(allDay), null, []),
    buildChange_({ base: null, last: null, sent: [] }, buildEvent_(added), []),
  ]);
}

/* ========== 変更の組み立て ========== */

/** 今週からなくなった予定の、最後に分かっている内容 */
function lastKnown_(rec) {
  if (rec.last || rec.gone) return rec.last || rec.gone;
  const { t, s } = rec.sent[rec.sent.length - 1]; // 再送したメールにだけ載った予定
  return { t, s, e: s, a: 0, l: '' };
}

/**
 * 1件分の変更を組み立てる
 * others は今も残っているほかの予定。同じタイトル・開始日時なら、消さないよう対象から外す
 */
function buildChange_(rec, now, others) {
  const all = now ? addSent_(rec.sent, now) : rec.sent;
  const targets = all.filter(o => !others.some(x => sameOld_(x, o)));
  const kept = targets.length < all.length;
  if (!now) {
    const ev = lastKnown_(rec);
    return {
      kind: '中止', heading: '中止・週外へ移動', ev, details: describe_(ev), cancelled: true,
      targets, kept,
    };
  }

  const change = { ev: now, cancelled: false, targets, kept };
  if (!rec.base) return { ...change, kind: '追加', heading: '追加', details: describe_(now) };
  if (sameEvent_(rec.base, now)) {
    return { ...change, kind: '変更', heading: '変更（元に戻りました）', details: describe_(now) };
  }
  return { ...change, kind: '変更', heading: '変更', details: describeDiff_(rec.base, now) };
}

function describe_(ev) {
  return [fmtRange_(ev) + (ev.l ? ' @' + ev.l : '')];
}

function describeDiff_(from, to) {
  const lines = [];
  const add = (name, x, y) => { if (x !== y) lines.push(`${name}: ${x} → ${y}`); };
  add('日時', fmtRange_(from), fmtRange_(to));
  add('タイトル', from.t, to.t);
  add('場所', from.l || 'なし', to.l || 'なし');
  return lines;
}

/* ========== メール ========== */

function sendChangeMail_(subject, heading, monday, changes) {
  const sorted = changes.slice().sort((x, y) => compareText_(x.ev.s, y.ev.s));
  const count = `（${sorted.length}件）`;
  let text = `${heading}${count}\n`;
  let listHtml = '';

  sorted.forEach(c => {
    const lines = c.kept
      ? c.details.concat('（同じタイトル・開始日時の予定がほかにもあるため、古い予定は自動で消えません。iPhoneで確認してください）')
      : c.details;
    text += `\n■ ${c.heading}：${c.ev.t}\n${lines.map(x => `  ${x}\n`).join('')}`;
    listHtml += `<li style="margin-bottom:8px">${c.heading}：<b>${escHtml_(c.ev.t)}</b><br>`
              + `<small>${lines.map(escHtml_).join('<br>')}</small></li>`;
  });

  // 消す対象が残っていない中止は、残っている予定を消さないよう登録データに含めない
  const selectable = sorted.filter(c => c.targets.length || !c.cancelled);
  let buttonHtml = '';
  if (selectable.length) {
    const token = buildToken_(buildChangeData_(monday, selectable), CHANGE_TOKEN_PREFIX);
    buttonHtml = buildButtonHtml_(token, 'iPhoneに反映（長押し）', CONFIG.CHANGE_SHORTCUT_NAME);
    text += `\n---- 登録データ ----\n${token}\n`;
  }

  const html = `<h3>${escHtml_(heading)}${count}</h3>${buttonHtml}`
             + `<ul style="margin-top:0;padding-left:18px">${listHtml}</ul>`;
  GmailApp.sendEmail(CONFIG.TO_ADDRESS, subject + count, text, { htmlBody: html });
}

function buildChangeData_(monday, changes) {
  const labels = [];
  const events = {};
  changes.forEach((c, i) => {
    const time = c.ev.a ? '終日' : c.ev.s.slice(11);
    // ショートカットの辞書はキーの「.」を階層の区切りとして扱うので、全角に置き換える
    const label = `${String(i + 1).padStart(2, '0')} ${c.kind} ${fmtDay_(c.ev.s)} ${time} ${c.ev.t}`
      .replace(/\./g, '．');
    labels.push(label);
    events[label] = c.cancelled
      ? { t: c.ev.t, d: 1, o: c.targets }
      : { ...c.ev, d: 0, o: c.targets };
  });

  // 古い予定が週の外にあっても見つかるよう、探す期間を広げる
  const days = changes.reduce((all, c) => all.concat(c.targets.map(o => parseDay_(o.s))), []);
  const shift = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const from = shift(Math.min(monday, ...days), -1);
  const to = new Date(Math.max(shift(monday, 7), ...days.map(d => shift(d, 1))));
  return { from: fmt_(from, 'yyyy/MM/dd'), to: fmt_(to, 'yyyy/MM/dd'), labels, events };
}

/* ========== 日時の表示 ========== */

/** 「12/22(火) 10:00-11:00」「12/22(火)-12/23(水) 終日」の形にする */
function fmtRange_(ev) {
  const sameDay = ev.s.slice(0, 10) === ev.e.slice(0, 10);
  if (ev.a) return `${fmtDay_(ev.s)}${sameDay ? '' : '-' + fmtDay_(ev.e)} 終日`;
  const start = `${fmtDay_(ev.s)} ${ev.s.slice(11)}`;
  if (ev.s === ev.e) return start;
  return `${start}-${sameDay ? '' : fmtDay_(ev.e) + ' '}${ev.e.slice(11)}`;
}

function fmtDay_(s) {
  const d = parseDay_(s);
  return `${fmt_(d, 'M/d')}(${DAYS_JA[d.getDay()]})`;
}

function parseDay_(s) {
  const [y, m, d] = s.slice(0, 10).split('/').map(Number);
  return new Date(y, m - 1, d);
}
