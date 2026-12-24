# 週途中の予定変更の反映 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 今週の予定が変わった翌朝に変更メールを送り、新しいショートカット「予定変更」でiPhoneの古い予定を入れ替え・削除できるようにする。

**Architecture:** 月曜の送信後に予定をスクリプトプロパティへ保存し、火〜日の朝に現在の予定と比べる。変化があれば、月曜からの全変更と、消す対象になる過去の内容をトークンにしてメールする。月曜のメールと「予定追加」は変えない。

**Tech Stack:** Google Apps Script (V8)、Node.js標準の `node:test`、iPhoneショートカット

**Spec:** docs/superpowers/specs/2026-12-24-weekly-change-sync-design.md

## Global Constraints

- 追加パッケージなし。GASの権限を増やさず `CalendarApp` を使う。
- 月曜のメール（件名・HTML・テキスト・トークン）は1文字も変えない。
- 変更メールの目印は `WKCHANGE`。中止の登録データに `s`・`e`・`a`・`l` を入れない。
- 変更メールは火〜日の朝に最大1通。前回の通知から変化がなければ送らない。
- コメント・文言は日本語。GASの内部関数は末尾 `_`。

## Review Focus

1. 同じIDの繰り返し予定や、同じタイトル・開始日時の予定が複数ある → 残っている予定を消す指示を出さない（Task 2・3）
2. 日本語の長い予定が多数ある → 保存が1項目9KBを超えない（Task 2）
3. メール送信が失敗した → 通知済みにならず、次の実行で送られる（Task 3）
4. 中止した予定が復活した → 現在の内容で載る（Task 3）
5. タイトルに `<`・`&`・`.` がある → 表示も一覧の選択も崩れない（Task 3）

## ファイル構成と型

- `gas/WeeklySchedule.gs`（変更）：月曜の送信、共通のメール部品、トリガー
- `gas/WeekState.gs`（新規）：予定の対応付け、保存と読み込み
- `gas/ChangeNotice.gs`（新規）：毎朝の確認、変更メール、テスト送信
- `tests/gas-mock.js`、`tests/*.test.js`（新規）
- `Item` = `{id, title, start: Date, end: Date, allDay, location}`
- `Ev` = `{t, s, e, a, l}`（`buildEvent_` の戻り値）
- `Old` = `{t, s}`（`s` は常に `yyyy/MM/dd HH:mm`）
- `Rec` = `{id, base: Ev|null, last: Ev|null, touched: boolean, sent: Old[]}`（`base` = 月曜の内容、`last` = 最後に通知した内容、`sent` = 通知したことのある内容）
- `State` = `{week: 'yyyy/MM/dd', records: Rec[]}`

---

### Task 1: テスト基盤と共通部品の切り出し

**Files:** Create `tests/gas-mock.js`, `tests/weekly.test.js` / Modify `gas/WeeklySchedule.gs`

**Interfaces:**
- Produces: `loadGas({now, events}) → {g, mails, props, triggers, logs, setNow, setEvents, failMail}`、`decode(mail, prefix) → object`
- Produces: `fetchWeekItems_(monday: Date) → Item[]`、`buildButtonHtml_(token, caption, shortcutName) → string`、`buildToken_(obj, prefix = TOKEN_PREFIX) → string`、`testItems_() → Item[]`

- [ ] **Step 1:** 現在の動作を固定するテストを書く：テスト送信の復元、予定なし、月曜メールの件名・HTML・テキストの全文一致
- [ ] **Step 2:** Run: `node --test tests/*.test.js` Expected: 全件PASS（変更前のコードで）
- [ ] **Step 3:** 4つの関数を切り出す
- [ ] **Step 4:** Run: `node --test tests/*.test.js` Expected: 全件PASS
- [ ] **Step 5:** コミット

### Task 2: 週の状態

**Files:** Create `gas/WeekState.gs`, `tests/state.test.js` / Modify `gas/WeeklySchedule.gs`

**Interfaces:**
- Consumes: Task 1の `fetchWeekItems_`、既存の `buildEvent_`
- Produces: `toOld_(ev: Ev) → Old`、`addSent_(sent: Old[], ev: Ev) → Old[]`（重複は足さない）、`reconcile_(records: Rec[], items: Item[]) → {rec: Rec, now: Ev|null}[]`、`loadState_() → State|null`、`saveState_(state)`、`recordWeeklyMail_(monday: Date, items: Item[])`

`reconcile_` は同じIDの中で、(1) `last.s` が一致する記録、(2) 残りの `last` ありの記録と予定を日時順、(3) `last` が `null` の記録、の順に対応付ける。余った予定は `{id, base: null, last: null, touched: false, sent: []}`、余った記録は `now = null`。

- [ ] **Step 1:** 失敗するテストを書く：日時変更、繰り返しの1回だけ移動、同じID・同じ日時の2件、中止後の復活、日本語100件の保存と復元（各値がUTF-8で9000バイト未満）、件数が減ったとき古い分割データが残らない、月曜送信後の保存（0件でも）、同じ週の再実行で `base`・`last`・`touched` を引き継ぎ `sent` に足す、送信失敗なら保存しない、`sendTestMail` は保存しない
- [ ] **Step 2:** Run: `node --test tests/state.test.js` Expected: FAIL（関数未定義）
- [ ] **Step 3:** 実装。プロパティ名は `WEEK_STATE_COUNT`、`WEEK_STATE_0`…。JSONをBase64にして8000文字ごとに分ける
- [ ] **Step 4:** Run: `node --test tests/*.test.js` Expected: 全件PASS
- [ ] **Step 5:** コミット

### Task 3: 変更メールとトリガー

**Files:** Create `gas/ChangeNotice.gs`, `tests/change.test.js` / Modify `gas/WeeklySchedule.gs`

**Interfaces:**
- Consumes: Task 1・2の全関数
- Produces: `sendWeeklyChanges()`、`sendTestChangeMail()`、`fmtRange_(ev: Ev) → string`、`CONFIG.CHANGE_SHORTCUT_NAME = '予定変更'`

表示：
- 件名 `【予定の変更】12/21〜12/27（3件）`、ボタン `iPhoneに反映（長押し）`
- 種別は `変更` / `追加` / `中止・週外へ移動`。`base` と同じ内容に戻ったものは `変更（元に戻りました）`
- 日時は `12/22(火) 10:00-11:00`、日またぎ `12/22(火) 22:00-12/23(水) 08:00`、終日 `12/22(火) 終日`、複数日 `12/22(火)-12/23(水) 終日`
- 変更は `base` との違いだけを `旧 → 新` で示す（日時・タイトル・場所。空の場所は `なし`）
- 表示名は `01 変更 12/23(水) 14:00 定例`、種別は `変更`/`追加`/`中止`、中止は最後に通知した日時。並びは日時順
- `from` = 月曜と `o` の開始日の早い方の前日、`to` = 次の月曜と `o` の開始日の遅い方の翌日

- [ ] **Step 1:** 失敗するテストを書く：変化なし・月曜・保存なし・別の週は0通／変更・追加・中止で1通（文言、`o`、`d`、中止に `s` なし）／同じ変更は翌日送らない／火・水の別々の変更が水曜に両方載る／元に戻る／復活／通知した追加の中止／場所だけ／終日への切り替え／送信失敗で保存が変わらず次に送る／`<b>&` のエスケープ／`.` の置き換え／予定追加の正規表現に一致しない／同じ内容の別の予定が残る中止は登録データに入らない／同じ内容で作り直された予定
- [ ] **Step 2:** Run: `node --test tests/change.test.js` Expected: FAIL
- [ ] **Step 3:** 実装。確認 → 送信 → `last`・`touched`・`sent` を更新して保存
- [ ] **Step 4:** `sendTestChangeMail` のテストと実装：`testItems_()` のAを1時間後へ変更、Bを中止、Cを追加。保存データは変えない
- [ ] **Step 5:** `setupTrigger` のテストと実装：月曜と毎日の2つ。2回実行しても各1つ。他の関数のトリガーは消さない
- [ ] **Step 6:** Run: `node --test tests/*.test.js` Expected: 全件PASS
- [ ] **Step 7:** コミット

### Task 4: 手順書とREADME

**Files:** Create `shortcut/README-change.md` / Modify `README.md`

- [ ] **Step 1:** 「予定変更」の作り方を書く。「予定追加」を複製して直す手順にし、アクション名は実機確認前と明記する。タイトルの条件なしで削除しないよう警告を入れる
- [ ] **Step 2:** `README.md` に、使い方、構成、設定、登録データ、既知の制約、導入手順、テスト方法を足す
- [ ] **Step 3:** コミット

### Task 5: 実機確認（ユーザー作業）

- [ ] 事前確認：タイトルで検索し、共有シートから削除できるか。アクションの正しい名前
- [ ] `sendTestMail` を「予定追加」で登録 → 同じ日に `sendTestChangeMail` を「予定変更」で反映 → Aは1時間後に1件、Bは消える、終日は1件のまま、Cが増える
- [ ] もう一度反映しても件数が増えない
