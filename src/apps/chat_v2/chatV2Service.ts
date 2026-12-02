import crypto from 'crypto';
import { promisify } from 'util';
import { chatV2Model, ChatV2RoomSummary } from './chatV2Model';

const scryptAsync = promisify(crypto.scrypt);

export class ChatV2ServiceError extends Error {
  constructor(
    public readonly message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'VALIDATION_ERROR'
  ) {
    super(message);
    this.name = 'ChatV2ServiceError';
  }
}

const PASSWORD_REGEX = /^[a-zA-Z0-9]{6,20}$/;

function trimSpaces(value: string): string {
  return value.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
}

/**
 * ルーム作成時の入力検証（ルーム名: トリム後2〜20文字、パスワード: 半角英数字6〜20文字）
 */
export function validateCreateRoomInput(
  rawName: unknown,
  rawPassword: unknown
): { name: string; password: string } {
  if (typeof rawName !== 'string' || typeof rawPassword !== 'string') {
    throw new ChatV2ServiceError(
      'ルーム名とパスワードは文字列で入力してください',
      400,
      'INVALID_INPUT'
    );
  }

  const name = trimSpaces(rawName);
  const nameLen = Array.from(name).length;
  if (nameLen < 2 || nameLen > 20) {
    throw new ChatV2ServiceError(
      'ルーム名は空白を除く2文字以上20文字以内で入力してください',
      400,
      'VALIDATION_ERROR'
    );
  }

  // パスワードは空白除去せずそのまま検証（空白を含む場合は半角英数字ルールで弾く）
  if (rawPassword.length === 0) {
    throw new ChatV2ServiceError(
      'パスワードを入力してください',
      400,
      'VALIDATION_ERROR'
    );
  }
  if (!PASSWORD_REGEX.test(rawPassword)) {
    throw new ChatV2ServiceError(
      'パスワードは6文字以上20文字以内の半角英数字のみで入力してください',
      400,
      'VALIDATION_ERROR'
    );
  }

  return { name, password: rawPassword };
}

/**
 * パスワードのソルト付き不可逆ハッシュ生成
 */
export async function hashRoomPassword(plainPassword: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = (await scryptAsync(plainPassword, salt, 64)) as Buffer;
  return `${salt}:${derivedKey.toString('hex')}`;
}

export const chatV2Service = {
  /**
   * 有効ルーム一覧の取得（90分有効期限内のみ）
   */
  async listActiveRooms(): Promise<ChatV2RoomSummary[]> {
    return await chatV2Model.findActiveRooms();
  },

  /**
   * 新規ルームの作成（最大5部屋上限・同名重複禁止）
   */
  async createRoom(rawName: unknown, rawPassword: unknown): Promise<ChatV2RoomSummary> {
    const { name, password } = validateCreateRoomInput(rawName, rawPassword);
    const passwordHash = await hashRoomPassword(password);

    const result = await chatV2Model.createRoomWithLimit(name, passwordHash);
    if (!result.created) {
      if (result.reason === 'ROOM_LIMIT_EXCEEDED') {
        throw new ChatV2ServiceError(
          'ルーム数が上限（5部屋）に達しているため、新しいルームを作成できません。',
          409,
          'ROOM_LIMIT_EXCEEDED'
        );
      }
      if (result.reason === 'DUPLICATE_ROOM_NAME') {
        throw new ChatV2ServiceError(
          'そのルーム名はすでに使われています。別の名前を指定してください。',
          409,
          'DUPLICATE_ROOM_NAME'
        );
      }
    }

    return result.room!;
  },
};