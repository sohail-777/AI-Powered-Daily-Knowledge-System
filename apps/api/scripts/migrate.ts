import { loadConfig } from '../src/config';
import { createPool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';

const db = createPool(loadConfig().databaseUrl);
const applied = await migrate(db);
console.log(applied.length ? `applied: ${applied.join(', ')}` : 'database already up to date');
await db.end();
