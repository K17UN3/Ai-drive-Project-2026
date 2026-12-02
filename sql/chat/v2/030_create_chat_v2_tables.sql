-- リアルタイムチャット V2 用テーブル定義 (Neon / PostgreSQL)
-- 既存の V1 テーブル (chat_rooms, chat_seats, chat_messages) とは完全に分離

-- 1. V2ルーム管理テーブル（最大5有効部屋 / 作成から90分有効）
CREATE TABLE IF NOT EXISTS chat_v2_rooms (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(20) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 20),
  password_hash TEXT NOT NULL,
  max_capacity INTEGER NOT NULL DEFAULT 5 CHECK (max_capacity > 0),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_rooms_expires_at
  ON chat_v2_rooms (expires_at);

-- 2. V2参加席・再入室資格管理テーブル（1部屋最大5席 / 120秒無通信回収 / 10分再入室トークン）
CREATE TABLE IF NOT EXISTS chat_v2_seats (
  seat_token UUID PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES chat_v2_rooms(id) ON DELETE CASCADE,
  token_expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_seats_room_active
  ON chat_v2_seats (room_id, is_active, last_seen_at);

-- 3. V2ルーム別メッセージ履歴テーブル（最新20件表示）
CREATE TABLE IF NOT EXISTS chat_v2_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES chat_v2_rooms(id) ON DELETE CASCADE,
  user_name VARCHAR(20) NOT NULL CHECK (char_length(btrim(user_name)) BETWEEN 1 AND 20),
  comment VARCHAR(500) NOT NULL CHECK (char_length(btrim(comment)) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_v2_messages_room_id_desc
  ON chat_v2_messages (room_id, id DESC);