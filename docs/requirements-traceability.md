# Requirements traceability

Each requirement from the brief → where it is implemented → how it is verified. (`api/` = `apps/api/tests`, `web/` = `apps/web/tests`, `x/` = `e2e/tests`, `b/` = `e2e/browser` Playwright.)

## Features (F-xx)

| ID | Pri | Implementation | Verification |
|---|---|---|---|
| F-01 Auto create/open today, one page per date | Must | `state/app.tsx` (ensure today), `LocalStore.ensureNote`, `DayPage`; server `ensureDailyNote`, `PUT /notes/:date`, `UNIQUE(workspace_id,note_date)`, deterministic page id | web/store ("one page per date"), api/rest ("PUT idempotent"), api/schema, b/outliner |
| F-02 Prev/next/today/picker, friendly empty day | Must | `DayPage`, `DatePicker`, `Outliner` empty state | b/outliner (date nav + picker, empty day), b/a11y |
| F-03 Create/edit/delete nested bullets | Must | `LocalStore` commands, `Outliner` | web/store, b/outliner |
| F-04 Enter/Tab/Shift+Tab/Alt+↑↓, persists | Must | `Outliner.onKeyDown`, `domain/outline.ts` planners | web/outline (+300-step stress), web/store (restart), b/outliner (keys + reload) |
| F-05 Drag to reorder | Should | `NodeRow` drag handle, `planDrop` | web/outline (drop planning), b/outliner (real drag & drop) |
| F-06 Collapse chevron, indent guides | Should | `NodeRow` (chevron, `.guides`), `collapsed` synced field | b/outliner (collapse persists after reload) |
| F-07 Basic Markdown | Must | `domain/markdown.tsx` | web/markdown (incl. XSS), seeded link bullet in b/outliner |
| F-08 Node types as chip with text+icon | Must | `NodeRow` type chip (`NODE_TYPE_META`), `node_types` table | b/outliner, b/a11y |
| F-09 Task checkbox, done = strike-through + text | Must | `NodeRow`, CSS `.is-done` | b/outliner (task) |
| F-10 Client-generated stable ID; link node | Must | `newId()` in `createNode`; `link_target_id`, `LinkPicker` | web/store ("id never changes"), x/two-devices (ids intact), b/outliner (link) |
| F-11 AI summary | Must | `AIService`, `AiPanel`, `MockProvider.summarize` | api/ai, b/ai (summary retry) |
| F-12 AI extraction | Must | `extractStructuredData`, `proposals.ts` | api/ai (sample: Rahul/Friday), b/ai |
| F-13 AI tags (fixed categories) | Must | `classify`, `ClassificationSchema` | api/ai, b/ai (tags) |
| F-14 Provider interface + documented mock | Must | `AIProvider` in `shared`, `providers/{mock,openaiCompatible}`, UI label | api/ai, docs/ai-integration.md |
| F-15 Schema validation; invalid rejected not saved | Must | `AIService` + `AIOutputSchemas` (strict) | api/ai (garbage for all kinds, nothing stored) |
| F-16 Review panel: edit, Accept, Dismiss, Apply selected; provenance | Must | `AiPanel`, `source_ai_output_id`, `node_tags.ai_output_id` | b/ai, api/ai (provenance rows), x/two-devices (AI flow) |
| F-17 AI timeout/error → inline Retry, notes usable | Must | `AIService` timeout; `AiPanel` error box | api/ai (timeout), b/ai (error/invalid/timeout → Retry, editing) |
| F-18 Avoid duplicate AI processing | Should | `input_hash` + `ai_jobs_dedupe_idx` + in-flight map | api/ai (de-dupe, concurrent) |
| F-19 Keyword search across dates | Must | `searchRepo`, `SearchPage` | api/rest, b/search |
| F-20 Filter by date/type/tag, combined | Must | same | api/rest, b/search |
| F-21 Semantic search | Could | **Not implemented** (see limitations) | — |
| F-22 IndexedDB; offline create/edit/delete/browse; survives restart | Must | `LocalDb` (Dexie), `LocalStore` | web/store (restart), x/two-devices, b/offline-sync (hard refresh offline) |
| F-23 Installable PWA | Should | `vite-plugin-pwa`, manifest, icons, service worker | b/offline-sync (SW-served offline reload); build output |
| F-24 Sync queue, idempotent push, retry | Must | `outbox`, `SyncEngine`, `pushService`, `sync_operations` PK | api/sync (duplicates), web/sync (retry same ids), x (lost response), b (server error retry, no duplicates) |
| F-25 Pull since cursor | Must | `pullService`, `workspaces.change_seq`, `LocalStore.applyPull` | api/sync (cursor, paging), web/sync, x (paged first sync, 1 cheap follow-up) |
| F-26 Documented, tested conflict rule | Must | `shared/conflict.ts`, `applyOps.ts`, docs/sync-and-conflicts.md | api/sync (edit-edit both orders, edit-delete both orders…), x/conflicts, b/two-browser conflict, randomised convergence |
| F-27 Online/offline badge + banner | Must | `SyncBar`, `OfflineBanner` (brief's exact wording) | b/offline-sync, b/a11y |
| F-28 Sync badge states | Must | `syncStatus.ts` (synced, pending(n), syncing, offline, error) | web/sync (labels, precedence), b (error, offline, synced) |

## User stories (US-xx) → acceptance criteria

| Story | Acceptance criterion | Evidence |
|---|---|---|
| US-01 | Today opens automatically; created if missing; one page per date | F-01 |
| US-02 | Prev/next/today/picker; friendly empty state with one first action | F-02 (single button "Write your first bullet") |
| US-03 | Enter, Tab, Shift+Tab, Alt+↑/↓; order and nesting persist after refresh | b/outliner "keyboard creates, nests, reorders and persists across reload" |
| US-04 | Delete stored and synced; child behaviour documented | README (assumption: children deleted); web/store, api/sync (cascade), x (parent deleted), confirm dialog |
| US-05 | Bold, italic, links | web/markdown |
| US-06 | Types shown as chip/icon with text | F-08 |
| US-07 | Checkbox; strike-through + text | F-09 |
| US-08 | Client ID, unchanged after sync; link node references another node | F-10 |
| US-09 | Summary beside the original; original unchanged | `AiPanel` two columns; api "never changes notes"; b/ai |
| US-10 | Sample → task, owner Rahul, Friday; schema-validated; invalid rejected, not saved | api/ai "extracts the task, owner Rahul and due Friday", b/ai |
| US-11 | Tags from fixed categories | F-13 |
| US-12 | Label "Suggested by AI. Review before applying."; editable; Accept/Dismiss; nothing stored until Apply; provenance link | `AiPanel` (exact label), b/ai, api/ai |
| US-13 | Timeout/error → inline message + Retry; notes usable; no key in frontend | b/ai; `RemoteApi` has no key; api test asserts key never stored; `.env.example` empty |
| US-14 | One search box, all dates, opens the page | `SearchPage`, quick-search in header; b/search (hit → day with highlight) |
| US-15 | Date range, type, tag; alone or combined | api/rest, b/search |
| US-16 | Offline create/edit/delete/browse; exact banner text; survives refresh/restart | F-22, F-27 |
| US-17 | Pending count; on reconnect pushes and returns to synced; retry does not double-apply | F-24, F-28 |
| US-18 | Second browser pulls only since cursor; no full re-download | x (pull cursors), b/offline-sync (second browser) |
| US-19 | Predictable conflict rule; edit-vs-edit and edit-vs-delete tested; sync errors show error state | F-26, F-28 |

## Directives (Do / Don't)

| Do | Evidence |
|---|---|
| Write locally first, then sync | Every `LocalStore` command; sync never in the write path |
| Stable client-generated node ID | `newId()`; deterministic page id |
| Idempotent sync with retry | `sync_operations` PK, backoff |
| Cursor/version for pull | `change_seq` |
| Keep AI output separate | `ai_outputs` table, no writes to `nodes` in AI module |
| Review before applying | Apply selected only |
| Validate AI output, handle timeout/failure | Zod strict schemas, `AbortController` timeout |
| Keys on the server | env vars read only by the API; `/ai/config` has no key |
| Show online/offline and sync state | `SyncBar`, banner |
| Document conflict strategy | docs/sync-and-conflicts.md |

## Deliverables checklist

| Deliverable | Where |
|---|---|
| Working PWA + repo with meaningful commit history | this repository (`git log`) |
| HLD diagram | docs/hld.md, docs/diagrams/hld.svg |
| ER diagram, schema, indexes | docs/er-and-schema.md, migrations/001_init.sql |
| API docs + AI integration notes | docs/api.md, docs/ai-integration.md |
| Sitemap | docs/sitemap.md |
| Local setup + test cases | README.md, docs/testing.md |
| Offline edit and sync demo | docs/demo-script.md, `npm run demo:sync`, Playwright `offline-sync.spec.ts`, screenshots |
