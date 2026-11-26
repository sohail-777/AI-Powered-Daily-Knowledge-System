/**
 * Narrated demo: offline edit -> restart -> reconnect -> second device -> conflict -> AI review.
 * Runs the REAL API + PostgreSQL (TEST_DATABASE_URL, recreated each run) with two simulated browsers.
 *   npm run demo:sync
 * For the same story in a real browser, see docs/demo-script.md.
 */
import { makeDevice, snapshot, startStack, type Device } from '../support/stack';
import { statusLabel } from '../../apps/web/src/sync/syncStatus';

const DAY = '2026-11-24';
const say = (s = '') => console.log(s);
const step = (n: number, s: string) => say(`\n\x1b[1m${n}. ${s}\x1b[0m`);
const status = (d: Device) => say(`   [${d.name}] ${statusLabel(d.engine.getStatus())}`);
const show = async (d: Device) => { for (const l of await snapshot(d, DAY)) say(`   [${d.name}] │ ${l}`); };

const stack = await startStack();
try {
  const acct = await stack.newUser('demo-user@example.test');
  const laptop = await makeDevice(stack, acct, { name: 'laptop' });
  const phone = await makeDevice(stack, acct, { name: 'phone ' });
  await laptop.engine.syncNow(); await phone.engine.syncNow();

  step(1, 'The laptop goes offline. The user keeps writing; nothing waits on the network.');
  laptop.net.online = false;
  const proj = await laptop.store.createNode({ noteDate: DAY, content: 'Offline project', nodeType: 'task' });
  await laptop.store.createNode({ noteDate: DAY, parentId: proj.id, content: 'Sub-point typed on the train' });
  await laptop.engine.syncNow();
  status(laptop); await show(laptop);

  step(2, 'The browser is closed and reopened while still offline. IndexedDB kept the notes AND the unsent changes.');
  const reopened = await laptop.restart(); reopened.net.online = false;
  await reopened.engine.syncNow();
  status(reopened); await show(reopened);
  say(`   pending operations in the outbox: ${await reopened.store.pendingCount()}`);

  step(3, 'Connectivity returns. The queued operations are pushed (idempotent, by client-generated ids).');
  reopened.net.online = true; await reopened.engine.syncNow();
  status(reopened);

  step(4, 'The phone pulls by cursor and receives the same bullets with the same ids.');
  await phone.engine.syncNow(); status(phone); await show(phone);

  step(5, 'Conflict: both devices edit the same bullet while offline.');
  reopened.net.online = false; phone.net.online = false;
  await reopened.store.updateNode(proj.id, { content: 'Offline project (laptop wording)' });
  await new Promise((r) => setTimeout(r, 10));
  await phone.store.updateNode(proj.id, { content: 'Offline project (phone wording)' });
  reopened.net.online = true; await reopened.engine.syncNow();
  phone.net.online = true; await phone.engine.syncNow(); await reopened.engine.syncNow();
  say('   Rule: per field, the later edit wins; the other text is kept and shown to its owner.');
  await show(reopened);
  for (const c of await reopened.store.activeConflicts()) say(`   [laptop] ⚠ ${c.kind}: your text "${c.yourValue}" was replaced by "${c.currentValue}" → offer: "Restore my version as a new bullet"`);

  step(6, 'AI review: the server returns a validated suggestion; nothing changes until the user applies it.');
  const text = 'Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs.';
  const n = await phone.store.createNode({ noteDate: DAY, content: text });
  const out = await phone.api.ai('extract', { noteDate: DAY, input: text });
  say(`   AI output (provider=${out.provider}, stored as ${out.id.slice(0, 8)}…):`);
  for (const t of (out.output as { tasks: Array<{ title: string; owner: string | null; due: string | null }> }).tasks) say(`     • task: ${t.title}  owner=${t.owner ?? '—'}  due=${t.due ?? '—'}`);
  say(`   original bullet unchanged: "${(await phone.store.getNode(n.id))!.content.slice(0, 40)}…"`);
  say('   (the user reviews/edits/accepts in the side panel, then "Apply selected" creates new bullets linked to this output)');

  say('\n\x1b[32m✔ demo finished\x1b[0m');
  [laptop, reopened, phone].forEach((d) => d.stop());
} finally {
  await stack.close();
}
