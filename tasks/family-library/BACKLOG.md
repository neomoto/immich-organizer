# Review backlog — task 05 search + Keeper UI (uncommitted changes)

Source: root review 2026-09-09 (three parallel layer reviewers + adjudication of a second external review).
Status legend: `[ ]` open · `[x]` fixed · `[~]` partially fixed · `[-]` wontfix (with reason)

## HIGH — commit blockers

- [x] **H-01** Task engine concurrency: no lease on `organizer_tasks` (running tasks re-claimable), pause issued mid-batch overwritten by unconditional final status write, `Stop` unwired (`stopped` dead status). `organizer/src/family.mjs:257-312`, `:232-249`; `server.mjs:183`
- [x] **H-02** "Unprocessed photos" scope reads only Organizer cache; uncached library photos invisible. `family.mjs:152-158`
- [x] **H-03** Automation settings stored but never enforced: incoming checkbox toggles `enabled` not an incoming gate; `incomingEnabled`, `permittedFrom/To`, `suggest*` accepted by API, consumed by nothing. `web/.../KeeperPanel.svelte:831-835`; `organizer/src/server.mjs:434-440,464`; `policy.mjs`
- [x] **H-04** Inventory refusal livelock: `{queued: 0}` ignored, member re-marked `analyzing` forever, task never terminal. `family.mjs:276-280`
- [x] **H-05** Deferred/recurring scheduling dead: `once_later` future task completes at 0 photos when due; `repeat_schedule` never reschedules; only `createTask` calls discovery. `family.mjs:178-180`, `:300-307`
- [x] **H-06** Stale suggestion acceptance: revision checked against stored suggestion only, not current `assets.revision`. `family.mjs:386-389`
- [x] **H-07** Journal written after native metadata PUT — crash window leaves unjournaled canonical change, stuck pending suggestion; regresses `applyLocked()` write-ahead pattern. `family.mjs:396-398`
- [x] **H-08** Provider settings change doesn't rebuild MCP provider: direct→Coding-Plan leaves `visionMcpProvider` null; key rotation keeps old credential. `server.mjs:335-344`
- [x] **H-09** URL search contract broken: page ignores `?query=`; SearchBar, Places, camera/lens links land on empty idle search. `web/src/routes/(user)/search/[[photos=photos]]/[[assetId=id]]/+page.svelte:9-14`
- [x] **H-10** `/search/photos/:id` renders blank: layout hides page via `assetViewerManager` but no viewer portal remains. `search/.../+page.svelte:110-114`
- [x] **H-11** Connect flow unreachable: `/organize` redirect removed the only `organizer('/connect')` caller; new accounts get 409 everywhere. `web/src/routes/(user)/organize/+page.ts:7-8`
- [x] **H-12** Settings checkboxes persist the previous value (`onchange` fires before `bind:checked` updates). `KeeperPanel.svelte:829-835`

## MEDIUM

### Search — worker
- [x] **M-01** Location filter drops filename/OCR/facet-only matches: probes send `withExif:false` but `locationMatches()` requires EXIF. `search.mjs:451-455`
- [x] **M-02** Blanket `withStacked:false` excludes visible stack primaries. `search.mjs:171-175`
- [x] **M-03** Any explicit date consumes all season tokens — "winter 2018" becomes unqualified year browsing. `search.mjs:58-64`
- [x] **M-04** 7-day snapshot retention prunes only on same owner's next `createSnapshot`; `loadSnapshot` has no age check. `search.mjs:628-633`

### Search — native fallback (bridge)
- [x] **M-05** Refinement with native `searchId` after worker recovery → 404 though bridge snapshot still valid. `server/src/services/organizer.service.ts:224-227`
- [x] **M-06** Fallback pages sliced before authorization: partner-archive matches can fill page 1 → `results: []` + cursor, UI hides "Load more", authorized hits unreachable. `organizer.service.ts:356-357`
- [x] **M-07** Fallback maps `location` to exact case-sensitive `city` equality. `organizer.service.ts:307-309`
- [x] **M-08** `movies`/`clips` set VIDEO filter but stay as lexical terms. `organizer.service.ts:502-508`

### Task engine / provider
- [x] **M-09** Tag suggestions accept into a no-op: empty `after` patch skips the PUT, status flips to `accepted`, nothing applied, no journal (borderline HIGH). `family.mjs:396-404`
- [x] **M-10** Discovery false success: per-asset catch swallow → empty eligible set completes "successfully" at 0. `family.mjs:147,156,192`
- [x] **M-11** `revisit` on analyzed members reuses old state, refreshes nothing. `family.mjs:282-289`
- [x] **M-12** All six advertised operations run the same analyze loop. `family.mjs:257+`
- [x] **M-13** Provider "Test connection" fabricates ok without contacting anything. `family.mjs:500-505`
- [x] **M-14** Family validation throws plain `Error` → generic 500, loses `invalid_request` 400. `server.mjs:360-363` (fix: attach `.status` in family validators)
- [x] **M-15** Native 409 CAS conflict → 500 instead of structured `value_changed`. `family.mjs:400-403`
- [x] **M-16** Evidence shape drift: worker emits `{text,url}`, UI renders `summary`/`sourceUrl` → blank evidence bullets. `family.mjs:332-337`; `KeeperPanel.svelte:789-791`

### Web UI
- [x] **M-17** Inferred filter chips can't be removed: `removeFilter` edits never-populated `filters` object; `searchId` discarded → re-inference restores chip. `search/.../+page.svelte:69-73`
- [x] **M-18** Overlapping searches append old-query results to new set (no request generation/abort). `search/.../+page.svelte:51-59`
- [x] **M-19** One transient failure permanently selects legacy chat mode (never reset). `KeeperPanel.svelte:281-286`
- [x] **M-20** Legacy session buttons change ID without loading; 8s polling resets selection. `KeeperPanel.svelte:476-480`
- [x] **M-21** Legacy composer draft no longer persists across panel close. `KeeperPanel.svelte:481`
- [x] **M-22** Selected task detail never refreshes during polling or manual refresh. `KeeperPanel.svelte:272-280`
- [x] **M-23** Tasks view = first 100 mixed activity rows; older tasks unreachable, no paging. `KeeperPanel.svelte:267-275`
- [x] **M-24** Failed tasks filtered out before Inbox/badge search them — "You're caught up" on failure. `KeeperPanel.svelte:117-128`
- [x] **M-25** First legacy message on fresh account silently no-ops (session-create removed). `KeeperPanel.svelte:185-187`
- [x] **M-26** Legacy polling discards message/event `nextCursor` — past 100 rows, newest never shown. `KeeperPanel.svelte:172-176`
- [x] **M-27** "Rename / adjust" button dead (no handler). `collections/+page.svelte:73-75`
- [x] **M-28** "Shared by me" section also lists received albums. `sharing/+page.svelte:79-86`
- [x] **M-29** Gallery keyboard + bulk actions lost with `GalleryViewer` (arrows, select-all, delete, archive). `search/.../+page.svelte`
- [x] **M-30** Search UI hardcodes English over existing `$t`/i18n conventions. `search/.../+page.svelte`
- [x] **M-31** Back-navigation remounts search with empty state; no scroll restoration. `search/.../+page.svelte`

### Tests
- [x] **M-32** Outage-recovery poll can exhaust 30 attempts without asserting worker health — masks M-05. `organizer/test/search-runtime.test.mjs:228-234`
- [x] **M-33** Fixture gaps: no location/stack/explicit-season cases; metadata mock ignores text/date/facet/EXIF projections; retention test never exceeds ~2 snapshots. `organizer/test/*`

## LOW

- [x] **L-01** Stale suggestions/task rows listed for since-deleted/trashed assets (owner-scoped staleness; no cross-account leak). `family.mjs:343-356`
- [x] **L-02** Worker `contracts.mjs` route registry omits `task-create`/`task-retry` that the server registry declares. `contracts.mjs` ↔ `server/src/services/organizer-contract.ts`
- [-] **L-03** *(pre-existing)* Worker `response.text/json` unbounded. `organizer.service.ts` — wontfix here: predates this changeset, tracked separately.

## Verified clean (no action)

Owner-scoped snapshot/cache SQL parameterized; native `AssetRead`/`AlbumRead` rechecks; owner-only captions not leaked; hidden/locked/trashed/offline exclusion; admin gating (page+layout+server) on `ai-setup`/provider routes; no key fields in client-facing provider status; no `@html`/unescaped AI text; `/api/organizer/search`→`/search` contract aligned.

## Fix waves

1. **Web search page**: H-09, H-10, M-17, M-18, M-29, M-30, M-31
2. **Web Keeper/UI**: H-11, H-12, M-19..M-28
3. **Worker task engine + suggestions**: H-01, H-02, H-04..H-07, M-09..M-12, M-14..M-16, L-01
4. **Worker server/settings/provider**: H-03 (worker half), H-08, M-13
5. **Search worker + tests**: M-01..M-04, M-32, M-33
6. **NestJS bridge**: M-05..M-08

## Found during runtime verification (2026-09-09, rebuilt images, fresh volumes)

- [x] **H-13** Suggestion IDs were v5-shaped (`suggestionId()` digest format), but the Immich bridge's route param validation only accepts v4 UUIDs — every suggestion accept/dismiss 400'd through `/api/organizer/*` (the web Review tab included). Worker-direct tests bypassed Immich and missed it. Fixed: deterministic v4-shaped digest IDs. `family.mjs:455`
- [x] **T-01** `runtime.test.mjs` predated the review-gated suggestion contract (PLAN "Separate enrichment from edits"; task 06 already flagged it): auto-apply removal from `work()` was intentional, the test wasn't migrated. Rewritten: automatic reanalysis must NOT write canonical fields; durable description-kind suggestion (combined caption+GPS patch) appears; acceptance applies canonically; replay → 409 `already_resolved`; undo subtests run off the acceptance journal. `organizer/test/runtime.test.mjs`
- [x] **T-02** `backend-search-http.test.mjs` setup ran outside its try/finally: any setup failure leaked pools/servers and wedged the whole `node --test` runner (presented as a 20-minute "hang"). Fixed: guarded handles + full-teardown finally + missing `sql.end()`.

Runtime results (sequential, shared synthetic stack — concurrent files interfere because `search-runtime` stops/starts the organizer container): worker suite 89/87 pass + 2 environmental skips; `runtime.test.mjs` 9/9; `search-runtime.test.mjs` 9/9; vitest 12/12; svelte-check + web tsc clean.

## Round 2 review (second external pass, post-commit)

- [x] **R2-01** Stop returned 404: worker route and both contract registries existed, but the NestJS controller had no `tasks/:id/stop` handler. Fixed. `server/src/controllers/organizer.controller.ts`
- [x] **R2-02** Field-lock bypass: a combined description+GPS suggestion checked only the kind's lock (`description`), so a locked `location` still received GPS writes. Fixed: every patch key maps to its lock and any hit rejects with `locked`. Regression test added. `family.mjs` (`PATCH_LOCKS`)
- [x] **R2-03** Task-control races: pause/stop/resume/retry re-read status then UPDATEd unconditionally — a concurrent completion could be overwritten. Fixed: all transitions conditional on the checked status; lost races return the action's conflict code. `family.mjs` `changeTask`
- [x] **R2-04** Dead task options: the panel collected Dates/Places/Descriptions/OCR/Similarity but the worker consumed none. Fixed: dates/places/descriptions now narrow emitted suggestion kinds (absent options keep the full set for older callers; `check_dates_places` unchanged); OCR and Similarity controls removed until they have an implementation. `family.mjs` `taskKinds`, `KeeperPanel.svelte`
- [x] **R2-05** Provider mode/transport mismatch: fields validated independently, so direct+mcp or coding-plan+http could be saved while the engine picks its path from the mode alone. Fixed: cross-field validation rejects inconsistent merges. Test added. `family.mjs` `writeProviderSettings`
- [x] **R2-06** Obsolete suggestions stayed pending after reanalysis (acceptance was safe via stale_revision, but Review cluttered forever). Fixed: fresh evidence marks older same-kind pendings `stale`; dismissed rows resurface only through the upsert when evidence actually changes. Regression test added. `family.mjs` `syncSuggestions`
- [-] **R2-07** Legacy Keeper tool `applyStoredProposal` "applies without review": by design — it is the interactive surface (owner-directed chat), gated on `enabled && automatic`, budget-limited, and runs the same write-ahead journal + per-field CAS + suppressed-lock checks as the suggestion route. Predates this changeset; task 04 accepted the flow. `keeper/tools.mjs`
- [-] **R2-08** Stored results lack per-row native access rechecks on listing: residual L-01 staleness (owner-scoped rows only — no cross-account boundary; acceptance rechecks natively via `access_revoked`). Per-row native fetches on list endpoints would be N+1 HTTP per page; wontfix beyond the existing cache anti-join. `family.mjs` `listSuggestions`
- [-] **R2-09** Deferred operations (group_events/find_duplicates/cleanup_candidates): deliberate — rejected at creation with `invalid_operation`, UI marks them "coming soon" (contract #2 of the round-1 fix plan).

Round 2 results: worker suite 92 tests (90 pass, 2 environmental skips) including three new regression tests; server tsc clean; svelte-check 0/0.
