import { Request, Response } from 'express';
import { chatV2Service, ChatV2ServiceError } from './chatV2Service';

function handleControllerError(res: Response, err: unknown, context: string) {
  if (err instanceof ChatV2ServiceError) {
    return res.status(err.statusCode).json({
      status: 'error',
      code: err.code,
      message: err.message,
      details: [],
    });
  }

  // パスワード等の入力値を含めないようエラー種別のみ記録
  console.error(`[ChatV2 Error - ${context}]:`, err instanceof Error ? err.message : 'Unknown error');
  return res.status(500).json({
    status: 'error',
    code: 'INTERNAL_ERROR',
    message: 'サーバーで一時的なエラーが発生しました。時間をおいて再試行してください。',
    details: [],
  });
}

export const chatV2Controller = {
  /**
   * GET /chat/v2/ - V2チャット画面HTML描画
   */
  renderPage(req: Request, res: Response) {
    return res.render('chat_v2/index', { title: 'リアルタイムチャット V2（ルーム制）' });
  },

  /**
   * GET /api/chat/v2/rooms - 有効ルーム一覧取得
   */
  async getRooms(req: Request, res: Response) {
    try {
      const rooms = await chatV2Service.listActiveRooms();
      return res.status(200).json({
        status: 'success',
        data: {
          rooms,
          maxRooms: 5,
        },
      });
    } catch (err) {
      return handleControllerError(res, err, 'getRooms');
    }
  },

  /**
   * POST /api/chat/v2/rooms - 新規ルーム作成
   */
  async createRoom(req: Request, res: Response) {
    try {
      const { name, password } = req.body ?? {};
      const room = await chatV2Service.createRoom(name, password);
      console.log(`[ChatV2 Room Created] id=${room.id}, name=${room.name}`);
      return res.status(201).json({
        status: 'success',
        data: {
          room,
        },
      });
    } catch (err) {
      return handleControllerError(res, err, 'createRoom');
    }
  },
};