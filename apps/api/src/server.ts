import { loadConfig } from './config';
import { createPool } from './db/pool';
import { migrate } from './db/migrate';
import { createApp } from './http/app';

const config = loadConfig();
const db = createPool(config.databaseUrl);
const applied = await migrate(db); // safe to run on every start: only unapplied files run
if (applied.length) console.log(`applied migrations: ${applied.join(', ')}`);

const { app } = createApp({ db, config });
const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port}  (AI provider: ${config.ai.provider}, timeout ${config.ai.timeoutMs}ms)`);
});

const shutdown = () => {
  server.close(() => void db.end().then(() => process.exit(0)));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
