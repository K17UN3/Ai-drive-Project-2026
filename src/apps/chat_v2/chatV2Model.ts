import { pool } from '../../../db';

export interface ChatV2RoomSummary {
  id: number;
  name: string;
  activeCount: number;
  maxCapacity: number;
  expiresAt: string;
  createdAt: string;
}

export type CreateRoomResult =
  | { created: true; room: ChatV2RoomSummary }
  | { created: false; reason: 'ROOM_LIMIT_EXCEEDED' | 'DUPLICATE_ROOM_NAME' };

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
};