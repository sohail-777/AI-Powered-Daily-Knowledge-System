import bcrypt from 'bcryptjs';
import { TAG_CATEGORIES } from '@dks/shared';
import { withTx, type Db, type Tx } from '../../db/pool';
import { HttpError, unauthorized } from '../../http/errors';

export interface SessionUser {
  userId: string;
  workspaceId: string;
  email: string;
  displayName: string;
}

export async function seedCategoryTags(tx: Tx, workspaceId: string): Promise<void> {
  for (const name of TAG_CATEGORIES) {
    await tx.query('INSERT INTO tags (workspace_id, name, is_category) VALUES ($1, $2, true) ON CONFLICT DO NOTHING', [workspaceId, name]);
  }
}

export async function registerUser(db: Db, rounds: number, input: { email: string; password: string; displayName: string }): Promise<SessionUser> {
  const hash = await bcrypt.hash(input.password, rounds);
  return withTx(db, async (tx) => {
    const exists = await tx.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [input.email]);
    if (exists.rowCount) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    const u = await tx.query<{ id: string }>('INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) RETURNING id', [input.email, hash, input.displayName]);
    const userId = u.rows[0]!.id;
    const w = await tx.query<{ id: string }>('INSERT INTO workspaces (owner_id, name) VALUES ($1, $2) RETURNING id', [userId, `${input.displayName}'s notes`]);
    const workspaceId = w.rows[0]!.id;
    await seedCategoryTags(tx, workspaceId);
    return { userId, workspaceId, email: input.email, displayName: input.displayName };
  });
}

// A real bcrypt hash compared when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 4);

export async function verifyLogin(db: Db, email: string, password: string): Promise<SessionUser> {
  const r = await db.query<{ id: string; password_hash: string; display_name: string; email: string; workspace_id: string }>(
    `SELECT u.id, u.password_hash, u.display_name, u.email, w.id AS workspace_id
       FROM users u JOIN workspaces w ON w.owner_id = u.id WHERE lower(u.email) = lower($1)`,
    [email],
  );
  const row = r.rows[0];
  const ok = await bcrypt.compare(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw unauthorized('Email or password is incorrect.');
  return { userId: row.id, workspaceId: row.workspace_id, email: row.email, displayName: row.display_name };
}

export async function getSessionUser(db: Db, userId: string): Promise<SessionUser> {
  const r = await db.query<{ id: string; display_name: string; email: string; workspace_id: string }>(
    'SELECT u.id, u.display_name, u.email, w.id AS workspace_id FROM users u JOIN workspaces w ON w.owner_id = u.id WHERE u.id = $1',
    [userId],
  );
  const row = r.rows[0];
  if (!row) throw unauthorized('Account no longer exists');
  return { userId: row.id, workspaceId: row.workspace_id, email: row.email, displayName: row.display_name };
}
