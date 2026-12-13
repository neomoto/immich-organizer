/**
 * Local contracts for the family-library API.
 *
 * This module is deliberately independent from the worker HTTP handler. The
 * later search, suggestion, task, Keeper, and provider work can use these
 * guards while it is being implemented without making an unimplemented route
 * look available.
 */

export const FAMILY_API_VERSION = "family.v1";
export const PAGE_LIMITS = Object.freeze({ default: 50, max: 100 });
export const ADMIN_BRIDGE_HEADERS = Object.freeze({
  owner: "x-organizer-owner",
  actor: "x-organizer-actor",
  admin: "x-organizer-admin",
});

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const fail = (message) => {
  throw new TypeError(message);
};
const text = (value, name, max, { required = true } = {}) => {
  if (value === undefined && !required) return undefined;
  if (
    typeof value !== "string" ||
    (required && !value.trim()) ||
    value.length > max
  ) {
    fail(`Invalid ${name}`);
  }
  return value;
};
const uuid = (value, name) => {
  if (typeof value !== "string" || !UUID.test(value)) fail(`Invalid ${name}`);
  return value;
};
const validDate = (value) => {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().startsWith(`${value}T`)
  );
};
const arrayOfUuids = (value, name, max) => {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    value.some((item) => !UUID.test(item))
  ) {
    fail(`Invalid ${name}`);
  }
  return value;
};
const allowedKeys = (value, keys, name) => {
  if (!object(value) || Object.keys(value).some((key) => !keys.includes(key)))
    fail(`Invalid ${name}`);
};

/**
 * Browser routes are authenticated by the native Immich bridge. `workerPath`
 * is the private worker path after the bridge has verified the session.
 */
export const ORGANIZER_BRIDGE_ROUTES = Object.freeze([
  Object.freeze({
    name: "search",
    method: "POST",
    browserPath: "/api/organizer/search",
    workerPath: "/search",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "suggestions",
    method: "GET",
    browserPath: "/api/organizer/suggestions",
    workerPath: "/suggestions",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "suggestion",
    method: "GET",
    browserPath: "/api/organizer/suggestions/:id",
    workerPath: "/suggestions/:id",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "suggestion-accept",
    method: "POST",
    browserPath: "/api/organizer/suggestions/:id/accept",
    workerPath: "/suggestions/:id/accept",
    auth: "session",
    recheck: "asset-update",
  }),
  Object.freeze({
    name: "suggestion-dismiss",
    method: "POST",
    browserPath: "/api/organizer/suggestions/:id/dismiss",
    workerPath: "/suggestions/:id/dismiss",
    auth: "session",
    recheck: "asset-update",
  }),
  Object.freeze({
    name: "activity",
    method: "GET",
    browserPath: "/api/organizer/activity",
    workerPath: "/activity",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "task",
    method: "GET",
    browserPath: "/api/organizer/tasks/:id",
    workerPath: "/tasks/:id",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "task-assets",
    method: "GET",
    browserPath: "/api/organizer/tasks/:id/assets",
    workerPath: "/tasks/:id/assets",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "task-pause",
    method: "POST",
    browserPath: "/api/organizer/tasks/:id/pause",
    workerPath: "/tasks/:id/pause",
    auth: "session",
    recheck: "none",
  }),
  Object.freeze({
    name: "task-resume",
    method: "POST",
    browserPath: "/api/organizer/tasks/:id/resume",
    workerPath: "/tasks/:id/resume",
    auth: "session",
    recheck: "none",
  }),
  Object.freeze({
    name: "task-create",
    method: "POST",
    browserPath: "/api/organizer/tasks",
    workerPath: "/tasks",
    auth: "session",
    recheck: "asset-read",
  }),
  Object.freeze({
    name: "task-retry",
    method: "POST",
    browserPath: "/api/organizer/tasks/:id/retry",
    workerPath: "/tasks/:id/retry",
    auth: "session",
    recheck: "none",
  }),
  Object.freeze({
    name: "task-stop",
    method: "POST",
    browserPath: "/api/organizer/tasks/:id/stop",
    workerPath: "/tasks/:id/stop",
    auth: "session",
    recheck: "none",
  }),
  Object.freeze({
    name: "admin-provider",
    method: "GET",
    browserPath: "/api/organizer/admin/provider",
    workerPath: "/admin/provider",
    auth: "admin-session",
    recheck: "none",
  }),
  Object.freeze({
    name: "admin-provider-update",
    method: "PUT",
    browserPath: "/api/organizer/admin/provider",
    workerPath: "/admin/provider",
    auth: "admin-session",
    recheck: "none",
  }),
  Object.freeze({
    name: "admin-provider-test",
    method: "POST",
    browserPath: "/api/organizer/admin/provider/test",
    workerPath: "/admin/provider/test",
    auth: "admin-session",
    recheck: "none",
  }),
  Object.freeze({
    name: "admin-provider-reset",
    method: "POST",
    browserPath: "/api/organizer/admin/provider/reset",
    workerPath: "/admin/provider/reset",
    auth: "admin-session",
    recheck: "none",
  }),
]);

export function parsePage(
  input = {},
  { defaultLimit = PAGE_LIMITS.default, maxLimit = PAGE_LIMITS.max } = {},
) {
  if (!object(input)) fail("Expected an object for pagination");
  allowedKeys(input, ["cursor", "limit"], "pagination");
  const cursor =
    input.cursor === undefined || input.cursor === null
      ? null
      : text(input.cursor, "cursor", 512);
  const limit = input.limit === undefined ? defaultLimit : Number(input.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxLimit)
    fail("Invalid limit");
  return { cursor, limit };
}

const SEARCH_FILTER_KEYS = [
  "date",
  "location",
  "albumIds",
  "personIds",
  "tagIds",
  "mediaType",
  "favorite",
  "archived",
];
const SEARCH_MEDIA_TYPES = ["IMAGE", "VIDEO"];
const SEARCH_PRECISIONS = ["day", "month", "year", "range"];

function parseDateRange(value) {
  if (!object(value)) fail("Invalid date filter");
  allowedKeys(value, ["from", "to", "precision"], "date filter");
  for (const key of ["from", "to"]) {
    if (!validDate(value[key])) fail("Invalid date filter");
  }
  if (value.to < value.from) fail("Invalid date filter");
  if (
    value.precision !== undefined &&
    !SEARCH_PRECISIONS.includes(value.precision)
  )
    fail("Invalid date filter");
  return {
    from: value.from,
    to: value.to,
    ...(value.precision ? { precision: value.precision } : {}),
  };
}

export function parseSearchFilters(value = {}) {
  if (!object(value)) fail("Invalid search filters");
  allowedKeys(value, SEARCH_FILTER_KEYS, "search filters");
  const result = {};
  if (value.date !== undefined) result.date = parseDateRange(value.date);
  if (value.location !== undefined)
    result.location = text(value.location, "location filter", 200);
  for (const key of ["albumIds", "personIds", "tagIds"]) {
    if (value[key] !== undefined)
      result[key] = arrayOfUuids(value[key], key, 100);
  }
  if (value.mediaType !== undefined) {
    if (!SEARCH_MEDIA_TYPES.includes(value.mediaType))
      fail("Invalid media type filter");
    result.mediaType = value.mediaType;
  }
  for (const key of ["favorite", "archived"]) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== "boolean") fail(`Invalid ${key} filter`);
      result[key] = value[key];
    }
  }
  return result;
}

export function parseSearchRequest(value) {
  if (!object(value)) fail("Invalid search request");
  allowedKeys(
    value,
    ["query", "filters", "cursor", "limit", "searchId"],
    "search request",
  );
  const query = text(value.query, "search query", 500);
  const page = parsePage({ cursor: value.cursor, limit: value.limit });
  const filters = parseSearchFilters(
    value.filters === undefined ? {} : value.filters,
  );
  if (value.searchId !== undefined) uuid(value.searchId, "search ID");
  return {
    query: query.trim(),
    filters,
    ...page,
    ...(value.searchId ? { searchId: value.searchId } : {}),
  };
}

export const SUGGESTION_KINDS = Object.freeze([
  "description",
  "date",
  "location",
  "tag",
  "album",
  "cleanup",
  "share",
]);
export const SUGGESTION_STATUSES = Object.freeze([
  "pending",
  "accepted",
  "dismissed",
  "stale",
]);
export const SUGGESTION_CONFLICTS = Object.freeze([
  "stale_revision",
  "evidence_changed",
  "locked",
  "value_changed",
  "access_revoked",
  "already_resolved",
  "review_required",
]);

export function parseSuggestionMutationRequest(value) {
  if (!object(value)) fail("Invalid suggestion mutation");
  allowedKeys(
    value,
    ["expectedRevision", "expectedEvidenceRevision", "reviewed"],
    "suggestion mutation",
  );
  const expectedRevision = text(
    value.expectedRevision,
    "expected revision",
    80,
  );
  const expectedEvidenceRevision = text(
    value.expectedEvidenceRevision,
    "expected evidence revision",
    128,
  );
  if (value.reviewed !== undefined && typeof value.reviewed !== "boolean")
    fail("Invalid review flag");
  return {
    expectedRevision,
    expectedEvidenceRevision,
    ...(value.reviewed === undefined ? {} : { reviewed: value.reviewed }),
  };
}

const CONTEXT_KEYS = ["currentAssetId", "selectedAssetIds", "album", "search"];

export function parseKeeperContext(value) {
  if (value === undefined || value === null) return undefined;
  if (!object(value)) fail("Invalid Keeper context");
  allowedKeys(value, CONTEXT_KEYS, "Keeper context");
  const result = {};
  if (value.currentAssetId !== undefined)
    result.currentAssetId = uuid(value.currentAssetId, "current asset");
  if (value.selectedAssetIds !== undefined)
    result.selectedAssetIds = arrayOfUuids(
      value.selectedAssetIds,
      "selected assets",
      1000,
    );
  if (value.album !== undefined) {
    if (!object(value.album)) fail("Invalid Keeper album context");
    allowedKeys(value.album, ["id", "title"], "Keeper album context");
    result.album = {
      id: uuid(value.album.id, "album"),
      ...(value.album.title === undefined
        ? {}
        : { title: text(value.album.title, "album title", 200) }),
    };
  }
  if (value.search !== undefined) {
    if (!object(value.search)) fail("Invalid Keeper search context");
    allowedKeys(
      value.search,
      ["searchId", "query", "filters"],
      "Keeper search context",
    );
    result.search = {
      ...(value.search.searchId === undefined
        ? {}
        : { searchId: uuid(value.search.searchId, "search") }),
      ...(value.search.query === undefined
        ? {}
        : { query: text(value.search.query, "search query", 500) }),
      ...(value.search.filters === undefined
        ? {}
        : { filters: parseSearchFilters(value.search.filters) }),
    };
  }
  return result;
}

export function parseKeeperMessageRequest(value) {
  if (!object(value)) fail("Invalid Keeper message");
  allowedKeys(
    value,
    ["content", "assetIds", "context", "options"],
    "Keeper message",
  );
  const content = text(value.content, "Keeper message", 32_000);
  const assetIds =
    value.assetIds === undefined
      ? []
      : arrayOfUuids(value.assetIds, "Keeper assets", 1000);
  if (value.options !== undefined && !object(value.options))
    fail("Invalid Keeper options");
  return {
    content,
    assetIds,
    ...(value.context === undefined
      ? {}
      : { context: parseKeeperContext(value.context) }),
    ...(value.options === undefined ? {} : { options: value.options }),
  };
}

export const CARD_TYPES = Object.freeze([
  "photo_group",
  "proposed_change",
  "task",
]);
const CARD_COMMON = ["type", "id", "title"];
const CARD_FORBIDDEN_KEYS = [
  "component",
  "componentName",
  "html",
  "script",
  "code",
  "render",
  "handler",
  "onClick",
];
const SUGGESTION_VALUE_KEYS = [
  "description",
  "dateTimeOriginal",
  "latitude",
  "longitude",
  "tagIds",
  "albumId",
];

function parseSuggestionValues(value, name) {
  if (!object(value)) fail(`Invalid ${name}`);
  allowedKeys(value, SUGGESTION_VALUE_KEYS, name);
  for (const key of ["description", "dateTimeOriginal"]) {
    if (value[key] !== undefined && value[key] !== null)
      text(value[key], `${name} ${key}`, 10_000);
  }
  for (const key of ["latitude", "longitude"]) {
    if (
      value[key] !== undefined &&
      value[key] !== null &&
      (typeof value[key] !== "number" || !Number.isFinite(value[key]))
    )
      fail(`Invalid ${name} ${key}`);
  }
  if (value.tagIds !== undefined)
    arrayOfUuids(value.tagIds, `${name} tags`, 100);
  if (value.albumId !== undefined && value.albumId !== null)
    uuid(value.albumId, `${name} album`);
  return value;
}

function checkCardCommon(card) {
  if (!object(card)) fail("Invalid Keeper card");
  if (CARD_FORBIDDEN_KEYS.some((key) => own(card, key)))
    fail("Keeper cards cannot contain executable UI fields");
  for (const key of CARD_COMMON) {
    if (!own(card, key)) fail("Invalid Keeper card");
  }
  text(card.id, "card ID", 120);
  text(card.title, "card title", 200);
}

export function parseApprovedKeeperCards(cards) {
  if (!Array.isArray(cards) || cards.length > 20) fail("Invalid Keeper cards");
  return cards.map((card) => {
    checkCardCommon(card);
    if (!CARD_TYPES.includes(card.type)) fail("Unknown Keeper card type");
    if (card.type === "photo_group") {
      allowedKeys(
        card,
        [...CARD_COMMON, "assetIds", "reason"],
        "photo group card",
      );
      const assetIds = arrayOfUuids(card.assetIds, "photo group assets", 1000);
      return {
        type: card.type,
        id: card.id,
        title: card.title,
        assetIds,
        ...(card.reason === undefined
          ? {}
          : { reason: text(card.reason, "photo group reason", 1000) }),
      };
    }
    if (card.type === "proposed_change") {
      allowedKeys(
        card,
        [...CARD_COMMON, "suggestionId", "assetId", "before", "after"],
        "proposed change card",
      );
      return {
        type: card.type,
        id: card.id,
        title: card.title,
        suggestionId: uuid(card.suggestionId, "suggestion"),
        assetId: uuid(card.assetId, "asset"),
        before: parseSuggestionValues(
          card.before,
          "proposed change before value",
        ),
        after: parseSuggestionValues(card.after, "proposed change after value"),
      };
    }
    allowedKeys(
      card,
      [...CARD_COMMON, "taskId", "status", "counts"],
      "task card",
    );
    uuid(card.taskId, "task");
    if (
      ![
        "queued",
        "running",
        "waiting",
        "paused",
        "complete",
        "failed",
        "stopped",
      ].includes(card.status)
    )
      fail("Invalid task card status");
    if (
      !object(card.counts) ||
      Object.keys(card.counts).some(
        (key) =>
          !["discovered", "analyzed", "failed", "waiting", "skipped"].includes(
            key,
          ),
      ) ||
      Object.values(card.counts).some(
        (count) => !Number.isSafeInteger(count) || count < 0,
      )
    ) {
      fail("Invalid task card counts");
    }
    return card;
  });
}

export function ownerOnlyEvidence(
  evidence,
  { viewerId, assetOwnerId, guest = false } = {},
) {
  if (
    guest ||
    typeof viewerId !== "string" ||
    typeof assetOwnerId !== "string" ||
    !UUID.test(viewerId) ||
    !UUID.test(assetOwnerId) ||
    viewerId !== assetOwnerId
  )
    return [];
  return Array.isArray(evidence) ? evidence : [];
}

export function isVisibleNativeAsset(asset) {
  return (
    object(asset) &&
    UUID.test(asset.id || "") &&
    ["timeline", "archive"].includes(asset.visibility) &&
    !asset.isTrashed &&
    !asset.isOffline &&
    !asset.deletedAt
  );
}

export const PROVIDER_MODES = Object.freeze(["direct", "zai-coding-plan"]);
export const VISION_TRANSPORTS = Object.freeze(["http", "mcp"]);
export const REASONING_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh"]);
const PROVIDER_WRITE_KEYS = [
  "mode",
  "textEndpoint",
  "textModel",
  "visionTransport",
  "visionEndpoint",
  "visionModel",
  "reasoningEffort",
  "key",
  "dailyLimit",
];

export function parseProviderSettingsWrite(value) {
  if (!object(value)) fail("Invalid provider settings");
  allowedKeys(value, PROVIDER_WRITE_KEYS, "provider settings");
  if (value.mode !== undefined && !PROVIDER_MODES.includes(value.mode))
    fail("Invalid provider mode");
  for (const key of ["textEndpoint", "visionEndpoint"]) {
    if (value[key] !== undefined) {
      let endpoint;
      try {
        endpoint = new URL(value[key]);
      } catch {
        fail(`Invalid ${key}`);
      }
      if (
        !endpoint ||
        !["http:", "https:"].includes(endpoint.protocol) ||
        !endpoint.hostname ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash ||
        value[key].length > 500
      )
        fail(`Invalid ${key}`);
    }
  }
  for (const key of ["textModel", "visionModel"]) {
    if (value[key] !== undefined) text(value[key], key, 200);
  }
  if (
    value.visionTransport !== undefined &&
    !VISION_TRANSPORTS.includes(value.visionTransport)
  )
    fail("Invalid vision transport");
  if (value.reasoningEffort !== undefined && value.reasoningEffort !== null && value.reasoningEffort !== "") {
    if (
      typeof value.reasoningEffort !== "string" ||
      !REASONING_EFFORTS.includes(value.reasoningEffort.trim().toLowerCase())
    )
      fail("Invalid reasoningEffort");
  }
  if (value.mode === "direct" && value.visionTransport === "mcp")
    fail("Direct provider requires HTTP vision transport");
  if (value.mode === "zai-coding-plan" && value.visionTransport === "http")
    fail("Coding Plan requires Vision MCP transport");
  if (
    value.key !== undefined &&
    (typeof value.key !== "string" || value.key.length > 4096)
  )
    fail("Invalid provider key");
  if (
    value.dailyLimit !== undefined &&
    (!Number.isSafeInteger(value.dailyLimit) ||
      value.dailyLimit < 1 ||
      value.dailyLimit > 100_000)
  )
    fail("Invalid daily limit");
  return { ...value };
}

const SECRET_KEYS = new Set([
  "key",
  "apiKey",
  "secret",
  "credential",
  "token",
  "password",
]);
function containsSecret(value) {
  if (Array.isArray(value)) return value.some(containsSecret);
  if (!object(value)) return false;
  return Object.entries(value).some(
    ([key, nested]) => SECRET_KEYS.has(key) || containsSecret(nested),
  );
}

export function assertPublicProviderStatus(value) {
  if (!object(value)) fail("Invalid provider status");
  allowedKeys(
    value,
    [
      "mode",
      "text",
      "vision",
      "reasoningEffort",
      "source",
      "dailyLimit",
      "providerSlots",
      "updatedAt",
    ],
    "provider status",
  );
  if (!["direct", "zai-coding-plan"].includes(value.mode))
    fail("Invalid provider status mode");
  if (!["saved", "environment", "none"].includes(value.source))
    fail("Invalid provider status source");
  if (
    !Number.isSafeInteger(value.dailyLimit) ||
    value.dailyLimit < 1 ||
    value.dailyLimit > 100_000
  )
    fail("Invalid provider status limit");
  if (value.providerSlots !== 2) fail("Invalid provider slot count");
  if (
    value.updatedAt !== undefined &&
    value.updatedAt !== null &&
    typeof value.updatedAt !== "string"
  )
    fail("Invalid provider status timestamp");
  if (!object(value.text)) fail("Invalid provider text status");
  allowedKeys(
    value.text,
    ["endpoint", "model", "configured", "failure"],
    "provider text status",
  );
  if (
    typeof value.text.endpoint !== "string" ||
    typeof value.text.model !== "string" ||
    typeof value.text.configured !== "boolean" ||
    (value.text.failure !== null &&
      value.text.failure !== undefined &&
      typeof value.text.failure !== "string")
  )
    fail("Invalid provider text status");
  if (!object(value.vision)) fail("Invalid provider vision status");
  allowedKeys(
    value.vision,
    ["endpoint", "model", "transport", "configured", "failure"],
    "provider vision status",
  );
  if (
    typeof value.vision.endpoint !== "string" ||
    typeof value.vision.model !== "string" ||
    !["http", "mcp"].includes(value.vision.transport) ||
    typeof value.vision.configured !== "boolean" ||
    (value.vision.failure !== null &&
      value.vision.failure !== undefined &&
      typeof value.vision.failure !== "string")
  )
    fail("Invalid provider vision status");
  if (containsSecret(value)) fail("Provider status contains a secret");
  return value;
}
