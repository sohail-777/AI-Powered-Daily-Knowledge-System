# Demo script: offline edit and sync (≈5 minutes)

Prepare: `npm run db:reset` (fresh synthetic data), then either `npm run dev` (editing/sync) **or** the production build (`npm run build && npm start & npm run preview -w @dks/web`) if you also want to refresh **while offline** (needs the service worker). Open two browser windows: window **A** normal, window **B** a private/other-profile window. Sign in to both as `demo@example.test` / `demo-password-123`.

| Step | Say / do | What the audience sees | Why it matters |
|---|---|---|---|
| 1. Baseline | Open A. Point at the bottom bar. | **✓ Synced · up to date**; today's page with typed bullets, chips, tags | Local-first: this page is read from IndexedDB, not the network |
| 2. Go offline | In A tick **Simulate offline** (or DevTools → Offline) | Banner *"You're offline. Changes are saved on this device and will sync later."*, bar **○ Offline** | Required status visibility |
| 3. Edit offline | Go to tomorrow (›). *Write your first bullet*: "Plan offsite". Enter, Tab, "Book venue". Enter, "Send invites". Alt+↑. Delete one. Tick a task. | Instant response; bar **○ Offline · N changes saved on this device** | Writes never wait for the network; the outbox is counting |
| 4. Refresh | Press F5 (production build works fully offline) | Same bullets, same nesting and order | IndexedDB persistence + service-worker shell |
| 5. Reconnect | Untick **Simulate offline** | **⟳ Syncing · sending N changes…** → **✓ Synced · up to date** | Queue pushed with client-generated op ids |
| 6. Second device | In B open tomorrow | The bullets appear with the same structure | Server is the hub; ids are stable |
| 7. Incremental pull | In B edit a bullet, wait for **Synced**. In A press **Sync now** | The edit appears in A | Pull sends only changes after the cursor (explain: cursor = `change_seq`) |
| 8. Conflict (edit vs edit) | Tick *Simulate offline* in **both**. Edit the **same bullet** differently (A first, then B). Untick A, wait Synced, untick B, wait Synced, then **Sync now** in A | Both show B's later text. A shows **⚠ 1 conflict to review** → open it: both versions + *Restore my version as a new bullet* | "Predictable result; nothing vanishes silently" (rule in `docs/sync-and-conflicts.md`) |
| 9. Conflict (edit vs delete) | Offline both: A deletes a bullet, B edits it; reconnect | Deleted everywhere; B can restore its text | "Delete wins; the edit is preserved" |
| 10. Retry / duplicates (talk track) | Stop the API for a moment while editing; restart | **✕ Sync error · will retry in Ns** then **Synced**; `SELECT count(*) …` shows no duplicates | Idempotent ops (primary key `op_id`) |
| 11. AI review | In A: **✨ AI assistant → Extract tasks & decisions** | Original on the left; cards on the right: task due **Friday**, task owner **Rahul**, labelled "Suggested by AI. Review before applying." | Output is validated and separate from notes |
| 12. Edit, accept, apply | Edit one title, **Accept** two, **Apply selected (2)** | New bullets with **✨ AI** badge; original sentence untouched | Provenance: `source_ai_output_id` |
| 13. Failure | **Simulate → Timeout** (waits 8 s) → **Summarise** | Inline message + **Retry**; keep typing in the outliner meanwhile | AI failures are harmless |
| 14. Search | `/search`: "postgres" + Type *Decision* + Tag *Engineering* + date range | Narrowing results; empty state; click opens the day with the bullet highlighted | Filters run in PostgreSQL (or on-device when offline) |

**Terminal alternative:** `npm run demo:sync` (needs PostgreSQL) prints the same story against the real API with two simulated browsers.

**Automated equivalent (real browser):** `npm run test:browser -w @dks/e2e -- offline-sync.spec.ts` replays steps 2–9 headlessly. Screenshots of key states are in [`screenshots/`](screenshots/).
