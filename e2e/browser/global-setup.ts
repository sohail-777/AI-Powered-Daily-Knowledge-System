import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Fresh schema + synthetic seed data before every browser run. */
export default function globalSetup() {
  const api = fileURLToPath(new URL('../../apps/api', import.meta.url));
  execSync('npx tsx scripts/reset.ts', {
    cwd: api,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: process.env['TEST_DATABASE_URL'] ?? 'postgres://dks:dks@localhost:5432/dks_test', BCRYPT_ROUNDS: '4', NODE_ENV: 'development', SEED_ENABLED: 'true' },
  });
}
