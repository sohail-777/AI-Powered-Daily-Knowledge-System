import { Router } from 'express';
import { LoginSchema, RegisterSchema } from '@dks/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/pool';
import { asyncHandler } from '../../http/errors';
import { rateLimit, requireAuth, signToken } from '../../http/auth';
import { getSessionUser, registerUser, verifyLogin } from './authService';

export function authRoutes(db: Db, config: Config): Router {
  const r = Router();
  const limiter = rateLimit({ windowMs: 5 * 60_000, max: config.isProduction ? 10 : 200, key: (req) => `${req.ip}:${String((req.body as { email?: unknown })?.email ?? '')}` });

  r.post('/login', limiter, asyncHandler(async (req, res) => {
    const body = LoginSchema.parse(req.body);
    const user = await verifyLogin(db, body.email, body.password);
    res.json({ token: signToken(config.jwtSecret, user), user });
  }));

  r.post('/register', limiter, asyncHandler(async (req, res) => {
    const body = RegisterSchema.parse(req.body);
    const user = await registerUser(db, config.bcryptRounds, body);
    res.status(201).json({ token: signToken(config.jwtSecret, user), user });
  }));

  r.get('/me', requireAuth(config.jwtSecret), asyncHandler(async (req, res) => {
    res.json({ user: await getSessionUser(db, req.auth!.userId) });
  }));
  return r;
}
