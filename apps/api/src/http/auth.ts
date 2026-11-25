import jwt from 'jsonwebtoken';
import type { RequestHandler } from 'express';
import { unauthorized } from './errors';

export interface AuthContext {
  userId: string;
  workspaceId: string;
}
declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

export function signToken(secret: string, ctx: AuthContext): string {
  return jwt.sign({ ws: ctx.workspaceId }, secret, { subject: ctx.userId, expiresIn: '30d', algorithm: 'HS256' });
}

export function requireAuth(secret: string): RequestHandler {
  return (req, _res, next) => {
    const header = req.header('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return next(unauthorized());
    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (typeof payload === 'string' || !payload.sub || typeof payload['ws'] !== 'string') return next(unauthorized('Invalid token'));
      req.auth = { userId: payload.sub, workspaceId: payload['ws'] };
      next();
    } catch {
      next(unauthorized('Invalid or expired token'));
    }
  };
}

/** Tiny in-memory fixed-window limiter for the auth endpoints (production: use a shared store such as Redis). */
export function rateLimit(opts: { windowMs: number; max: number; key: (req: Parameters<RequestHandler>[0]) => string }): RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req, res, next) => {
    const now = Date.now();
    const k = opts.key(req);
    const cur = hits.get(k);
    if (!cur || cur.resetAt < now) {
      hits.set(k, { count: 1, resetAt: now + opts.windowMs });
      return next();
    }
    cur.count += 1;
    if (cur.count > opts.max) {
      res.setHeader('Retry-After', Math.ceil((cur.resetAt - now) / 1000));
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again later' } });
      return;
    }
    next();
  };
}
