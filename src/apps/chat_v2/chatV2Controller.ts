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

  /**
   * POST /api/chat/v2/rooms/:roomId/join - パスワード照合・席確保・履歴取得
   */
  async joinRoom(req: Request, res: Response) {
    try {
      const { roomId } = req.params;
      const { password } = req.body ?? {};
      const result = await chatV2Service.joinRoom(roomId, password);
      console.log(`[ChatV2 Room Joined] roomId=${result.room.id}, activeCount=${result.room.activeCount}`);
      return res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err) {
      return handleControllerError(res, err, 'joinRoom');
    }
  },

  /**
   * POST /api/chat/v2/leave - 退出・タブ閉鎖時の席解放
   */
  async leaveRoom(req: Request, res: Response) {
    try {
      const seatToken =
        (req.body && typeof req.body.seatToken === 'string' ? req.body.seatToken : null) ||
        (typeof req.query.seatToken === 'string' ? req.query.seatToken : null);

      await chatV2Service.leaveRoom(seatToken);
      return res.status(200).json({
        status: 'success',
        data: { left: true },
      });
    } catch (err) {
      return handleControllerError(res, err, 'leaveRoom');
    }
  },

  /**
   * GET /api/chat/v2/sync - 複数インスタンス間差分同期＆生存更新
   */
  async syncMessages(req: Request, res: Response) {
    try {
      const seatToken = req.query.seatToken;
      const afterId = req.query.afterId;
      const result = await chatV2Service.syncMessages(seatToken, afterId);
      return res.status(200).json({
        status: 'success',
        data: result,
      });
    } catch (err) {
      return handleControllerError(res, err, 'syncMessages');
    }
  },

  /**
   * POST /api/chat/v2/messages - HTTPフォールバックメッセージ投稿（保存先行）
   */
  async postMessage(req: Request, res: Response) {
    try {
      const { seatToken, userName, comment } = req.body ?? {};
      const savedMessage = await chatV2Service.postMessage(seatToken, userName, comment);
      return res.status(201).json({
        status: 'success',
        data: { message: savedMessage },
      });
    } catch (err) {
      return handleControllerError(res, err, 'postMessage');
    }
  },
};