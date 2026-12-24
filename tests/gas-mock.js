/**
 * GASのAPIを模擬し、gas/*.gs を1つのコンテキストに読み込む（テスト専用）
 * 実際のGASと同じく、全ファイルの関数と定数は互いに参照できる
 */
process.env.TZ = 'Asia/Tokyo';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const GAS_DIR = path.join(__dirname, '..', 'gas');
const p2 = n => String(n).padStart(2, '0');

function formatDate(d, tz, pattern) {
  if (tz !== 'Asia/Tokyo') throw new Error('想定外のタイムゾーン: ' + tz);
  const v = {
    yyyy: d.getFullYear(), MM: p2(d.getMonth() + 1), dd: p2(d.getDate()),
    HH: p2(d.getHours()), mm: p2(d.getMinutes()), ss: p2(d.getSeconds()),
    M: d.getMonth() + 1, d: d.getDate(),
  };
  return pattern.replace(/yyyy|MM|dd|HH|mm|ss|M|d/g, k => v[k]);
}

/** 予定は {id, title, start, end, allDay, location}（start/end は 'yyyy-MM-ddTHH:mm'） */
function loadGas({ now, events = [] }) {
  let current = new Date(now).getTime();
  let calendar = events;
  let failMail = false;
  const mails = [];
  const logs = [];
  const triggers = [];
  const props = new Map();

  class MockDate extends Date {
    constructor(...args) { args.length ? super(...args) : super(current); }
    static now() { return current; }
  }
  const toEvent = ev => ({
    getId: () => ev.id || ev.title,
    getTitle: () => ev.title,
    getStartTime: () => new MockDate(ev.start),
    getEndTime: () => new MockDate(ev.end),
    isAllDayEvent: () => !!ev.allDay,
    getLocation: () => ev.location || '',
  });
  const cal = {
    getName: () => 'テスト', getId: () => 'test',
    getEvents: (from, to) => calendar
      .filter(ev => new Date(ev.start) < to && new Date(ev.end) > from)
      .sort((x, y) => new Date(x.start) - new Date(y.start))
      .map(toEvent),
  };
  const store = {
    getProperty: k => (props.has(k) ? props.get(k) : null),
    setProperty: (k, v) => {
      // 公式の上限：1項目 9KB
      if (Buffer.byteLength(String(v)) > 9 * 1024) throw new Error('プロパティが大きすぎます: ' + k);
      props.set(k, String(v));
    },
    deleteProperty: k => { props.delete(k); },
    getKeys: () => [...props.keys()],
  };

  const g = {
    console, Date: MockDate,
    Session: { getScriptTimeZone: () => 'Asia/Tokyo' },
    Logger: { log: s => logs.push(String(s)) },
    GmailApp: {
      sendEmail: (to, subject, text, opt = {}) => {
        if (failMail) throw new Error('送信失敗');
        mails.push({ to, subject, text, html: opt.htmlBody });
      },
    },
    CalendarApp: { getDefaultCalendar: () => cal, getCalendarById: () => cal },
    PropertiesService: { getScriptProperties: () => store },
    Utilities: {
      Charset: { UTF_8: 'UTF_8' }, formatDate,
      newBlob: data => ({
        getBytes: () => [...Buffer.from(data)],
        getDataAsString: () => Buffer.from(data).toString('utf8'),
      }),
      base64Encode: s => Buffer.from(s, 'utf8').toString('base64'),
      base64Decode: s => [...Buffer.from(s, 'base64')],
    },
    ScriptApp: {
      WeekDay: { MONDAY: 'MONDAY' },
      getProjectTriggers: () => [...triggers],
      deleteTrigger: t => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: fn => {
        const t = { fn, getHandlerFunction: () => fn };
        const b = {
          timeBased: () => b,
          onWeekDay: d => { t.weekDay = d; return b; },
          everyDays: n => { t.everyDays = n; return b; },
          atHour: h => { t.hour = h; return b; },
          create: () => { triggers.push(t); return t; },
        };
        return b;
      },
    },
  };
  vm.createContext(g);
  for (const f of fs.readdirSync(GAS_DIR).filter(n => n.endsWith('.gs')).sort()) {
    vm.runInContext(fs.readFileSync(path.join(GAS_DIR, f), 'utf8'), g, { filename: f });
  }
  return {
    g, mails, logs, triggers, props,
    setNow: d => { current = new Date(d).getTime(); },
    setEvents: list => { calendar = list; },
    setFailMail: v => { failMail = v; },
  };
}

/** ショートカットと同じ手順でトークンを復元する */
function decode(mail, prefix = 'WKSCHED') {
  const m = mail.text.match(new RegExp(`(?<=${prefix})[A-Za-z0-9_]+`));
  if (!m) return null;
  const b64 = m[0].replace(/_p/g, '+').replace(/_s/g, '/');
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

/** 別コンテキストのオブジェクトを deepEqual で比べられるようにする */
const plain = v => JSON.parse(JSON.stringify(v));

module.exports = { loadGas, decode, plain };
