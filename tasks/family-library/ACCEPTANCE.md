# Release acceptance evidence

Source: [PLAN.md](../../PLAN.md).

Each row requires direct evidence from the final implementation. A passing earlier release does not prove these requirements.

Scope update: the user deferred mobile-web layout and visual testing because the native client covers mobile.
Desktop interaction checks and native API compatibility remain required. Existing mobile code stays in place.

| Requirement | Tasks | Required evidence | State |
| --- | --- | --- | --- |
| Pilot contains 200 visible assets after companion repair | 01 | Live counts, preview results, and read-only policy snapshot | pending |
| Five destinations and global Keeper | 03, 04 | Desktop navigation walkthroughs | task 03 shell verified; global context pending |
| Warm light and matching dark themes | 03, 13 | Rendered desktop views in both themes | task 03 verified; final regression pending |
| Fast Photos without an LLM | 04, 13 | Large-library scrolling and provider-unavailable load measurements | pending |
| Memories, events, date navigation, selection, and favorites | 04, 13 | Functional walkthrough and relevant regressions | pending |
| Uploads, thumbnails, Live Photos, and video playback | 04, 13, 15 | Synthetic upload and playback results plus deployment smoke | pending |
| Whole-library natural-language search and editable filters | 05, 09 | Results beyond 200, pagination, deduplication, and refinement tests | pending |
| Search does not trigger analysis | 05, 13 | Before/after analysis queue and provider call evidence | pending |
| Search remains useful without AI | 05, 09, 13 | Unavailable-provider search test | pending |
| Owner, partner, album, and revoked access boundaries | 02, 05, 13 | Two-account access tests, including persisted result revocation | pending |
| Private AI evidence remains owner-only | 02, 05, 07, 13 | Cross-account evidence denial tests | pending |
| Hidden Live Photo companions stay out of results | 01, 05, 13 | Inventory, search, and context exclusion tests | pending |
| Collections combine albums, events, people, and places | 10 | Functional views and editable grouping walkthrough | pending |
| AI collections start private and dates show uncertainty | 06, 10 | Access tests and approximate-date views | pending |
| Album creation, invitations, permissions, and public links | 09, 10, 13 | Two-account and guest walkthroughs | pending |
| Guests retain upload, download, and metadata permissions | 10, 13 | Guest permission matrix and revoked-link tests | pending |
| Guests cannot access private Keeper or search context | 02, 07, 13 | Authenticated bridge denial tests | pending |
| Automatic enrichment requires pilot approval | 06, 15 | Policy tests and deployed policy snapshot | pending |
| Migration preserves pause and canonical review requirements | 06, 13, 15 | Migration test and deployed settings evidence | pending |
| Suggestions support acceptance, dismissal, and stale states | 06, 11, 13 | Revision, lock, ownership, and current-value conflict tests | pending |
| Dismissal lasts until evidence changes | 06, 13 | Reanalysis and changed-evidence tests | pending |
| Journal and undo remain conflict-aware | 06, 11, 13 | Before/after journal and undo conflict tests | pending |
| Task scope, counts, failures, and completion links are accurate | 07, 11, 13 | Membership tests across discovery, analysis, and failures | pending |
| Tasks survive navigation, browser closure, quota waits, and restart | 07, 13 | Recovery tests with persisted task and conversation IDs | pending |
| Pause, resume, daily limits, and two provider slots work | 07, 11, 13 | Scheduling and concurrency tests | pending |
| Keeper carries photo, selection, album, and search context | 04, 07, 11 | Context persistence and access tests | pending |
| Keeper renders approved typed cards | 02, 07, 11 | Component tests and clickable result walkthrough | pending |
| Photo details show provenance, uncertainty, OCR, and evidence | 11, 13 | Detail views, correction, locks, dismissal, and undo walkthrough | pending |
| Administrator can configure both provider modes | 08, 12, 13 | Direct API and Coding Plan text/Vision MCP tests | pending |
| Credentials are encrypted and write-only | 08, 12, 13 | Storage inspection and response/log redaction tests | pending |
| Saved settings override environment defaults and can reset | 08, 12, 13 | Override, connection test, usage, and reset tests | pending |
| Keyboard, focus restoration, and reduced motion | 03, 04, 13 | Desktop accessibility tests and rendered interaction evidence | task 03 focus verified; final regression pending |
| Deep links, secondary tools, and native API compatibility | 03, 13, 15 | Route smoke tests and native compatibility evidence | pending |
| Published source matches pullable server and worker images | 14 | Source SHA, successful CI, image digests, and pull results | pending |
| Deployment uses verified backups and preserves private libraries | 15 | Backup verification, deployed digests, health, and access tests | pending |
| Family flows work outside the old Organizer dashboard | 09–13 | Complete browse, search, open, create/share, and review walkthrough | pending |
