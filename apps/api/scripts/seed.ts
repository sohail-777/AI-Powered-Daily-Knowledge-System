import { loadConfig } from '../src/config';
import { createPool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';
import { DEMO_USER, seedDemo } from '../src/db/seed';

const config = loadConfig();
if (config.isProduction || !config.seedEnabled) {
  console.error('Seeding is disabled (NODE_ENV=production or SEED_ENABLED=false).');
  process.exit(1);
}
const db = createPool(config.databaseUrl);
await migrate(db);
try {
  const r = await seedDemo(db, { rounds: config.bcryptRounds });
  console.log(`Seeded synthetic notes.\n  sign in with  ${r.email}  /  ${DEMO_USER.password}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
await db.end();
