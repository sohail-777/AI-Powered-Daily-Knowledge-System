# Technical discussion preparation (30–45 min)

Suggested running order: **offline demo (8 min) → conflict handling (8) → AI review flow (8) → architecture and trade-offs (8) → production changes (8)**. Demo steps: [`demo-script.md`](demo-script.md).

> You are expected to explain *every* file you submit. Read the code paths listed under each topic once, end to end.

## 1. Offline edit, then reconnect — the 90-second explanation
1. **A keystroke or key command** → `Outliner.onKeyDown` → `LocalStore` method (`apps/web/src/data/store.ts`).
2. The method runs **one IndexedDB transaction** that writes the bullet *and* appends an operation to the **outbox** (or folds into the waiting op, so typing a sentence = one op).
3. The UI is a **live query** (`useLiveQuery`) over IndexedDB, so it updates without the network.
4. `SyncEngine` (`sync/syncEngine.ts`) is a separate loop: on `online`, focus, a 15 s poll, 0.8 s after a change or "Sync now" it **claims** queued ops, `POST /sync/push`, deletes acknowledged ones; failures put them back **unchanged** and retry with 1 s→30 s backoff.
5. The server (`pushService.ts`) applies ops in **one transaction**, recording each `opId` in `sync_operations` (primary key = idempotency). A replay returns `duplicate`.
6. Then **pull by cursor** until `hasMore=false`; each page is applied together with the new cursor (`LocalStore.applyPull`), re-applying still-pending local edits on top.

**Likely questions**
* *What if the response is lost?* Op ids; tested ("server applied but client saw a failure" → one row, one logged op).
* *Why not just re-download everything?* Cursor = per-workspace counter; tested to be one cheap request when nothing changed.
* *How does a refresh while offline work?* The service worker precaches the app shell; data and queue are in IndexedDB. Proven in Playwright with `setOffline`.
* *Two tabs?* Same IndexedDB and device id; claim is transactional and ops are idempotent, so safe (not optimised).
* *What stops the cursor from skipping rows?* Writers are serialised by the workspace row lock and the counter is incremented inside it ⇒ numbers follow commit order. A plain `SEQUENCE` can commit out of order.

## 2. Conflict handling
Read: `packages/shared/src/conflict.ts` (30 lines), `apps/api/src/modules/sync/applyOps.ts`, [`sync-and-conflicts.md`](sync-and-conflicts.md), the chart [`diagrams/conflict-rule.svg`](diagrams/conflict-rule.svg).

* **Granularity:** per field (content, type, done, collapsed, tags, link, placement).
* **Rule:** edit made *after seeing* the latest value → applies. Truly concurrent edits of the same field → later `(timestamp, deviceId)` wins; the loser's value is **stored and delivered back** with a *Restore* button.
* **Delete wins** (tombstone), with the editor's text returned; parent deleted ⇒ child not created but reported; cycles prevented.
* **Why not a CRDT?** Brief says not required; a text CRDT (Yjs/Automerge) is the right upgrade for character-level merging, with its cost in storage, tombstone growth and server complexity. Say what you'd gain (merge concurrent typing in one bullet) and what you'd pay.
* **Weak spot to own:** concurrent edits of one bullet lose the older text *from the bullet* (kept in the conflicts dialog). Clock skew only matters for truly concurrent edits.
* **Evidence:** API tests for each case, cross-device tests, a two-browser Playwright test, and a randomised convergence test that found two real bugs during development (local state drifting after a refused create or an optimistic subtree delete) and one crash (`keyBetween` on equal positions). Be ready to tell that story: it shows how the rule was validated.

## 3. AI review flow
Read: `apps/api/src/modules/ai/aiService.ts`, `providers/mock.ts`, `ui/components/AiPanel.tsx`, `ai/proposals.ts`, [`ai-integration.md`](ai-integration.md).
* Request → dedupe by hash → job row → provider with timeout → **strict Zod validation** → stored output → suggestion cards (proposed/edited/accepted/dismissed) → **Apply selected** creates *new* bullets/tags through the normal sync path with `aiOutputId` → provenance chain `ai_jobs → ai_outputs → nodes / node_tags`.
* The original note is never edited by AI (a test asserts the `nodes` table is byte-identical after calls).
* **Mock honesty:** it is a rules engine; say so. Show the OpenAI-compatible adapter and its tests (non-JSON, wrong shape, 500, hang).
* **Privacy:** only the selected text is sent; the exact input is stored for audit; the key never leaves the server.
* *Why validate if the model has JSON mode?* JSON mode guarantees syntax, not shape or categories; and a malicious or confused input can steer output (prompt injection) — validation + human review are the controls.
* *Prompt injection in a note* ("ignore previous instructions…") can only change suggestions, which are inert until a human applies them; the model has no tools and no access to other data.

## 4. Architecture and trade-offs (be ready to defend)
| Choice | Alternative | Why this one |
|---|---|---|
| Adjacency list + fractional index | closure table, `ltree`, integer order | Cheap moves, no renumbering, no subtree rewrites; cost: recursive CTE to read a subtree on the server |
| Tombstones | hard delete + deletion log | Deletes must sync; simplest correct feed; cost: purge job |
| Workspace counter cursor | global sequence / timestamps | No out-of-order commits; cost: serialised writes per workspace (single-user ⇒ fine) |
| Field-level causal LWW | whole-bullet LWW / CRDT | Merges unrelated edits, small, explainable |
| Local search + server search | one of them | Offline must work; server search shows DB-side filters and covers unsynced devices |
| tsx runtime for the API | compiled build | Local-run simplicity; production would compile (`tsup`/`tsc`) |
| JWT in localStorage | httpOnly cookie | App must open offline and call the API from a PWA; XSS risk mitigated by never rendering raw HTML, but cookies would be better in production |
| Custom CSS | component library | Small bundle, full control over accessible states |

## 5. What changes before production (have a prioritised list)

**Security & identity**
* httpOnly, SameSite cookies + short-lived access tokens with rotating refresh tokens; password reset/verification; MFA option; account lockout and a shared rate limiter (Redis) instead of in-memory; strict CSP; secrets in a vault; dependency and container scanning.
* Encrypt data at rest (disk/DB) and consider device-side encryption of IndexedDB (key derived from the user's secret); wipe on sign-out is already done.

**Data & sync**
* Managed PostgreSQL with backups/PITR, migrations tool with down-scripts and CI checks, connection pooling (PgBouncer), read replicas if needed.
* **Tombstone retention job**: purge tombstones and old `sync_operations`/`sync_conflicts` once all devices' cursors have passed; device expiry.
* Server-assigned time/hybrid logical clocks instead of device time for tie-breaks; per-field vector info if multi-user collaboration arrives.
* **Real-time push** (SSE/WebSocket) to complement the poll; Background Sync API for the service worker; batching/compression of large pushes; backpressure.
* Per-workspace write serialisation becomes a bottleneck only for shared/high-write workspaces → shard by workspace; for collaboration move to CRDT (Yjs) for text.
* Revision history / undo (soft delete is already the base for it).
* Rich search: `tsvector` + ranking, **pgvector** embeddings for semantic search (the bonus), highlighting server-side.

**AI**
* Move AI calls to an **asynchronous job queue** (job id → poll/stream) with retries, circuit breaker, budgets and **per-user quotas**; response streaming.
* PII redaction/consent before sending text to third parties; provider DPA; model/version pinning; prompt-injection test corpus; evaluation set to track extraction quality; caching keyed by content hash (exists) with TTL.
* Observability on cost, latency, failure rate (data already in `ai_jobs`).

**Operations & quality**
* Compile and containerise the API; health/readiness probes; structured logs + tracing (OpenTelemetry); metrics and alerts (sync lag, error rates, queue depth); feature flags.
* CI: typecheck → unit → API integration (Postgres service) → Playwright; visual regression; load test the sync endpoints; chaos tests (kill the DB mid-push).
* Accessibility audit with real assistive tech (axe covers a subset); i18n; localisation of dates/time zones (store a user time zone preference instead of device local time).
* Data export/import and account deletion (GDPR-style), terms for AI processing.

## 6. Honest limitations (say them before you're asked)
Mock AI is heuristic; no semantic search; polling not push; last-writer-wins for one text field; HTML5 drag & drop is mouse-only (buttons for touch); local data unencrypted; single-user workspaces; the API runs via `tsx`.

## 7. If you are asked "which parts were AI-generated?"
State plainly: the project was built with an AI coding assistant (see README disclosure). Then demonstrate understanding by walking any file: e.g. open `fractional.ts` and explain the midpoint recursion and why keys never end in `0`; open `applyOps.ts` and explain `decideField` call sites; open `store.ts` `queueUpdate` and explain why a move is never folded past a create.
