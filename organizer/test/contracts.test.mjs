import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMIN_BRIDGE_HEADERS,
  CARD_TYPES,
  ORGANIZER_BRIDGE_ROUTES,
  assertPublicProviderStatus,
  isVisibleNativeAsset,
  ownerOnlyEvidence,
  parseApprovedKeeperCards,
  parseKeeperContext,
  parseKeeperMessageRequest,
  parseProviderSettingsWrite,
  parseSearchRequest,
  parseSuggestionMutationRequest,
} from "../src/contracts.mjs";

const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const asset = "00000000-0000-4000-8000-000000000003";
const album = "00000000-0000-4000-8000-000000000004";
const task = "00000000-0000-4000-8000-000000000005";
const suggestion = "00000000-0000-4000-8000-000000000006";

test("family bridge routes keep session and administrator boundaries explicit", () => {
  const byName = new Map(
    ORGANIZER_BRIDGE_ROUTES.map((route) => [route.name, route]),
  );
  assert.equal(byName.get("search").browserPath, "/api/organizer/search");
  assert.equal(byName.get("search").workerPath, "/search");
  assert.equal(byName.get("search").auth, "session");
  assert.equal(byName.get("suggestion-accept").recheck, "asset-update");
  assert.equal(byName.get("task-pause").workerPath, "/tasks/:id/pause");
  assert.equal(byName.get("task-resume").workerPath, "/tasks/:id/resume");
  assert.equal(byName.get("task-create").browserPath, "/api/organizer/tasks");
  assert.equal(byName.get("task-create").workerPath, "/tasks");
  assert.equal(byName.get("task-create").method, "POST");
  assert.equal(byName.get("task-create").recheck, "asset-read");
  assert.equal(byName.get("task-retry").workerPath, "/tasks/:id/retry");
  assert.equal(byName.get("task-retry").auth, "session");
  assert.equal(byName.get("task-stop").workerPath, "/tasks/:id/stop");
  assert.equal(byName.get("task-stop").method, "POST");
  assert.equal(byName.get("task-stop").auth, "session");
  assert.equal(byName.get("task-stop").recheck, "none");
  assert.equal(byName.get("admin-provider").auth, "admin-session");
  assert.equal(byName.get("admin-provider-update").auth, "admin-session");
  assert.deepEqual(ADMIN_BRIDGE_HEADERS, {
    owner: "x-organizer-owner",
    actor: "x-organizer-actor",
    admin: "x-organizer-admin",
  });
  assert.equal(
    [...byName.values()].every((route) =>
      route.browserPath.startsWith("/api/organizer/"),
    ),
    true,
  );
});

test("search requests validate filters and preserve cursor pagination", () => {
  const request = parseSearchRequest({
    query: " beach photos ",
    filters: {
      date: { from: "2018-06-01", to: "2018-08-31", precision: "range" },
      albumIds: [album],
      mediaType: "IMAGE",
    },
    cursor: "opaque-cursor",
    limit: 25,
  });
  assert.equal(request.query, "beach photos");
  assert.equal(request.cursor, "opaque-cursor");
  assert.equal(request.limit, 25);
  assert.deepEqual(request.filters.albumIds, [album]);
  assert.throws(
    () => parseSearchRequest({ query: "beach", limit: 101 }),
    /Invalid limit/,
  );
  assert.throws(
    () => parseSearchRequest({ query: "beach", filters: null }),
    /Invalid search filters/,
  );
  assert.throws(
    () =>
      parseSearchRequest({
        query: "beach",
        filters: { date: { from: "2024-02-30", to: "2024-03-01" } },
      }),
    /Invalid date filter/,
  );
  assert.throws(
    () =>
      parseSearchRequest({
        query: "beach",
        filters: { albumIds: ["not-a-uuid"] },
      }),
    /Invalid albumIds/,
  );
});

test("owner-only evidence requires matching native identities and excludes guests", () => {
  assert.deepEqual(ownerOnlyEvidence(["private"]), []);
  assert.deepEqual(
    ownerOnlyEvidence(["private"], { viewerId: other, assetOwnerId: owner }),
    [],
  );
  assert.deepEqual(
    ownerOnlyEvidence(["private"], { viewerId: owner, assetOwnerId: owner }),
    ["private"],
  );
  assert.deepEqual(
    ownerOnlyEvidence(["private"], {
      viewerId: owner,
      assetOwnerId: owner,
      guest: true,
    }),
    [],
  );
});

test("native visibility requires an identified timeline or archive asset", () => {
  const visible = {
    id: asset,
    visibility: "timeline",
    isTrashed: false,
    isOffline: false,
    deletedAt: null,
  };
  assert.equal(isVisibleNativeAsset(visible), true);
  assert.equal(
    isVisibleNativeAsset({ ...visible, visibility: "archive" }),
    true,
  );
  assert.equal(isVisibleNativeAsset({}), false);
  for (const update of [
    { visibility: "hidden" },
    { visibility: "locked" },
    { isTrashed: true },
    { isOffline: true },
    { deletedAt: "2026-09-05T00:00:00.000Z" },
    { id: "not-a-uuid" },
  ])
    assert.equal(isVisibleNativeAsset({ ...visible, ...update }), false);
});

test("suggestion mutations carry both revisions and an explicit review flag", () => {
  assert.deepEqual(
    parseSuggestionMutationRequest({
      expectedRevision: "4",
      expectedEvidenceRevision: "sha256:abc",
      reviewed: true,
    }),
    {
      expectedRevision: "4",
      expectedEvidenceRevision: "sha256:abc",
      reviewed: true,
    },
  );
  assert.throws(
    () => parseSuggestionMutationRequest({ expectedRevision: "4" }),
    /expected evidence revision/,
  );
  assert.throws(
    () =>
      parseSuggestionMutationRequest({
        expectedRevision: "4",
        expectedEvidenceRevision: "abc",
        reviewed: "yes",
      }),
    /review flag/,
  );
});

test("Keeper context and cards are bounded typed data", () => {
  const context = parseKeeperContext({
    currentAssetId: asset,
    selectedAssetIds: [asset],
    album: { id: album, title: "Birthday" },
    search: { query: "birthday", filters: {} },
  });
  assert.equal(context.album.id, album);
  assert.deepEqual(
    parseKeeperMessageRequest({
      content: "Show these",
      context,
      assetIds: [asset],
    }).assetIds,
    [asset],
  );
  assert.deepEqual(CARD_TYPES, ["photo_group", "proposed_change", "task"]);
  const cards = parseApprovedKeeperCards([
    {
      type: "photo_group",
      id: "group-1",
      title: "Birthday",
      assetIds: [asset],
      reason: "same event",
    },
    {
      type: "proposed_change",
      id: "change-1",
      title: "Description",
      suggestionId: suggestion,
      assetId: asset,
      before: { description: null },
      after: { description: "Birthday" },
    },
    {
      type: "task",
      id: "task-1",
      title: "Analysis",
      taskId: task,
      status: "paused",
      counts: { discovered: 1, analyzed: 0 },
    },
  ]);
  assert.equal(cards.length, 3);
  assert.throws(
    () => parseKeeperContext({ currentAssetId: "not-a-uuid" }),
    /current asset/,
  );
  assert.throws(
    () =>
      parseApprovedKeeperCards([
        {
          type: "photo_group",
          id: "group-1",
          title: "Bad",
          assetIds: [asset],
          code: "alert(1)",
        },
      ]),
    /executable UI/,
  );
  assert.throws(
    () =>
      parseApprovedKeeperCards([{ type: "unknown", id: "one", title: "Bad" }]),
    /Unknown Keeper card type/,
  );
});

test("provider writes accept a key only as input and public status is a strict redacted DTO", () => {
  assert.deepEqual(
    parseProviderSettingsWrite({
      mode: "direct",
      textEndpoint: "https://api.example.test/v1",
      reasoningEffort: "xhigh",
      key: "write-only",
      dailyLimit: 10,
    }).mode,
    "direct",
  );
  assert.throws(
    () => parseProviderSettingsWrite({ reasoningEffort: "turbo" }),
    /reasoningEffort/,
  );
  assert.throws(
    () =>
      parseProviderSettingsWrite({ mode: "direct", visionTransport: "mcp" }),
    /HTTP vision transport/,
  );
  assert.throws(
    () =>
      parseProviderSettingsWrite({
        textEndpoint: "https://user:password@api.example.test/v1",
      }),
    /textEndpoint/,
  );
  assert.throws(
    () =>
      parseProviderSettingsWrite({
        textEndpoint: "https://api.example.test/v1?token=secret",
      }),
    /textEndpoint/,
  );
  const status = {
    mode: "direct",
    text: {
      endpoint: "https://api.example.test/v1",
      model: "model",
      configured: true,
      failure: null,
    },
    vision: {
      endpoint: "https://api.example.test/v1",
      model: "model",
      transport: "http",
      configured: true,
      failure: null,
    },
    source: "saved",
    dailyLimit: 10,
    providerSlots: 2,
  };
  assert.equal(assertPublicProviderStatus(status), status);
  assert.throws(
    () => assertPublicProviderStatus({ ...status, api_key: "secret" }),
    /provider status/,
  );
  assert.throws(
    () =>
      assertPublicProviderStatus({
        ...status,
        text: { ...status.text, authorization: "secret" },
      }),
    /Invalid provider/,
  );
});
