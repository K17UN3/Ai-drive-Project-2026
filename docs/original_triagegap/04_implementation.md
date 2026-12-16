# 実装手順書：TriageGap（トリアージ・ギャップ）

## 1. 実装方針・全体スケジュール

### 1.1 実装の基本方針
* **段階的構築（必須機能優先）:** まず必須機能（`REQ-TRIAGEGAP-001`〜`006` / `DES-TRIAGEGAP-001`〜`006`）を小さく動作確認できる単位（Phase 1〜4）に分割して完成させ、安全な最小構成で Vercel へ初回デプロイ・疎通確認を行う（Phase 5）。その後、スケジュールと余裕に応じて追加機能（`REQ-TRIAGEGAP-007`〜`008` / Phase 6）を実装する。
* **既存コード・DBの完全保護:** 既存テーブル（`todo_tasks`, `ai_qa_logs` 等）や既存ルートは一切変更せず、新規テーブルは `triagegap_` プレフィックス、新規コードは `triagegap` 専用ディレクトリへ隔離する。既存ファイルの変更は `index.ts`（ルーターマウント）と `views/index.ejs`（導線リンク）の2ファイルのみに限定する。
* **AIコンテキスト節約:** 無料AIでの実装支援を前提とし、1タスクあたりの新規作成・編集対象を1〜3ファイル以内に抑える。
* **品質ゲート:** 各タスク完了時に必ず「TypeScript型チェック（`npm run build`）」「機能動作確認」「既存機能の回帰確認」「Gitコミット」を実施する。

### 1.2 フェーズ構成と目標スケジュール（1月13日 必須機能完成目標）

| フェーズ | 内容 | 対応要件ID | 目標マイルストーン |
| :--- | :--- | :--- | :--- |
| **Phase 1** | DBテーブル構築・接続確認（`triagegap_tasks` ほか） | `REQ-TRIAGEGAP-002`, `102`, `203` | 〜 1月11日 |
| **Phase 2** | バックエンド基盤・基本CRUD・優先度計算・クイック検索API | `REQ-TRIAGEGAP-001`, `002`, `004`, `005` | 〜 1月11日 |
| **Phase 3** | AI連携（JST基準課題分解・2択意図判定・`search`条件抽出骨格） | `REQ-TRIAGEGAP-003`, `006`, `101`, `105`, `204` | 〜 1月12日 |
| **Phase 4** | フロントエンドUI（2ペイン画面・非同期ボード）＆既存統合 | `REQ-TRIAGEGAP-001`〜`006`, `103`, `201`, `202` | 〜 1月12日 |
| **Phase 5** | 総合テスト・回帰確認・Vercel初回本番デプロイ＆公開検証 | `REQ-TRIAGEGAP-201`〜`204` | **1月13日（必須完了）** |
| **Phase 6** | `[追加]` 自然言語おすすめ理由生成＆連動チャット履歴自動削除 | `REQ-TRIAGEGAP-007`, `008` | 1月13日以降（余裕時） |

---

## 2. データベース構築・接続確認手順（Phase 1）

### TASK-TRIAGEGAP-001：新規テーブル定義SQLの作成とDB適用・接続確認
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-002`, `REQ-TRIAGEGAP-102`, `REQ-TRIAGEGAP-203` / `DES-TRIAGEGAP-002`, `DES-TRIAGEGAP-008`
* **目的:** 既存DBテーブルに一切触れずに、TriageGap専用のテーブル群を安全に作成し、接続先DBを確定させる。
* **依存関係:** なし（最初に実施）
* **対象ファイル:**
  * `sql/triagegap/triagegap.sql`（新規作成）
* **変更概要:**
  * `triagegap_tasks`（必須機能用タスクテーブル）および `triagegap_chats`、`triagegap_chat_tasks`（追加機能用チャット履歴・中間テーブル）の `CREATE TABLE IF NOT EXISTS` とインデックス定義を記述する。
* **DB接続先確認と安全な実行手順:**
  1. **接続先の事前確認:** ローカルの `.env` に設定されている `DATABASE_URL` のホスト名・DB名を確認し、意図しない本番共有DBへの誤操作でないことを確認する（`psql` または Neon Console を使用）。
  2. **既存テーブル一覧の確認:** SQL実行前に `\dt`（または `SELECT tablename FROM pg_tables WHERE schemaname = 'public';`）を実行し、既存テーブル（`todo_tasks`, `ai_qa_logs` 等）が存在することを確認する。
  3. **SQL実行（冪等・安全実行）:** `DROP TABLE` は含めず、`CREATE TABLE IF NOT EXISTS` および `CREATE INDEX IF NOT EXISTS` のみで構成した `sql/triagegap/triagegap.sql` を実行する。
     ```bash
     # psql を利用する場合の実行例（.env の DATABASE_URL を使用）
     psql "$DATABASE_URL" -f sql/triagegap/triagegap.sql
     ```
  4. **作成結果確認:** `\dt triagegap_*` および `\d triagegap_tasks` を実行し、全カラム・制約（`CHECK`, `FOREIGN KEY`, `ON DELETE CASCADE`）・インデックスが設計書通りに作成されたこと、既存テーブルが変化していないことを確認する。
* **定義SQL（`sql/triagegap/triagegap.sql` に記述する内容）:**
  ```sql
  -- TriageGap 専用テーブル定義（既存テーブル非干渉）
  CREATE TABLE IF NOT EXISTS triagegap_tasks (
    id SERIAL PRIMARY KEY,
    group_id VARCHAR(64) NOT NULL,
    title VARCHAR(200) NOT NULL,
    deadline TIMESTAMPTZ NULL,
    estimated_minutes INTEGER NOT NULL DEFAULT 30 CHECK (estimated_minutes >= 1),
    focus_level VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (focus_level IN ('low', 'medium', 'high')),
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_triagegap_tasks_active
    ON triagegap_tasks (is_completed, completed_at);

  -- 以下、追加機能（REQ-TRIAGEGAP-008）用テーブル（事前作成）
  CREATE TABLE IF NOT EXISTS triagegap_chats (
    id SERIAL PRIMARY KEY,
    mode VARCHAR(16) NOT NULL CHECK (mode IN ('register', 'search')),
    user_message TEXT NOT NULL,
    ai_response TEXT NOT NULL,
    extracted_conditions JSONB NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS triagegap_chat_tasks (
    chat_id INTEGER NOT NULL REFERENCES triagegap_chats(id) ON DELETE CASCADE,
    task_id INTEGER NOT NULL REFERENCES triagegap_tasks(id) ON DELETE CASCADE,
    PRIMARY KEY (chat_id, task_id)
  );
  ```
* **確認方法:** `SELECT count(*) FROM triagegap_tasks;` がエラーなく `0` を返し、既存 `SELECT count(*) FROM todo_tasks;` も正常応答すること。
* **完了条件:** 3テーブルと1インデックスがPostgreSQL（Neon）上に作成され、`sql/triagegap/triagegap.sql` がGitコミットされていること。

---

## 3. 必須機能実装タスク一覧（Phase 2 〜 Phase 4）

### TASK-TRIAGEGAP-002：DBアクセス層（Model）と優先度計算ロジックの実装
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-002`, `REQ-TRIAGEGAP-004`, `REQ-TRIAGEGAP-005`, `REQ-TRIAGEGAP-102`, `REQ-TRIAGEGAP-203` / `DES-TRIAGEGAP-002`, `DES-TRIAGEGAP-004`, `DES-TRIAGEGAP-005`, `DES-TRIAGEGAP-102`, `DES-TRIAGEGAP-203`
* **目的:** パラメータ化クエリによるタスクCRUD・スキマ時間条件抽出と、現在時刻基準のハイブリッド優先度スコア算出を実装する。
* **依存関係:** `TASK-TRIAGEGAP-001`
* **対象ファイル:**
  * `src/apps/triagegap/triagegapModel.ts`（新規作成）
  * `src/apps/triagegap/triagegapService.ts`（新規作成：まずは優先度スコア算出・ソート関数とカスタムエラークラスを実装）
* **変更概要:**
  * `triagegapModel.ts`: `db.ts` の `pool` をインポートし、①未完了タスク取得（`findIncompleteTasks`）、②24時間以内完了タスク取得（`findRecentlyCompletedTasks`）、③トランザクション付きタスク一括登録（`createTasksBatch`、`finally` で必ず `client.release()`）、④完了更新・24時間以内復元（`updateTaskStatus`）、⑤物理削除（`deleteTask`）、⑥上限時間＋許容集中度によるSQL絞り込み（`searchTasks`）をすべて `$1, $2...` プレースホルダで実装する。
  * `triagegapService.ts`: `calculatePriorityScore`（締切スコア0〜70点＋手軽さスコア0〜30点）およびソート関数（`priorityScore DESC` → `deadline ASC NULLS LAST` → `estimatedMinutes ASC` → `id ASC`）を実装する。
* **確認方法:** `npm run build`（`tsc`）を実行し、TypeScriptコンパイルエラーが0件であることを確認する。
* **完了条件:** `triagegapModel.ts` と `triagegapService.ts`（スコア算出部）がビルドを通り、Gitコミットされていること。

---

### TASK-TRIAGEGAP-003：AI連携サービス（課題自動分解・2択意図判定・検索条件抽出骨格）の実装
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-003`, `REQ-TRIAGEGAP-006`, `REQ-TRIAGEGAP-101`, `REQ-TRIAGEGAP-105`, `REQ-TRIAGEGAP-204` / `DES-TRIAGEGAP-003`, `DES-TRIAGEGAP-006`, `DES-TRIAGEGAP-101`, `DES-TRIAGEGAP-105`, `DES-TRIAGEGAP-204`
* **目的:** Gemini API（`@google/genai`）を用いて、JST現在日時基準の課題分解・メタデータ抽出と、モードスイッチとの2択意図判定（不一致検知）、および `search` 判定時の検索条件抽出（`searchCondition`）の骨格を実装する。
* **依存関係:** `TASK-TRIAGEGAP-002`
* **対象ファイル:**
  * `src/apps/triagegap/triagegapService.ts`（追記・編集）
* **変更概要:**
  * 環境変数 `GEMINI_API_KEY`、`GEMINI_MODEL`（規定値：`gemini-3.5-flash-lite`）、`AI_DISABLED`（規定値：`false`）のチェック処理を実装（無効・未設定時は `TriagegapServiceError(503)` を送出）。
  * サーバー現在時刻から日本時間（JST: `Asia/Tokyo`）の `YYYY年MM月DD日(曜日) HH:mm` を生成し、`systemInstruction` に埋め込む（ユーザー入力 `contents` と分離）。
  * Structured Outputs（`responseMimeType: "application/json"`, `responseSchema`）で `detectedIntent`（`'register' | 'search'`）、`tasks` 配列、および `searchCondition`（`maxMinutes`, `maxFocusLevel`）を抽出する骨格を実装する（検索モードで自由記述を送られた場合でもエラーにならず条件抽出→実在タスク検索が動作するようにする）。
  * **25秒タイムアウト**（`AbortController`）と、AI出力値（タイトル文字数・所要時間1〜480分丸め・集中度フォールバック・締切ISOパース・`searchCondition` サニタイズ）のフォールバック処理を実装する。
* **確認方法:** `npm run build` による型チェック成功、および `GEMINI_API_KEY` 未設定時の503エラー変換ロジックのコードレビュー。
* **完了条件:** AI連携ロジック（課題分解・2択判定・検索条件抽出骨格）が型エラーなくビルドでき、タイムアウト25秒と出力サニタイズが実装されてGitコミットされていること。

---

### TASK-TRIAGEGAP-004：Controller・Router実装と `index.ts` への最小限マウント
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-001`〜`006`, `REQ-TRIAGEGAP-104`, `REQ-TRIAGEGAP-106`, `REQ-TRIAGEGAP-201`, `REQ-TRIAGEGAP-202` / `DES-TRIAGEGAP-001`, `DES-TRIAGEGAP-104`, `DES-TRIAGEGAP-106`, `DES-TRIAGEGAP-201`
* **目的:** REST API（一覧取得・統合対話・完了/復元・削除）および画面ルートを構築し、既存サーバー `index.ts` へ最小限の変更で統合する。
* **依存関係:** `TASK-TRIAGEGAP-003`
* **対象ファイル:**
  * `src/apps/triagegap/triagegapController.ts`（新規作成）
  * `src/apps/triagegap/triagegapRouter.ts`（新規作成）
  * `index.ts`（**既存ファイル変更：最小限**）
* **既存ファイル変更理由と変更内容（`index.ts`）:**
  * **変更理由:** 新規アプリ専用のURLパス（`/triagegap` および `/api/triagegap`）をExpressアプリケーションへ登録するため。
  * **変更内容:** `triagegapPageRouter`, `triagegapApiRouter` の `import` 文2行と、`app.use('/triagegap', triagegapPageRouter);` / `app.use('/api/triagegap', triagegapApiRouter);` の2行のみを既存ルーター群の末尾（`httpServer` 初期化直前）に追加する。既存ミドルウェアや既存ルートは一切変更しない。
* **Controller実装詳細:**
  * `GET /api/triagegap/tasks`：未完了タスク・24h以内完了タスク返却。
  * `POST /api/triagegap/interact`：入力検証（文字数1〜2000文字、型検証）後、`quick_filter` 検索・AI課題登録・モード不一致確認応答（`resultType: 'mode_mismatch'`）・`search` 意図判定時の `searchTasks` 呼び出し骨格を分岐実行。登録・検索完了時は右ペイン即時再描画用に最新の未完了タスク一覧 `tasks` を必ずレスポンスに含める。
  * `PATCH /api/triagegap/tasks/:id/status`：完了更新・24時間以内Undo復元。
  * `DELETE /api/triagegap/tasks/:id`：物理削除（`204 No Content`）。
* **確認方法:**
  1. `npm run build` および `npm run dev` でサーバー起動確認。
  2. `curl` または REST クライアントで `GET /api/triagegap/tasks`、`POST /api/triagegap/interact`（登録・不一致・クイック検索・検索モードテキスト入力）、`PATCH`、`DELETE` の正常系・異常系（400/404/503）を確認する。
  3. 既存 `GET /api/db-check`、`GET /api/v1/todos` の回帰確認。
* **完了条件:** 全APIエンドポイントが設計書通りのJSON形式で動作し、既存APIに影響がないことを確認の上、Gitコミットされていること。

---

### TASK-TRIAGEGAP-005：フロントエンド画面（EJS・CSS・JS）とTOP導線リンクの実装
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-001`〜`006`, `REQ-TRIAGEGAP-103`, `REQ-TRIAGEGAP-202`, `REQ-TRIAGEGAP-204` / `DES-TRIAGEGAP-001`, `DES-TRIAGEGAP-004`, `DES-TRIAGEGAP-005`, `DES-TRIAGEGAP-006`, `DES-TRIAGEGAP-103`, `DES-TRIAGEGAP-202`
* **目的:** 2ペイン構成のUI（モード切替スイッチ、クイック検索パネル、テキスト入力、不一致確認UI、ハイブリッド優先度ボード、24時間以内復元枠）をXSS安全に実装し、TOP画面から遷移可能にする。
* **依存関係:** `TASK-TRIAGEGAP-004`
* **対象ファイル:**
  * `views/triagegap/index.ejs`（新規作成）
  * `public/triagegap/style.css`（新規作成）
  * `public/triagegap/app.js`（新規作成）
  * `views/index.ejs`（**既存ファイル変更：最小限**）
* **既存ファイル変更理由と変更内容（`views/index.ejs`）:**
  * **変更理由:** TOP画面（`/`）から新規アプリ `/triagegap` へユーザーがアクセスできるようにするため。
  * **変更内容:** `<main>` タグ内の末尾に `<p><a href="/triagegap">TriageGap（AI課題整理＆スキマ時間タスク）</a></p>` の1行のみを追加する。
* **フロントエンド実装詳細:**
  * `views/triagegap/index.ejs`：インライン `<script>` は記述せず、`<body data-ai-enabled="<%= aiEnabled %>">` の `data-*` 属性経由で初期設定を外部JSへ受け渡すクリーンな構成とする（CSP準拠・APIキー非露出）。
  * `public/triagegap/app.js`：
    * `document.body.dataset.aiEnabled === 'true'` からAI有効状態を読み取る。
    * すべての動的テキスト描画に `document.createElement` と `textContent` を使用（`innerHTML` 禁止によるXSS防止）。
    * 送信処理中は送信ボタンと操作ボタンを `disabled` 化しローディング表示を行う（二重送信防止）。
    * `POST /api/triagegap/interact` のレスポンスに含まれる `data.tasks` を受け取り、右ペインの優先度ボード全体を即座に再描画する。
    * `mode_mismatch` 受信時は保持していた `originalText` を使い、`confirmedMode: true` で再送信する確認ボタンを描画する。
* **確認方法:**
  1. ブラウザで `http://localhost:3000/` を開き、導線リンクから `/triagegap` へ遷移できることを確認する。
  2. 課題登録 → ボード即時反映、モード不一致確認 → 選択実行、クイック検索、完了 → 元に戻す（Undo） → 削除の一連のUI操作を確認する。
  3. `<script>alert(1)</script>` を含むタスク登録を行い、無害化表示されることを確認する。
* **完了条件:** 必須機能（`REQ-TRIAGEGAP-001`〜`006`）すべてのブラウザ動作確認が完了し、`npm run build` 成功後にGitコミットされていること。

---

## 4. テスト・初回Vercelデプロイ・公開確認（Phase 5）

### TASK-TRIAGEGAP-006：ローカル総合受入テスト・既存機能回帰テスト
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-001`〜`204` / `DES-TRIAGEGAP-001`〜`204`
* **目的:** 本番デプロイ前に、必須機能の全受入条件および既存機能の回帰テストをローカルの本番ビルド（`npm run build && npm start`）で検証する。
* **依存関係:** `TASK-TRIAGEGAP-005`
* **対象ファイル:** テスト実施のみ（不具合発見時のみ該当ファイルを修正）
* **確認項目:**
  1. **新規機能（必須）受入テスト（`02_requirements.md` 第9章準拠）:**
     * `/triagegap` 初期表示（HTTP 200）、AI課題分解登録（JST相対日時変換・複数タスク保存・ボード即時再描画）、優先度スコア順ソート（期限切れ/24h以内/短時間タスク）、クイック検索（時間×集中度・0件時メッセージ）、モード不一致確認フロー、完了・24時間以内Undo復元・削除。
  2. **異常系・セキュリティテスト:**
     * 空文字・2,001文字超入力でHTTP `400` となること。
     * `.env` で一時的に `AI_DISABLED=true` にした際、AI機能のみ `503` となり、一覧表示・クイック検索・完了・削除は正常動作すること（確認後 `false` へ戻す）。
     * ブラウザの開発者ツール（ソース・ネットワーク）に `GEMINI_API_KEY` や `DATABASE_URL` が一切露出していないこと。
  3. **既存機能回帰テスト:**
     * TOP（`/`）、DBチェック（`/api/db-check`）、TODO（`/todo`）、AI V1/V2（`/ai`, `/ai/v2`）、チャット V1/V2（`/chat`, `/chat/v2` + Socket.IO接続ログ）がすべて従来通り動作すること。
* **完了条件:** 上記すべてのテスト項目に合格し、本番ビルド（`npm run build`）がエラーなく完了していること。

---

### TASK-TRIAGEGAP-007：安全な最小構成でのVercel初回デプロイ・公開環境検証
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-201`〜`204` / `DES-TRIAGEGAP-201`〜`204`
* **目的:** 必須機能が完成した安全な最小構成の状態でVercelへ初回デプロイし、本番環境での動作・ログ・DB接続先・既存機能影響を検証する。**重大な問題が残る機能は公開しない。**
* **依存関係:** `TASK-TRIAGEGAP-006`
* **対象ファイル:** デプロイ設定・環境変数確認（コード変更なし）
* **実施手順:**
  1. **Vercel環境変数の確認:** Vercelダッシュボードの Project Settings > Environment Variables にて、以下の変数が正しく設定されていることを確認する（値は画面やコードに転記しない）。
     * `DATABASE_URL`（本番Neon PostgreSQL接続先）
     * `GEMINI_API_KEY`
     * `GEMINI_MODEL`（`gemini-3.5-flash-lite`）
     * `AI_DISABLED`（`false`）
  2. **デプロイ実行:** 検証済みのブランチをGitリポジトリ（`Ai-drive-Project-2026`）へプッシュし、Vercelの自動ビルド・デプロイを完了させる（`vercel.json` なしの既存標準ビルド構成）。
  3. **本番環境での公開確認（チェックリスト）:**
     * **新規URL確認:** 本番ドメインの `/triagegap` が HTTP `200` で正常表示されること。
     * **DB接続先確認:** 本番 `/triagegap` でテスト用タスクを1件登録・完了・削除し、本番Neon DBの `triagegap_tasks` テーブルへ正しく反映・削除されること（テストデータは確認後に削除）。
     * **実装済み操作確認:** 課題登録（AI分解）・スキマ時間クイック検索・モード不一致確認・完了/Undo復元が本番環境でも25秒タイムアウト内に完了すること。
     * **Vercelログ確認:** Vercel Functions の実行ログ（Runtime Logs）を確認し、未捕捉例外・DB接続エラー・APIキー露出ログが出ていないこと。
     * **既存機能回帰確認:** 本番環境の `/`、`/todo`、`/ai`、`/ai/v2`、`/chat`、`/chat/v2` がすべて正常に動作すること。
  4. **問題発生時の緊急対応方針:** 万が一本番で重大な不具合（500エラー多発や既存機能への悪影響）が検知された場合は、直ちに前コミットへロールバックするか、AI起因であれば Vercel 環境変数 `AI_DISABLED=true` へ切り替えて即時遮断する。
* **完了条件:** 本番環境で上記チェックリスト全項目がクリアされ、1月13日までに必須機能が安定公開されていること。

---

## 5. 追加機能実装タスク（Phase 6：必須機能完成後・余裕がある場合）

### TASK-TRIAGEGAP-008：`[追加]` 自然言語スキマ時間相談（おすすめ理由生成）＆チャット履歴自動削除の実装
* **対応要件ID / 設計ID:** `REQ-TRIAGEGAP-007`, `REQ-TRIAGEGAP-008` / `DES-TRIAGEGAP-007`, `DES-TRIAGEGAP-008`
* **目的:** 必須機能の安定稼働を確認した後、Phase 3 で構築した `search` 条件抽出骨格を拡張し、実在タスクのみを対象としたおすすめ理由生成および課題・相談連動型チャット履歴の保存・自動削除機能を追加する。
* **依存関係:** `TASK-TRIAGEGAP-007`（必須機能のデプロイ・検証完了後）
* **対象ファイル:**
  * `src/apps/triagegap/triagegapModel.ts`
  * `src/apps/triagegap/triagegapService.ts`
  * `src/apps/triagegap/triagegapController.ts`
  * `public/triagegap/app.js`
* **変更概要:**
  * `triagegapModel.ts`：`triagegap_chats` および `triagegap_chat_tasks` への履歴保存（登録時・および検索ヒット1件以上時のみ保存し0件時は保存しない）、直近履歴取得、および設計書第5.3章のクリーンアップSQL（全関連タスク削除または完了後24時間経過時に自動削除）を実装する。
  * `triagegapService.ts`：`search` モードの自由記述から抽出した条件でSQL絞り込みを行った**実在タスクのみ**を対象とした「今やるべき理由」のコメント生成および過去履歴の文脈参照を実装する。
  * `app.js`：左ペインに直近の相談履歴を表示する。
* **確認方法:**
  1. 「あと25分、少し眠い」等で自然言語検索を行い、実在タスクのみが理由付きで提案され、`triagegap_chats` に保存されること（0件ヒット時は保存されないこと）。
  2. 紐づくタスクをすべて削除した際、`triagegap_chats` から該当履歴が自動削除されること。
  3. `npm run build`、既存機能回帰確認、Gitコミット、Vercelデプロイ後の本番確認を実施する。
* **完了条件:** 追加機能の受入条件（`REQ-TRIAGEGAP-007`, `008`）を満たし、既存機能を損なわず本番反映されていること。

---

## 6. 前提・未確定事項

1. **スケジュール前提:** 本手順書は `01_request.md` および `02_requirements.md` の目標である **1月13日までの必須機能完成** に合わせて計画している。Phase 1〜5（`TASK-TRIAGEGAP-001`〜`007`）を最優先で完遂し、Phase 6（`TASK-TRIAGEGAP-008`）は1月13日の本番公開確認後に着手する。
2. **DB環境前提:** `sql/triagegap/triagegap.sql` の実行権限を持つ PostgreSQL（Neon）の接続情報（`DATABASE_URL`）がローカル `.env` および Vercel 環境変数に設定済みであることを前提とする。
3. **未確定事項:** 設計書（`03_design.md`）にて仕様・DBスキーマ・API形式はすべて確定済みであり、現時点で実装上の未確定事項はない。

---

## 7. 実装・検証記録（引き継ぎメモ）

### 7.1 実施済みTASKとステータス
| TASK ID | 内容 | ステータス | 備考 |
| :--- | :--- | :--- | :--- |
| `TASK-TRIAGEGAP-001` | 専用DBテーブル定義SQL作成・Neon PostgreSQL適用 | **実施済み** | `sql/triagegap/triagegap.sql` 作成およびDB適用完了 |
| `TASK-TRIAGEGAP-002` | DBアクセス層（`triagegapModel.ts`）・優先度計算実装 | **実施済み** | パラメータ化SQL・スコア計算実装完了 |
| `TASK-TRIAGEGAP-003` | AI連携サービス（`triagegapService.ts`）実装 | **実施済み** | JST課題分解・2択判定・503自動リトライ実装完了 |
| `TASK-TRIAGEGAP-004` | Controller / Router実装・`index.ts` マウント | **実施済み** | `/triagegap`, `/api/triagegap` ルート統合完了 |
| `TASK-TRIAGEGAP-005` | フロントエンドUI・TOP導線リンク実装 | **実施済み** | `views/triagegap/index.ejs`, `style.css`, `app.js`, `views/index.ejs` 実装完了 |
| `TASK-TRIAGEGAP-006` | ローカル総合受入テスト・セキュリティ確認 | **実施済み** | 必須機能一式およびF12機密情報非露出を確認済み |
| `TASK-TRIAGEGAP-007` | Vercel初回デプロイ・必須機能本番確認 | **実施済み** | 必須機能のデプロイおよび本番動作を確認済み（503一時混雑時のリトライ対処も反映） |
| `TASK-TRIAGEGAP-008` | `[追加]` 自然言語おすすめ理由生成＆連動履歴自動削除 | **コード実装済み・動作確認未実施** | コード反映済み。ローカル・Vercel本番での動作検証は未実施 |

### 7.2 コミット・環境URL記録
* **確認日時:** 2026年12月16日 15:27 (JST)
* **対象リポジトリ / ブランチ:** `Ai-drive-Project-2026` / `main`
* **コミット履歴状況:**
  * 必須機能実装〜Vercel初回デプロイ（`TASK-TRIAGEGAP-001`〜`007`）：コミット＆プッシュ済み（具体的なコミットハッシュはローカル環境で `git log -n 5 --oneline` により確認要）
  * 追加機能（`TASK-TRIAGEGAP-008`）およびスタイル修正（`public/triagegap/style.css`、`views/index.ejs`）：**未コミット・未プッシュ（ローカル作業ツリーに反映済み）**
* **確認対象URL:**
  * **ローカル環境:** `http://localhost:3000/` および `http://localhost:3000/triagegap`
  * **Vercel本番環境:** `https://<Vercel本番ドメイン>/` および `https://<Vercel本番ドメイン>/triagegap`（※プロジェクト固有の本番URLは Vercel ダッシュボードの Deployments 画面にて参照）

### 7.3 確認した操作と結果（実施済みのみ記載）
1. **ローカル環境（`http://localhost:3000`）：**
   * 課題分解登録（AI）：確認済み（結果：**OK**）
   * クイック検索（時間×集中度）：確認済み（結果：**OK**）
   * モード不一致検知：確認済み（結果：**OK**）
   * 完了 → 24時間以内「元に戻す」→ 削除：確認済み（結果：**OK**）
   * バリデーション（空文字・2,001文字超・HTMLタグ入力時のエラーメッセージ表示）：確認済み（結果：**OK**）
   * TOP画面（`/`）の全リンク表示（`/triagegap`, `/todo`, `/ai`, `/ai/v2`, `/chat`, `/chat/v2` がエラーなく開くこと）：確認済み（結果：**OK**）
   * セキュリティ確認（F12 開発者ツール「ソース」「ネットワーク」に `GEMINI_API_KEY`・`DATABASE_URL` が露出していないこと）：確認済み（結果：**OK**）
2. **Vercel本番環境（`/triagegap`）：**
   * 必須機能の課題登録・DB保存および一連の画面操作：確認済み（初回確認時に Gemini API 側の一時高負荷 `503 UNAVAILABLE` が発生したが、再試行および自動リトライ処理追加により動作確認済み／結果：**OK**）

### 7.4 未確認事項と未確認の理由
以下の項目は現時点で**未実施（未確認）**である。
1. **追加機能（`TASK-TRIAGEGAP-008`）のローカル・本番動作確認（未実施）：**
   * 自然言語でのスキマ時間相談時の実在タスク限定おすすめ理由生成、チャット履歴の保存（ヒット1件以上時のみ保存・0件時は非保存）、およびタスク削除時の履歴自動消去。
   * **未確認の理由:** 直前に `public/triagegap/app.js`（履歴描画処理）および `public/triagegap/style.css`（レイアウト崩れ修正）・`views/index.ejs`（リストスタイル調整）のコード修正を完了した段階であり、修正後のビルド・ブラウザ確認および Vercel への再デプロイが未実行のため。
2. **既存機能（TOP、TODO、AI V1/V2、チャット V1/V2）の最終回帰テスト（未実施）：**
   * TOP（`/`）のリスト表示変更後、および追加機能実装後の各既存画面・API（`/todo`, `/ai`, `/ai/v2`, `/chat`, `/chat/v2`, `/api/db-check`）の最終回帰確認。
   * **未確認の理由:** 追加機能およびフロントエンド修正の反映直後であり、これから回帰確認を実施する段階のため。
3. **本記録時点での Git コミットハッシュ特定（未実施）：**
   * **未確認の理由:** `TASK-TRIAGEGAP-008` およびスタイル修正分の `git commit` / `git push` をまだ実行していないため。

### 7.5 次回の作業
1. **ローカルビルド＆追加機能・スタイル修正の確認:** `npm run build` および `npm run dev` を実行し、`TASK-TRIAGEGAP-008`（自然言語相談のおすすめ理由生成、履歴保存・0件非保存、タスク削除時の履歴自動消去）と `/triagegap`・`/` のレイアウト表示をローカル環境で確認、調整する。
2. **既存機能の回帰確認の実施:** TOP（`/`）、DBチェック（`/api/db-check`）、TODO（`/todo`）、AI V1/V2（`/ai`, `/ai/v2`）、チャット V1/V2（`/chat`, `/chat/v2`）の回帰テストを実施する。
3. **Gitコミット＆Vercel本番反映・最終確認:** 変更ファイルをコミット・プッシュしてコミットハッシュを記録し、Vercel本番環境でも追加機能・既存回帰確認を実施する（確認用テストデータは削除する）。
4. **テスト仕様書・テスト結果記録書の作成:** 上記の全確認結果をもとに、テスト仕様書およびテスト結果記録書を作成する。