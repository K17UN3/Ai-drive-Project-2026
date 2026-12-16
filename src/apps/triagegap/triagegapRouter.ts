import { Router } from 'express';
import {
  getTasks,
  interact,
  patchTaskStatus,
  removeTask,
  renderTriagegapPage,
} from './triagegapController';

/**
 * 画面ルーティング（/triagegap 配下）
 */
export const triagegapPageRouter = Router();
triagegapPageRouter.get('/', renderTriagegapPage);

/**
 * JSON APIルーティング（/api/triagegap 配下）
 */
export const triagegapApiRouter = Router();
triagegapApiRouter.get('/tasks', getTasks);
triagegapApiRouter.post('/interact', interact);
triagegapApiRouter.patch('/tasks/:id/status', patchTaskStatus);
triagegapApiRouter.delete('/tasks/:id', removeTask);