import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  decodeSearchCursor,
  deterministicInterpretation,
  encodeSearchCursor,
  normalizedSearchIdentity,
  SearchError,
  SearchService,
} from "../src/search.mjs";

const owner = "00000000-0000-4000-8000-000000000001";
const partner = "00000000-0000-4000-8000-000000000002";

function asset(id, ownerId, index, overrides = {}) {
  return {
    id,
    ownerId,
    type: "IMAGE",
    visibility: "timeline",
    isTrashed: false,
    isOffline: false,
    deletedAt: null,
    originalFileName: `beach-${index}.jpg`,
    createdAt: `2018-08-${String((index % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
    fileCreatedAt: `2018-08-${String((index % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
    exifInfo: { description: "sunny beach" },
    ...overrides,
  };
}

async function probeTerms(query, filters) {
  const probes = [];
  const service = new SearchService({ engine: { api: async (_owner, _path, body) => {
    probes.push(body);
    return { assets: { items: [], nextPage: null } };
  } } });
  await service.nativeSearch({ id: owner }, query, filters);
  return [...new Set(probes.flatMap((body) => [body.originalFileName, body.description, body.ocr]).filter(Boolean))];
}

test("whole-library candidate assembly is beyond the pilot cap and deduplicated", async () => {
  const service = new SearchService();
  const nativeAssets = Array.from({ length: 220 }, (_, index) =>
    asset(randomUUID(), owner, index),
  );
  const duplicate = nativeAssets[219];
  const hidden = asset(randomUUID(), owner, 221, { visibility: "hidden" });
  const candidates = await service.buildCandidates(
    { id: owner },
    "beach photos from summer 2018",
    { date: { from: "2018-06-01", to: "2018-08-31", precision: "range" }, mediaType: "IMAGE" },
    { metadata: [...nativeAssets, duplicate, hidden], smart: [], smartAvailable: false },
    [],
  );
  assert.equal(candidates.length, 220);
  assert.equal(new Set(candidates.map(({ assetId }) => assetId)).size, 220);
  assert.equal(candidates.some(({ assetId }) => assetId === hidden.id), false);
  assert.equal(candidates.some(({ assetId }) => assetId === nativeAssets[219].id), true);
});

test("cached evidence improves only a proven owner candidate and never a partner rank", async () => {
  const service = new SearchService({ engine: { api: async () => null } });
  const ownAsset = asset(randomUUID(), owner, 1, { originalFileName: "family.jpg" });
  const partnerAsset = asset(randomUUID(), partner, 2, { originalFileName: "shared.jpg" });
  const cached = [
    {
      id: ownAsset.id,
      owner,
      snapshot: { ownerId: owner, originalFileName: ownAsset.originalFileName },
      provenance: {},
      result: { caption: "birthday at the beach", evidence: [] },
      revision: 4,
    },
    // A malformed cross-owner cache row must not change a partner candidate.
    {
      id: partnerAsset.id,
      owner,
      snapshot: { ownerId: owner, originalFileName: partnerAsset.originalFileName },
      provenance: {},
      result: { caption: "private owner-only beach evidence", evidence: [] },
      revision: 9,
    },
  ];
  const candidates = await service.buildCandidates(
    { id: owner },
    "birthday beach",
    {},
    { metadata: [partnerAsset, ownAsset], smart: [], smartAvailable: false },
    cached,
  );
  const ownCandidate = candidates.find(({ assetId }) => assetId === ownAsset.id);
  const partnerCandidate = candidates.find(({ assetId }) => assetId === partnerAsset.id);
  assert.deepEqual(ownCandidate.matchedBy, ["native", "organizer"]);
  assert.deepEqual(partnerCandidate.matchedBy, ["native"]);
  assert.equal(partnerCandidate.score, 0.625);
});

test("owner cache text can admit a native-authorized asset when metadata has no lexical match", async () => {
  const cachedOnly = asset(randomUUID(), owner, 3, {
    originalFileName: "IMG_0003.jpg",
    exifInfo: { description: "" },
  });
  let nativeLookups = 0;
  const service = new SearchService({ engine: { api: async (_owner, path) => {
    nativeLookups++;
    assert.equal(path, `/assets/${cachedOnly.id}`);
    return cachedOnly;
  } } });
  const candidates = await service.buildCandidates(
    { id: owner },
    "birthday",
    {},
    { metadata: [], smart: [], smartAvailable: false },
    [{
      id: cachedOnly.id,
      owner,
      snapshot: { ownerId: owner, originalFileName: cachedOnly.originalFileName },
      provenance: {},
      result: { caption: "birthday celebration", evidence: [] },
      revision: 3,
    }],
  );
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].matchedBy, ["native", "organizer"]);
  assert.equal(nativeLookups, 1);
});

test("cache-only album candidates are admitted only by a native ID plus album facet query", async () => {
  const albumId = randomUUID();
  const cachedOnly = asset(randomUUID(), owner, 4, {
    originalFileName: "IMG_0004.jpg",
    exifInfo: { description: "" },
  });
  let checked;
  const service = new SearchService({ engine: { api: async (_owner, path, body) => {
    checked = { path, body };
    return { assets: { items: [cachedOnly], nextPage: null } };
  } } });
  const candidates = await service.buildCandidates(
    { id: owner },
    "birthday",
    { albumIds: [albumId] },
    { metadata: [], smart: [], smartAvailable: false },
    [{
      id: cachedOnly.id,
      owner,
      snapshot: { ownerId: owner, originalFileName: cachedOnly.originalFileName },
      provenance: {},
      result: { caption: "birthday celebration", evidence: [] },
      revision: 3,
    }],
  );
  assert.equal(candidates.length, 1);
  assert.equal(checked.path, "/search/metadata");
  assert.equal(checked.body.id, cachedOnly.id);
  assert.equal(checked.body.withExif, false, "facet authorization skips the EXIF join without a location filter");
  assert.deepEqual(checked.body.albumIds, [albumId]);
});

test("native OCR hits retain their native match reason even when OCR is omitted from the asset summary", async () => {
  const ocrAsset = asset(randomUUID(), owner, 5, {
    originalFileName: "IMG_0005.jpg",
    exifInfo: { description: "" },
  });
  const service = new SearchService();
  const candidates = await service.buildCandidates(
    { id: owner },
    "receipt",
    {},
    { metadata: [{ asset: ocrAsset, nativeMatch: true }], smart: [], smartAvailable: false },
    [],
  );
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].matchedBy, ["native"]);
});

test("cursor is opaque, identity-bound, and rejects malformed encodings", () => {
  const searchId = randomUUID();
  const identity = normalizedSearchIdentity("beach", {});
  const candidate = { assetId: randomUUID(), score: 0.8, captureAt: "2018-08-01T00:00:00.000Z", createdAt: "2018-08-02T00:00:00.000Z" };
  const cursor = encodeSearchCursor({ searchId, identity, position: 12, candidate });
  const decoded = decodeSearchCursor(cursor);
  assert.equal(decoded.s, searchId);
  assert.equal(decoded.n, identity);
  assert.equal(decoded.p, 12);
  assert.throws(() => decodeSearchCursor(`${cursor}!`), SearchError);
});

test("deterministic interpretation supplies useful date and media filters without a provider", () => {
  const interpretation = deterministicInterpretation("beach photos from summer 2018", {});
  assert.deepEqual(interpretation.filters.date, {
    from: "2018-06-01",
    to: "2018-08-31",
    precision: "range",
  });
  assert.equal(interpretation.filters.mediaType, "IMAGE");
  assert.equal(interpretation.confidence, "medium");
});

test("deterministic interpretation does not invent a one-month winter range", () => {
  const interpretation = deterministicInterpretation("winter 2018", {});
  assert.equal(interpretation.filters.date, undefined);
});

test("a location filter makes filename and OCR candidate probes request EXIF", async () => {
  const probes = [];
  const service = new SearchService({ engine: { api: async (_owner, _path, body) => {
    probes.push(body);
    return { assets: { items: [], nextPage: null } };
  } } });
  await service.nativeSearch({ id: owner }, "beach", { location: "lisbon" });
  assert.equal(probes.some((body) => body.withStacked === false), false,
    "the blanket stacked exclusion must stay removed so visible stack primaries survive");
  const byTerm = (key) => probes.filter((body) => body[key] === "beach");
  for (const key of ["originalFileName", "description", "ocr"]) {
    assert.equal(byTerm(key).length, 1, `one ${key} probe per token`);
    assert.equal(byTerm(key)[0].withExif, true, `the ${key} probe must carry EXIF under a location filter`);
  }
});

test("filename and OCR probes skip the EXIF join without a location filter", async () => {
  const probes = [];
  const service = new SearchService({ engine: { api: async (_owner, _path, body) => {
    probes.push(body);
    return { assets: { items: [], nextPage: null } };
  } } });
  await service.nativeSearch({ id: owner }, "beach", {});
  const byTerm = (key) => probes.filter((body) => body[key] === "beach");
  assert.equal(byTerm("originalFileName")[0].withExif, false);
  assert.equal(byTerm("ocr")[0].withExif, false);
  assert.equal(byTerm("description")[0].withExif, true);
});

test("album facet authorization requests EXIF when a location filter is active", async () => {
  const albumId = randomUUID();
  const cachedOnly = asset(randomUUID(), owner, 6, {
    originalFileName: "IMG_0006.jpg",
    exifInfo: { description: "", city: "Lisbon", country: "Portugal" },
  });
  let checked;
  const service = new SearchService({ engine: { api: async (_owner, path, body) => {
    checked = { path, body };
    const item = body.withExif === false ? { ...cachedOnly, exifInfo: undefined } : cachedOnly;
    return { assets: { items: [item], nextPage: null } };
  } } });
  const candidates = await service.buildCandidates(
    { id: owner },
    "birthday",
    { albumIds: [albumId], location: "lisbon" },
    { metadata: [], smart: [], smartAvailable: false },
    [{
      id: cachedOnly.id,
      owner,
      snapshot: { ownerId: owner, originalFileName: cachedOnly.originalFileName },
      provenance: {},
      result: { caption: "birthday celebration", evidence: [] },
      revision: 3,
    }],
  );
  assert.equal(checked.path, "/search/metadata");
  assert.equal(checked.body.withExif, true, "the facet probe must hydrate EXIF for the location check");
  assert.equal(candidates.length, 1, "a facet-only match with a valid location must survive");
  assert.deepEqual(candidates[0].matchedBy, ["native", "organizer"]);
});

test("visible stack primaries stay searchable and hidden companions stay excluded", async () => {
  const stackId = randomUUID();
  const primaryId = randomUUID();
  const companionId = randomUUID();
  const primary = asset(primaryId, owner, 7, {
    originalFileName: "stackshot-primary.jpg",
    stack: { id: stackId, primaryAssetId: primaryId, assetCount: 2 },
  });
  const companion = asset(companionId, owner, 8, {
    originalFileName: "stackshot-child.jpg",
    stack: { id: stackId, primaryAssetId: primaryId, assetCount: 2 },
  });
  const service = new SearchService({ engine: { api: async (_owner, path) =>
    path === `/assets/${companionId}` ? companion : primary } });
  const candidates = await service.buildCandidates(
    { id: owner },
    "stackshot",
    {},
    { metadata: [{ asset: primary, nativeMatch: true }, { asset: companion, nativeMatch: true }], smart: [], smartAvailable: false },
    [{
      id: companionId,
      owner,
      snapshot: { ownerId: owner, originalFileName: companion.originalFileName },
      provenance: {},
      result: { caption: "stackshot child evidence", evidence: [] },
      revision: 2,
    }],
  );
  const ids = candidates.map(({ assetId }) => assetId);
  assert.equal(ids.includes(primaryId), true, "a visible stack primary must survive candidate assembly");
  assert.equal(ids.includes(companionId), false, "a hidden companion must be excluded even through asset-detail authorization");
});

test("an unconsumed season stays a lexical term under an explicit year range", async () => {
  const explicitYear = { date: { from: "2018-01-01", to: "2018-12-31", precision: "year" } };
  const winter = deterministicInterpretation("winter 2018", explicitYear);
  assert.deepEqual(winter.filters.date, { from: "2018-01-01", to: "2018-12-31", precision: "year" });
  const winterTerms = await probeTerms("winter 2018", winter.filters);
  assert.equal(winterTerms.includes("winter"), true, "'winter' must stay a lexical term");
  assert.equal(winterTerms.includes("2018"), false, "the explicit year is consumed by the date range");
  const summerTerms = await probeTerms("summer 2018", deterministicInterpretation("summer 2018", explicitYear).filters);
  assert.equal(summerTerms.includes("summer"), true, "a season outside the explicit range stays searchable");
  assert.equal(summerTerms.includes("2018"), false);
});

test("an inferred season range consumes the season token", async () => {
  const interpretation = deterministicInterpretation("summer 2018", {});
  assert.deepEqual(interpretation.filters.date, { from: "2018-06-01", to: "2018-08-31", precision: "range" });
  const terms = await probeTerms("summer 2018", interpretation.filters);
  assert.equal(terms.length, 0, "an inferred season range leaves no lexical probe terms");
});

test("loadSnapshot enforces the seven-day retention window", async () => {
  const searchId = randomUUID();
  const expired = new SearchService({
    sql: () => Promise.resolve([{ id: searchId, owner, created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) }]),
  });
  await assert.rejects(
    () => expired.loadSnapshot({ id: owner }, searchId),
    (error) => error instanceof SearchError && error.code === "expired_cursor" && error.status === 400,
  );
  const expiredString = new SearchService({
    sql: () => Promise.resolve([{ id: searchId, owner, created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() }]),
  });
  await assert.rejects(
    () => expiredString.loadSnapshot({ id: owner }, searchId),
    (error) => error instanceof SearchError && error.code === "expired_cursor",
  );
  const fresh = new SearchService({ sql: () => Promise.resolve([{ id: searchId, owner, created_at: new Date() }]) });
  assert.equal((await fresh.loadSnapshot({ id: owner }, searchId)).id, searchId);
  const missing = new SearchService({ sql: () => Promise.resolve([]) });
  await assert.rejects(
    () => missing.loadSnapshot({ id: owner }, searchId),
    (error) => error instanceof SearchError && error.code === "search_not_found" && error.status === 404,
  );
});
