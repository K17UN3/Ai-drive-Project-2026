import crypto from 'crypto';
import { pool } from '../../../db';

export interface ChatV2RoomSummary {
  id: number;
  name: string;
  activeCount: number;
  maxCapacity: number;
  expiresAt: string;
  createdAt: string;
}

export interface ChatV2MessageItem {
  id: number;
  roomId: number;
  userName: string;
  comment: string;
  createdAt: string;
}

export type CreateRoomResult =
  | { created: true; room: ChatV2RoomSummary }
  | { created: false; reason: 'ROOM_LIMIT_EXCEEDED' | 'DUPLICATE_ROOM_NAME' };

export type JoinRoomResult =
  | {
      joined: true;
      seatToken: string;
      tokenExpiresAt: string;
      room: ChatV2RoomSummary;
      messages: ChatV2MessageItem[];
    }
  | { joined: false; reason: 'ROOM_NOT_FOUND' | 'ROOM_FULL' };

// V2ルーム作成排他用の固定アドバイザリロックキー
const V2_ROOM_CREATE_LOCK_KEY = 20260201;

export const chatV2Model = {
  /**
   * 現在有効なV2ルーム一覧と有効着席数を取得（パスワードハッシュは取得しない）
   */
  async findActiveRooms(): Promise<ChatV2RoomSummary[]> {
    const sql = `
      SELECT
        r.id,
        r.name,
        r.max_capacity,
        r.expires_at,
        r.created_at,
        COUNT(s.seat_token)::int AS active_count
      FROM chat_v2_rooms r
      LEFT JOIN chat_v2_seats s
        ON s.room_id = r.id
       AND s.is_active = TRUE
       AND s.last_seen_at >= NOW() - INTERVAL '120 seconds'
      WHERE r.expires_at > NOW()
      GROUP BY r.id, r.name, r.max_capacity, r.expires_at, r.created_at
      ORDER BY r.created_at ASC, r.id ASC;
    `;
    const res = await pool.query(sql);
    return res.rows.map((row) => ({
      id: Number(row.id),
      name: row.name,
      activeCount: Number(row.active_count ?? 0),
      maxCapacity: Number(row.max_capacity),
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
    }));
  },

  /**
   * 最大5部屋上限・同名重複禁止を守って新規ルームを作成（有効期限90分）
   */
  async createRoomWithLimit(name: string, passwordHash: string): Promise<CreateRoomResult> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 同時作成要求を直列化（4部屋から2件同時作成時に5部屋を超えないようにする）
      await client.query('SELECT pg_advisory_xact_lock($1);', [V2_ROOM_CREATE_LOCK_KEY]);

      // 有効なルーム総数チェック（参加者0名の部屋も数える）
      const countRes = await client.query<{ cnt: number }>(
        'SELECT COUNT(*)::int AS cnt FROM chat_v2_rooms WHERE expires_at > NOW();'
      );
      const currentRoomCount = Number(countRes.rows[0]?.cnt ?? 0);
      if (currentRoomCount >= 5) {
        await client.query('ROLLBACK');
        return { created: false, reason: 'ROOM_LIMIT_EXCEEDED' };
      }

      // 有効な同名ルームの存在チェック
      const dupRes = await client.query<{ id: number }>(
        'SELECT id FROM chat_v2_rooms WHERE name = $1 AND expires_at > NOW() LIMIT 1;',
        [name]
      );
      if (dupRes.rows.length > 0) {
        await client.query('ROLLBACK');
        return { created: false, reason: 'DUPLICATE_ROOM_NAME' };
      }

      // 新規ルーム挿入（作成から90分有効）
      const insertSql = `
        INSERT INTO chat_v2_rooms (name, password_hash, max_capacity, expires_at)
        VALUES ($1, $2, 5, NOW() + INTERVAL '90 minutes')
        RETURNING id, name, max_capacity, expires_at, created_at;
      `;
      const inserted = await client.query(insertSql, [name, passwordHash]);
      await client.query('COMMIT');

      const row = inserted.rows[0];
      return {
        created: true,
        room: {
          id: Number(row.id),
          name: row.name,
          activeCount: 0,
          maxCapacity: Number(row.max_capacity),
          expiresAt: new Date(row.expires_at).toISOString(),
          createdAt: new Date(row.created_at).toISOString(),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  /**
   * 認証用に有効ルームのパスワードハッシュを取得
   */
  async findActiveRoomForAuth(
    roomId: number
  ): Promise<{ id: number; name: string; passwordHash: string } | null> {
    const sql = `
      SELECT id, name, password_hash
      FROM chat_v2_rooms
      WHERE id = $1 AND expires_at > NOW()
      LIMIT 1;
    `;
    const res = await pool.query(sql, [roomId]);
    if (res.rows.length === 0) {
      return null;
    }
    return {
      id: Number(res.rows[0].id),
      name: res.rows[0].name,
      passwordHash: res.rows[0].password_hash,
    };
  },

  /**
   * 行ロック（FOR UPDATE）を用いて定員5席の上限を守りつつ入室・席確保（再入室資格10分）
   */
  async joinRoomWithSeatLimit(roomId: number): Promise<JoinRoomResult> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 対象ルームの行ロックを取得し、同室への同時入室を直列化
      const roomRes = await client.query(
        `
        SELECT id, name, max_capacity, expires_at, created_at
        FROM chat_v2_rooms
        WHERE id = $1
        FOR UPDATE;
        `,
        [roomId]
      );

      if (roomRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return { joined: false, reason: 'ROOM_NOT_FOUND' };
      }

      const roomRow = roomRes.rows[0];
      if (new Date(roomRow.expires_at).getTime() <= Date.now()) {
        await client.query('ROLLBACK');
        return { joined: false, reason: 'ROOM_NOT_FOUND' };
      }

      // 120秒以上無通信の放置席を回収
      await client.query(
        `
        UPDATE chat_v2_seats
        SET is_active = FALSE
        WHERE room_id = $1
          AND is_active = TRUE
          AND last_seen_at < NOW() - INTERVAL '120 seconds';
        `,
        [roomId]
      );

      // 現在の有効着席数をカウント
      const seatCountRes = await client.query<{ cnt: number }>(
        `
        SELECT COUNT(*)::int AS cnt
        FROM chat_v2_seats
        WHERE room_id = $1 AND is_active = TRUE;
        `,
        [roomId]
      );
      const activeCount = Number(seatCountRes.rows[0]?.cnt ?? 0);
      const maxCapacity = Number(roomRow.max_capacity);

      if (activeCount >= maxCapacity) {
        await client.query('ROLLBACK');
        return { joined: false, reason: 'ROOM_FULL' };
      }

      // 新規席トークン発行（再入室有効期限10分）
      const seatToken = crypto.randomUUID();
      const seatInsertRes = await client.query(
        `
        INSERT INTO chat_v2_seats (seat_token, room_id, token_expires_at, last_seen_at, is_active)
        VALUES ($1, $2, NOW() + INTERVAL '10 minutes', NOW(), TRUE)
        RETURNING token_expires_at;
        `,
        [seatToken, roomId]
      );

      // 最新20件のメッセージ履歴を降順取得し、古い順（昇順）に反転
      const msgRes = await client.query(
        `
        SELECT id, room_id, user_name, comment, created_at
        FROM chat_v2_messages
        WHERE room_id = $1
        ORDER BY id DESC
        LIMIT 20;
        `,
        [roomId]
      );
      const messages: ChatV2MessageItem[] = msgRes.rows.reverse().map((m) => ({
        id: Number(m.id),
        roomId: Number(m.room_id),
        userName: m.user_name,
        comment: m.comment,
        createdAt: new Date(m.created_at).toISOString(),
      }));

      await client.query('COMMIT');

      return {
        joined: true,
        seatToken,
        tokenExpiresAt: new Date(seatInsertRes.rows[0].token_expires_at).toISOString(),
        room: {
          id: Number(roomRow.id),
          name: roomRow.name,
          activeCount: activeCount + 1,
          maxCapacity,
          expiresAt: new Date(roomRow.expires_at).toISOString(),
          createdAt: new Date(roomRow.created_at).toISOString(),
        },
        messages,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },

  /**
   * 明示的退出・タブ閉鎖時の席解放
   */
  async leaveSeat(seatToken: string): Promise<void> {
    // UUID形式でない文字列は無視
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seatToken)) {
      return;
    }
    await pool.query(
      `
      UPDATE chat_v2_seats
      SET is_active = FALSE,
          token_expires_at = NOW()
      WHERE seat_token = $1;
      `,
      [seatToken]
    );
  },
};