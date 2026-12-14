# Family-library Organizer API

This document is the additive `family.v1` contract for the redesigned family
library. Browser requests use `/api/organizer/...` on the native Immich server.
The native server forwards the request to the private worker at the matching
worker path. Existing Organizer routes remain compatible with older web
callers and native clients.

The routes marked **reserved** are bridge and type contracts prepared for the
later search, suggestion, task, and provider implementations. A reserved route
must return the normal not-found or unavailable response until its backend task
implements it; this document does not claim that it is currently live.

## Authentication and bridge

Every family route requires an Immich login session. API-key authentication and
shared-link authentication are rejected by `OrganizerService.session()` before
the worker is called. A public album guest therefore uses the native album
routes and never reaches family search, Activity, Keeper context, suggestions,
or administrator settings.

The native bridge sends these private headers to the worker:

| Header                                     | Meaning                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `Authorization: Bearer <ORGANIZER_SECRET>` | Worker-to-server authentication; never sent to a browser or provider response.                                                       |
| `x-organizer-owner: <user UUID>`           | Native authenticated user identity and owner database partition. The worker does not treat this header alone as native asset access. |
| `x-organizer-actor: <user UUID>`           | Set only for administrator operations, for audit attribution.                                                                        |
| `x-organizer-admin: true`                  | Set only after native `@Authenticated({ admin: true })` succeeds. It is not a browser-controlled authorization input.                |

For ordinary routes the native controller calls `session(auth)` and forwards
the authenticated user ID as `x-organizer-owner`. Administrator routes first
pass the native admin guard and then use the separate actor/admin headers; the
worker must not infer administrator authority from an owner ID.

The additive controller methods are bridge scaffolding: they establish the
authenticated paths and request forwarding, but do not implement search,
suggestion, task, or provider behavior. The live native result rechecks and
worker handlers are deliverables of tasks 05 through 08. Until those tasks
land, the reserved routes are not a working feature.

The worker must call the native Immich API with the owner's generated
credential before serializing every asset-backed result. Cached Organizer rows
are an index and evidence store, not an access grant. A result that was visible
when it was persisted is rechecked after revocation and omitted (or returns
`404` for a single resource). Album filters also require a native album access
check. Search never enrolls a result into the analysis queue.

## Common conventions

IDs are UUID strings. Timestamps are ISO 8601 strings. Revisions and cursors
are strings so browser code cannot lose PostgreSQL `bigint` precision.

Cursor pagination is forward-only. `limit` is an integer from 1 through 100;
the default is 50 unless a route says otherwise. A cursor is opaque, URL-safe,
bound to the authenticated viewer and normalized request, and must not be
decoded or edited by a client. `nextCursor: null` means the page is complete.
The server owns the stable ordering and must not switch to offset pagination
for a continuation.

JSON errors have this base shape:

```json
{ "code": "machine_code", "error": "human-readable detail" }
```

`code` is optional for ordinary validation errors. `401` means no valid native
session, `403` means the native session cannot use the route, `404` hides an
inaccessible resource, `409` is a revision or mutation conflict, and `503`
means that the worker or provider is unavailable. Error bodies never include a
provider key, Immich API key, private path, image bytes, or hidden model
transcript.

## Existing routes kept compatible

These routes predate `family.v1` and keep their current request and response
shapes:

| Browser route                        | Worker route                             | Purpose                                                                       |
| ------------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------- |
| `GET /api/organizer/status`          | `GET /status`                            | Connection, legacy queue counts, usage, and non-secret provider status.       |
| `POST /api/organizer/connect`        | `POST /connect`                          | Provision the per-user worker credential through the native service.          |
| `PUT /api/organizer/settings`        | `PUT /settings`                          | Legacy per-owner analysis settings.                                           |
| `POST /api/organizer/runs`           | `POST /runs`                             | Legacy inventory run request.                                                 |
| `GET /api/organizer/assets?...`      | `GET /assets?...`                        | Cached analysis rows and the legacy offset pagination.                        |
| `GET/PUT /api/organizer/assets/:id`  | `GET/PUT /assets/:id`                    | Cached result, facts, and locks.                                              |
| `POST /api/organizer/manifest`       | `POST /manifest`                         | Checksum-matched source provenance.                                           |
| `GET /api/organizer/events`          | `GET /events`                            | Derived event rows.                                                           |
| `GET /api/organizer/history?offset=` | `GET /history?offset=`                   | Legacy change journal page.                                                   |
| `POST /api/organizer/undo/:id`       | `POST /undo/:id/prepare` and `/complete` | Conflict-aware native undo.                                                   |
| `/api/organizer/keeper/...`          | `/keeper/...`                            | Existing persistent Keeper sessions, runs, events, stop/resume, and schedule. |

The legacy `assets` and `history` endpoints retain their offset behavior for
compatibility. New family pages use cursors defined below.

## Whole-library search

### `POST /api/organizer/search` -> reserved worker `POST /search`

The request is read-only and does not queue image analysis. `filters` are the
editable interpretation supplied by the UI; omitted filters are inferred from
the natural-language query. A refinement may send `searchId` from an earlier
response together with a new query or edited filters.

```json
{
  "cursor": "opaque-cursor",
  "filters": {
    "albumIds": ["00000000-0000-4000-8000-000000000001"],
    "date": { "from": "2018-06-01", "precision": "range", "to": "2018-08-31" },
    "mediaType": "IMAGE"
  },
  "limit": 50,
  "query": "beach photos from summer 2018",
  "searchId": "00000000-0000-4000-8000-000000000002"
}
```

`query` is required and is at most 500 characters. A date range uses ISO
calendar dates, has `from <= to`, and can use `day`, `month`, `year`, or
`range` precision. `location` is at most 200 characters. Each ID filter has at
most 100 UUIDs. `mediaType` is `IMAGE` or `VIDEO`; `favorite` and `archived`
are booleans.

```json
{
  "fallback": false,
  "interpretation": {
    "confidence": "high",
    "filters": {
      "date": { "from": "2018-06-01", "precision": "range", "to": "2018-08-31" },
      "mediaType": "IMAGE"
    },
    "query": "beach photos from summer 2018",
    "source": "hybrid"
  },
  "nextCursor": null,
  "provider": "hybrid",
  "query": "beach photos from summer 2018",
  "results": [
    {
      "access": "owner",
      "asset": {
        "captureDate": "2018-07-14",
        "createdAt": "2018-07-14T12:00:00.000Z",
        "filename": "beach.jpg",
        "id": "00000000-0000-4000-8000-000000000003",
        "mediaType": "IMAGE",
        "thumbnailUrl": "/api/assets/00000000-0000-4000-8000-000000000003/thumbnail"
      },
      "matchedBy": ["native", "organizer"],
      "privateEvidence": {
        "caption": "A beach at sunset",
        "evidence": [{ "id": "visual-1", "kind": "visual", "text": "Coastline and sand" }],
        "revision": "4",
        "tags": ["beach", "sunset"]
      },
      "score": 0.97
    }
  ],
  "searchId": "00000000-0000-4000-8000-000000000002"
}
```

`provider` and `interpretation.source` are `native`, `hybrid`, or `fallback`.
When the configured AI provider is unavailable, native metadata and ordinary
Immich search still produce a response with `fallback: true`; the route does
not fail solely because an LLM is down. Native and cached candidates are
deduplicated by asset ID. The stable order is relevance score descending,
capture/created timestamp descending, then asset ID ascending. The cursor
contains the last complete sort key and the normalized query/filter identity.
The first response's `searchId` identifies a persisted candidate snapshot (or
an equivalent immutable native index revision). A continuation with that
`searchId` and cursor reuses the same candidate set and sort keys; it does not
re-infer the query, rerank a new page independently, or silently include newly
indexed assets. A new query or edited filter starts a new `searchId`.

Each candidate is checked with native AssetRead access immediately before it is
returned. Owner, partner, and explicitly authorized album results may appear;
`privateEvidence` is present only when the authenticated user owns the asset.
Partner and album viewers receive the native asset summary and native matching
reason without the owner's caption, OCR, objects, facts, provenance, proposal,
or evidence. Private cached evidence cannot influence whether a cross-owner
candidate is included or the reason attached to that result; only native
metadata and evidence visible to the current viewer may do so. Assets with
`visibility` `hidden` or `locked`, trash/offline assets, deleted assets, and
hidden Live Photo companions are never candidates.

## Revision-bound suggestions

### `GET /api/organizer/suggestions` -> reserved worker `GET /suggestions`

Query parameters are `cursor`, `limit`, `status`, `assetId`, and `kind`.
`status` is `pending`, `accepted`, `dismissed`, or `stale`; `kind` is one of
`description`, `date`, `location`, `tag`, `album`, `cleanup`, or `share`.

```json
{
  "nextCursor": null,
  "suggestions": [
    {
      "after": { "description": "A beach at sunset" },
      "assetId": "00000000-0000-4000-8000-000000000003",
      "assetRevision": "4",
      "before": { "description": null },
      "createdAt": "2026-09-05T12:00:00.000Z",
      "evidence": [{ "confidence": "high", "id": "visual-1", "kind": "visual", "summary": "Coastline and sand" }],
      "evidenceRevision": "sha256:abc123",
      "id": "00000000-0000-4000-8000-000000000010",
      "kind": "description",
      "lockedFields": [],
      "status": "pending",
      "updatedAt": "2026-09-05T12:00:00.000Z"
    }
  ]
}
```

### `GET /api/organizer/suggestions/:id` -> reserved worker `GET /suggestions/:id`

Returns one `Suggestion` object with the same shape. An inaccessible asset or
revoked owner access returns `404`.

### `POST /api/organizer/suggestions/:id/accept` -> reserved worker `POST /suggestions/:id/accept`

The request must echo both revisions from the displayed suggestion:

```json
{
  "expectedEvidenceRevision": "sha256:abc123",
  "expectedRevision": "4",
  "reviewed": true
}
```

`reviewed` is optional for ordinary metadata suggestions and is required for
`share` and `cleanup` suggestions. A share suggestion is a review handoff to
the native album/share flow: acceptance records the reviewed decision and
returns `reviewHandoff` with the authorized album/asset IDs. It never creates a
public link or changes album membership by itself. A cleanup suggestion follows
the same handoff pattern and can invoke only an explicitly described,
owner-authorized native cleanup operation. If the native operation is not
available, the worker returns `409` with `code: "review_required"` and leaves
sharing and source media unchanged.

The worker locks the Organizer row, rechecks native owner AssetUpdate access,
field locks, the current native value, and both revisions, then uses the
existing native change journal/CAS path. It returns:

```json
{
  "changeId": "00000000-0000-4000-8000-000000000011",
  "suggestion": { "id": "00000000-0000-4000-8000-000000000010", "status": "accepted" }
}
```

The abbreviated example above is illustrative; a live response returns the
complete `Suggestion` object. Metadata acceptance never changes sharing and
never silently overwrites a newer manual value. Share and cleanup handoffs
require the explicit review flag and remain separate from ordinary metadata
application.

### `POST /api/organizer/suggestions/:id/dismiss` -> reserved worker `POST /suggestions/:id/dismiss`

The request has the same two expected revisions. Dismissal returns the complete
suggestion with `status: "dismissed"`. A dismissed suggestion stays dismissed
while its `evidenceRevision` is unchanged. Reanalysis with changed evidence
creates or reopens a new revision.

Both mutation routes return `409` with a `code` when the operation cannot be
applied:

| Code               | Meaning                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `stale_revision`   | The cached asset revision is newer than the request.                                            |
| `evidence_changed` | The evidence used for the suggestion changed.                                                   |
| `locked`           | A current field lock protects the target field.                                                 |
| `value_changed`    | The native field no longer matches `before`.                                                    |
| `access_revoked`   | Native owner/update access disappeared during the check.                                        |
| `already_resolved` | The suggestion was already accepted, dismissed, or made stale.                                  |
| `review_required`  | A share or cleanup handoff was not explicitly reviewed, or its native operation is unavailable. |

The conflict body may include the current `suggestion` and `currentRevision`,
but never includes evidence the viewer is not allowed to see.

## Activity and task membership

### `GET /api/organizer/activity` -> reserved worker `GET /activity`

Query parameters are `cursor`, `limit`, `kind`, and `status`. The response is:

```json
{
  "items": [{ "id": "00000000-0000-4000-8000-000000000020", "kind": "task", "task": { "analyzed": 180, "counts": { "analyzed": 180, "discovered": 1200, "failed": 2, "skipped": 0, "waiting": 4 }, "createdAt": "2026-09-05T12:00:00.000Z", "discovered": 1200, "endedAt": null, "error": null, "failures": 2, "id": "00000000-0000-4000-8000-000000000020", "quotaWaits": 4, "requested": 1200, "source": "library", "status": "running", "updatedAt": "2026-09-05T12:05:00.000Z" } }],
  "nextCursor": null
}
```

Activity items are `task`, `suggestion`, or `change`. Every asset-backed item
is filtered through native AssetRead immediately before serialization.

### `GET /api/organizer/tasks/:id` -> reserved worker `GET /tasks/:id`

Returns the complete `OrganizerTask` object. `counts.discovered` describes
assets found for the task, while `counts.analyzed` describes assets whose
analysis completed for that task. `failed`, `waiting`, and `skipped` are
separate. A task is complete only when its own membership rows are terminal;
global asset counts and another task's work cannot advance it.

### `GET /api/organizer/tasks/:id/assets` -> reserved worker `GET /tasks/:id/assets`

Query parameters are `cursor`, `limit`, and `state`. The response includes the
task's current counts and one membership row per asset:

```json
{
  "counts": { "analyzed": 180, "discovered": 1200, "failed": 2, "skipped": 0, "waiting": 4 },
  "items": [{ "analyzedAt": "2026-09-05T12:01:00.000Z", "assetId": "00000000-0000-4000-8000-000000000003", "discoveredAt": "2026-09-05T12:00:00.000Z", "error": null, "state": "analyzed" }],
  "nextCursor": null,
  "taskId": "00000000-0000-4000-8000-000000000020"
}
```

Membership is persisted before work starts and survives worker restart,
navigation, and browser closure. The worker rechecks native access while
listing rows; revoked assets disappear from the page without changing the
task's private counters.

### `POST /api/organizer/tasks/:id/pause` -> reserved worker `POST /tasks/:id/pause`

Pauses a library, album, or selection task after its current bounded operation
settles. It returns the complete task with `status: "paused"`; no new member is
claimed. A terminal task returns `409` with `code: "task_not_pausable"`.

### `POST /api/organizer/tasks/:id/resume` -> reserved worker `POST /tasks/:id/resume`

Resumes a paused or quota-waiting task from its persisted membership and
returns the complete task with `status: "queued"` (or `"running"` after a
claim). It does not rediscover or reset completed membership. A task already
running or complete returns `409` with `code: "task_not_resumable"`.

## Persistent contextual Keeper

The existing `POST /api/organizer/keeper/sessions/:id/messages` route remains
the entry point. Its family.v1 body adds optional context; the old `{content}`
body remains valid:

```json
{
  "assetIds": ["00000000-0000-4000-8000-000000000003"],
  "content": "Group these photos by the birthday party",
  "context": {
    "album": { "id": "00000000-0000-4000-8000-000000000004", "title": "Birthday" },
    "currentAssetId": "00000000-0000-4000-8000-000000000003",
    "search": { "filters": {}, "query": "birthday", "searchId": "00000000-0000-4000-8000-000000000002" },
    "selectedAssetIds": ["00000000-0000-4000-8000-000000000003"]
  },
  "options": {}
}
```

`content` is at most 32,000 characters. `assetIds` has at most 1,000 UUIDs;
context IDs have the same native AssetRead/AlbumRead checks as search. The
accepted context is persisted with the visible message and run, so reopening
the session after navigation or browser closure preserves the context. An
inaccessible or revoked asset is omitted from context and cannot be used to
attach evidence. Guests cannot create or read Keeper sessions.

Keeper responses may include `context` and an approved `cards` array in the
existing visible message envelope or run response. Model output is parsed into
the closed card union below; it cannot supply a component name, template,
script, event handler, HTML, or other executable UI value.

## Approved Keeper cards

Every card has `type`, `id`, and `title`. The only allowed types are:

```ts
type KeeperCard =
  | {
      type: "photo_group";
      id: string;
      title: string;
      assetIds: string[];
      reason?: string;
    }
  | {
      type: "proposed_change";
      id: string;
      title: string;
      suggestionId: string;
      assetId: string;
      before: SuggestionValues;
      after: SuggestionValues;
    }
  | {
      type: "task";
      id: string;
      title: string;
      taskId: string;
      status: "queued" | "running" | "waiting" | "paused" | "complete" | "failed" | "stopped";
      counts: Partial<TaskCounts>;
    };
```

Asset IDs in cards are checked with native access before serialization. A
`proposed_change` card links to the revision-bound suggestion route; it does
not authorize a mutation. A `task` card links to task membership and displays
the separate discovery/analysis counters.

## Administrator provider settings

These routes are reserved and are available only to a native administrator
session. Ordinary sessions, API keys, and shared links receive `403` before a
worker request is made.

### `GET /api/organizer/admin/provider` -> reserved worker `GET /admin/provider`

The response contains status only and never a key:

```json
{
  "dailyLimit": 5000,
  "mode": "zai-coding-plan",
  "providerSlots": 2,
  "source": "saved",
  "text": { "configured": true, "endpoint": "https://api.z.ai/api/coding/paas/v4", "failure": null, "model": "glm-5.3" },
  "updatedAt": "2026-09-05T12:00:00.000Z",
  "vision": { "configured": true, "endpoint": "zai-mcp-server", "failure": null, "model": "zai-mcp-server@0.1.5 (bundled model)", "transport": "mcp" }
}
```

`source` is `saved`, `environment`, or `none`. No response, error, log, or
status object may contain `key`, `apiKey`, `secret`, `credential`, `token`, or
`password` fields. `providerSlots` is always 2 because Keeper and analysis
share the existing two provider leases.

### `PUT /api/organizer/admin/provider` -> reserved worker `PUT /admin/provider`

The body is a partial saved-settings update. Allowed fields are:

```json
{
  "dailyLimit": 5000,
  "key": "write-only-provider-key",
  "mode": "direct",
  "textEndpoint": "https://api.z.ai/api/paas/v4",
  "textModel": "glm-5v-turbo",
  "visionEndpoint": "https://api.z.ai/api/paas/v4",
  "visionModel": "glm-5v-turbo",
  "visionTransport": "http"
}
```

`key` is accepted on write only and is encrypted at rest with the worker's
secret box. HTTPS or HTTP URLs without embedded user information are accepted;
provider endpoints must not carry a username, password, or token in the URL.
For `mode: "direct"`, text and vision use compatible HTTP transport. For
`mode: "zai-coding-plan"`, text uses the Coding Plan endpoint and vision uses
the bundled Vision MCP transport (`visionTransport: "mcp"`); the MCP key is
never returned to the browser. Saved values override environment defaults.

### `POST /api/organizer/admin/provider/test` -> reserved worker `POST /admin/provider/test`

Accepts the same write-only fields, tests the supplied effective configuration
without persisting it, and returns:

```json
{
  "mode": "direct",
  "ok": true,
  "text": { "latencyMs": 214, "model": "glm-5v-turbo" },
  "vision": { "latencyMs": 331, "model": "glm-5v-turbo", "transport": "http" }
}
```

Failures use `ok: false` and a redacted `error` string. Provider response
bodies and credentials are not returned.

### `POST /api/organizer/admin/provider/reset` -> reserved worker `POST /admin/provider/reset`

Clears the saved admin override and returns the effective status shape above;
the worker then resolves provider values from environment defaults. Reset does
not delete native libraries, Organizer analysis rows, Keeper conversations, or
the legacy per-owner analysis settings.
