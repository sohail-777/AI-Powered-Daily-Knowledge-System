# Sync, retry, idempotency, cursor and conflict strategy

> Diagram: [`diagrams/sync-sequence.svg`](diagrams/sync-sequence.svg) · decision chart: [`diagrams/conflict-rule.svg`](diagrams/conflict-rule.svg)

## 1. Model
* Each device has an IndexedDB copy (`nodes`) and an **outbox** (ordered queue of operations). Every user action writes the change **and** its operation in one transaction → the UI never waits for the network.
* The server holds the authoritative copy (PostgreSQL). Each workspace has a counter `change_seq`. Every row that changes (bullet, page, conflict record) is stamped with a new counter value (`version`).
* A device keeps a **cursor** = the highest counter value it has fully applied.

### Operations (`packages/shared/src/schemas.ts`)
`note.ensure` · `node.create` · `node.update` (patch of changed fields) · `node.delete`. Each has a client-generated `opId`, a client timestamp `ts` (monotonic per device), and updates/deletes carry `baseVersion` = the bullet's `serverVersion` when the user made the change.

## 2. Push (device → server)
1. The engine **claims** the oldest ≤100 pending ops (status `sending`; later edits to those bullets create new ops instead of altering sent ones).
2. `POST /sync/push`. The server, in **one transaction holding the workspace row lock**, processes ops in order, each inside a savepoint, and records every op in `sync_operations` under its `opId`.
3. Acknowledged ops are deleted from the outbox.

**Idempotency / duplicate operations.** `sync_operations.op_id` is the primary key. If an `opId` has been seen, the server returns `status: "duplicate"` with the stored outcome and applies nothing (no new version, no second row). This makes retries after a lost response, a double click or two tabs safe. Tested: replaying create and update ops (API), and "server applied the push but the response was lost" (cross-device test: exactly one row and one logged op).
`node.create` for an existing id with a *new* op id is a no-op (`already_exists`).

**Permanent vs transient errors.** An op that can never succeed (constraint violation, page mismatch, id belonging to another account) is recorded as `rejected`, removed from the queue and surfaced to the user in the **Conflicts** dialog together with their text; it does not block the ops behind it. Anything else (network, 5xx, deadlock) aborts the request; **nothing is lost**, ops go back to `pending` unchanged.

## 3. Retry and backoff (`SYNC_BACKOFF`, `backoffDelay`)
| Situation | Behaviour |
|---|---|
| No network (fetch fails) | State **Offline**; no hammering. Sync fires on the browser `online` event, on tab focus, on the 15 s poll, or "Sync now"; a fallback retry is scheduled (≥ 5 s). |
| Server error (5xx, etc.) | State **Error — will retry in Ns**. Delay = 1 s × 2^(attempt−1), capped at **30 s**, ±20 % jitter; reset after a success. Detail text is shown in the bar. |
| 401 | "Session expired" banner; local data kept; signing in again resumes. |
| Crash/refresh mid-push | On start, ops left `sending` return to `pending` and are re-sent with the same ids. |
Triggers: start, `online`, tab becomes visible, 0.8 s after a local change, every 15 s while online and idle, **Sync now**.

## 4. Pull (server → device) — cursor, not re-download
`GET /sync/pull?cursor=N&limit=200` returns bullets with `version > N` **including tombstones**, pages created after N, and conflict records addressed to this device, from **one REPEATABLE READ snapshot**. The page's last version becomes the new cursor (`hasMore` tells whether to continue). The device applies a page and stores the cursor **in the same IndexedDB transaction**, so a crash never leaves them out of step.

**Why the cursor can't skip rows.** Writers are serialised per workspace (row lock) and the counter is incremented inside that lock, so numbers are assigned in commit order; a reader that has seen N has seen everything ≤ N. (A plain database sequence can commit out of order and silently skip a row.) Each bullet in a multi-row delete gets its own number so a page boundary can never split rows sharing a version.

**Applying a page on the device** (`LocalStore.applyPull`): a pulled row older than what the device already has is ignored (idempotent); otherwise it replaces the local row and any still-pending local ops for that bullet are **re-applied on top** (rebase), so unsent edits are never overwritten by an older server copy. Tested: first sync in pages of 10, then a one-request incremental sync; older-version pages ignored; rebase keeps the user's pending edit and picks up other fields.

## 5. Conflict strategy (the written rule)

Each bullet has independent **fields**: `content`, `nodeType`, `done`, `collapsed`, `tags`, `linkTargetId` and `placement` (parent + position, always changed together). The server stores for each field `{ts, dev, ver}`: the client time, device and server version of the last write (`nodes.field_meta`).

For an incoming `node.update` the server decides **per field** (`decideField`, `packages/shared/src/conflict.ts`):

1. Value already equal → nothing to do.
2. **Causal**: the same device wrote the stored value, **or** the op's `baseVersion` ≥ the field's version (the user had seen the latest value when editing) → **apply**. No conflict, even with a skewed clock.
3. Otherwise the edits were **concurrent**. Different values → **last writer wins** by `(ts, deviceId)`; the deterministic tie-break makes the outcome independent of arrival order. **The losing value is never dropped silently**: a `sync_conflicts` row records `{kind: edit_edit, field, yourValue, currentValue}` and is delivered to the **losing device**, which lists it in **⚠ Conflicts** with *"Restore my version as a new bullet"* or *Dismiss*.
4. If the incoming change was dropped (it lost, or a move was blocked), the node is given a fresh version so it is **re-delivered** on the very next pull and the device converges (found by a randomised test; regression-tested).

Consequences: edits to **different fields merge** (rename on one device, tick done on the other → both survive). Two edits of the **same field** → later one wins, other text preserved and recoverable.

### Edit vs delete
**Delete wins.** A bullet's delete tombstones it and its children everywhere.
* *Edit arrives for an already-deleted bullet* → rejected as `edit_deleted`; the editor's text is returned and can be restored as a new bullet.
* *Delete arrives for a bullet another device edited after the deleter last saw it* → delete applies; the **editor** gets `deleted_after_edit` containing the text that was removed.
* *A bullet created (or moved) under a parent that was deleted elsewhere* → not created (`parent_deleted`); its text is returned to the creating device. No orphan rows are ever stored.

### Keeping devices identical after a delete or a refused create
Two rules keep a device from drifting away from the server (both found by the randomised convergence test):
* **Deleting a subtree sends one delete per bullet that already exists on the server** (root first). The server's own cascade only knows *its* children (another device may just have moved one away), so explicit deletes make the server end up exactly where the deleting device is. Bullets that were never sent are simply cancelled locally. A bullet that another device moved out of the deleted subtree is therefore deleted too, and *that* device is told (`deleted_after_edit`).
* **A bullet the server refuses to create** (`parent_deleted`, or an update for a bullet the server never had) is removed from the creating device as well, and its text is placed in the Conflicts dialog. Otherwise that device would show a bullet no other device has.

### Moves, hierarchy
* Position keys are fractional; two devices reordering different bullets never conflict; equal keys are ordered by id.
* **Cycles**: if concurrent moves would make a bullet its own ancestor, the later one is not applied (`cycle_prevented`) and reported. Tested in the API suite and the cross-device suite (both bullets remain visible, devices identical).

### Same-page rule
A bullet's parent must be on the same date page; the editor never offers cross-day moves, and the server rejects them (`parent_on_other_page`).

## 6. Duplicate pages
Page ids are `uuidv5(date, workspaceId)`, computed on every device and on the server, so two devices creating "today" offline produce the **same** page; `UNIQUE(workspace_id, note_date)` is the backstop.

## 7. Clocks
Timestamps matter **only** for truly concurrent edits of the same field. Each device uses `max(Date.now(), last + 1)` so its own clock never goes backwards. A device with a badly wrong clock can lose or win more often in such races, but never corrupts the tree or loses text (the loser's value is preserved). Production would use hybrid logical clocks/server time (see discussion prep).

## 8. Guarantees and tests
| Guarantee | Test |
|---|---|
| Same op twice has no effect | `sync.test.ts` (API), `two-devices.test.ts` (lost response) |
| Retry resends the same ids; backoff schedule | `sync.test.ts` (web) |
| Pull is incremental; paging never skips | API + cross-device tests |
| Edit-vs-edit, different fields, edit-vs-delete (both orders), parent deleted, cycle | API tests, cross-device tests, browser test (two real browsers) |
| Convergence for arbitrary interleavings | Randomised test (deterministic per seed): 8 seeds × 60 random operations in `npm test`, configurable (`CONVERGENCE_SEEDS`, `CONVERGENCE_STEPS`); a 150 × 150 run passes. Two devices, random edits/moves/indents/deletes/tags and random disconnects → identical devices, identical server, valid tree, empty outboxes |
| Offline edit survives refresh/restart and syncs on reconnect; second browser sees it | Playwright `offline-sync.spec.ts` (service worker + `setOffline`), cross-device suite |
