import { pool } from '../../../db';

/**
 * 必要集中度の許容値
 */
export type FocusLevel = 'low' | 'medium' | 'high';

/**
 * DBから取得・DTO変換されたタスク基本情報
 */
export interface TriagegapTask {
  id: number;
  groupId: string;
  title: string;
  deadline: string | null; // ISO8601文字列
  estimatedMinutes: number;
  focusLevel: FocusLevel;
  isCompleted: boolean;
  completedAt: string | null; // ISO8601文字列
  createdAt: string; // ISO8601文字列
}

/**
 * タスク新規登録用の入力データ構造
 */
export interface NewTriagegapTaskInput {
  title: string;
  deadline: string | null;
  estimatedMinutes: number;
  focusLevel: FocusLevel;
}

/**
 * チャット履歴DTO（REQ-TRIAGEGAP-008）
 */
export interface TriagegapChatHistoryItem {
  id: number;
  mode: 'register' | 'search';
  userMessage: string;
  aiResponse: string;
  extractedConditions: Record<string, unknown> | null;
  createdAt: string;
  linkedTaskCount: number;
}

/**
 * PostgreSQL の行データ型（内部マッピング用）
 */
interface TriagegapTaskRow {
  id: number;
  group_id: string;
  title: string;
  deadline: Date | string | null;
  estimated_minutes: number;
  focus_level: FocusLevel;
  is_completed: boolean;
  completed_at: Date | string | null;
  created_at: Date | string;
}

/**
 * Date または文字列を ISO8601 文字列へ安全に変換するヘルパー
 */
function toIsoStringOrNull(value: Date | string | null): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * DB行オブジェクトをキャメルケースの DTO へ変換する
 */
function mapRowToTask(row: TriagegapTaskRow): TriagegapTask {
  const createdAtIso = toIsoStringOrNull(row.created_at) ?? new Date().toISOString();
  return {
    id: Number(row.id),
    groupId: String(row.group_id),
    title: String(row.title),
    deadline: toIsoStringOrNull(row.deadline),
    estimatedMinutes: Number(row.estimated_minutes),
    focusLevel: row.focus_level,
    isCompleted: Boolean(row.is_completed),
    completedAt: toIsoStringOrNull(row.completed_at),
    createdAt: createdAtIso,
  };
}

/**
 * 許容集中度に応じた検索対象集中度配列を返す（SQLインジェクション防止用ホワイトリスト）
 */
function getAllowedFocusLevels(maxFocusLevel: FocusLevel): FocusLevel[] {
  switch (maxFocusLevel) {
    case 'low':
      return ['low'];
    case 'medium':
      return ['low', 'medium'];
    case 'high':
    default:
      return ['low', 'medium', 'high'];
  }
}

/**
 * 未完了タスクを全件取得する（優先度ソートはService層で現在時刻基準に行う）
 */
export async function findIncompleteTasks(): Promise<TriagegapTask[]> {
  const sql = `
    SELECT
      id,
      group_id,
      title,
      deadline,
      estimated_minutes,
      focus_level,
      is_completed,
      completed_at,
      created_at
    FROM triagegap_tasks
    WHERE is_completed = FALSE
    ORDER BY id ASC
  `;
  const result = await pool.query<TriagegapTaskRow>(sql);
  return result.rows.map(mapRowToTask);
}

/**
 * 完了後24時間以内のタスクを完了日時の新しい順に取得する（Undo復元用）
 */
export async function findRecentlyCompletedTasks(): Promise<TriagegapTask[]> {
  const sql = `
    SELECT
      id,
      group_id,
      title,
      deadline,
      estimated_minutes,
      focus_level,
      is_completed,
      completed_at,
      created_at
    FROM triagegap_tasks
    WHERE is_completed = TRUE
      AND completed_at > NOW() - INTERVAL '24 hours'
    ORDER BY completed_at DESC, id DESC
  `;
  const result = await pool.query<TriagegapTaskRow>(sql);
  return result.rows.map(mapRowToTask);
}

/**
 * 複数タスクを同一 group_id でトランザクション一括登録する
 * db.ts の pool 上限 (max: 2) を考慮し、finally で必ずコネクションを返却する
 */
export async function createTasksBatch(
  groupId: string,
  tasks: NewTriagegapTaskInput[]
): Promise<TriagegapTask[]> {
  if (tasks.length === 0) {
    return [];
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const insertSql = `
      INSERT INTO triagegap_tasks (
        group_id,
        title,
        deadline,
        estimated_minutes,
        focus_level
      )
      VALUES ($1, $2, $3, $4, $5)
      RETURNING
        id,
        group_id,
        title,
        deadline,
        estimated_minutes,
        focus_level,
        is_completed,
        completed_at,
        created_at
    `;

    const createdTasks: TriagegapTask[] = [];
    for (const task of tasks) {
      const res = await client.query<TriagegapTaskRow>(insertSql, [
        groupId,
        task.title,
        task.deadline,
        task.estimatedMinutes,
        task.focusLevel,
      ]);
      if (res.rows[0]) {
        createdTasks.push(mapRowToTask(res.rows[0]));
      }
    }

    await client.query('COMMIT');
    return createdTasks;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * スキマ時間条件（上限時間・許容集中度）に合致する未完了タスクをSQLで絞り込む
 */
export async function searchTasks(
  maxMinutes: number,
  maxFocusLevel: FocusLevel
): Promise<TriagegapTask[]> {
  const allowedFocusLevels = getAllowedFocusLevels(maxFocusLevel);

  const sql = `
    SELECT
      id,
      group_id,
      title,
      deadline,
      estimated_minutes,
      focus_level,
      is_completed,
      completed_at,
      created_at
    FROM triagegap_tasks
    WHERE is_completed = FALSE
      AND estimated_minutes <= $1
      AND focus_level = ANY($2::varchar[])
    ORDER BY id ASC
  `;

  const result = await pool.query<TriagegapTaskRow>(sql, [
    maxMinutes,
    allowedFocusLevels,
  ]);
  return result.rows.map(mapRowToTask);
}

/**
 * タスクの完了状態更新（true）または24時間以内の未完了復元（false）を行う
 */
export type UpdateTaskStatusOutcome =
  | { status: 'updated'; task: TriagegapTask }
  | { status: 'not_found' }
  | { status: 'undo_expired' };

export async function updateTaskStatus(
  id: number,
  isCompleted: boolean
): Promise<UpdateTaskStatusOutcome> {
  if (isCompleted) {
    const sql = `
      UPDATE triagegap_tasks
      SET is_completed = TRUE,
          completed_at = NOW()
      WHERE id = $1
      RETURNING
        id,
        group_id,
        title,
        deadline,
        estimated_minutes,
        focus_level,
        is_completed,
        completed_at,
        created_at
    `;
    const result = await pool.query<TriagegapTaskRow>(sql, [id]);
    if (result.rows.length === 0) {
      return { status: 'not_found' };
    }
    return { status: 'updated', task: mapRowToTask(result.rows[0]) };
  }

  // 未完了への復元：完了から24時間以内のレコードのみ更新を許可する
  const restoreSql = `
    UPDATE triagegap_tasks
    SET is_completed = FALSE,
        completed_at = NULL
    WHERE id = $1
      AND is_completed = TRUE
      AND completed_at > NOW() - INTERVAL '24 hours'
    RETURNING
      id,
      group_id,
      title,
      deadline,
      estimated_minutes,
      focus_level,
      is_completed,
      completed_at,
      created_at
  `;
  const restoreResult = await pool.query<TriagegapTaskRow>(restoreSql, [id]);
  if (restoreResult.rows.length > 0) {
    return { status: 'updated', task: mapRowToTask(restoreResult.rows[0]) };
  }

  // 更新されなかった理由（存在しないのか、24時間超過/既に未完了なのか）を判別
  const checkSql = `
    SELECT id, is_completed, completed_at
    FROM triagegap_tasks
    WHERE id = $1
  `;
  const checkResult = await pool.query<{
    id: number;
    is_completed: boolean;
    completed_at: Date | null;
  }>(checkSql, [id]);

  if (checkResult.rows.length === 0) {
    return { status: 'not_found' };
  }
  return { status: 'undo_expired' };
}

/**
 * タスクを物理削除する（削除成功時 true、対象不存在時 false）
 */
export async function deleteTask(id: number): Promise<boolean> {
  const sql = `
    DELETE FROM triagegap_tasks
    WHERE id = $1
    RETURNING id
  `;
  const result = await pool.query<{ id: number }>(sql, [id]);
  return result.rows.length > 0;
}

// ============================================================================
// 追加機能（TASK-TRIAGEGAP-008）：チャット履歴の保存・取得・自動クリーンアップ
// ============================================================================

/**
 * チャット履歴（triagegap_chats）と関連タスク（triagegap_chat_tasks）を保存する
 * taskIds が空配列の場合は保存しない（0件検索ヒット時のゴミ履歴防止）
 */
export async function createChatWithTasks(params: {
  mode: 'register' | 'search';
  userMessage: string;
  aiResponse: string;
  extractedConditions: Record<string, unknown> | null;
  taskIds: number[];
}): Promise<void> {
  const uniqueTaskIds = Array.from(new Set(params.taskIds));
  if (uniqueTaskIds.length === 0) {
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const insertChatSql = `
      INSERT INTO triagegap_chats (
        mode,
        user_message,
        ai_response,
        extracted_conditions
      )
      VALUES ($1, $2, $3, $4::jsonb)
      RETURNING id
    `;
    const conditionsJson = params.extractedConditions
      ? JSON.stringify(params.extractedConditions)
      : null;

    const chatRes = await client.query<{ id: number }>(insertChatSql, [
      params.mode,
      params.userMessage,
      params.aiResponse,
      conditionsJson,
    ]);

    const chatId = chatRes.rows[0]?.id;
    if (chatId) {
      const insertLinkSql = `
        INSERT INTO triagegap_chat_tasks (chat_id, task_id)
        VALUES ($1, $2)
        ON CONFLICT DO NOTHING
      `;
      for (const taskId of uniqueTaskIds) {
        await client.query(insertLinkSql, [chatId, taskId]);
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * 紐づくタスクがすべて削除された、または完了後24時間以上経過したチャット履歴を自動削除する
 */
export async function cleanupOrphanedChats(): Promise<number> {
  const sql = `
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
    )
  `;
  const result = await pool.query(sql);
  return result.rowCount ?? 0;
}

/**
 * 有効な直近チャット履歴を取得する（古い順または新しい順）
 */
export async function findRecentChats(
  limit: number = 10
): Promise<TriagegapChatHistoryItem[]> {
  const sql = `
    SELECT
      c.id,
      c.mode,
      c.user_message,
      c.ai_response,
      c.extracted_conditions,
      c.created_at,
      COUNT(ct.task_id)::int AS linked_task_count
    FROM triagegap_chats c
    LEFT JOIN triagegap_chat_tasks ct ON ct.chat_id = c.id
    GROUP BY c.id
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT $1
  `;

  interface ChatRow {
    id: number;
    mode: 'register' | 'search';
    user_message: string;
    ai_response: string;
    extracted_conditions: Record<string, unknown> | null;
    created_at: Date | string;
    linked_task_count: number;
  }

  const result = await pool.query<ChatRow>(sql, [limit]);
  return result.rows.map((row) => ({
    id: Number(row.id),
    mode: row.mode,
    userMessage: String(row.user_message),
    aiResponse: String(row.ai_response),
    extractedConditions: row.extracted_conditions ?? null,
    createdAt: toIsoStringOrNull(row.created_at) ?? new Date().toISOString(),
    linkedTaskCount: Number(row.linked_task_count ?? 0),
  }));
}