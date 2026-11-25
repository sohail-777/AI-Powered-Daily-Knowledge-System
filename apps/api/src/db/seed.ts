import { addDays, derivedId, keyBetween, newId, todayKey, type NodeType, type SyncOp } from '@dks/shared';
import type { Db } from './pool';
import { registerUser } from '../modules/auth/authService';
import { pushOps } from '../modules/sync/pushService';

export const DEMO_USER = { email: 'demo@example.test', password: 'demo-password-123', displayName: 'Demo User' } as const;

interface Spec {
  t?: NodeType;
  c: string;
  done?: boolean;
  tags?: string[];
  collapsed?: boolean;
  ref?: string; // symbolic name, referenced by another bullet's `link`
  uid?: string; // generated node id
  link?: string;
  kids?: Spec[];
}

/** SYNTHETIC data only. Dates are relative to "today" so the demo always has a populated current page. */
function pages(today: string): Record<string, Spec[]> {
  const longNote: Spec[] = [
    { c: 'Product sync, weekly', t: 'meeting', tags: ['Meeting', 'Product'], kids: [
      { c: 'Discussed with the engineering team. The assessment engine needs a cleaner module boundary between scoring and delivery.' },
      { c: 'Finish the assessment database schema by Friday.', t: 'task' },
      { c: 'Rahul will handle backend APIs.', t: 'task' },
      { c: 'Decided to select PostgreSQL for the primary store.', t: 'decision', tags: ['Engineering'] },
      { c: 'Priya will draft the onboarding checklist by Monday.', t: 'task' },
      { c: 'Customer feedback: search is too slow on long histories. Follow up with the support team next week.' },
      { c: 'Agreed to keep the mobile release on the current roadmap and revisit pricing after the pilot.', t: 'decision', tags: ['Product'] },
      { c: 'Idea: let users pin a daily focus bullet to the top of the page.', t: 'idea', tags: ['Ideas'] },
      { c: 'We need to review the sync conflict rules before the demo.' },
    ] },
    { c: 'Personal', kids: [{ c: 'Book dentist appointment', t: 'task' }, { c: 'Weekend trip packing list' }] },
  ];
  return {
    '2026-11-06': [
      { c: 'ON Labs', kids: [{ c: 'Discuss assessment engine architecture', t: 'meeting' }, { c: 'Finalize database schema', t: 'task' }] },
      { c: 'Product Development', kids: [{ c: 'Review Career Vault' }, { c: 'Select PostgreSQL', t: 'decision', tags: ['Engineering'] }] },
      { c: 'Personal', kids: [{ c: 'Follow up on pending tasks' }] },
    ],
    [addDays(today, -6)]: [
      { c: 'Reading list', kids: [{ c: '[Local-first software](https://www.inkandswitch.com/essay/local-first/) , *great* essay on ownership', t: 'link' }, { c: 'Try **Dexie** for the offline store', t: 'idea', tags: ['Ideas', 'Engineering'] }] },
    ],
    [addDays(today, -3)]: [
      { c: 'Design review', t: 'meeting', tags: ['Meeting'], kids: [{ c: 'Outliner keyboard shortcuts agreed: Enter, Tab, Shift+Tab, Alt+Up/Down', t: 'decision', ref: 'shortcuts' }, { c: 'Send updated mockups to Anika by Thursday', t: 'task', done: true }] },
      { c: 'Groceries', tags: ['Personal'], kids: [{ c: 'Rice, lentils, tomatoes' }] },
    ],
    [addDays(today, -2)]: [
      { c: 'Sync engine notes', tags: ['Engineering'], kids: [
        { c: 'Every bullet has a client-generated id', t: 'task', done: true },
        { c: 'Push is idempotent: same operation id twice has no effect', t: 'task' },
        { c: 'Idea: show a conflict list with a restore button', t: 'idea', tags: ['Ideas'] },
        { c: 'See the shortcut decision from earlier this week', t: 'link', link: 'shortcuts' },
      ] },
    ],
    [addDays(today, -1)]: longNote,
    [today]: [
      { c: 'Today', kids: [
        { c: 'Standup with the engineering team', t: 'meeting', tags: ['Meeting', 'Engineering'], kids: [
          { c: 'Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs.' },
        ] },
        { c: 'Plan the offline demo', t: 'task' },
        { c: 'Write release notes', t: 'task', done: true },
        { c: 'What if search also understood synonyms?', t: 'idea', tags: ['Ideas'] },
      ] },
      { c: 'Personal', kids: [{ c: 'Call mum' }] },
    ],
  };
}

export async function seedDemo(db: Db, opts: { rounds?: number; today?: string } = {}): Promise<{ email: string; password: string; workspaceId: string }> {
  const existing = await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [DEMO_USER.email]);
  if (existing.rowCount) throw new Error('Demo user already exists. Run `npm run db:reset` first.');
  const user = await registerUser(db, opts.rounds ?? 10, DEMO_USER);
  const ws = user.workspaceId;
  const device = derivedId(ws, 'seed-device');
  const refs = new Map<string, string>();
  const ops: SyncOp[] = [];
  let ts = Date.now() - 1_000_000;

  const collectIds = (list: Spec[]) => list.forEach((s) => { s.uid = newId(); if (s.ref) refs.set(s.ref, s.uid); if (s.kids) collectIds(s.kids); });
  const all = pages(opts.today ?? todayKey());
  Object.values(all).forEach(collectIds);

  const emit = (date: string, list: Spec[], parentId: string | null) => {
    let prev: string | null = null;
    for (const s of list) {
      const position = keyBetween(prev, null);
      prev = position;
      ops.push({
        opId: newId(), type: 'node.create', nodeId: s.uid!, ts: ts++,
        node: { noteDate: date, parentId, position, nodeType: s.t ?? 'text', content: s.c, done: s.done ?? false, collapsed: s.collapsed ?? false, tags: s.tags ?? [], linkTargetId: s.link ? refs.get(s.link) ?? null : null, aiOutputId: null },
      });
      if (s.kids) emit(date, s.kids, s.uid!);
    }
  };
  // chronological, so link targets exist before the nodes that point at them
  for (const date of Object.keys(all).sort()) emit(date, all[date]!, null);

  for (let i = 0; i < ops.length; i += 100) await pushOps(db, { userId: user.userId, workspaceId: ws }, { deviceId: device, deviceLabel: 'seed', ops: ops.slice(i, i + 100) });
  return { email: DEMO_USER.email, password: DEMO_USER.password, workspaceId: ws };
}
