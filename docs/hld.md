# High-Level Design

![HLD](diagrams/hld.svg)

Source: [`diagrams/hld.mmd`](diagrams/hld.mmd) (Mermaid; renders on GitHub).

## 1. Goals that shaped the design
1. **Core note-taking must never depend on the network** → local-first: IndexedDB is the UI's source of truth, the server is a replica and sync hub.
2. **Safe retries** → every mutation is an operation with a client-generated id; the server de-duplicates.
3. **Predictable conflicts** → a written, per-field rule; nothing the user typed disappears silently.
4. **AI is advisory** → output is validated, stored apart from notes, reviewed and applied explicitly, with provenance.
5. **Secrets stay on the server** → the browser only ever holds a user JWT.

## 2. Components and responsibilities (separation of concerns)

| Layer | Where | Responsibility | Knows about |
|---|---|---|---|
| UI | `apps/web/src/ui` | Rendering, keyboard handling, accessibility | LocalStore, SyncEngine status, RemoteApi (AI/search only) |
| Domain logic | `apps/web/src/domain`, `ai/proposals.ts` | Pure functions: tree building, indent/outdent/move/drop planning, Markdown, proposal → bullet | nothing else (no React state, no storage) |
| Local store | `apps/web/src/data` | Dexie schema; **every user command** (one transaction = change + outbox op); applying pulled pages | IndexedDB only |
| Sync | `apps/web/src/sync` | Push/pull loop, retry/backoff, status machine, HTTP client | LocalStore, RemoteApi |
| Remote store | `apps/api/src/modules/{sync,nodes,notes,search}` + PostgreSQL | Authoritative data, idempotent apply, conflict rule, cursor feed | PostgreSQL |
| AI | `apps/api/src/modules/ai` | Provider interface, timeout, validation, de-dupe, provenance | Provider adapters, PostgreSQL |
| Shared | `packages/shared` | Schemas, constants, fractional index, conflict decision, dates | nothing |

## 3. Runtime flows

### 3.1 Write and sync — [`diagrams/sync-sequence.svg`](diagrams/sync-sequence.svg)
![sync](diagrams/sync-sequence.svg)

### 3.2 AI review — [`diagrams/ai-sequence.svg`](diagrams/ai-sequence.svg)
![ai](diagrams/ai-sequence.svg)

### 3.3 Conflict decision — [`diagrams/conflict-rule.svg`](diagrams/conflict-rule.svg)
![conflict](diagrams/conflict-rule.svg)

## 4. Deployment (local)
`docker compose` runs PostgreSQL; the API (`:4000`) and Vite dev server (`:5173`, proxying `/api`) run with `npm run dev`. The production build is a static PWA (`dist/`) that can be served by any static host with `/api` reverse-proxied to the API.

## 5. Quality attributes

| Attribute | How it is addressed |
|---|---|
| Availability offline | IndexedDB + service-worker app shell; tested with a hard refresh while offline in real Chromium |
| Consistency | Serialised writes per workspace, monotonic cursor, idempotent ops, randomised two-device convergence tests |
| Security | bcrypt, JWT, helmet, CORS allow-list, parametrised SQL only, request validation (Zod), per-account data isolation (composite FKs + every query scoped by workspace), AI keys server-side, no raw HTML rendering |
| Accessibility | Semantic landmarks, skip link, labelled controls, text + icon status, focus-visible, reduced motion; axe-core WCAG 2.1 A/AA scans in CI |
| Performance | Local reads (no network), incremental pull, coalesced writes (typing = one op), indexed queries |
| Observability | Structured request logs (pino, no auth header), `sync_operations` audit log, `ai_jobs` latency/status |
