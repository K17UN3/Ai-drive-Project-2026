import { TriagegapTask } from './triagegapModel';

/**
 * 優先度スコア付きのタスクDTO
 */
export interface ScoredTriagegapTask extends TriagegapTask {
  priorityScore: number;
}

/**
 * Service層で発生する制御済み業務・外部連携エラー
 */
export class TriagegapServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'TriagegapServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * 締切緊急度スコアを算出する（0〜70点）
 * - 締切未設定: 10点
 * - 期限切れ (H <= 0): 70点
 * - 24時間以内 (0 < H <= 24): 65点
 * - 72時間以内 (24 < H <= 72): 50点
 * - 7日以内 (72 < H <= 168): 30点
 * - 7日超 (H > 168): 15点
 */
export function calculateDeadlineScore(deadlineIso: string | null, now: Date): number {
  if (!deadlineIso) {
    return 10;
  }

  const deadlineDate = new Date(deadlineIso);
  if (Number.isNaN(deadlineDate.getTime())) {
    return 10;
  }

  const remainingHours = (deadlineDate.getTime() - now.getTime()) / (1000 * 60 * 60);

  if (remainingHours <= 0) {
    return 70;
  }
  if (remainingHours <= 24) {
    return 65;
  }
  if (remainingHours <= 72) {
    return 50;
  }
  if (remainingHours <= 168) {
    return 30;
  }
  return 15;
}

/**
 * 手軽さスコアを算出する（0〜30点）
 * - 15分以下: 30点
 * - 30分以下: 22点
 * - 60分以下: 14点
 * - 60分超: 5点
 */
export function calculateQuicknessScore(estimatedMinutes: number): number {
  if (estimatedMinutes <= 15) {
    return 30;
  }
  if (estimatedMinutes <= 30) {
    return 22;
  }
  if (estimatedMinutes <= 60) {
    return 14;
  }
  return 5;
}

/**
 * ハイブリッド優先度スコアを動的算出する（最大100点）
 */
export function calculatePriorityScore(
  task: Pick<TriagegapTask, 'deadline' | 'estimatedMinutes'>,
  now: Date = new Date()
): number {
  const deadlineScore = calculateDeadlineScore(task.deadline, now);
  const quicknessScore = calculateQuicknessScore(task.estimatedMinutes);
  return deadlineScore + quicknessScore;
}

/**
 * 単一タスクへ優先度スコアを付与する
 */
export function attachPriorityScore(
  task: TriagegapTask,
  now: Date = new Date()
): ScoredTriagegapTask {
  return {
    ...task,
    priorityScore: calculatePriorityScore(task, now),
  };
}

/**
 * タスク配列へ優先度スコアを付与し、以下の優先順でソートして返す
 * 1. priorityScore 降順
 * 2. deadline 昇順（null は末尾）
 * 3. estimatedMinutes 昇順
 * 4. id 昇順
 */
export function sortTasksByPriority(
  tasks: TriagegapTask[],
  now: Date = new Date()
): ScoredTriagegapTask[] {
  const scored = tasks.map((task) => attachPriorityScore(task, now));

  return scored.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }

    if (a.deadline !== b.deadline) {
      if (a.deadline === null) return 1;
      if (b.deadline === null) return -1;
      const diff = new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
      if (diff !== 0) return diff;
    }

    if (a.estimatedMinutes !== b.estimatedMinutes) {
      return a.estimatedMinutes - b.estimatedMinutes;
    }

    return a.id - b.id;
  });
}