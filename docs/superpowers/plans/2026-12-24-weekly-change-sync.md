# 週途中の予定変更の反映 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 今週の予定が変わった翌朝に変更メールを送り、iPhoneに登録済みの古い予定を入れ替え・削除できるようにする。

**Architecture:** 月曜の送信時に予定と印をスクリプトプロパティへ保存し、火〜日の朝に現在の予定と比べる。変化があれば、月曜からの全変更を既存と同じトークン形式でメールする。ショートカットはメモ欄の印で古い予定を探し、登録後に消す。

**Tech Stack:** Google Apps Script (V8)、Node.js標準の `node:test`、iPhoneショートカット

**Spec:** docs/superpowers/specs/2026-12-24-weekly-change-sync-design.md

## Global Constraints

- 追加パッケージなし。GASの権限を増やさず `CalendarApp` を使う。
- 既存トークン形式（`WKSCHED`、`_p`/`_s`、`labels`/`events`、`t,s,e,a,l`）は変えず、項目の追加だけにする。
- 月曜のメールの見た目は変えない。
- 中止の予定には `s` / `e` を入れない。
- 変更メールの送信は火〜日の朝に最大1通。前回の通知から変化がなければ送らない。
- コメント・文言は日本語。GASの内部関数は末尾 `_`。HTML内の絵文字は数値参照。

## Review Focus

1. 同じIDの繰り返し予定や、同じ日時・同じタイトルの予定が複数ある → 印が重複しない（Task 2）
2. 日本語の長い予定が多数ある → 保存が1項目の容量上限を超えない（Task 2）
3. メール送信が失敗した → 通知済みにならず、翌朝もう一度送られる（Task 3）
4. 中止した予定が復活した → 同じ印のまま現在の内容で載る（Task 3）
5. タイトルや場所に `<` や `&` がある → 変更メールの表示が崩れない（Task 3）

## ファイル構成

| ファイル | 役割 |
|---|---|
| `gas/WeeklySchedule.gs`（変更） | 月曜の送信、共通のメール部品、トリガー |
| `gas/WeekState.gs`（新規） | 印の割り当て、対応付け、保存と読み込み |
| `gas/ChangeNotice.gs`（新規） | 毎朝の確認、変更メール、そのテスト送信 |
| `tests/gas-mock.js`（新規） | GASの模擬。`.gs` を1つのコンテキストに読み込む |
| `tests/*.test.js`（新規） | テスト |
| `README.md`、`shortcut/README.md`（変更） | 手順と制約 |

共通の型：

- `Item` = `{id, title, start: Date, end: Date, allDay, location}`
- `Ev` = `{t, s, e, a, l}`（`buildEvent_` の戻り値。文字列で比較できる）
- `Rec` = `{k, id, base: Ev|null, last: Ev|null, touched: boolean}`（`base` = 月曜の内容、`last` = 最後に通知した内容）
- `State` = `{week: 'yyyy/MM/dd', from: 'yyyy/MM/dd', records: Rec[]}`

---

### Task 0: iPhone実機での事前確認（ユーザー作業）

結果が出るまでTask 4に進まない。削除できない場合は計画を止め、設計を見直す。

- [ ] **Step 1:** iPhoneのカレンダーに、タイトル「削除テスト」、日時は明日、メモ `WKTEST` の予定を手で作る
- [ ] **Step 2:** 新しいショートカット「削除確認」を作る：共有シートに表示（URL・テキスト）→ カレンダーの予定を検索（開始日が今後7日以内、可能ならメモに `WKTEST` を含む）→ 予定を削除
- [ ] **Step 3:** メモ欄の条件が選べない場合は、検索 → 各項目を繰り返す → If（繰り返し項目のメモが `WKTEST` を含む）→ 予定を削除、にする
- [ ] **Step 4:** Safariの共有シートから実行し、次を記録する：メモで絞り込めたか、削除できたか、確認画面が出たか、アクションの日本語名

### Task 1: テスト基盤と予定取得の切り出し

**Files:** Create `tests/gas-mock.js`, `tests/weekly.test.js` / Modify `gas/WeeklySchedule.gs`

**Interfaces:**
- Produces: `loadGas({now, events}) → {g, mails, props, triggers, setNow(d), setEvents(list), decode(mail)}`。`g` は `.gs` の関数を持つコンテキスト、`decode` は本文のトークンをJSONへ戻す。模擬の予定は `{id,title,start,end,allDay,location}`。タイムゾーンは `Asia/Tokyo`。`g.Date` の現在時刻は `now` に固定する
- Produces: `fetchWeekItems_(monday: Date) → Item[]`、`buildButtonHtml_(token: string, caption: string) → string`

- [ ] **Step 1:** `tests/weekly.test.js` に現在の動作を固定するテストを書く（リファクタ前から通るもの）
  - 「テスト送信のトークンが復元できる」：`labels.length === 3`、3件目が `a === 1` かつ `s === e`
  - 「予定なしは本文に『予定はありません。』、トークンなし」
  - 「月曜メールのHTML」：2件の予定でHTML全文を期待値として固定（トークン部分は `TOKEN` に置換）
- [ ] **Step 2:** `node --test tests/` → 全件PASS
- [ ] **Step 3:** `fetchWeekItems_` と `buildButtonHtml_` を切り出し、`sendWeeklySchedule` と `sendMail_` から使う。`Item.id` は `ev.getId()`
- [ ] **Step 4:** `node --test tests/` → 全件PASS（出力が変わっていない）
- [ ] **Step 5:** コミット `予定取得とボタンHTMLを関数に切り出し、テストを追加`

### Task 2: 印と週の状態

**Files:** Create `gas/WeekState.gs`, `tests/state.test.js` / Modify `gas/WeeklySchedule.gs`, `tests/weekly.test.js`

**Interfaces:**
- Consumes: `fetchWeekItems_`, `buildEvent_`
- Produces:
  - `makeKey_(id: string, s: string, used: Set<string>) → string`（`WK` + MD5の16進大文字10桁。`used` と重なれば連番を加えて作り直す）
  - `reconcile_(records: Rec[], items: Item[]) → {rec: Rec, now: Ev|null}[]`（全記録 + 新しい予定。引数は書き換えない）
  - `loadState_() → State|null`、`saveState_(state: State) → void`
  - `searchRange_(state: State) → {from: string, to: string}`（`from` = `state.from`、`to` = 週末日曜の翌日。`yyyy/MM/dd`）

`reconcile_` の対応付け（同じIDの中で、上から順に）：
1. `last.s` が一致する記録
2. 残った `last` ありの記録と残った予定を、それぞれ日時順に対応付ける
3. `last` が `null`（中止済み）の記録
4. 余った予定は新しい記録（`base`・`last` は `null`、`touched` は `false`）、余った記録は `now = null`

- [ ] **Step 1:** `tests/state.test.js` に失敗するテストを書く
  - 「日時が変わっても同じ印」：10:00→14:00で `rec.k` が同じ
  - 「繰り返し予定の1回だけ移動」：同じIDの火・木のうち木→金で、火の印は火のまま、木の印が金に付く
  - 「同じID・同じ日時の2件」「移動で空いた日時に新しい回」：印がすべて異なる
  - 「中止後に復活」：同じ印
  - 「保存と読み込み」：日本語の長いタイトル・場所の予定100件で、`loadState_()` が元と `deepEqual`、プロパティ1項目がUTF-8で8000バイト以下
  - 「件数が減ったときに古い分割データが残らない」
- [ ] **Step 2:** `node --test tests/state.test.js` → 関数未定義でFAIL
- [ ] **Step 3:** `gas/WeekState.gs` を実装。プロパティ名は `WEEK_STATE_COUNT`、`WEEK_STATE_0`…。デバッグ用の `LAST_RUN` / `LAST_ERROR` には触れない。模擬に `PropertiesService` と `Utilities.computeDigest` を足す
- [ ] **Step 4:** `tests/weekly.test.js` に失敗するテストを足す
  - 「月曜の登録データ」：各予定に `k`（`/^WK[0-9A-F]{10}$/`）と `d === 0`、全体に `from` / `to`
  - 「前週から続く予定」：`from` がその開始日の前日
  - 「送信後に保存」：`base` と `last` が送った内容と同じ。予定0件でも保存する
  - 「同じ週に再実行」：印・`base`・`last`・`touched` が変わらない。新しい予定の印は保存データには足さない（翌朝に「追加」として通知される）が、送るトークンには同じ印が入る
  - 「sendTestMail は保存データを変えない」
- [ ] **Step 5:** `sendWeeklySchedule` を実装。`from` は週内の最も早い開始日と月曜の早い方の前日。`sendMail_(subject, heading, items, range)` とし、`items` に `k` を持たせる。`sendTestMail` の印は `WKTEST00001`〜`3`、`range` は今日の前後7日
- [ ] **Step 6:** `node --test tests/` → 全件PASS
- [ ] **Step 7:** コミット `月曜の送信時に予定の印と内容を保存`

### Task 3: 変更メールとトリガー

**Files:** Create `gas/ChangeNotice.gs`, `tests/change.test.js` / Modify `gas/WeeklySchedule.gs`

**Interfaces:**
- Consumes: Task 1・2の全関数、`buildToken_`、`escHtml_`
- Produces: `sendWeeklyChanges()`、`sendTestChangeMail()`、`fmtRange_(ev: Ev) → string`

表示：

- 件名 `【予定の変更】12/21〜12/27（3件）`、ボタン `iPhoneに反映（長押し）`
- 種別は `変更` / `追加` / `中止・週外へ移動`。`base` と同じ内容に戻ったものは `変更（元に戻りました）`
- 日時は `12/22(火) 10:00-11:00`、日またぎは `12/22(火) 22:00-12/23(水) 08:00`、終日は `12/22(火) 終日`、複数日の終日は `12/22(火)-12/23(水) 終日`
- 変更は `base` から現在への違いだけを `旧 → 新` で示す（日時・タイトル・場所。空の場所は `なし`）
- 選択画面の表示名は `01 変更 12/23(水) 14:00 定例`。中止は最後に通知した日時を使い、種別は短く `中止`
- 並びは日時順。中止の登録データは `{k, d: 1, t}`、それ以外は `{t, s, e, a, l, k, d: 0}`

- [ ] **Step 1:** `tests/change.test.js` に失敗するテストを書く（月曜に送信 → 火曜以降に実行）
  - 「変化なし」「月曜」「保存データなし」「別の週の保存データ」：メール0通
  - 「変更・追加・中止」：1通。件名、各行の文言、トークンの `d`、中止に `s`/`e` がないこと、変更の `k` が月曜と同じこと
  - 「同じ変更を翌日もう一度」：2通目は送らない
  - 「火曜に変更、水曜に別の変更」：水曜のメールに両方載る
  - 「火曜に変更、水曜に元に戻る」：水曜に1通、`元に戻りました` と元の `s`
  - 「中止後に復活」：同じ `k`、`d === 0`
  - 「通知した追加が中止」：同じ `k` で `d === 1`
  - 「場所だけ」「終日への切り替え」：変更として1通
  - 「送信で例外」：例外が外へ出て、保存データは変わらず、次の実行で送られる
  - 「タイトルが `<b>&`」：HTMLに `&lt;b&gt;&amp;`
  - 「早い日へ動いて週の前から始まる予定」：`from` がその前日まで広がる
- [ ] **Step 2:** `node --test tests/change.test.js` → FAIL
- [ ] **Step 3:** `sendWeeklyChanges` を実装。順序は、確認 → 送信 → `last`・`touched`・`from` を更新して保存
- [ ] **Step 4:** `sendTestChangeMail` のテストと実装：`sendTestMail` と同じ印で、Aを1時間後へ変更、Bを中止、新しいC（`WKTEST00004`）を追加。保存データは変えない
- [ ] **Step 5:** `setupTrigger` のテストと実装：`sendWeeklySchedule`（月曜）と `sendWeeklyChanges`（毎日）を `SEND_HOUR` 時台に作る。2回実行しても各1つ。他の関数のトリガーは消さない
- [ ] **Step 6:** `node --test tests/` → 全件PASS
- [ ] **Step 7:** コミット `週途中の予定変更を毎朝メールで通知`

### Task 4: ショートカットの手順書とREADME

**Files:** Modify `shortcut/README.md`, `README.md`

**Interfaces:** Consumes: 登録データの `k`, `d`, `from`, `to` と、Task 0で確認したアクション名・方法

- [ ] **Step 1:** `shortcut/README.md` の「完成形」と手順を更新する。繰り返しの中の順序：`k`・`d` を取得 → `from`〜`to` でメモに `k` を含む予定を検索し変数 **古い予定** へ → `d` が1でなければ今までの処理（日付の変換を含む）で登録し、メモに `k` を入れる → **古い予定** を削除
- [ ] **Step 2:** 今のショートカットからの修正手順を別の節で書く。複製してから直す、どのアクションの前後に何を足すか、を示す。実物にある「時刻指定は5分前に通知、終日は通知なし」と選択画面の文言も反映する
- [ ] **Step 3:** `README.md` を更新する：使い方（変更メール）、構成、登録データの表、既知の制約（導入前の登録分は対象外、長押しが必要、反映は翌朝以降、メモの印を消すと照合できない）、テストの実行方法
- [ ] **Step 4:** 導入順を `README.md` に書く：ショートカットを修正 → GASの3ファイル（`Debug.gs` は任意）を配置 → `sendTestMail` → `sendTestChangeMail` → `setupTrigger`。変更メールは次の月曜の送信後から始まる
- [ ] **Step 5:** コミット `変更の反映に対応したショートカットの手順を追加`

### Task 5: 実機確認（ユーザー作業）

- [ ] `sendTestMail` の3件を登録 → `sendTestChangeMail` の3件を反映。結果：Aは1時間後に1件だけ、Bは消える、終日は1件のまま、Cが増える
- [ ] 同じ変更メールをもう一度反映しても件数が増えない
- [ ] メモに印のない同名の予定が残る
