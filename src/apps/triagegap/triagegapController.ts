import crypto from 'crypto';
import { Request, Response } from 'express';
import {
  cleanupOrphanedChats,
  createChatWithTasks,
  createTasksBatch,
  deleteTask,
  findIncompleteTasks,
  findRecentChats,
  findRecentlyCompletedTasks,
  FocusLevel,
  searchTasks,
  updateTaskStatus,
} from './triagegapModel';
import {
  analyzeTextWithAi,
  attachPriorityScore,
  generateSearchRecommendation,
  InteractionMode,
  isAiFeatureEnabled,
  sortTasksByPriority,
  TriagegapServiceError,
} from './triagegapService';

const MAX_TEXT_LENGTH = 2000;
const MAX_MINUTES_LIMIT = 1440;
const HTML_TAG_PATTERN = /<\/?[a-z][\s\S]*?>/i;

/**
 * 統一成功レスポンス返却ヘルパー
 */
function sendSuccess<T>(res: Response, statusCode: number, data: T): void {
  res.status(statusCode).json({
    status: 'success',
    data,
  });
}

/**
 * 統一エラーレスポンス返却ヘルパー
 */
function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details: string[] = []
): void {
  res.status(statusCode).json({
    status: 'error',
    code,
    message,
    details,
  });
}

/**
 * 予期せぬ例外・TriagegapServiceError を適切なHTTPステータスへ変換する
 */
function handleControllerError(res: Response, error: unknown): void {
  if (error instanceof TriagegapServiceError) {
    sendError(res, error.statusCode, error.code, error.message);
    return;
  }

  console.error('[TriageGap Controller Error]', error);
  sendError(
    res,
    500,
    'INTERNAL_ERROR',
    'サーバーエラーが発生しました。時間をおいて再試行してください。'
  );
}

/**
 * パスパラメータのタスクID（正の整数）を検証・パースする
 */
function parsePositiveIntId(rawId: unknown): number | null {
  if (typeof rawId !== 'string' || !/^[1-9]\d*$/.test(rawId)) {
    return null;
  }
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * 一括登録用グループIDを生成する
 */
function generateGroupId(): string {
  const randomPart = crypto.randomBytes(4).toString('hex');
  return `grp_${Date.now()}_${randomPart}`;
}

/**
 * 許容集中度の日本語ラベルを返す
 */
function formatFocusLabel(focusLevel: FocusLevel): string {
  switch (focusLevel) {
    case 'low':
      return '低（眠い・疲れた）';
    case 'medium':
      return '中まで（普通）';
    case 'high':
    default:
      return 'すべて（集中できる）';
  }
}

/**
 * GET /triagegap
 * TriageGap メイン画面（EJS）をレンダリングする
 */
export function renderTriagegapPage(_req: Request, res: Response): void {
  res.render('triagegap/index', {
    aiEnabled: isAiFeatureEnabled(),
  });
}

/**
 * GET /api/triagegap/tasks
 * 未完了タスク（動的優先度順）・24時間以内完了タスク・有効チャット履歴一覧を返す
 */
export async function getTasks(_req: Request, res: Response): Promise<void> {
  try {
    // 完了後24時間経過・全タスク削除済みのチャット履歴を自動クリーンアップ
    await cleanupOrphanedChats();

    const now = new Date();
    const [incompleteRaw, completedRaw, chatHistory] = await Promise.all([
      findIncompleteTasks(),
      findRecentlyCompletedTasks(),
      findRecentChats(10),
    ]);

    const tasks = sortTasksByPriority(incompleteRaw, now);
    const recentlyCompleted = completedRaw.map((task) =>
      attachPriorityScore(task, now)
    );

    sendSuccess(res, 200, {
      tasks,
      recentlyCompleted,
      chatHistory,
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
}

/**
 * POST /api/triagegap/interact
 * モードに応じた統合対話処理（クイック検索 / AI課題分解 / モード不一致確認 / 自然言語おすすめ検索）
 */
export async function interact(req: Request, res: Response): Promise<void> {
  try {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      sendError(res, 400, 'BAD_REQUEST', 'リクエストボディが不正です。');
      return;
    }

    const mode = body.mode;
    if (mode !== 'register' && mode !== 'search') {
      sendError(
        res,
        400,
        'BAD_REQUEST',
        'mode は "register" または "search" を指定してください。'
      );
      return;
    }

    const actionType = body.actionType;
    if (actionType !== 'ai_text' && actionType !== 'quick_filter') {
      sendError(
        res,
        400,
        'BAD_REQUEST',
        'actionType は "ai_text" または "quick_filter" を指定してください。'
      );
      return;
    }

    // 1. クイック検索（AIを使わずSQLで条件抽出）
    if (actionType === 'quick_filter') {
      if (mode !== 'search') {
        sendError(
          res,
          400,
          'BAD_REQUEST',
          'quick_filter は search モードでのみ利用できます。'
        );
        return;
      }

      const quickFilter = body.quickFilter as Record<string, unknown> | undefined;
      if (!quickFilter || typeof quickFilter !== 'object') {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          '検索条件（quickFilter）を指定してください。'
        );
        return;
      }

      const maxMinutes = quickFilter.maxMinutes;
      const maxFocusLevel = quickFilter.maxFocusLevel;

      if (
        typeof maxMinutes !== 'number' ||
        !Number.isInteger(maxMinutes) ||
        maxMinutes < 1 ||
        maxMinutes > MAX_MINUTES_LIMIT
      ) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          `上限時間は 1〜${MAX_MINUTES_LIMIT} の整数で指定してください。`
        );
        return;
      }

      if (
        maxFocusLevel !== 'low' &&
        maxFocusLevel !== 'medium' &&
        maxFocusLevel !== 'high'
      ) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          '許容集中度は "low" / "medium" / "high" のいずれかを指定してください。'
        );
        return;
      }

      const now = new Date();
      const [matchedRaw, incompleteRaw] = await Promise.all([
        searchTasks(maxMinutes, maxFocusLevel),
        findIncompleteTasks(),
      ]);

      const matchedTasks = sortTasksByPriority(matchedRaw, now);
      const tasks = sortTasksByPriority(incompleteRaw, now);

      const timeLabel = maxMinutes >= 999 ? '時間指定なし' : `${maxMinutes}分以内`;
      const focusLabel = formatFocusLabel(maxFocusLevel);
      const message =
        matchedTasks.length > 0
          ? `【${timeLabel}・集中度: ${focusLabel}】で完了できるタスクが ${matchedTasks.length} 件見つかりました。優先度上位の「${matchedTasks[0].title}」から始めるのがおすすめです。`
          : `【${timeLabel}・集中度: ${focusLabel}】の条件で完了できる未完了タスクは見つかりませんでした。条件を広げて再検索してみてください。`;

      sendSuccess(res, 200, {
        resultType: 'search_result',
        appliedFilter: {
          maxMinutes,
          maxFocusLevel,
        },
        message,
        matchedTasks,
        tasks,
      });
      return;
    }

    // 2. AIテキスト入力（課題分解登録 / 意図判定 / 自然言語検索骨格）
    const rawText = body.text;
    if (typeof rawText !== 'string') {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        '入力テキスト（text）を文字列で指定してください。'
      );
      return;
    }

    const trimmedText = rawText.trim();
    if (trimmedText.length === 0) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        '課題文または相談内容を入力してください。'
      );
      return;
    }

    if (trimmedText.length > MAX_TEXT_LENGTH) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        `入力テキストは ${MAX_TEXT_LENGTH} 文字以内で入力してください（現在 ${trimmedText.length} 文字）。`
      );
      return;
    }

    if (HTML_TAG_PATTERN.test(trimmedText)) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        '無効な文字（HTMLタグやスクリプトなど）が含まれています。通常のテキストで入力してください。'
      );
      return;
    }

    const confirmedMode = body.confirmedMode === true;
    const now = new Date();
    const recentChats = await findRecentChats(5);

    const aiResult = await analyzeTextWithAi(
      mode as InteractionMode,
      trimmedText,
      confirmedMode,
      now,
      recentChats
    );

    // モード不一致検知（confirmedMode === false の場合のみ）
    if (!confirmedMode && aiResult.detectedIntent !== mode) {
      const selectedLabel = mode === 'register' ? '課題登録' : 'スキマ時間検索';
      const detectedLabel =
        aiResult.detectedIntent === 'register' ? '課題登録' : 'スキマ時間検索';

      sendSuccess(res, 200, {
        resultType: 'mode_mismatch',
        selectedMode: mode,
        detectedIntent: aiResult.detectedIntent,
        message: `現在スイッチが「${selectedLabel}」に設定されていますが、入力内容は「${detectedLabel}」のようです。どちらで実行しますか？`,
        originalText: trimmedText,
      });
      return;
    }

    // 課題登録フロー
    if (aiResult.detectedIntent === 'register') {
      if (aiResult.tasks.length === 0) {
        sendError(
          res,
          422,
          'NO_TASKS_EXTRACTED',
          '課題として登録できるタスクが見つかりませんでした。具体的な作業内容や締切を含めて再度お試しください。'
        );
        return;
      }

      const groupId = generateGroupId();
      const createdRaw = await createTasksBatch(groupId, aiResult.tasks);
      const incompleteRaw = await findIncompleteTasks();

      const afterNow = new Date();
      const createdTasks = sortTasksByPriority(createdRaw, afterNow);
      const tasks = sortTasksByPriority(incompleteRaw, afterNow);
      const message = `課題文から ${createdTasks.length} 件のタスクを分解して登録しました。`;

      // チャット履歴と登録されたタスク群を紐づけて保存
      await createChatWithTasks({
        mode: 'register',
        userMessage: trimmedText,
        aiResponse: message,
        extractedConditions: null,
        taskIds: createdTasks.map((t) => t.id),
      });

      const updatedChatHistory = await findRecentChats(10);

      sendSuccess(res, 201, {
        resultType: 'registered',
        message,
        createdTasks,
        tasks,
        chatHistory: updatedChatHistory,
      });
      return;
    }

    // スキマ時間検索フロー（実在タスク抽出＋AIおすすめ理由生成）
    const { maxMinutes, maxFocusLevel } = aiResult.searchCondition;
    const [matchedRaw, incompleteRaw] = await Promise.all([
      searchTasks(maxMinutes, maxFocusLevel),
      findIncompleteTasks(),
    ]);

    const afterNow = new Date();
    const matchedTasks = sortTasksByPriority(matchedRaw, afterNow);
    const tasks = sortTasksByPriority(incompleteRaw, afterNow);

    const message = await generateSearchRecommendation({
      userText: trimmedText,
      appliedFilter: { maxMinutes, maxFocusLevel },
      matchedTasks,
      now: afterNow,
    });

    // ヒット件数が1件以上の場合のみ履歴保存（0件時はゴミ履歴を残さない）
    if (matchedTasks.length > 0) {
      await createChatWithTasks({
        mode: 'search',
        userMessage: trimmedText,
        aiResponse: message,
        extractedConditions: { maxMinutes, maxFocusLevel },
        taskIds: matchedTasks.map((t) => t.id),
      });
    }

    const updatedChatHistory = await findRecentChats(10);

    sendSuccess(res, 200, {
      resultType: 'search_result',
      appliedFilter: {
        maxMinutes,
        maxFocusLevel,
      },
      message,
      matchedTasks,
      tasks,
      chatHistory: updatedChatHistory,
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
}

/**
 * PATCH /api/triagegap/tasks/:id/status
 * タスクの完了更新（isCompleted: true）または24時間以内の未完了復元（isCompleted: false）
 */
export async function patchTaskStatus(req: Request, res: Response): Promise<void> {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (id === null) {
      sendError(res, 400, 'BAD_REQUEST', 'タスクIDは正の整数で指定してください。');
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body.isCompleted !== 'boolean') {
      sendError(
        res,
        400,
        'BAD_REQUEST',
        'isCompleted は boolean（true または false）で指定してください。'
      );
      return;
    }

    const outcome = await updateTaskStatus(id, body.isCompleted);

    if (outcome.status === 'not_found') {
      sendError(res, 404, 'NOT_FOUND', '指定されたタスクが見つかりません。');
      return;
    }

    if (outcome.status === 'undo_expired') {
      sendError(
        res,
        400,
        'BAD_REQUEST',
        '完了から24時間を経過したタスク、または既に未完了のタスクは復元できません。'
      );
      return;
    }

    const scoredTask = attachPriorityScore(outcome.task, new Date());
    sendSuccess(res, 200, {
      task: scoredTask,
    });
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
}

/**
 * DELETE /api/triagegap/tasks/:id
 * タスクを物理削除し、紐づくタスクがなくなったチャット履歴を自動削除する
 */
export async function removeTask(req: Request, res: Response): Promise<void> {
  try {
    const id = parsePositiveIntId(req.params.id);
    if (id === null) {
      sendError(res, 400, 'BAD_REQUEST', 'タスクIDは正の整数で指定してください。');
      return;
    }

    const deleted = await deleteTask(id);
    if (!deleted) {
      sendError(res, 404, 'NOT_FOUND', '指定されたタスクが見つかりません。');
      return;
    }

    // 関連タスクが0件になったチャット履歴をクリーンアップ
    await cleanupOrphanedChats();

    res.status(204).send();
  } catch (error: unknown) {
    handleControllerError(res, error);
  }
}