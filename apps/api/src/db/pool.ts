import pg from 'pg';

// date -> 'YYYY-MM-DD' string (no timezone surprises); int8 -> number (change_seq / version stay far below 2^53)
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(connectionString: string): Db {
  return new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
}

/** Runs `fn` in a transaction. Commits on success, rolls back on any throw. */
export async function withTx<T>(pool: Db, fn: (tx: Tx) => Promise<T>, opts: { readOnlySnapshot?: boolean } = {}): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(opts.readOnlySnapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
