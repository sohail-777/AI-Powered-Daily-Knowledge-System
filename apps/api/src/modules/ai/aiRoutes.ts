import { Router } from 'express';
import { AIRequestSchema, DateKeySchema, UuidSchema, type AIKind } from '@dks/shared';
import type { Config } from '../../config';
import { asyncHandler } from '../../http/errors';
import { requireAuth } from '../../http/auth';
import type { AIService } from './aiService';

export function aiRoutes(ai: AIService, config: Config): Router {
  const r = Router();
  r.use(requireAuth(config.jwtSecret));

  r.get('/config', (_req, res) => {
    // Never includes the key. Tells the UI which provider answers, so "mock" is always visible to the user.
    res.json({ ...ai.info, faultInjection: !config.isProduction && ai.info.provider === 'mock' });
  });

  r.get('/outputs', asyncHandler(async (req, res) => {
    const noteDate = DateKeySchema.parse(req.query['noteDate']);
    res.json({ outputs: await ai.listForNote(req.auth!.workspaceId, noteDate) });
  }));

  const kinds: Array<[string, AIKind]> = [['summarize', 'summarize'], ['extract', 'extract'], ['tags', 'classify']];
  for (const [path, kind] of kinds) {
    r.post(`/${path}`, asyncHandler(async (req, res) => {
      const body = AIRequestSchema.parse(req.body);
      const deviceHeader = UuidSchema.safeParse(req.header('x-device-id'));
      const fault = req.header('x-mock-fault');
      const out = await ai.run(kind, body, {
        workspaceId: req.auth!.workspaceId,
        deviceId: deviceHeader.success ? deviceHeader.data : null,
        ...(fault === 'timeout' || fault === 'error' || fault === 'invalid' ? { fault } : {}),
      });
      res.json({ output: out });
    }));
  }
  return r;
}
