import { defineConfig, devices } from '@playwright/test';

/**
 * Browser tests run against a REAL stack: PostgreSQL (the dks_test database), the Node API on :4100 and the production
 * build of the web app (service worker included) on :4173. Nothing is mocked.
 */
const TEST_DB = process.env['TEST_DATABASE_URL'] ?? 'postgres://dks:dks@localhost:5432/dks_test';

export default defineConfig({
  testDir: './browser',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalSetup: './browser/global-setup.ts',
  use: { baseURL: 'http://localhost:4173', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: [
    {
      command: 'npm run start -w @dks/api',
      url: 'http://localhost:4100/api/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: { PORT: '4100', DATABASE_URL: TEST_DB, JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret', AI_TIMEOUT_MS: '1500', NODE_ENV: 'development', BCRYPT_ROUNDS: '4' },
    },
    {
      command: 'npm run build -w @dks/web && npm run preview -w @dks/web -- --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_API_PROXY: 'http://localhost:4100' },
    },
  ],
});
