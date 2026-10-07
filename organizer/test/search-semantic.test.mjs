import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SearchService } from "../src/search.mjs";

// buildCandidates receives the engine's owner object, not a bare id:
// authorizeCachedCandidate compares asset.ownerId with owner.id.
const OWNER = { id: randomUUID() };
const PARTNER = randomUUID();

const asset = (id, ownerId, extra = {}) => ({
  id,
  ownerId,
  type: "IMAGE",
  visibility: "timeline",
  isTrashed: false,
  isOffline: false,
  deletedAt: null,
  isFavorite: false,
  originalFileName: `${id}.jpg`,
  fileCreatedAt: "2023-07-01T10:00:00.000Z",
  createdAt: "2023-07-02T10:00:00.000Z",
  exifInfo: {},
  ...extra,
});

const DIM = 4;
const axis = (index) => Array.from({ length: DIM }, (_, position) => (position === index ? 1 : 0));

function service(nativeAssets = [], authorized = new Map(), { apiCalls = { count: 0 } } = {}) {
  const engine = {
    api: async (owner, path) => {
      apiCalls.count++;
      const id = /^\/assets\/(.+)$/.exec(path)?.[1];
      if (!id) throw Error(`Unexpected native call ${path}`);
      const found = authorized.get(id);
      if (!found) throw Error("Immich /assets/ HTTP 404");
      return found;
    },
  };
  return {
    apiCalls,
    service: new SearchService({
      sql: null,
      engine,
      config: { embedding: { model: "embeddinggemma-2", minSimilarity: 0.62 } },
    }),
    native: { smart: nativeAssets, metadata: [], smartAvailable: true },
  };
}

test("a semantic-only match is authorized natively and admitted with its own evidence tag", async () => {
  const id = randomUUID();
  const authorized = new Map([[id, asset(id, OWNER.id)]]);
  const { service: search, native } = service([asset(randomUUID(), OWNER.id)], authorized);
  const candidates = await search.buildCandidates(OWNER, "sunset over water", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: [
      { id, vector: axis(0) }, // similarity 1.0 → top score band
      { id: randomUUID(), vector: axis(1) }, // orthogonal → below threshold, never authorized
    ],
  });
  const semantic = candidates.find((candidate) => candidate.assetId === id);
  assert.ok(semantic, "semantic-only candidate is present");
  assert.equal(semantic.matchedBy.join(","), "semantic");
  assert.equal(semantic.ownerId, OWNER.id);
  assert.ok(semantic.score > 0.9, `strong match scores high, got ${semantic.score}`);
  assert.equal(candidates.length, 2);
});

test("below-threshold similarity never creates a candidate or spends a native call", async () => {
  const id = randomUUID();
  const { service: search, native, apiCalls } = service([], new Map([[id, asset(id, OWNER.id)]]));
  const candidates = await search.buildCandidates(OWNER, "query", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: [{ id, vector: axis(1) }],
  });
  assert.equal(candidates.length, 0);
  assert.equal(apiCalls.count, 0);
});

test("an existing native candidate is boosted and tagged, never demoted", async () => {
  const id = randomUUID();
  const nativeAsset = asset(id, OWNER.id, { originalFileName: "unrelated.jpg" });
  const { service: search, native } = service([nativeAsset], new Map());
  const candidates = await search.buildCandidates(OWNER, "red kayak", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: [{ id, vector: axis(0) }],
  });
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].matchedBy.sort(), ["native", "semantic"]);
  assert.ok(candidates[0].score > 0.75, `boosted above the native band, got ${candidates[0].score}`);
});

test("semantic evidence cannot promote a partner-owned candidate", async () => {
  const partnerId = randomUUID();
  const nativeAsset = asset(partnerId, PARTNER, { originalFileName: "shared.jpg" });
  const { service: search, native } = service([nativeAsset], new Map([[partnerId, nativeAsset]]));
  const candidates = await search.buildCandidates(OWNER, "shared photo", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: [{ id: partnerId, vector: axis(0) }],
  });
  // The native smart candidate survives exactly as it was; no semantic boost
  // and no second, owner-owned clone appears.
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].assetId, partnerId);
  assert.equal(candidates[0].matchedBy.join(","), "native");
  assert.ok(!candidates[0].semanticMatch, "partner candidate carries no semantic flag");
});

test("failed or denied authorization drops the semantic-only candidate", async () => {
  const missing = randomUUID();
  const denied = randomUUID();
  const authorized = new Map([[denied, asset(denied, PARTNER)]]);
  const { service: search, native } = service([], authorized);
  const candidates = await search.buildCandidates(OWNER, "hidden gems", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: [
      { id: missing, vector: axis(0) },
      { id: denied, vector: axis(0) },
    ],
  });
  assert.equal(candidates.length, 0);
});

test("semantic-only authorization is bounded by the admission limit", async () => {
  const aligned = Array.from({ length: 30 }, () => {
    const id = randomUUID();
    return { id, vector: axis(0) };
  });
  const authorized = new Map(aligned.map((row) => [row.id, asset(row.id, OWNER.id)]));
  const { service: search, native, apiCalls } = service([], authorized);
  const candidates = await search.buildCandidates(OWNER, "burst of similar photos", {}, native, [], {
    queryVector: axis(0),
    minSimilarity: 0.62,
    rows: aligned,
  });
  assert.equal(candidates.length, 24);
  assert.equal(apiCalls.count, 24);
});

test("without semantic input the previous candidate set is unchanged", async () => {
  const id = randomUUID();
  const { service: search, native } = service([asset(id, OWNER.id)], new Map());
  const candidates = await search.buildCandidates(OWNER, "beach", {}, native, []);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].matchedBy.join(","), "native");
});
