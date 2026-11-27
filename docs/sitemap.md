# Sitemap of screens

![sitemap](diagrams/sitemap.svg)

Source: [`diagrams/sitemap.mmd`](diagrams/sitemap.mmd).

| ID | Screen | Route | States implemented | Stories |
|---|---|---|---|---|
| S-01 | Sign in / create account | `/signin` | default, error (`Email or password is incorrect.`, offline, expired session), busy | US-18 |
| S-02 | Daily page (outliner) | `/day/:date` (`/` → today) | loading, **empty day** (single action "Write your first bullet"), ready, offline (banner), node row: default · focused (editing) · selected · collapsed · dragging · drop target | US-01, 03–08, 16 |
| S-03 | Date picker | popover on S-02 | month grid, today outlined, selected filled, dots for days with notes, "Today" | US-02 |
| S-04 | AI review panel | side panel on S-02 | idle · running · proposed · edited · accepted · dismissed · applied · failed with **Retry** · offline-disabled | US-09–13 |
| S-05 | Search and filters | `/search?q=&from=&to=&type=&tag=` | idle · loading · empty ("No notes match" + Clear filters) · ready (source shown: server/device) | US-14, 15 |
| S-06 | Sync status bar | footer on every signed-in page | synced · pending (count) · syncing · offline · error (detail + retry countdown); online/offline banner; **Sync now**; **Simulate offline** | US-16, 17, 19 |
| — | Conflicts dialog | modal from S-06 | list with *Restore my version as a new bullet*, *Go to bullet*, *Dismiss* | US-19 |
| — | Link picker, confirm dialogs | modals | search local bullets; delete-with-children and sign-out-with-unsynced-changes confirmations | US-08, US-04 |

Screenshots: [`screenshots/`](screenshots/). URLs are deep-linkable; `?node=<id>` highlights and scrolls to a bullet (used by search results, link bullets and conflict "Go to bullet").
