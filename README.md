# AI-Powered Daily Knowledge System

A **local-first** daily-notes outliner (React + TypeScript PWA) with a **Node.js + PostgreSQL** back end, a **sync engine** with a documented conflict rule, and a **provider-independent AI assistant** whose output is always validated, stored separately and reviewed by the user before it touches a note.

> Everything in this repository (data, users, notes) is **synthetic**. No real personal data is used.

| | |
|---|---|
| Front end | React 18, TypeScript, Vite, React Router, **Dexie / IndexedDB**, PWA (service worker) |
| Back end | Node.js 20+, Express, TypeScript, **PostgreSQL 16** (`pg`, plain SQL migrations), Zod, JWT |
| AI | `AIProvider` interface · `MockProvider` (default, offline) · `OpenAICompatibleProvider` (any `/chat/completions` endpoint) |
| Tests | Vitest (unit + API integration on real PostgreSQL + cross-device sync) · Playwright (real Chromium) · axe-core (WCAG 2.1 A/AA) |

## Contents
1. [Quick start](#quick-start) · 2. [Demo in 3 minutes](#demo-in-3-minutes) · 3. [How it works](#how-it-works) · 4. [Key decisions and why](#key-decisions-and-why) · 5. [Configuration](#configuration) · 6. [Assumptions](#assumptions) · 7. [Tests](#tests) · 8. [Known limitations](#known-limitations) · 9. [Documentation index](#documentation-index) · 10. [AI usage disclosure](#ai-usage-disclosure)

## Quick start

Requirements: **Node.js ≥ 20**, **PostgreSQL ≥ 15** (via Docker, or your own), npm.

```bash
cp .env.example .env            # defaults work for local use
npm install

# 1) database  (pick ONE)
docker compose up -d db         #   a) Docker: creates databases `dks` and `dks_test`
#   b) your own Postgres: create a role/database matching DATABASE_URL in .env, e.g.
#      createdb dks && createdb dks_test      (the pg_trgm extension must be available: it ships with postgres-contrib)

# 2) schema + synthetic data
npm run db:migrate
npm run db:seed                 # demo user + synthetic notes (refuses to run when NODE_ENV=production)

# 3) run API (http://localhost:4000) and web app (http://localhost:5173)
npm run dev
```

Open <http://localhost:5173> and sign in with **`demo@example.test` / `demo-password-123`** (also offered by a button on the sign-in page).

**Installable / offline PWA mode** (the service worker is only active in the production build):

```bash
npm run build
npm run start &                                   # API on :4000
npm run preview -w @dks/web                       # app on http://localhost:4173 (proxies /api to :4000)
```

Reset everything: `npm run db:reset` (drops the schema, re-migrates, re-seeds).

## Demo in 3 minutes

Full script with expected results: [`docs/demo-script.md`](docs/demo-script.md). Short version:

1. Sign in. Today's page opens automatically (synthetic content, **Synced** in the bottom bar).
2. Tick **Simulate offline** (or switch off Wi-Fi / DevTools → Offline). The banner *"You're offline. Changes are saved on this device and will sync later."* appears. Add bullets, indent with **Tab**, reorder with **Alt+↑/↓**, tick a task. The bar shows **Offline · N changes saved on this device**.
3. **Refresh the page** (even while offline in the production build): the bullets are still there.
4. Untick **Simulate offline**: **Syncing → Synced · up to date**.
5. Open the app in a second browser/profile, sign in as the same user: your bullets are there. Edit there, press **Sync now** in the first one: it pulls only the changes since its cursor.
6. Click **✨ AI assistant → Extract tasks & decisions**. For *"Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs."* you get a task due **Friday** and a task owned by **Rahul**. Edit one, **Accept** it, **Apply selected**. The original text is untouched; the new bullets carry an **✨ AI** badge. Use **Simulate → Provider error / Timeout / Invalid output** to see the inline **Retry**.
7. Terminal alternative: `npm run demo:sync` replays the offline → restart → reconnect → second-device → conflict → AI story against the real API and PostgreSQL.

Screenshots: [`docs/screenshots/`](docs/screenshots/).

## How it works

```
React UI ──► LocalStore ──► IndexedDB (nodes · notes · outbox · meta · conflicts)
                 ▲                │
                 │ live queries   ▼
            SyncEngine ── push/pull ──► Express API ──► PostgreSQL
                                         │  └─ AI service ──► AIProvider (mock | OpenAI-compatible)
```

* **Writes are local first.** Every action is one IndexedDB transaction: the change *and* its queued sync operation. The UI is a live query over local data, so editing never waits for the network.
* **Every bullet has a client-generated UUID** and a stable position key (fractional indexing), so offline creates and reorders need no server round-trip and reorder is a single-row update.
* **Sync is a queue + cursor.** Push sends queued operations (each has a client-generated op id; the server ignores ids it has seen). Pull asks for "everything after cursor N" until `hasMore` is false.
* **Conflicts have a written rule** (per-field, causal-then-last-writer-wins, delete wins, loser's text preserved and offered back): [`docs/sync-and-conflicts.md`](docs/sync-and-conflicts.md).
* **AI never edits notes.** It produces a validated suggestion stored in `ai_jobs`/`ai_outputs`. The user reviews, edits, accepts and applies; applied bullets and tags keep a link to the output that produced them.

Full design: [`docs/hld.md`](docs/hld.md). Data model: [`docs/er-and-schema.md`](docs/er-and-schema.md).

## Key decisions and why

| Decision | Why (and trade-off) |
|---|---|
| **TypeScript everywhere**, one `@dks/shared` package (Zod schemas, constants, conflict rule, fractional index, date helpers) | One definition of every wire shape and rule, compile-time checked on both sides. Trade-off: the API runs through `tsx` rather than a compiled build (fine locally; see *Production changes*). |
| **Dexie over raw IndexedDB** | Typed tables, compound/multi-entry indexes, transactions and live queries with little code. |
| **Adjacency list + fractional position strings** for the tree | Simple SQL, a move is one row, two devices reordering different bullets never conflict. Alternatives (closure table, `ltree`, integer positions) cost more on write or need renumbering. Position comparison is byte-wise (`COLLATE "C"`) on both sides. |
| **Soft delete (tombstones)** | A delete is data that must sync. Children are tombstoned with their parent (configurable assumption). |
| **Per-workspace change counter as the sync cursor** (`workspaces.change_seq`) | Incremented under the workspace row lock, so numbers are assigned in commit order: a client that has seen N has seen everything ≤ N (a global sequence can commit out of order and silently skip rows). Serialised writes per workspace are fine for a single-user workspace. |
| **Field-level LWW with causality, not a CRDT** | Edits to different fields merge; an edit made after seeing the latest version always wins; only truly concurrent edits of the *same* field use timestamps; the loser's text is kept. Easy to explain and test. A CRDT (e.g. Yjs) would be the next step for collaborative text. |
| **Provider interface + mock + OpenAI-compatible** | Matches the required `AIProvider`. The mock is deterministic so the whole review flow is demonstrable and testable without a key; the real adapter works with any compatible endpoint (including local models) and keeps the key on the server. |
| **Zod-validated AI output, strict** | Unknown keys, wrong types or categories outside the fixed set are rejected and never stored. |
| **Plain SQL migrations + `pg`** | The schema is the deliverable; ORMs would hide the indexes and constraints that matter here. |
| **Custom CSS with design tokens, no UI kit** | Small bundle (≈125 kB gzipped JS), full control of accessible states (text + icon, never colour alone), dark mode. |

## Configuration

| Setting | Where | Default | Effect |
|---|---|---|---|
| `AI_PROVIDER` | env (server) | `mock` | `mock` or `openai` (OpenAI-compatible) |
| `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` | env (server only, never frontend or repo) | empty / OpenAI URL / `gpt-4o-mini` | Real provider access |
| `AI_TIMEOUT_MS` | env (server) | `8000` | When the failure + **Retry** state appears |
| `DATABASE_URL`, `TEST_DATABASE_URL`, `PORT`, `JWT_SECRET`, `CORS_ORIGIN` | env | see `.env.example` | Runtime. The server refuses the default `JWT_SECRET` in production |
| `SEED_ENABLED` | env | `true` | Allows `npm run db:seed` / `db:reset` to load synthetic data |
| AI output schemas | code: `packages/shared/src/schemas.ts` (JSON Schema export: [`docs/json-schemas.json`](docs/json-schemas.json)) | — | What AI output is accepted |
| Tag categories | code: `TAG_CATEGORIES` (seeded per workspace) | Product, Engineering, Meeting, Ideas, Tasks, Personal | Tag suggestions and filters |
| Node types | code: `NODE_TYPES` + `node_types` table | text, task, meeting, idea, decision, link | Chips and filters |
| Delete with children | code (`LocalStore.deleteNode`, server `applyDelete`) | children deleted with parent | Outliner delete and sync |
| Day boundary / time zone | code (`todayKey`) | device local time | Which page "today" opens |
| Conflict strategy | code: `packages/shared/src/conflict.ts` + `applyOps.ts` | see doc | Edit-vs-edit, edit-vs-delete outcome |
| Retry / backoff | code: `SYNC_BACKOFF` | 1 s × 2, cap 30 s, ±20 % jitter | Push retries after failure |
| Sync triggers | code: `SyncEngine` | on start, on `online`, on tab focus, after local change (0.8 s debounce), every 15 s, "Sync now" | When queued changes push and pull |
| Device id, pull cursor | IndexedDB `meta` + `devices` table | created on first run | Pull only what changed |

## Assumptions

* Simple local auth (email + password, bcrypt, JWT); one workspace per user; **no sharing** (out of scope).
* "Today" and day boundaries use the **device's local time zone**; a page is identified by its calendar date.
* Deleting a bullet deletes its children. There is no undo (a deleted bullet is a tombstone that must sync); a confirmation appears when children or long text would be lost.
* Markdown subset = **bold**, *italic*, `code`, links. Rendered with React elements (never `innerHTML`); only `http(s)`/`mailto` links.
* Search is keyword (all terms, case-insensitive substring) + filters. Semantic search (bonus) is **not** implemented.
* The mock AI provider is rule-based heuristics, **not** a language model, and says so in the UI (`Provider: mock (offline demo, rule-based)`).

## Tests

```bash
npm test                 # shared + API (real PostgreSQL) + web (jsdom + fake-indexeddb) + cross-device sync
npm run test:browser     # Playwright in real Chromium against the real stack (needs: npx playwright install chromium)
npm run typecheck        # all packages
```

**179 automated tests** (23 shared · 65 API · 52 web · 17 cross-device · 22 real-browser incl. axe accessibility scans), all green from a fresh clone. `npm test` and `test:browser` need PostgreSQL reachable at `TEST_DATABASE_URL` (the `dks_test` database; it is dropped and recreated by the tests). Details and the requirement-to-test matrix: [`docs/testing.md`](docs/testing.md), [`docs/requirements-traceability.md`](docs/requirements-traceability.md).

## Known limitations

* Mock AI is heuristic; quality of real providers depends on the model (output is still validated).
* No semantic search; no real-time push (devices pull every 15 s / on focus / on demand).
* Last-writer-wins on a single text field loses the older text *from the bullet* (it is preserved and offered back in the conflicts dialog, not merged character by character).
* Concurrent timestamps come from device clocks; only truly concurrent edits of the same field depend on them (ties are broken by device id).
* Local data is not encrypted at rest on the device; the JWT lives in `localStorage` (see *Production changes* in [`docs/discussion-prep.md`](docs/discussion-prep.md)).
* Drag and drop uses HTML5 DnD (mouse). On touch devices use the toolbar buttons (Indent/Outdent/Up/Down).
* Two tabs of the same browser share one IndexedDB and device id; this is safe (operations are idempotent) but not optimised.

## Documentation index

| Deliverable | File |
|---|---|
| High-level design (HLD) | [`docs/hld.md`](docs/hld.md) · [diagram](docs/diagrams/hld.svg) |
| ER diagram, schema, indexes, constraints, sample queries | [`docs/er-and-schema.md`](docs/er-and-schema.md) · [ER](docs/diagrams/er.svg) · [`apps/api/migrations/001_init.sql`](apps/api/migrations/001_init.sql) · [`docs/sql/sample-queries.sql`](docs/sql/sample-queries.sql) |
| API documentation | [`docs/api.md`](docs/api.md) |
| AI integration notes | [`docs/ai-integration.md`](docs/ai-integration.md) |
| Sync, retry, idempotency, cursor, conflicts | [`docs/sync-and-conflicts.md`](docs/sync-and-conflicts.md) |
| Sitemap of screens | [`docs/sitemap.md`](docs/sitemap.md) |
| Local setup and test cases | this README · [`docs/testing.md`](docs/testing.md) |
| Offline edit and sync demo | [`docs/demo-script.md`](docs/demo-script.md) · `npm run demo:sync` · [`docs/screenshots/`](docs/screenshots/) |
| Requirement traceability (F-xx, US-xx → code → tests) | [`docs/requirements-traceability.md`](docs/requirements-traceability.md) |
| Technical discussion preparation | [`docs/discussion-prep.md`](docs/discussion-prep.md) |

## Repository layout

```
apps/api         Express API: modules/{auth,notes,nodes,sync,search,ai}, db/, migrations/, scripts/, tests/
apps/web         React PWA: data/ (Dexie + LocalStore) · domain/ (pure outline logic) · sync/ · ai/ · search/ · state/ · ui/
packages/shared  Zod schemas, constants, fractional index, conflict rule, date helpers (used by both sides)
e2e              Cross-device Node tests, Playwright browser tests, narrated demo
docs             HLD, ER, API, AI notes, sync doc, sitemap, testing, demo script, diagrams, screenshots, SQL
```

## AI usage disclosure

This project was built with the assistance of an AI coding assistant (Claude by Anthropic) from the supplied specification, then verified by running the test suites and the application. Authors must be able to explain every part: [`docs/discussion-prep.md`](docs/discussion-prep.md) walks through the design decisions and likely questions. The *runtime* AI feature uses a mock provider by default; no AI key is stored in this repository.

## Licence
Educational assignment material. Synthetic data only.
