# 設計書：TriageGap（トリアージ・ギャップ）

## 1. 概要・システム構成

### 1.1 システム概要
既存の Express / TypeScript / EJS アプリケーション（`Ai-drive-Project-2026`）に、既存機能を一切損なわない独立モジュールとして「AI課題自動分解（トリアージ）」と「スキマ時間マッチング検索」を統合したタスク管理Webアプリ **TriageGap**（アプリ識別名：`TRIAGEGAP`）を追加する。

* **必須機能（`REQ-TRIAGEGAP-001`〜`006`）** を最優先の基盤とし、**追加機能（`REQ-TRIAGEGAP-007`〜`008`）** も同一のデータモデル・API体系上で拡張実装できるよう統合設計を行う（本書内では `[必須]` / `[追加]` を明記して区別する）。

### 1.2 システム構成図

```text
[ブラウザ (クライアント: EJS + Vanilla JS + CSS)]
   │  GET /triagegap (初期画面HTML取得)
   │  fetch() JSON API (/api/triagegap/*)
   ▼
[Vercel Serverless / Node.js Express Server (index.ts)]
   ├─ 共通ミドルウェア (express.json({ limit: '10kb' }), express.static('public'))
   ├─ 既存ルート (/, /todo, /ai, /ai/v2, /chat, /chat/v2, Socket.IO) ※変更なし
   └─ 新規マウント:
       ├─ /triagegap      ──▶ triagegapPageRouter (画面表示)
       └─ /api/triagegap  ──▶ triagegapApiRouter  (JSON API)
                                 │
                                 ▼
                       [triagegapController] (入力検証・HTTP応答整形)
                                 │
                    ┌────────────┴────────────┐
                    ▼                         ▼
         [triagegapService]        [triagegapModel]
         ・優先度スコア動的算出       ・パラメータ化SQL実行
         ・モード判定/AI呼び出し      ・クリーンアップ処理
                    │                         │
                    ▼                         ▼
         [Google Gemini API]       [PostgreSQL (Neon Free)]
         (@google/genai SDK)       (db.ts: pool max=2)
                                   ・triagegap_tasks
                                   ・triagegap_chats [追加]
                                   ・triagegap_chat_tasks [追加]
```

### 1.3 技術スタック・制約準拠
* **ランタイム / フレームワーク:** Node.js / Express (`^5.2.1`) / TypeScript (`^7.0.2`, `target: ES2022`, `module: commonjs`) / EJS (`^6.0.1`)
* **データベース:** PostgreSQL（`pg` `^8.23.1`）。既存 `db.ts` の `pool`（`max: 2`）を共有利用する。
* **AI連携:** `@google/genai` (`^3.1.0`)。環境変数 `GEMINI_API_KEY`、`GEMINI_MODEL`（規定値：`gemini-3.5-flash-lite`）、`AI_DISABLED`（規定値：`false`）により制御する。
* **通信方式:** 通常の HTTP `fetch`（JSON）のみを使用し、既存の Socket.IO サーバーには接続・干渉しない。
* **ホスティング:** Vercel（リポジトリ直下に `vercel.json` は存在せず、標準のビルド・実行構成に従う）。

---

## 2. 画面構成・画面遷移・利用手順

### 2.1 画面一覧・画面遷移
新規追加画面は `/triagegap` の単一画面（SPA風非同期更新）であり、TOP画面（`/`）からの導線および直接URLアクセスに対応する。

```text
[TOP画面: / (views/index.ejs)]
   │  リンククリック (<a href="/triagegap">TriageGap</a>)
   ▼
[TriageGap メイン画面: /triagegap (views/triagegap/index.ejs)]
   ├─ 初回表示時: GET /api/triagegap/tasks によりボード初期描画
   ├─ 課題登録 / スキマ時間検索 / モード不一致確認応答: POST /api/triagegap/interact (応答内の最新 tasks で右ペイン即時再描画)
   ├─ タスク完了 / 24時間以内復元: PATCH /api/triagegap/tasks/:id/status
   └─ タスク削除: DELETE /api/triagegap/tasks/:id
```

### 2.2 画面構成（2ペインレイアウト）
画面はPCでは左右2ペイン、スマートフォン幅では縦積み（左ペイン上・右ペイン下）となるレスポンシブ構成とする。

1. **ヘッダー部**
   * アプリタイトル（TriageGap）、サブタイトル（AI課題トリアージ＆スキマ時間タスク抽出）、TOP画面（`/`）へ戻るリンク。
2. **左ペイン：AI操作・スキマ時間相談エリア**
   * **モード切り替えスイッチ（ラジオボタン風タブ UI）:**
     * `[課題登録]`（デフォルト選択 / `mode = 'register'`）
     * `[スキマ時間検索]`（`mode = 'search'`）
   * **クイック検索パネル（`[スキマ時間検索]` 選択時に表示・強調）:**
     * 上限時間選択ボタン：`15分` / `30分` / `60分` / `指定なし(999分)`
     * 許容集中度選択ボタン：`低（眠い・疲れた）` / `中まで（普通）` / `すべて（集中できる）`
     * クイック抽出実行ボタン
   * **テキスト入力エリア:**
     * 課題要項・メモ貼り付け、または自然言語での相談入力用 `<textarea>`（文字数カウンター表示：最大 2,000 文字）
     * 送信ボタン（処理中は `disabled` 化＋スピナー表示で二重送信防止）
   * **AI応答・対話ログ表示エリア:**
     * 登録完了サマリー、スキマ時間検索の抽出結果カード＋おすすめ理由、`[追加]` 直近相談履歴、および **モード不一致時の確認カード**（「スイッチが『課題登録』ですが『スキマ時間検索』として実行しますか？」＋ `[課題登録として実行]` / `[スキマ時間検索として実行]` ボタン）を描画する。
3. **右ペイン：ハイブリッド優先度ボード**
   * **未完了タスク一覧（メインボード）:**
     * リアルタイム優先度スコア（`priority_score`）降順でソートされたカード一覧。
     * 各カードの表示要素：優先度バッジ（高/中/低の色分け）、タスクタイトル、締切日時（JSTフォーマット・期限超過/24h以内強調）、想定所要時間（例：`25分`）、必要集中度バッジ（低/中/高）、`[完了]` ボタン、`[削除]` ボタン。
   * **最近完了したタスク枠（折りたたみ可・24時間以内復元エリア）:**
     * `is_completed = TRUE` かつ `completed_at > NOW() - INTERVAL '24 hours'` のタスクを表示。
     * 各項目に完了経過時間と `[元に戻す]` ボタンを配置し、誤完了の取り消しを可能とする。

### 2.3 利用手順（ユーザー操作フロー）
1. **初期表示:** `/triagegap` を開くと未完了タスク（優先度順）と24時間以内完了タスクが右ペインに自動表示される。
2. **課題の一括分解登録:** 左ペインで `[課題登録]` を選び、シラバスや課題メモを入力して送信する。AIが小タスクへ分解・DB保存し、レスポンスに含まれる最新タスク一覧（`tasks`）を用いて右ペインのボードを即座に再描画する。
3. **モード不一致時の操作:** スイッチ設定と異なる意図の文章（例：`[課題登録]` のまま「あと20分しかない」と入力）を送った場合、左ペインに確認ボタンが表示される。ユーザーが意図した方のボタンを押すと、フロントエンドが保持していた入力文を再送信し確定実行される。
4. **スキマ時間でのタスク抽出:** `[スキマ時間検索]` に切り替え、クイック条件（時間＋集中度）を選択するか、`[追加]`「あと25分、少し眠い」と自由記述して送信すると、条件に合う未完了タスクが提示され、右ペインの優先度ボードも最新スコアで即時更新される。
5. **作業完了・復元・削除:** タスク完了時は `[完了]` を押す。誤操作時は24時間以内に `[元に戻す]` で復帰できる。不要タスクは `[削除]` で即座に削除する。

---

## 3. URL・HTTPメソッド・APIまたはフォーム仕様

既存の `todoController.ts` および `aiController.ts` に倣い、JSON APIのレスポンス形式は以下の共通エンベロープに統一する。

* **成功時:** `{ "status": "success", "data": { ... } }`
* **エラー時:** `{ "status": "error", "code": "<ERROR_CODE>", "message": "<ユーザー向け日本語メッセージ>", "details": [] }`

### 3.1 エンドポイント一覧

| No | メソッド | パス | 区分 | 概要 | 対応要件ID |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `GET` | `/triagegap`（`/triagegap/`） | 画面 | TriageGap メイン画面（EJS）のレンダリング | `REQ-TRIAGEGAP-001` |
| 2 | `GET` | `/api/triagegap/tasks` | API [必須] | 未完了タスク（動的優先度順）・24時間以内完了タスク・`[追加]`有効チャット履歴の一覧取得および期限切れ履歴クリーンアップ | `REQ-TRIAGEGAP-001`, `002`, `004`, `008` |
| 3 | `POST` | `/api/triagegap/interact` | API [必須/追加] | モードに応じた統合対話処理（AI課題分解登録 / クイック検索 / `[追加]`自然言語検索 / モード不一致確認）および最新未完了タスク一覧の返却 | `REQ-TRIAGEGAP-003`, `005`, `006`, `007`, `008` |
| 4 | `PATCH` | `/api/triagegap/tasks/:id/status` | API [必須] | タスクの完了更新（`isCompleted: true`）または24時間以内の未完了復元（`isCompleted: false`） | `REQ-TRIAGEGAP-002`, `008` |
| 5 | `DELETE` | `/api/triagegap/tasks/:id` | API [必須] | タスクの物理削除および孤立したチャット履歴の自動削除 | `REQ-TRIAGEGAP-002`, `008` |

---

### 3.2 各エンドポイント詳細仕様

#### (1) `GET /triagegap`（画面表示）
* **処理:** `views/triagegap/index.ejs` をレンダリングする。
* **テンプレート渡し値:**
  * `aiEnabled`: `Boolean(process.env.GEMINI_API_KEY) && process.env.AI_DISABLED !== 'true'`（画面上でAI機能が有効かどうかの初期表示制御用。APIキー本体は絶対に渡さない）
* **ステータスコード:** `200 OK`

#### (2) `GET /api/triagegap/tasks`（タスク一覧取得）
* **リクエスト:** パラメータなし
* **処理:**
  1. 完了から24時間以上経過したタスクにのみ紐づく `triagegap_chats` レコードを削除するクリーンアップを実行（`[追加]`）。
  2. 未完了タスク（`is_completed = FALSE`）を取得し、現在時刻基準で `priority_score` を算出・ソートする。
  3. 完了後24時間以内のタスク（`is_completed = TRUE AND completed_at > NOW() - INTERVAL '24 hours'`）を `completed_at DESC` で取得する。
  4. `[追加]` 生存中のチャット履歴（最新10件）を取得する。
* **レスポンス (`200 OK`):**
  ```json
  {
    "status": "success",
    "data": {
      "tasks": [
        {
          "id": 12,
          "groupId": "grp_1736600000_a1b2",
          "title": "データベース設計書のER図作成",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 30,
          "focusLevel": "medium",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T10:00:00.000Z",
          "priorityScore": 87
        }
      ],
      "recentlyCompleted": [
        {
          "id": 10,
          "groupId": "grp_1736590000_x9y8",
          "title": "参考文献リストの整理",
          "deadline": null,
          "estimatedMinutes": 15,
          "focusLevel": "low",
          "isCompleted": true,
          "completedAt": "2026-01-11T12:30:00.000Z",
          "createdAt": "2026-01-11T09:00:00.000Z",
          "priorityScore": 40
        }
      ],
      "chatHistory": []
    }
  }
  ```

#### (3) `POST /api/triagegap/interact`（登録・検索・意図判定統合API）
本エンドポイントは `actionType` によって以下の3パターンを処理する。なお、タスク登録完了時およびスキマ時間検索完了時には、クライアント側が右ペインの優先度ボード全体を1回の通信で即座に再描画できるよう、最新の未完了タスク一覧（優先度ソート済み）である **`tasks`** をレスポンスに含めて返却する。

* **リクエストボディ（JSON）:**
  ```json
  {
    "mode": "register",
    "actionType": "ai_text",
    "text": "1月13日17時までにWeb開発の設計書を提出する。まず要件確認(15分)とER図作成(30分)が必要。",
    "confirmedMode": false,
    "quickFilter": {
      "maxMinutes": 30,
      "maxFocusLevel": "low"
    }
  }
  ```
  * `mode`: `'register' | 'search'`（必須）
  * `actionType`: `'ai_text' | 'quick_filter'`（必須。`quick_filter` は `mode === 'search'` 時のみ有効）
  * `text`: `string`（`actionType === 'ai_text'` 時は必須・トリム後 1〜2,000文字）
  * `confirmedMode`: `boolean`（省略時 `false`。モード不一致確認UIでユーザーが明示選択した再送時は `true` を指定し、意図再確認をスキップして強制実行する）
  * `quickFilter`: `{ maxMinutes: number, maxFocusLevel: 'low' | 'medium' | 'high' }`（`actionType === 'quick_filter'` 時は必須）

* **レスポンスパターン A：モード不一致検知時 (`200 OK` / `confirmedMode === false` のみ発生)**
  ```json
  {
    "status": "success",
    "data": {
      "resultType": "mode_mismatch",
      "selectedMode": "register",
      "detectedIntent": "search",
      "message": "現在スイッチが「課題登録」に設定されていますが、入力内容は「スキマ時間検索」のようです。どちらで実行しますか？",
      "originalText": "あと20分しかないんだけど何ができる？"
    }
  }
  ```

* **レスポンスパターン B：課題登録完了時 (`201 Created`)**
  ```json
  {
    "status": "success",
    "data": {
      "resultType": "registered",
      "message": "課題文から 2 件のタスクを分解して登録しました。",
      "createdTasks": [
        {
          "id": 13,
          "groupId": "grp_1736601234_c3d4",
          "title": "Web開発設計書の要件確認",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 15,
          "focusLevel": "low",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T13:00:00.000Z",
          "priorityScore": 95
        }
      ],
      "tasks": [
        {
          "id": 13,
          "groupId": "grp_1736601234_c3d4",
          "title": "Web開発設計書の要件確認",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 15,
          "focusLevel": "low",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T13:00:00.000Z",
          "priorityScore": 95
        },
        {
          "id": 12,
          "groupId": "grp_1736600000_a1b2",
          "title": "データベース設計書のER図作成",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 30,
          "focusLevel": "medium",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T10:00:00.000Z",
          "priorityScore": 87
        }
      ]
    }
  }
  ```

* **レスポンスパターン C：スキマ時間検索完了時 (`200 OK` / 0件時も正常応答)**
  ```json
  {
    "status": "success",
    "data": {
      "resultType": "search_result",
      "appliedFilter": {
        "maxMinutes": 30,
        "maxFocusLevel": "low"
      },
      "message": "30分以内・低集中度で完了できるタスクが 1 件見つかりました。締切が最も近い「Web開発設計書の要件確認」から片付けるのがおすすめです。",
      "matchedTasks": [
        {
          "id": 13,
          "groupId": "grp_1736601234_c3d4",
          "title": "Web開発設計書の要件確認",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 15,
          "focusLevel": "low",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T13:00:00.000Z",
          "priorityScore": 95
        }
      ],
      "tasks": [
        {
          "id": 13,
          "groupId": "grp_1736601234_c3d4",
          "title": "Web開発設計書の要件確認",
          "deadline": "2026-01-13T08:00:00.000Z",
          "estimatedMinutes": 15,
          "focusLevel": "low",
          "isCompleted": false,
          "completedAt": null,
          "createdAt": "2026-01-11T13:00:00.000Z",
          "priorityScore": 95
        }
      ]
    }
  }
  ```

#### (4) `PATCH /api/triagegap/tasks/:id/status`（完了・24時間以内復元）
* **パスパラメータ:** `id`（正の整数）
* **リクエストボディ:** `{ "isCompleted": true }` または `{ "isCompleted": false }`
* **処理:**
  * `isCompleted === true` の場合：`is_completed = TRUE, completed_at = NOW()` に更新。
  * `isCompleted === false` の場合：`is_completed = TRUE AND completed_at > NOW() - INTERVAL '24 hours'` を条件に `is_completed = FALSE, completed_at = NULL` に更新。対象なし・24時間超過時はエラー返却。
* **レスポンス (`200 OK`):** `{ "status": "success", "data": { "task": { ... } } }`
* **エラー応答:** `400 BAD_REQUEST`（ID不正 / 24時間超過による復元不可）、`404 NOT_FOUND`（タスク不存在）

#### (5) `DELETE /api/triagegap/tasks/:id`（タスク削除）
* **パスパラメータ:** `id`（正の整数）
* **処理:**
  1. `DELETE FROM triagegap_tasks WHERE id = $1` を実行（`triagegap_chat_tasks` は `ON DELETE CASCADE` で自動削除）。
  2. `[追加]` 紐づくタスクが0件になった `triagegap_chats` レコードを削除するクリーンアップを実行。
* **レスポンス (`204 No Content`):** ボディなし（`todoController.ts` の `deleteTodo` と同一仕様）
* **エラー応答:** `400 BAD_REQUEST`（ID不正）、`404 NOT_FOUND`（タスク不存在）

---

## 4. 処理フロー・各層の責務

既存 `src/apps/todo/` および `src/apps/ai/` の設計パターンを踏襲し、Router / Controller / Service / Model の4層に責務を明確分離する。

### 4.1 各層の責務分担

| 層 | ファイル名 | 責務 |
| :--- | :--- | :--- |
| **Router** | `triagegapRouter.ts` | 画面ルーター（`triagegapPageRouter`）とAPIルーター（`triagegapApiRouter`）の定義、URLパスとControllerメソッドのマッピングのみを行う。 |
| **Controller** | `triagegapController.ts` | HTTPリクエストのパラメータ抽出、型・文字数・IDのバリデーション、Service/Modelの呼び出し、HTTPステータスコードおよび共通JSONエンベロープ形式でのレスポンス生成・例外捕捉を行う。 |
| **Service** | `triagegapService.ts` | ビジネスロジックの中核。①現在時刻基準の優先度スコア算出、②日本時間（JST）現在日時・曜日の生成、③Gemini API呼び出し（Structured Outputs による2択意図判定＋タスク抽出／検索条件抽出＋おすすめ理由生成）、④AI異常系エラーの `TriagegapServiceError` 変換を行う。 |
| **Model** | `triagegapModel.ts` | `db.ts` の `pool` を用いたSQL実行のみを担当。パラメータ化クエリ（`$1, $2...`）によるCRUD、スキマ時間条件フィルタリング、トランザクション制御、およびチャット履歴クリーンアップを実行し、DB行をキャメルケースのDTOへ変換する。 |

### 4.2 主要処理フロー

#### フローA：`POST /api/triagegap/interact`（AIテキスト送信時）
```text
1. [Controller] リクエストボディ検証 (mode, actionType, text の型・空文字・2000文字上限チェック)
2. [Controller] actionType === 'quick_filter' の場合
      ├─ AIを呼ばず [Model] searchTasks(maxMinutes, maxFocusLevel) および findIncompleteTasks() を実行
      └─ [Service] 抽出結果と最新未完了全件 (tasks) に優先度付与 → 200返却
3. [Controller] actionType === 'ai_text' の場合
      ├─ GEMINI_API_KEY 未設定 または AI_DISABLED === 'true' の場合 → 503 SERVICE_UNAVAILABLE 返却
      ├─ [Model] (追加機能) 文脈参照用に有効な直近チャット履歴を取得
      ├─ [Service] analyzeAndProcessText(mode, text, confirmedMode, recentChats) を実行
      │    ├─ サーバー現在時刻から JST の「YYYY年MM月DD日(曜日) HH:mm」を生成し System Instruction に埋め込み
      │    ├─ Gemini API (@google/genai) を Structured Outputs (responseSchema) 付きで呼び出し (25秒タイムアウト)
      │    └─ confirmedMode === false かつ AI判定意図 !== mode の場合
      │         └─ resultType: 'mode_mismatch' を返却（DB保存なし）
      ├─ [Service] AI判定意図 === 'register' の場合
      │    ├─ 抽出タスク配列が 0 件なら 422 UNPROCESSABLE_ENTITY（「登録できるタスクが見つかりませんでした」）
      │    ├─ [Model] トランザクション内で triagegap_tasks へ一括INSERT（および triagegap_chats / triagegap_chat_tasks 保存）
      │    ├─ [Model] 最新の未完了タスク全件 (findIncompleteTasks) を取得
      │    └─ [Service] 登録タスクおよび最新未完了全件 (tasks) に優先度スコアを付与 → 201 Created 返却
      └─ [Service] AI判定意図 === 'search' の場合
           ├─ AIが抽出した { maxMinutes, maxFocusLevel } で [Model] searchTasks() を実行（実在タスクのみ抽出）
           ├─ [Model] 最新の未完了タスク全件 (findIncompleteTasks) を取得
           ├─ [Service] ヒットした実在タスク群および最新未完了全件 (tasks) に優先度スコアを付与し、おすすめ理由を生成
           ├─ ヒット件数 >= 1 の場合のみ [Model] triagegap_chats / triagegap_chat_tasks に履歴保存（0件時は保存しない）
           └─ 200 OK 返却
```

#### フローB：ハイブリッド優先度スコア算出ロジック（`triagegapService.calculatePriorityScore`）
一覧取得（`GET /api/triagegap/tasks`）および登録・検索・更新応答時に、サーバーの現在時刻 `now = new Date()` を基準として全タスクに動的計算を行う。

1. **締切緊急度スコア（`deadlineScore`: 0〜70点）**
   * `deadline === null` → `10` 点
   * 残り時間 $H = (\text{deadline.getTime()} - \text{now.getTime()}) / (1000 \times 60 \times 60)$
   * $H \le 0$（期限切れ） → `70` 点
   * $0 < H \le 24$ → `65` 点
   * $24 < H \le 72$ → `50` 点
   * $72 < H \le 168$ → `30` 点
   * $H > 168$ → `15` 点
2. **手軽さスコア（`quicknessScore`: 0〜30点）**
   * 想定所要時間 $M = \text{estimatedMinutes}$
   * $M \le 15$ → `30` 点
   * $15 < M \le 30$ → `22` 点
   * $30 < M \le 60$ → `14` 点
   * $M > 60$ → `5` 点
3. **総合スコア・ソート順:**
   * `priorityScore = deadlineScore + quicknessScore`（最大100点）
   * ソートキー：① `priorityScore` 降順 → ② `deadline` 昇順（`null` は末尾） → ③ `estimatedMinutes` 昇順 → ④ `id` 昇順

#### フローC：Gemini API Structured Outputs スキーマ設計（`triagegapService`）
プロンプトインジェクション防止のため、`systemInstruction` にロール・現在JST日時・判定ルールを記述し、`contents` にユーザー入力のみを渡す。さらに `responseMimeType: "application/json"` と `responseSchema` を指定し、AI出力の構造を厳格に固定する。

```typescript
// Gemini Structured Outputs 定義イメージ（詳細設計）
{
  type: Type.OBJECT,
  properties: {
    detectedIntent: {
      type: Type.STRING,
      enum: ["register", "search"],
      description: "入力が新しい課題・タスクの登録メモなら register、空き時間や今の状況でできるタスクの相談・検索なら search"
    },
    tasks: {
      type: Type.ARRAY,
      description: "detectedIntent が register の場合に抽出する小タスク配列（search の場合は空配列）",
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: "具体的で短いタスク名（最大100文字）" },
          deadlineIso: { type: Type.STRING, nullable: true, description: "JST(+09:00)基準のISO8601日時文字列。記載なしはnull" },
          estimatedMinutes: { type: Type.INTEGER, description: "想定所要時間（分）。5〜480の整数" },
          focusLevel: { type: Type.STRING, enum: ["low", "medium", "high"], description: "必要集中度" }
        },
        required: ["title", "estimatedMinutes", "focusLevel"]
      }
    },
    searchCondition: {
      type: Type.OBJECT,
      nullable: true,
      description: "detectedIntent が search の場合に抽出する検索条件",
      properties: {
        maxMinutes: { type: Type.INTEGER, description: "利用可能な上限分数（指定なしは60）" },
        maxFocusLevel: { type: Type.STRING, enum: ["low", "medium", "high"], description: "許容できる最大集中度（眠い・疲れ=low、普通=medium、指定なし・元気=high）" }
      },
      required: ["maxMinutes", "maxFocusLevel"]
    },
    adviceMessage: {
      type: Type.STRING,
      description: "ユーザーへの簡潔な応答メッセージ（登録要約、または検索条件の解釈コメント）"
    }
  },
  required: ["detectedIntent", "tasks", "adviceMessage"]
}
```
※検索モード（`search`）での「今やるべきおすすめ理由」は、上記スキーマで抽出した `searchCondition` を用いて **SQLで実在する未完了タスクを絞り込んだ後**、ヒットした実在タスク一覧（タイトル・締切・分数・優先度スコア）のみをコンテキストとして渡すか、決定論的テンプレート＋AI補足コメント生成により **ハルシネーション（架空タスクの提案）を物理的に不可能にする** 構成とする。

---

## 5. DB設計・テーブル名・制約（DB使用時）

既存テーブルと完全に分離するため、すべてのテーブル・インデックスにプレフィックス `triagegap_` を付与し、`sql/triagegap/triagegap.sql` に定義する。

### 5.1 ER図

```text
+-----------------------------------+       +-----------------------------------+
|         triagegap_tasks           |       |         triagegap_chats           |
|-----------------------------------|       |-----------------------------------|
| PK id (SERIAL)                    |       | PK id (SERIAL)                    |
|    group_id (VARCHAR(64))         |       |    mode (VARCHAR(16))             |
|    title (VARCHAR(200))           |       |    user_message (TEXT)            |
|    deadline (TIMESTAMPTZ, NULL)   |       |    ai_response (TEXT)             |
|    estimated_minutes (INTEGER)    |       |    extracted_conditions (JSONB)   |
|    focus_level (VARCHAR(16))      |       |    created_at (TIMESTAMPTZ)       |
|    is_completed (BOOLEAN)         |       +-----------------------------------+
|    completed_at (TIMESTAMPTZ)     |                         │ 1
|    created_at (TIMESTAMPTZ)       |                         │
+-----------------------------------+                         ▼ *
                 │ 1                        +-----------------------------------+
                 └─────────────────────────▶|      triagegap_chat_tasks         |
                                            |-----------------------------------|
                                            | PK,FK chat_id (INTEGER)           |
                                            | PK,FK task_id (INTEGER)           |
                                            +-----------------------------------+
```

### 5.2 テーブル定義（`sql/triagegap/triagegap.sql`）

#### (1) `triagegap_tasks`（タスク管理テーブル：[必須]）
| カラム名 | データ型 | NULL | デフォルト | 制約・説明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `SERIAL` | NOT NULL | 自動採番 | `PRIMARY KEY` |
| `group_id` | `VARCHAR(64)` | NOT NULL | - | 一括登録グループ識別子 |
| `title` | `VARCHAR(200)` | NOT NULL | - | タスクタイトル（1〜200文字） |
| `deadline` | `TIMESTAMPTZ` | NULL | `NULL` | 締切日時（タイムゾーン付き・JST保存対応） |
| `estimated_minutes` | `INTEGER` | NOT NULL | `30` | `CHECK (estimated_minutes >= 1)` 想定所要時間（分） |
| `focus_level` | `VARCHAR(16)` | NOT NULL | `'medium'` | `CHECK (focus_level IN ('low', 'medium', 'high'))` 必要集中度 |
| `is_completed` | `BOOLEAN` | NOT NULL | `FALSE` | 完了フラグ |
| `completed_at` | `TIMESTAMPTZ` | NULL | `NULL` | 完了日時（24時間以内復元判定・履歴クリーンアップ基準） |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `NOW()` | 作成日時 |

* **インデックス:**
  * `idx_triagegap_tasks_active` ON `triagegap_tasks (is_completed, completed_at)`

#### (2) `triagegap_chats`（チャット履歴テーブル：[追加] `REQ-TRIAGEGAP-008`）
| カラム名 | データ型 | NULL | デフォルト | 制約・説明 |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `SERIAL` | NOT NULL | 自動採番 | `PRIMARY KEY` |
| `mode` | `VARCHAR(16)` | NOT NULL | - | `CHECK (mode IN ('register', 'search'))` 操作モード |
| `user_message` | `TEXT` | NOT NULL | - | ユーザー入力テキスト |
| `ai_response` | `TEXT` | NOT NULL | - | AI応答メッセージ |
| `extracted_conditions` | `JSONB` | NULL | `NULL` | 検索時の抽出条件（`{ maxMinutes, maxFocusLevel }` 等） |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | `NOW()` | 作成日時 |

#### (3) `triagegap_chat_tasks`（チャット・タスク紐づけ中間テーブル：[追加] `REQ-TRIAGEGAP-008`）
| カラム名 | データ型 | NULL | デフォルト | 制約・説明 |
| :--- | :--- | :--- | :--- | :--- |
| `chat_id` | `INTEGER` | NOT NULL | - | `REFERENCES triagegap_chats(id) ON DELETE CASCADE` |
| `task_id` | `INTEGER` | NOT NULL | - | `REFERENCES triagegap_tasks(id) ON DELETE CASCADE` |
| **複合主キー** | `PRIMARY KEY (chat_id, task_id)` | - | - | 重複紐づけ防止 |

### 5.3 チャット履歴ライフサイクルと自動削除クエリ（[追加]）
`REQ-TRIAGEGAP-008` に基づき、以下のタイミングでクリーンアップSQLを実行する。
* **実行タイミング:** `GET /api/triagegap/tasks` 実行時、および `DELETE /api/triagegap/tasks/:id` 実行時。
* **削除条件:** 「紐づくタスクが1件も存在しない（すべて削除された）」または「紐づくすべてのタスクが `is_completed = TRUE` かつ `completed_at <= NOW() - INTERVAL '24 hours'`（確定完了）となっている」`triagegap_chats` レコードを削除する。
  ```sql
  DELETE FROM triagegap_chats c
  WHERE NOT EXISTS (
    SELECT 1
    FROM triagegap_chat_tasks ct
    JOIN triagegap_tasks t ON t.id = ct.task_id
    WHERE ct.chat_id = c.id
      AND (
        t.is_completed = FALSE
        OR t.completed_at > NOW() - INTERVAL '24 hours'
      )
  );
  ```

---

## 6. 入力検証・認証認可・セキュリティ・例外処理

### 6.1 入力検証（バリデーション）ルール
フロントエンド（JS）とバックエンド（`triagegapController.ts`）の双方で検証を行う。

| 対象 | 検証条件 | 違反時のHTTPステータス・エラーコード |
| :--- | :--- | :--- |
| `mode` | `'register'` または `'search'` であること | `400 BAD_REQUEST` |
| `actionType` | `'ai_text'` または `'quick_filter'` であること（`quick_filter` は `mode === 'search'` 時のみ許可） | `400 BAD_REQUEST` |
| `text` | `actionType === 'ai_text'` 時、文字列であり `text.trim().length` が `1` 以上 `2000` 以下であること（既存 `10kb` ボディ上限内に安全に収まるサイズ） | `400 VALIDATION_ERROR` |
| `quickFilter.maxMinutes` | `1` 以上 `1440` 以下の整数であること | `400 VALIDATION_ERROR` |
| `quickFilter.maxFocusLevel` | `'low'` / `'medium'` / `'high'` のいずれかであること | `400 VALIDATION_ERROR` |
| パスパラメータ `:id` | `Number.isInteger(id) && id >= 1` であること | `400 BAD_REQUEST` |
| `isCompleted` | `typeof isCompleted === 'boolean'` であること | `400 BAD_REQUEST` |
| AI出力値のサニタイズ | `title` は最大200文字に切り詰め（空なら除外）、`estimatedMinutes` は `1〜480` の整数へ丸め（異常値は `30`）、`focusLevel` 不正値は `'medium'`、`deadlineIso` パース不能時は `null` へフォールバック | 正常処理継続（フェイルセーフ） |

### 6.2 認証認可・セキュリティ対策
* **認証認可:** 要件定義通り、授業用シングルボード構成のためログイン認証は設けない。
* **機密情報保護（`REQ-TRIAGEGAP-101`）:** `GEMINI_API_KEY`、`DATABASE_URL`、`GEMINI_MODEL`、`AI_DISABLED` はサーバー側でのみ参照し、クライアントJS・EJS出力・エラーメッセージには一切出力しない。
* **SQLインジェクション対策（`REQ-TRIAGEGAP-102`）:** `triagegapModel.ts` の全SQLでプレースホルダ（`$1, $2...`）を使用し、文字列連結によるSQL構築を禁止する。集中度フィルタも条件分岐または事前定義された許可値配列からパラメータ化して渡す。
* **XSS対策（`REQ-TRIAGEGAP-103`）:**
  * EJSテンプレート出力は `<%= ... %>`（自動エスケープ）のみを使用し、`<%- ... %>`（非エスケープ出力）は使用しない。
  * クライアントJS（`public/triagegap/app.js`）での動的DOM生成時は `innerHTML` へのユーザー入力・AI応答文字列の直接埋め込みを禁止し、`document.createElement` と `textContent` を使用する。
* **プロンプトインジェクション緩和（`REQ-TRIAGEGAP-105`）:** Gemini API 呼び出し時に `config.systemInstruction` と `contents`（ユーザー入力）を分離し、`responseSchema` によるJSON出力強制を行う。
* **DB接続リソース保護（`REQ-TRIAGEGAP-203`）:** `db.ts` の `pool` 上限が `max: 2` であるため、トランザクション利用時は必ず `try ... finally { client.release(); }` でコネクションを返却し、通常クエリは `pool.query()` を使用する。

### 6.3 例外処理・エラーコード一覧
既存の `aiService.ts` と同様にカスタムエラークラス `TriagegapServiceError` を定義し、生例外を隠蔽して統一フォーマットで返却する。

| HTTPステータス | `code` | 発生条件 | クライアントへの通知方針 |
| :--- | :--- | :--- | :--- |
| `400` | `BAD_REQUEST` / `VALIDATION_ERROR` | 入力パラメータ不正、文字数超過、24時間経過タスクへの復元要求 | 入力欄付近またはトーストで具体的理由を表示 |
| `404` | `NOT_FOUND` | 指定されたタスクIDが既に削除済み・存在しない | ボードを再取得して最新状態に同期 |
| `413` | `PAYLOAD_TOO_LARGE` | Expressの `10kb` ボディサイズ上限超過 | 入力文が長すぎる旨を表示 |
| `422` | `NO_TASKS_EXTRACTED` | AI分解の結果、登録可能なタスクが0件だった場合 | 課題内容が読み取れなかった旨を案内 |
| `429` | `RATE_LIMIT_EXCEEDED` | Gemini API 無料枠のレート制限超過 | 「AIの利用制限に達しました。少し時間をおいて再試行してください」と表示 |
| `502` | `AI_EMPTY_RESPONSE` | Gemini API からの応答が空またはJSONパース不能 | 「AIからの応答取得に失敗しました。再試行してください」と表示 |
| `503` | `SERVICE_UNAVAILABLE` | `GEMINI_API_KEY` 未設定 または `AI_DISABLED=true` | 「現在AI機能は停止中です（クイック検索・一覧操作は利用可能です）」と表示 |
| `504` | `GATEWAY_TIMEOUT` | Gemini API 呼び出しがタイムアウト（25秒経過） | 「AIの応答がタイムアウトしました。文章を短くして再試行してください」と表示 |
| `500` | `INTERNAL_ERROR` | DB接続エラー・予期せぬサーバー例外 | 「サーバーエラーが発生しました」と汎用メッセージを表示（詳細はサーバーログのみ出力） |

---

## 7. 追加・変更するファイル一覧と責務

### 7.1 新規作成ファイル一覧

| ファイルパス | 役割・責務 |
| :--- | :--- |
| `sql/triagegap/triagegap.sql` | `triagegap_tasks`、`triagegap_chats`、`triagegap_chat_tasks` テーブルおよびインデックス定義SQL |
| `src/apps/triagegap/triagegapRouter.ts` | `/triagegap` 画面ルーターおよび `/api/triagegap` APIルーターの定義 |
| `src/apps/triagegap/triagegapController.ts` | リクエスト検証、Service/Model呼び出し、HTTPレスポンス整形、エラーハンドリング |
| `src/apps/triagegap/triagegapService.ts` | 優先度スコア動的計算、JST日時生成、Gemini API連携（タスク分解・意図判定・自然言語検索）、エラー変換 |
| `src/apps/triagegap/triagegapModel.ts` | `db.ts` の `pool` を利用したDBアクセス（CRUD、条件検索、トランザクション一括登録、履歴保存・自動削除） |
| `views/triagegap/index.ejs` | TriageGap メイン画面（2ペイン構成）のEJSテンプレート |
| `public/triagegap/style.css` | TriageGap 画面専用のスタイルシート（レスポンシブ2ペイン、優先度・集中度バッジ等） |
| `public/triagegap/app.js` | フロントエンド制御JS（モード切替、API通信、`interact` 応答の `tasks` を用いたボード即時再描画、XSS安全なDOM描画、不一致確認UI、完了/復元/削除操作） |

### 7.2 既存ファイルの最小限変更一覧（`REQ-TRIAGEGAP-202`）

| 既存ファイルパス | 変更内容 | 変更理由 |
| :--- | :--- | :--- |
| `index.ts` | 1. `triagegapPageRouter`, `triagegapApiRouter` のインポート追加<br>2. `app.use('/triagegap', triagegapPageRouter);` および `app.use('/api/triagegap', triagegapApiRouter);` のマウント追加（既存ルーター定義の後段・`httpServer` 初期化の前に配置） | 新規アプリをExpressサーバーへ統合し、専用URLパスでルーティングするため |
| `views/index.ejs` | `<main>` 内に `<p><a href="/triagegap">TriageGap（AI課題整理＆スキマ時間タスク）</a></p>` の導線リンクを1行追加 | TOP画面から新規アプリへ遷移できるようにするため |

※ `db.ts`、`package.json`、`tsconfig.json`、および既存の `src/apps/{todo,ai,chat,chat_v2}/`・`views/{ai,chat,chat_v2}/` は一切変更しない。

---

## 8. 既存機能への影響と回帰テスト方針

### 8.1 既存機能への影響分析
* **URL衝突:** 新規パスは `/triagegap` と `/api/triagegap` のみであり、既存の `/`、`/api/db-check`、`/todo`、`/api/v1/todos`、`/ai`、`/ai/v2`、`/api/ai`、`/api/ai/v2`、`/chat`、`/chat/v2`、`/api/chat`、`/api/chat/v2` とは完全に独立しているため衝突しない。
* **静的ファイル衝突:** `public/triagegap/` 配下に格納するため、既存の `public/css/style.css`、`public/js/script.js`、`public/ai/` 等を上書きしない。
* **DBテーブル衝突:** `triagegap_` プレフィックス付きテーブルのみを操作するため、既存の `todo_tasks`、`ai_qa_logs` 等のテーブル構造・レコードに影響しない。
* **DB接続プール影響:** 既存の `pool`（`max: 2`）を共有するため、長時間トランザクションを避けコネクション解放漏れを防止することで既存アプリへの影響を最小化する。

### 8.2 回帰テスト方針
新規機能（`REQ-TRIAGEGAP-001`〜`204`）の受入テスト完了後、以下の既存機能に対する回帰テストをローカルおよびVercel環境で実施する。

1. **TOP画面 (`GET /`):** 正常表示（HTTP 200）、既存ボタン動作、追加した `/triagegap` リンクの遷移確認。
2. **DBヘルスチェック (`GET /api/db-check`):** `{ "status": "ok" }` が返却されること。
3. **TODO機能 (`/todo`, `/api/v1/todos`):** タスク追加・一覧取得・完了切替・削除が従来通り動作すること。
4. **AI機能 V1 / V2 (`/ai`, `/ai/v2`, `/api/ai/*`, `/api/ai/v2/*`):** 画面表示および質問送信・履歴取得が従来通り動作すること。
5. **チャット機能 V1 / V2 (`/chat`, `/chat/v2`):** 画面表示および Socket.IO 接続ログ出力・メッセージ送受信が従来通り動作すること。

---

## 9. ローカル・Vercelの実行構成と環境変数名

### 9.1 ビルド・実行構成
* **TypeScript コンパイル対象:** 既存 `tsconfig.json` の `"include": ["index.ts", "src/**/*"]` に `src/apps/triagegap/*.ts` が自動的に含まれるため、設定変更なしで `dist/` へコンパイルされる。
* **ローカル開発起動:** `npm run dev`（`tsx watch ./index.ts`）
* **本番ビルド＆起動:** `npm run build`（`tsc`） → `npm start`（`node ./dist/index.js`）
* **Vercel 構成:** `vercel.json` なしの標準構成でデプロイされる。Vercelの関数実行時間制限（Hobbyプラン標準10秒〜設定上限）を考慮し、Gemini API 呼び出しのタイムアウトは **25秒** に統一し、フロントエンド側でもローディング表示と二重送信防止を行う。

### 9.2 使用する環境変数名一覧（値は記載せず変数名のみ）
既存の `.env` および Vercel Environment Variables に設定済みの以下の環境変数を参照する。

| 環境変数名 | 必須/任意 | 規定値 | 用途 |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | 必須 | なし（`db.ts` で未設定時起動エラー） | PostgreSQL（Neon）接続文字列 |
| `GEMINI_API_KEY` | 任意（AI利用時必須） | なし（未設定時はAI機能のみ `503` 停止） | Google Gemini API 認証キー |
| `GEMINI_MODEL` | 任意 | `gemini-3.5-flash-lite` | 使用する Gemini モデル名 |
| `AI_DISABLED` | 任意 | `false` | `'true'` 設定時にAI機能を緊急停止するためのフラグ |
| `PORT` | 任意 | `3000` | ローカルサーバー待受ポート番号 |

---

## 10. 要件IDと設計IDの対応・未確定事項

### 10.1 要件ID・設計ID トレーサビリティマトリクス

| 要件ID（02_requirements.md） | 設計ID（03_design.md） | 設計対象・対応章 | 区分 |
| :--- | :--- | :--- | :--- |
| `REQ-TRIAGEGAP-001` | `DES-TRIAGEGAP-001` | 専用ルーター（`/triagegap`, `/api/triagegap`）および2ペイン画面構成（第1・2・3・7章） | 必須 |
| `REQ-TRIAGEGAP-002` | `DES-TRIAGEGAP-002` | `triagegap_tasks` テーブル定義、完了更新・24時間以内Undo復元・物理削除API（第3.2・5.2章） | 必須 |
| `REQ-TRIAGEGAP-003` | `DES-TRIAGEGAP-003` | JST現在日時埋め込みプロンプト＋Gemini Structured Outputs による課題分解一括登録（第3.2・4.2章） | 必須 |
| `REQ-TRIAGEGAP-004` | `DES-TRIAGEGAP-004` | リアルタイム優先度スコア算出式（`DeadlineScore + QuicknessScore`）およびボードソート仕様（第2.2・4.2章） | 必須 |
| `REQ-TRIAGEGAP-005` | `DES-TRIAGEGAP-005` | クイック検索UI（上限時間×許容集中度）およびSQL条件フィルタ抽出API（第2.2・3.2・4.2章） | 必須 |
| `REQ-TRIAGEGAP-006` | `DES-TRIAGEGAP-006` | モードスイッチ主軸分岐＋AI 2択意図判定＋ステートレス不一致確認再送フロー（第2.3・3.2・4.2章） | 必須 |
| `REQ-TRIAGEGAP-007` | `DES-TRIAGEGAP-007` | 自然言語スキマ時間相談からの条件抽出・実在タスク限定おすすめ理由生成（第3.2・4.2章） | 追加 |
| `REQ-TRIAGEGAP-008` | `DES-TRIAGEGAP-008` | `triagegap_chats` / `triagegap_chat_tasks` 履歴保存・文脈参照および削除/24時間経過時の自動削除SQL（第4.2・5.2・5.3章） | 追加 |
| `REQ-TRIAGEGAP-101` | `DES-TRIAGEGAP-101` | 環境変数のサーバーサイド限定参照・クライアント非露出設計（第3.2・6.2・9.2章） | セキュリティ |
| `REQ-TRIAGEGAP-102` | `DES-TRIAGEGAP-102` | `triagegapModel.ts` における全SQLのパラメータ化クエリ（`$1, $2...`）徹底（第4.1・6.2章） | セキュリティ |
| `REQ-TRIAGEGAP-103` | `DES-TRIAGEGAP-103` | EJS自動エスケープ（`<%= %>`）およびクライアントJSでの `textContent` 安全描画（第6.2章） | セキュリティ |
| `REQ-TRIAGEGAP-104` | `DES-TRIAGEGAP-104` | `10kb` ボディ制限準拠・Controller層での厳格な型/文字数/IDバリデーション（第6.1章） | セキュリティ |
| `REQ-TRIAGEGAP-105` | `DES-TRIAGEGAP-105` | `systemInstruction` とユーザー入力の分離および `responseSchema` による出力制約（第4.2・6.2章） | セキュリティ |
| `REQ-TRIAGEGAP-106` | `DES-TRIAGEGAP-106` | シングルボード運用前提のID・型不正エラー隠蔽および例外マッピング（第6.2・6.3章） | セキュリティ |
| `REQ-TRIAGEGAP-201` | `DES-TRIAGEGAP-201` | 既存ルート・DBテーブル・Socket.IOとの完全分離および回帰テスト計画（第7.2・8章） | 非機能 |
| `REQ-TRIAGEGAP-202` | `DES-TRIAGEGAP-202` | `src/apps/triagegap/`・`views/triagegap/`・`public/triagegap/` へのモジュール隔離（第7章） | 非機能 |
| `REQ-TRIAGEGAP-203` | `DES-TRIAGEGAP-203` | `db.ts`（`pool max: 2`）の確実なコネクション解放と最小クエリ設計（第6.2章） | 非機能 |
| `REQ-TRIAGEGAP-204` | `DES-TRIAGEGAP-204` | `GEMINI_MODEL` / `AI_DISABLED` 制御、タイムアウト25秒統一、送信ボタンロックによる多重送信防止（第2.2・6.3・9.2章） | 非機能 |

### 10.2 未確定事項
現時点で設計上の未確定事項・矛盾はありません。実装フェーズではまず `sql/triagegap/triagegap.sql` のDB適用を行い、続いて必須機能（`DES-TRIAGEGAP-001`〜`006`）から順に実装・動作確認を進めます。