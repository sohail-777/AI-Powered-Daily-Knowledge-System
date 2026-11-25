import { Router } from 'express';
import { PullQuerySchema, PushRequestSchema } from '@dks/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/pool';
import { asyncHandler } from '../../http/errors';
import { requireAuth } from '../../http/auth';
import { pushOps } from './pushService';
import { pullChanges } from './pullService';

export function syncRoutes(db: Db, config: Config): Router {
  const r = Router();
  r.use(requireAuth(config.jwtSecret));

  r.post('/push', asyncHandler(async (req, res) => {
    const body = PushRequestSchema.parse(req.body);
    res.json(await pushOps(db, req.auth!, body));
  }));

  r.get('/pull', asyncHandler(async (req, res) => {
    const q = PullQuerySchema.parse(req.query);
    res.json(await pullChanges(db, req.auth!, q));
  }));
  return r;
}
