import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().default('postgres://dks:dks@localhost:5432/dks'),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters').default('dev-only-secret-change-me-please'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  AI_PROVIDER: z.enum(['mock', 'openai']).default('mock'),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  AI_API_KEY: z.string().default(''),
  AI_BASE_URL: z.string().default('https://api.openai.com/v1'),
  AI_MODEL: z.string().default('gpt-4o-mini'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(10),
  SEED_ENABLED: z.enum(['true', 'false']).default('true'),
});

export type Config = {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  corsOrigin: string[];
  ai: { provider: 'mock' | 'openai'; timeoutMs: number; apiKey: string; baseUrl: string; model: string };
  bcryptRounds: number;
  seedEnabled: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = EnvSchema.parse(env);
  const isProduction = e.NODE_ENV === 'production';
  if (isProduction && e.JWT_SECRET === 'dev-only-secret-change-me-please') {
    throw new Error('Refusing to start in production with the default JWT_SECRET');
  }
  if (e.AI_PROVIDER === 'openai' && !e.AI_API_KEY) {
    throw new Error('AI_PROVIDER=openai requires AI_API_KEY (server-side env var)');
  }
  return {
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    jwtSecret: e.JWT_SECRET,
    corsOrigin: e.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
    ai: { provider: e.AI_PROVIDER, timeoutMs: e.AI_TIMEOUT_MS, apiKey: e.AI_API_KEY, baseUrl: e.AI_BASE_URL, model: e.AI_MODEL },
    bcryptRounds: e.BCRYPT_ROUNDS,
    seedEnabled: e.SEED_ENABLED === 'true',
  };
}
