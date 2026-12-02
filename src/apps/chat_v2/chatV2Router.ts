import { Router } from 'express';
import { chatV2Controller } from './chatV2Controller';

// 画面表示用ルーター (app.use('/chat/v2', chatV2PageRouter))
export const chatV2PageRouter = Router();
chatV2PageRouter.get('/', chatV2Controller.renderPage);

// API用ルーター (app.use('/api/chat/v2', chatV2ApiRouter))
export const chatV2ApiRouter = Router();
chatV2ApiRouter.get('/rooms', chatV2Controller.getRooms);
chatV2ApiRouter.post('/rooms', chatV2Controller.createRoom);
chatV2ApiRouter.post('/rooms/:roomId/join', chatV2Controller.joinRoom);
chatV2ApiRouter.post('/leave', chatV2Controller.leaveRoom);
chatV2ApiRouter.get('/sync', chatV2Controller.syncMessages);
chatV2ApiRouter.post('/messages', chatV2Controller.postMessage);