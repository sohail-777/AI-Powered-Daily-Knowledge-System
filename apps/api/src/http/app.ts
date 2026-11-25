import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pino } from 'pino';
import type { AIProvider } from '@dks/shared';
import type { Config } from '../config';
import type { Db } from '../db/pool';
import { errorHandler } from './errors';
import { authRoutes } from '../modules/auth/authRoutes';
import { notesRoutes } from '../modules/notes/notesRoutes';
import { nodesRoutes } from '../modules/nodes/nodesRoutes';
import { searchRoutes } from '../modules/search/searchRoutes';
import { syncRoutes } from '../modules/sync/syncRoutes';
import { aiRoutes } from '../modules/ai/aiRoutes';
import { AIService } from '../modules/ai/aiService';
import { createProvider } from '../modules/ai/providers';

export interface AppDeps {
  db: Db;
  config: Config;
  /** Inject a provider (tests, alternative implementations). Defaults to the one selected by AI_PROVIDER. */
  provider?: AIProvider;
  silent?: boolean;
}

export function createApp({ db, config, provider, silent }: AppDeps): { app: Express; ai: AIService } {
  const log = pino({ level: silent ? 'silent' : 'info', redact: ['req.headers.authorization'] });
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin, allowedHeaders: ['content-type', 'authorization', 'x-device-id', 'x-mock-fault'] }));
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    const t = Date.now();
    res.on('finish', () => log.info({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t }, 'request'));
    next();
  });

  const ai = new AIService(db, provider ?? createProvider(config.ai), config.ai.timeoutMs, !config.isProduction);

  app.get('/api/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'db_unavailable' });
    }
  });
  app.use('/api/auth', authRoutes(db, config));
  app.use('/api/notes', notesRoutes(db, config));
  app.use('/api/nodes', nodesRoutes(db, config));
  app.use('/api/sync', syncRoutes(db, config));
  app.use('/api/ai', aiRoutes(ai, config));
  app.use('/api', searchRoutes(db, config));
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such route' } }));
  app.use(errorHandler(log));
  return { app, ai };
}
