# 企画・設計仕様書：TriageGap（トリアージ・ギャップ）

## 1. アプリ概要

* **アプリ名:** **TriageGap（トリアージ・ギャップ）** ※仮称
* **配置パス（想定）:** `/original_triage`（`src/apps/original_triage`）
* **対象ユーザー:** 複数の授業課題・制作物を抱え、「どれから手をつけるべきか」迷ってしまう学生・エンジニア
* **解決する課題:**
  1. 課題要項やメモを整理し、優先順位をつけるまでの「段取りの重さ」
  2. スキマ時間に「今の時間とコンディションで片付くタスク」を自力で探す認知負荷

## 2. 利用方法（ユーザー体験フロー）

1. **【登録フェーズ】対話型タスク自動分解＆登録**
   * 画面左側の**AIチャット欄**に、学校のポータル（LMS）の課題文や雑なメモを丸ごとコピペして送信する。
   * AIが発言の意図を「新規タスク登録」と判定し、複数の小タスクへ自動分解。
   * 各タスクに「締切日時」「想定所要時間（分）」「必要集中度」を付与し、専用DBテーブルへ一括保存する。
2. **【実行フェーズ】チャット型スキマ時間ハンター**
   * スキマ時間ができたら、チャット欄に「あと25分ある、少し眠い」「締切ヤバい順に1個教えて」といった自然言語で相談する。
   * AIがDB内の未完了タスクから**「締切が近く、かつ制限時間内に確実に終わるタスク」**を自動選出し、理由付きでタスクカードを返信する。
3. **【管理フェーズ】ハイブリッド優先度ボード**
   * 画面右側の**トリアージボード**には、未完了タスクが「締切の近さ（A）」×「短時間で終わる手軽さ（B）」の優先度順で整理・表示される。
   * ボード上で完了チェックや削除がワンクリックで行える。

## 3. 主要機能

* **課題文の自動分解＆メタデータ抽出（AI構造化出力）:**
  * 長文からタスクの配列（タイトル・締切・想定分数・必要集中度）をJSON形式で確実に抽出しDBへ登録。
* **チャット型スキマ時間検索＆レコメンド:**
  * 自然言語から検索条件（上限時間・許容集中度・ソート基準）を抽出し、SQLで絞り込んだ候補から最適タスクを提案。
* **ハイブリッド優先度スコアリング:**
  * 「締切までの残り時間」と「クイック完了ボーナス（短時間タスク優遇）」を組み合わせた独自スコアで自動ソート。

## 4. 使用技術・無料枠運用構成

| レイヤー | 技術・サービス | 無料枠での運用・設計ポイント |
| :--- | :--- | :--- |
| **バックエンド** | Node.js, Express, TypeScript | `src/apps/original_triage` 配下に分離し、既存アプリ（TODO/AI/チャット）と完全独立 |
| **フロントエンド** | EJS, HTML / CSS / JavaScript | `fetch` APIによる非同期チャット通信・ボード再描画（SSR＋部分非同期更新） |
| **データベース** | Neon (PostgreSQL Freeプラン) | 既存テーブルと衝突しない新規独立テーブル `original_triage_tasks` を構築 |
| **AI API** | Google Gemini API（無料枠） | `@google/genai` SDK + **Structured Outputs（JSON Schema指定）** による型安全なデータ抽出 |
| **ホスティング** | Vercel（Hobbyプラン） | サーバーレス制約を考慮し、WebSocketではなくHTTP（`fetch`）ベースで実装 |

## 5. ディレクトリ構成案

既存の `Ai-drive-Project-2026` プロジェクト構成に準拠した追加ファイル一覧です。

```text
Ai-drive-Project-2026/
├── docs/
│   └── original_triage_spec.md      # 本企画・設計仕様書
├── sql/
│   └── original_triage.sql          # 新規テーブル作成用SQL
├── src/
│   └── apps/
│       └── original_triage/         # 新規アプリのバックエンド一式
│           ├── router.ts            # ルーティング定義 (/original_triage)
│           ├── controller.ts        # リクエスト制御
│           ├── repository.ts        # Neon DBアクセス処理
│           └── aiService.ts         # Gemini API連携（分解・検索ロジック）
├── views/
│   └── original_triage/
│       └── index.ejs                # 2ペイン構成のメイン画面
└── public/
    └── original_triage/
        ├── style.css                # 専用スタイル
        └── app.js                   # チャット送信・ボード再描画の非同期処理
```

※ 既存の `index.ts` には `app.use('/original_triage', originalTriageRouter)` のルーティング登録のみを追加します。

## 6. DBテーブル設計（独立テーブル）

テーブル名：`original_triage_tasks`

| カラム名 | データ型 | 制約 | 役割・AIとの連携ポイント |
| :--- | :--- | :--- | :--- |
| `id` | `SERIAL` | `PRIMARY KEY` | タスク一意識別子 |
| `title` | `VARCHAR(255)` | `NOT NULL` | AIが分解・要約した具体的なアクション名 |
| `due_date` | `TIMESTAMP` | `NULL` | AIが抽出した締切日時（不明な場合は `NULL`） |
| `estimated_minutes` | `INTEGER` | `NOT NULL DEFAULT 30` | AIが推定した想定所要時間（例: `15`, `30`, `60`） |
| `energy_level` | `VARCHAR(20)` | `NOT NULL DEFAULT 'medium'` | 必要な集中度（`low` / `medium` / `high`） |
| `priority_score` | `INTEGER` | `NOT NULL DEFAULT 0` | 「締切の近さ」＋「短時間ボーナス」で算出した優先度スコア |
| `is_completed` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | 完了フラグ |
| `created_at` | `TIMESTAMP` | `NOT NULL DEFAULT NOW()` | 登録日時 |

## 7. AI処理パイプライン設計（ポートフォリオのアピールポイント）

1. **Structured Outputs による型安全なAI連携:**
   * Gemini APIのJSON Schema制約を利用し、AIの返答を「自由文」ではなく「厳密なJSONオブジェクト」として受け取ることで、DB登録時のパースエラーを防止する。
2. **意図判定（Intent Routing）の1パス処理:**
   * チャット入力と「現在日時」をプロンプトに渡し、1回のAPIコールで以下のいずれかを判定・出力する。
     * `action: "REGISTER"` → 分解されたタスク配列 `tasks` を返却し、DBへ一括 `INSERT`。
     * `action: "SEARCH"` → 抽出された検索条件 `filter`（最大分数・集中度）を返却し、DBから該当タスクを `SELECT` して提案。
3. **SQLとAIの役割分担による高速化＆トークン節約:**
   * 全タスクを毎回AIに送信せず、まずSQL側で `WHERE is_completed = FALSE AND estimated_minutes <= $1` により候補を高速に絞り込むことで、レスポンス速度と無料枠のトークン効率を両立する。