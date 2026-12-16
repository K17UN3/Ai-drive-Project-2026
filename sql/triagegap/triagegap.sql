-- ============================================================================
-- TriageGap 専用テーブル定義（既存テーブル非干渉）
-- プレフィックス: triagegap_
-- 冪等性を担保するため CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS を使用
-- ============================================================================

-- 1. タスク管理テーブル（必須機能: REQ-TRIAGEGAP-001, 002, 003, 004, 005）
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

-- 未完了タスクおよび24時間以内完了タスク取得高速化用インデックス
CREATE INDEX IF NOT EXISTS idx_triagegap_tasks_active
  ON triagegap_tasks (is_completed, completed_at);

-- 2. チャット履歴テーブル（追加機能: REQ-TRIAGEGAP-008 用に事前作成）
CREATE TABLE IF NOT EXISTS triagegap_chats (
  id SERIAL PRIMARY KEY,
  mode VARCHAR(16) NOT NULL CHECK (mode IN ('register', 'search')),
  user_message TEXT NOT NULL,
  ai_response TEXT NOT NULL,
  extracted_conditions JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. チャット・タスク紐づけ中間テーブル（追加機能: REQ-TRIAGEGAP-008 用に事前作成）
CREATE TABLE IF NOT EXISTS triagegap_chat_tasks (
  chat_id INTEGER NOT NULL REFERENCES triagegap_chats(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES triagegap_tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id, task_id)
);