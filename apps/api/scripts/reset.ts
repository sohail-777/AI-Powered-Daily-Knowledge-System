import { loadConfig } from '../src/config';
import { createPool } from '../src/db/pool';
import { dropAll, migrate } from '../src/db/migrate';
import { DEMO_USER, seedDemo } from '../src/db/seed';

const config = loadConfig();
if (config.isProduction) {
  console.error('Refusing to reset a production database.');
  process.exit(1);
}
const db = createPool(config.databaseUrl);
await dropAll(db);
await migrate(db);
console.log('schema recreated');
if (config.seedEnabled) {
  await seedDemo(db, { rounds: config.bcryptRounds });
  console.log(`seeded synthetic notes: ${DEMO_USER.email} / ${DEMO_USER.password}`);
}
await db.end();
