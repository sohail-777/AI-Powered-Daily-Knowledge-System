# Testing

## How to run

```bash
# prerequisites: PostgreSQL reachable at TEST_DATABASE_URL (default postgres://dks:dks@localhost:5432/dks_test; docker compose creates it)
npm test                       # 4 suites, ~25 s, no browser needed
npm run test:browser           # real Chromium: first time run  npx playwright install chromium
npm run typecheck              # tsc --noEmit for every package
CONVERGENCE_SEEDS=150 CONVERGENCE_STEPS=150 npm test -w @dks/e2e   # heavier randomised sync stress
SCREENSHOTS=1 npx playwright test screenshots.spec.ts -c e2e         # regenerate docs/screenshots
```
The API and cross-device suites **drop and recreate the `dks_test` schema**; they never touch your dev database (`dks`).

## What is tested (179 automated tests)

| Suite | Tests | Runs against | Focus |
|---|---|---|---|
| `packages/shared` | 23 | pure TS | Fractional index (2 000 random inserts keep order, never end in `0`), `decideField` (every branch of the conflict rule), timestamps, date resolution ("Friday" → date), Zod schemas |
| `apps/api` | 65 | **real PostgreSQL** + Express (supertest) | Schema constraints; idempotent push; cursor pull and paging; cascade delete; edit-vs-edit / different fields / edit-vs-delete (both orders) / parent deleted / cycle prevention; losing-device re-delivery; REST nodes/notes; search + filters + LIKE-escaping; auth; **AI**: sample extraction, schema rejection, timeout, provider errors, de-dupe, in-flight sharing, provenance links, "never modifies notes", key never stored; OpenAI-compatible adapter vs a fake server (valid / non-JSON / wrong shape / 500 / hang) |
| `apps/web` | 52 | jsdom + fake-indexeddb | Outline planners (indent/outdent/move/drop, 300-step stress), Markdown (incl. XSS attempts), **LocalStore** (persistence across a simulated restart, op folding, never folding a move past a create, delete cancel/cascade rules, split on Enter), **SyncEngine** (network drop, 500, 401, replay with same op ids, rejected ops, paging, rebase, backoff schedule, status labels, in-flight race) |
| `e2e` (Node) | 17 | real API + PostgreSQL + two simulated browsers | The offline → restart → reconnect → second-device story; lost-response replay; paged first sync; conflicts end-to-end; AI flow with provenance; **randomised convergence** (8 deterministic seeds by default) |
| `e2e` (browser) | 22 | **real Chromium**, real API + PostgreSQL, production build with service worker | Sign-in; keyboard editing and persistence after reload; drag & drop; collapse; link bullets; tasks; date nav/picker; **offline edit → hard refresh while offline → reconnect → second browser**; server-error retry without duplicates; **two browsers conflict + restore**; AI review (edit/accept/dismiss/apply, tags, error/timeout/invalid → Retry, offline); search + filters + offline search; **axe-core WCAG 2.1 A/AA** on sign-in, day page, date picker, AI panel, search, offline state; keyboard-only |

## Requirement-to-test mapping
See [`requirements-traceability.md`](requirements-traceability.md) for F-01…F-28 and US-01…US-19.

## Manual test cases (for the technical discussion)

| # | Steps | Expected |
|---|---|---|
| M1 | Sign in, note the bar | "✓ Synced · up to date"; today's page open |
| M2 | Tick *Simulate offline* (or DevTools → Network → Offline) | Banner "You're offline. Changes are saved on this device and will sync later."; bar "○ Offline · saved on this device" |
| M3 | Offline: add bullets, Tab/Shift+Tab, Alt+↑/↓, tick a task, delete a bullet with children | All work instantly; bar shows "N changes saved on this device"; delete asks for confirmation |
| M4 | Refresh (production build: also works fully offline) | Same bullets, nesting and order |
| M5 | Go online | "⟳ Syncing · sending N changes…" → "✓ Synced" |
| M6 | Second browser/profile, same user | Bullets present, same nesting/order; edit there → *Sync now* here → appears (incremental pull) |
| M7 | Both browsers offline, edit the **same bullet** differently, reconnect A then B | Both end with the later text; the other browser shows "⚠ 1 conflict to review" with both versions and *Restore my version as a new bullet* |
| M8 | Delete a bullet in A while B (offline) edits it; reconnect | Bullet gone everywhere; B's conflict shows B's text and can restore it |
| M9 | Block the API (stop the server) while editing | "✕ Sync error · will retry in Ns", editing unaffected; restart server → syncs, no duplicates |
| M10 | AI → Extract with the sample text | Task due Friday, task owned by Rahul; edit one, Accept, Apply → new ✨ AI bullets; original unchanged |
| M11 | AI → Simulate → Provider error / Invalid output / Timeout | Inline message + Retry; notes editable; Retry with "Normal" succeeds |
| M12 | Search "postgres", add Type=decision, Tag, date range | Results narrow; empty state when nothing matches; result opens the day with the bullet highlighted |
| M13 | Keyboard only (Tab from the top) | Skip link, all controls reachable, visible focus; Enter on a bullet edits it |
| M14 | Install the production build as an app (browser install button) | Opens standalone, works offline |
