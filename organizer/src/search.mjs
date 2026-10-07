import { createHash, randomUUID } from "node:crypto";
import {
  isVisibleNativeAsset,
  ownerOnlyEvidence,
  parseSearchFilters,
  parseSearchRequest,
} from "./contracts.mjs";
import { createProvider } from "./keeper/provider.mjs";
import { cosine, embedText, SEARCH_QUERY_PREFIX } from "./embedding.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_NATIVE_PAGES = 100_000;
const SEARCH_TIMEOUT_MS = 5_000;
const SEMANTIC_AUTHORIZE_LIMIT = 24;
const MAX_SNAPSHOTS = 32;
const SNAPSHOT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const SEARCH_STOP_WORDS = new Set([
  "a", "an", "and", "at", "by", "from", "for", "in", "of", "on", "or", "photo",
  "photos", "picture", "pictures", "the", "to", "with", "image", "images", "video",
  "videos", "my", "me", "show", "find", "please", "this", "that", "during", "year",
]);
const SEASON_WORDS = new Set(["summer", "spring", "winter", "fall", "autumn"]);

export class SearchError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "SearchError";
    this.code = code;
    this.status = status;
  }
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase();
}

function normalizeFilters(filters = {}) {
  const result = {};
  if (filters.date) result.date = { ...filters.date };
  if (filters.location !== undefined) result.location = normalizeText(filters.location);
  for (const key of ["albumIds", "personIds", "tagIds"]) {
    if (filters[key] !== undefined) result[key] = [...filters[key]].sort();
  }
  if (filters.mediaType !== undefined) result.mediaType = filters.mediaType;
  for (const key of ["favorite", "archived"]) {
    if (filters[key] !== undefined) result[key] = filters[key];
  }
  return result;
}

export function normalizedSearchIdentity(query, filters) {
  return createHash("sha256")
    .update(JSON.stringify({ query: normalizeText(query), filters: normalizeFilters(filters) }))
    .digest("hex");
}
function tokens(value, filters = {}) {
  const years = new Set();
  if (filters.date) {
    years.add(String(filters.date.from).slice(0, 4));
    years.add(String(filters.date.to).slice(0, 4));
  }
  const consumedSeasons = seasonRangeSeasons(filters);
  const mediaWords = filters.mediaType === "VIDEO"
    ? new Set(["video", "videos", "movie", "movies", "clip", "clips"])
    : filters.mediaType === "IMAGE"
      ? new Set(["photo", "photos", "picture", "pictures", "image", "images"])
      : new Set();
  return [...new Set(normalizeText(value).match(/[\p{L}\p{N}]+/gu) || [])]
    .filter((token) => token.length > 1 && !SEARCH_STOP_WORDS.has(token) && !years.has(token) && !mediaWords.has(token) && !consumedSeasons.has(token));
}

/**
 * A season word stops being a lexical term only when the interpreted date
 * range is exactly that season's range. An explicit year — "winter 2018"
 * while browsing all of 2018 — must keep the season searchable instead of
 * silently turning the query into unqualified year browsing.
 */
function seasonRangeSeasons(filters) {
  if (!filters.date) return new Set();
  const year = String(filters.date.from || "").slice(0, 4);
  const consumed = new Set();
  for (const season of SEASON_WORDS) {
    const range = dateForSeason(year, season);
    if (range && filters.date.from === range.from && filters.date.to === range.to) consumed.add(season);
  }
  return consumed;
}

function dateForSeason(year, season) {
  const ranges = {
    spring: ["03-01", "05-31"],
    summer: ["06-01", "08-31"],
    fall: ["09-01", "11-30"],
    autumn: ["09-01", "11-30"],
    // A calendar year cannot represent winter without silently choosing
    // between December of that year and January/February of the next year.
    // Leave winter as a semantic term for native/CLIP search instead.
    winter: null,
  };
  const range = ranges[season];
  if (!range || !year) return null;
  return { from: `${year}-${range[0]}`, to: `${year}-${range[1]}`, precision: "range" };
}

/**
 * Keep ordinary search useful when no language provider is configured. This
 * intentionally infers only bounded calendar/media filters; free-form words
 * continue through native metadata and CLIP matching.
 */
export function deterministicInterpretation(query, explicitFilters = {}) {
  const text = normalizeText(query);
  const filters = { ...explicitFilters };
  let inferred = false;
  if (!filters.date) {
    const year = text.match(/\b(19\d{2}|20\d{2})\b/u)?.[1];
    const season = text.match(/\b(spring|summer|fall|autumn|winter)\b/u)?.[1];
    const seasonRange = dateForSeason(year, season);
    if (seasonRange) {
      filters.date = seasonRange;
      inferred = true;
    } else if (!season && year) {
      filters.date = { from: `${year}-01-01`, to: `${year}-12-31`, precision: "year" };
      inferred = true;
    }
  }
  if (!filters.mediaType) {
    if (/\b(videos?|movies?|clips?)\b/u.test(text)) {
      filters.mediaType = "VIDEO";
      inferred = true;
    } else if (/\b(photos?|pictures?|images?)\b/u.test(text)) {
      filters.mediaType = "IMAGE";
      inferred = true;
    }
  }
  return {
    filters,
    confidence: inferred ? "medium" : "low",
  };
}

function extractJson(text) {
  const source = String(text || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  try {
    return JSON.parse(source);
  } catch {
    const start = source.indexOf("{");
    const end = source.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(source.slice(start, end + 1)); } catch { return null; }
  }
}

function providerInterpretation(text, explicitFilters, fallback) {
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const candidate = parsed.filters === undefined ? parsed : parsed.filters;
  let providerFilters;
  try { providerFilters = parseSearchFilters(candidate || {}); } catch { return null; }
  const filters = { ...fallback.filters, ...providerFilters, ...explicitFilters };
  const confidence = ["low", "medium", "high"].includes(parsed.confidence)
    ? parsed.confidence
    : "medium";
  return { filters, confidence };
}

function providerPrompt(query, filters) {
  return [
    {
      role: "system",
      content: "Interpret a family photo search. Return only JSON with filters and confidence. Never describe or inspect images. Allowed filters: date {from,to,precision}, location string, mediaType IMAGE or VIDEO, favorite boolean, archived boolean, albumIds/personIds/tagIds arrays of UUIDs.",
    },
    {
      role: "user",
      content: JSON.stringify({ query: String(query).slice(0, 500), filters }),
    },
  ];
}

function parseDateTimestamp(value) {
  if (!value) return null;
  const date = new Date(String(value));
  if (!Number.isFinite(date.valueOf())) return null;
  return date.toISOString();
}

function nativeFilterBody(filters) {
  // `withStacked: false` must never come back here: native search turns it
  // into `stackId IS NULL`, which hides visible stack primaries too. Hidden
  // companions are excluded explicitly in isStackCompanion() instead.
  const body = { withExif: true };
  if (filters.date) {
    body.takenAfter = parseDateTimestamp(`${filters.date.from}T00:00:00.000Z`);
    body.takenBefore = parseDateTimestamp(`${filters.date.to}T23:59:59.999Z`);
  }
  if (filters.mediaType) body.type = filters.mediaType;
  if (filters.favorite !== undefined) body.isFavorite = filters.favorite;
  if (filters.archived !== undefined) body.visibility = filters.archived ? "archive" : "timeline";
  for (const key of ["albumIds", "personIds", "tagIds"]) {
    if (filters[key]?.length) body[key] = filters[key];
  }
  return body;
}

function responseItems(response) {
  if (Array.isArray(response?.assets?.items)) return response.assets.items;
  if (Array.isArray(response?.items)) return response.items;
  return [];
}

function hasNext(response) {
  return response?.assets?.nextPage !== null && response?.assets?.nextPage !== undefined && response?.assets?.nextPage !== "";
}

function fieldText(asset) {
  const exif = asset?.exifInfo || {};
  const tags = Array.isArray(asset?.tags) ? asset.tags.flatMap((tag) => [tag?.value, tag?.name]) : [];
  const people = Array.isArray(asset?.people) ? asset.people.flatMap((person) => [person?.name]) : [];
  return [
    asset?.originalFileName,
    asset?.fileCreatedAt,
    asset?.createdAt,
    asset?.localDateTime,
    exif.description,
    exif.city,
    exif.state,
    exif.country,
    exif.make,
    exif.model,
    ...tags,
    ...people,
  ].filter((value) => value !== null && value !== undefined).map(normalizeText).join(" ");
}

function cachedText(row) {
  const result = row?.result || {};
  const provenance = row?.provenance || {};
  const fields = [
    row?.snapshot?.originalFileName,
    provenance.filename,
    result.caption,
    result.category,
    ...(Array.isArray(result.objects) ? result.objects : []),
    ...(Array.isArray(result.activities) ? result.activities : []),
    ...(Array.isArray(result.tags) ? result.tags : []),
    ...(Array.isArray(result.ocr) ? result.ocr : []),
    result.location?.name,
    result.event,
  ];
  return fields.filter((value) => value !== null && value !== undefined).map(normalizeText).join(" ");
}

function lexicalScore(text, queryTokens) {
  if (!queryTokens.length) return 1;
  let matched = 0;
  for (const token of queryTokens) if (text.includes(token)) matched++;
  return matched / queryTokens.length;
}

function locationMatches(asset, location) {
  if (!location) return true;
  const exif = asset?.exifInfo || {};
  return [exif.city, exif.state, exif.country, exif.description]
    .filter((value) => value !== null && value !== undefined)
    .some((value) => normalizeText(value).includes(normalizeText(location)));
}

function isStackCompanion(asset) {
  // Asset detail carries `stack` (native search items never do), so hidden
  // companions — non-primary stack members — are dropped wherever the
  // relation is visible while their primaries stay searchable.
  return Boolean(asset?.stack?.primaryAssetId && asset.stack.primaryAssetId !== asset.id);
}

function nativeMatchesFilters(asset, filters, { ignoreNativeFacets = false } = {}) {
  if (!isVisibleNativeAsset(asset)) return false;
  if (isStackCompanion(asset)) return false;
  if (filters.mediaType && asset.type !== filters.mediaType) return false;
  if (filters.archived !== undefined && (asset.visibility === "archive") !== filters.archived) return false;
  if (filters.favorite !== undefined && asset.isFavorite !== filters.favorite) return false;
  if (filters.date) {
    const capture = timestamp(asset, ["fileCreatedAt", "localDateTime"]);
    if (!capture) return false;
    const day = capture.slice(0, 10);
    if (day < filters.date.from || day > filters.date.to) return false;
  }
  if (!ignoreNativeFacets && filters.personIds?.length) {
    const people = new Set((asset.people || []).map((person) => person?.id).filter(Boolean));
    if (!filters.personIds.every((id) => people.has(id))) return false;
  }
  if (!ignoreNativeFacets && filters.tagIds?.length) {
    const tags = new Set((asset.tags || []).map((tag) => tag?.id).filter(Boolean));
    if (!filters.tagIds.every((id) => tags.has(id))) return false;
  }
  return locationMatches(asset, filters.location);
}

function timestamp(asset, keys) {
  for (const key of keys) {
    const value = asset?.[key];
    if (!value) continue;
    const date = new Date(String(value));
    if (Number.isFinite(date.valueOf())) return date.toISOString();
  }
  return null;
}

function compareCandidates(a, b) {
  if (a.score !== b.score) return b.score - a.score;
  const aCapture = a.captureAt ? Date.parse(a.captureAt) : -Infinity;
  const bCapture = b.captureAt ? Date.parse(b.captureAt) : -Infinity;
  if (aCapture !== bCapture) return bCapture - aCapture;
  const aCreated = a.createdAt ? Date.parse(a.createdAt) : -Infinity;
  const bCreated = b.createdAt ? Date.parse(b.createdAt) : -Infinity;
  if (aCreated !== bCreated) return bCreated - aCreated;
  return a.assetId.localeCompare(b.assetId);
}

function candidateSortKey(candidate) {
  return {
    score: Number(candidate.score),
    captureAt: candidate.captureAt || null,
    createdAt: candidate.createdAt || null,
    assetId: candidate.assetId,
  };
}

function sameSortKey(a, b) {
  return Number(a?.score) === Number(b?.score) &&
    (a?.captureAt || null) === (b?.captureAt || null) &&
    (a?.createdAt || null) === (b?.createdAt || null) &&
    a?.assetId === b?.assetId;
}

/** Map an embedding cosine similarity into the candidate score scale used by
 * the other evidence sources. A match at the admission threshold starts just
 * below the organizer evidence band; strong matches approach the top. */
function semanticScore(similarity, minSimilarity) {
  const ceiling = Math.min(0.85, minSimilarity + 0.36);
  const span = ceiling - minSimilarity;
  const scaled = span > 0 ? (similarity - minSimilarity) / span : 1;
  return Math.min(0.999999, Math.max(0.000001, 0.55 + 0.4 * Math.min(1, Math.max(0, scaled))));
}

export function encodeSearchCursor({ searchId, identity, position, candidate }) {
  const key = candidateSortKey(candidate);
  const payload = JSON.stringify({ v: 1, s: searchId, n: identity, p: position, k: key });
  return Buffer.from(payload).toString("base64url");
}

export function decodeSearchCursor(cursor) {
  if (typeof cursor !== "string" || !cursor || cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/u.test(cursor)) {
    throw new SearchError("invalid_cursor", "Invalid search cursor");
  }
  let value;
  try { value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch {
    throw new SearchError("invalid_cursor", "Invalid search cursor");
  }
  if (!value || value.v !== 1 || !UUID.test(value.s || "") || typeof value.n !== "string" ||
      !Number.isSafeInteger(value.p) || value.p < 0 || !value.k || !UUID.test(value.k.assetId || "")) {
    throw new SearchError("invalid_cursor", "Invalid search cursor");
  }
  return value;
}

function safeStringArray(value, max = 100) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, max) : [];
}

function privateEvidence(row, viewerId, assetOwnerId) {
  if (!row || viewerId !== assetOwnerId || row.owner !== undefined && row.owner !== viewerId) return null;
  const result = row.result && typeof row.result === "object" ? row.result : {};
  const evidence = ownerOnlyEvidence(result.evidence, { viewerId, assetOwnerId });
  const safeEvidence = evidence
    .filter((item) => item && typeof item === "object" && typeof item.id === "string" && typeof item.kind === "string" && typeof item.text === "string")
    .slice(0, 50)
    .map((item) => ({
      id: item.id.slice(0, 100),
      kind: item.kind.slice(0, 40),
      text: item.text.slice(0, 4000),
      ...(typeof item.url === "string" && /^https:\/\//u.test(item.url) ? { url: item.url.slice(0, 2000) } : {}),
    }));
  const hasData = typeof result.caption === "string" || safeEvidence.length ||
    Array.isArray(result.tags) || Array.isArray(result.objects) || Array.isArray(result.activities) || Array.isArray(result.ocr) || result.date || result.location;
  if (!hasData) return null;
  return {
    ...(typeof result.caption === "string" ? { caption: result.caption.slice(0, 4000) } : {}),
    ...(Array.isArray(result.tags) ? { tags: safeStringArray(result.tags) } : {}),
    ...(Array.isArray(result.objects) ? { objects: safeStringArray(result.objects) } : {}),
    ...(Array.isArray(result.activities) ? { activities: safeStringArray(result.activities) } : {}),
    ...(Array.isArray(result.ocr) ? { ocr: safeStringArray(result.ocr) } : {}),
    ...(result.date && typeof result.date === "object" ? { date: result.date } : {}),
    ...(result.location && typeof result.location === "object" ? { location: result.location } : {}),
    evidence: safeEvidence,
    revision: String(row.revision ?? "0"),
  };
}

function assetSummary(asset) {
  const id = asset?.id;
  return {
    id,
    filename: String(asset?.originalFileName || ""),
    mediaType: String(asset?.type || asset?.mediaType || "IMAGE"),
    createdAt: asset?.createdAt || null,
    captureDate: timestamp(asset, ["fileCreatedAt", "localDateTime"])?.slice(0, 10) || null,
    thumbnailUrl: `/api/assets/${id}/thumbnail`,
  };
}

function resultAccess(asset, ownerId, filters) {
  if (asset.ownerId === ownerId) return "owner";
  return filters.albumIds?.length ? "album" : "partner";
}

export class SearchService {
  constructor({ sql, engine, config } = {}) {
    this.sql = sql;
    this.engine = engine;
    this.config = config || {};
  }

  async interpret(owner, query, explicitFilters) {
    const fallback = deterministicInterpretation(query, explicitFilters);
    const providerConfig = this.config.keeper;
    if (!providerConfig?.base || !providerConfig?.key) {
      return { ...fallback, provider: "fallback", fallback: true };
    }
    const provider = createProvider({
      sql: this.sql,
      owner,
      config: { ...providerConfig, timeoutMs: SEARCH_TIMEOUT_MS },
      timeZone: this.config.timeZone,
      status: this.config.providerState,
    });
    try {
      const response = await provider.complete(providerPrompt(query, explicitFilters), {
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
        maxTokens: 400,
        temperature: 0,
      });
      const interpreted = providerInterpretation(response?.text, explicitFilters, fallback);
      if (!interpreted) throw Error("Provider returned invalid search interpretation");
      return { ...interpreted, provider: "hybrid", fallback: false };
    } catch (error) {
      if (this.config.providerState) this.config.providerState.textFailure = "Search interpretation unavailable";
      return { ...fallback, provider: "fallback", fallback: true, providerError: error };
    }
  }

  async nativePage(owner, path, body) {
    const items = [];
    let page = 1;
    for (let count = 0; count < MAX_NATIVE_PAGES; count++, page++) {
      const response = await this.engine.api(owner, path, { ...body, page, size: 1000 });
      const pageItems = responseItems(response);
      items.push(...pageItems);
      if (!hasNext(response) || !pageItems.length) break;
    }
    return items;
  }

  async assertAlbums(owner, filters) {
    for (const albumId of filters.albumIds || []) {
      try {
        const album = await this.engine.api(owner, `/albums/${albumId}`);
        if (!album || album.id !== albumId) throw Error("Album unavailable");
      } catch {
        throw new SearchError("album_access_denied", "Album is not available to this account", 404);
      }
    }
  }

  async nativeSearch(owner, query, filters) {
    await this.assertAlbums(owner, filters);
    const body = nativeFilterBody(filters);
    let metadata;
    try {
      const queryTokens = tokens(query, filters);
      if (!queryTokens.length) {
        // Filtered browsing (for example, "summer 2018") needs the complete
        // native set. A free-form query uses targeted metadata searches so a
        // large library does not transfer every asset before CLIP ranking.
        metadata = await this.nativePage(owner, "/search/metadata", body);
      } else {
        metadata = [];
        // locationMatches() reads exifInfo, so with a location filter every
        // probe must request EXIF — otherwise filename and OCR hits lose
        // their location and get dropped. Without one the text probes keep
        // skipping the EXIF join.
        const probeWithExif = Boolean(filters.location);
        for (const token of queryTokens.slice(0, 8)) {
          metadata.push(...(await this.nativePage(owner, "/search/metadata", {
            ...body,
            originalFileName: token,
            withExif: probeWithExif,
          })).map((asset) => ({ asset, nativeMatch: true })));
          metadata.push(...(await this.nativePage(owner, "/search/metadata", {
            ...body,
            description: token,
            withExif: true,
          })).map((asset) => ({ asset, nativeMatch: true })));
          metadata.push(...(await this.nativePage(owner, "/search/metadata", {
            ...body,
            ocr: token,
            withExif: probeWithExif,
          })).map((asset) => ({ asset, nativeMatch: true })));
        }
      }
    } catch {
      throw new SearchError("native_unavailable", "Native photo search is unavailable", 503);
    }
    let smart = [];
    let smartAvailable = true;
    try {
      smart = await this.nativePage(owner, "/search/smart", { ...body, query });
    } catch {
      smartAvailable = false;
    }
    return { metadata, smart, smartAvailable };
  }

  async authorizeCachedCandidate(owner, assetId, filters) {
    let asset;
    if (filters.albumIds?.length || filters.personIds?.length || filters.tagIds?.length) {
      const response = await this.engine.api(owner, "/search/metadata", {
        ...nativeFilterBody(filters),
        id: assetId,
        // The ID/facet query itself is authoritative for album, person, or
        // tag membership and skips the EXIF join — unless a location filter
        // needs exifInfo before the candidate can be admitted.
        withExif: Boolean(filters.location),
        page: 1,
        size: 1,
      });
      asset = responseItems(response).find((item) => item?.id === assetId);
    } else {
      asset = await this.engine.api(owner, `/assets/${assetId}`);
    }
    return nativeMatchesFilters(asset, filters, { ignoreNativeFacets: !!(filters.albumIds?.length || filters.personIds?.length || filters.tagIds?.length) }) && asset.ownerId === owner.id ? asset : null;
  }

  async buildCandidates(owner, query, filters, native, cachedRows, semantic = null) {
    const queryTokens = tokens(query, filters);
    const byId = new Map();
    const addNative = (value, source, index) => {
      const wrapped = value?.asset && typeof value.asset === "object" ? value : { asset: value, nativeMatch: false };
      const asset = wrapped.asset;
      if (!nativeMatchesFilters(asset, filters, { ignoreNativeFacets: true })) return;
      const lexical = lexicalScore(fieldText(asset), queryTokens);
      const base = source === "smart" ? 0.75 : 0.5;
      const score = Math.min(0.999999, Math.max(0.000001, base + lexical * 0.25 - index / 1_000_000));
      const id = asset.id;
      const candidate = {
        assetId: id,
        score,
        captureAt: timestamp(asset, ["fileCreatedAt", "localDateTime"]),
        createdAt: timestamp(asset, ["createdAt"]),
        matchedBy: ["native"],
        ownerId: asset.ownerId,
        nativeMatch: source === "smart" || wrapped.nativeMatch === true || !queryTokens.length || lexical > 0,
      };
      const existing = byId.get(id);
      if (!existing || compareCandidates(candidate, existing) < 0) {
        byId.set(id, {
          ...(existing || {}),
          ...candidate,
          matchedBy: [...new Set([...(existing?.matchedBy || []), "native"])],
        });
      } else {
        existing.matchedBy = [...new Set([...(existing.matchedBy || []), "native"])];
      }
    };
    native.smart.forEach((asset, index) => addNative(asset, "smart", index));
    native.metadata.forEach((asset, index) => addNative(asset, "metadata", index));

    // A cached row can improve an owner's match only after native search has
    // proved that the same asset belongs to that owner. It never creates a
    // candidate or rank for a partner asset.
    for (const row of cachedRows) {
      if (row?.snapshot?.ownerId !== owner.id || !UUID.test(row.id || "")) continue;
      const existing = byId.get(row.id);
      const lexical = lexicalScore(cachedText(row), queryTokens);
      if (queryTokens.length && lexical === 0) continue;
      if (!existing) {
        // Native metadata/CLIP can omit an asset whose only matching signal is
        // private Organizer evidence. Authorize that cached candidate through
        // the live native API before admitting it, including album and other
        // native facet membership checks.
        let nativeAsset;
        try { nativeAsset = await this.authorizeCachedCandidate(owner, row.id, filters); } catch { continue; }
        if (!nativeAsset) continue;
        const nativeLexical = lexicalScore(fieldText(nativeAsset), queryTokens);
        byId.set(row.id, {
          assetId: row.id,
          score: Math.min(0.999999, Math.max(0.000001, 0.6 + lexical * 0.3)),
          captureAt: timestamp(nativeAsset, ["fileCreatedAt", "localDateTime"]),
          createdAt: timestamp(nativeAsset, ["createdAt"]),
          matchedBy: ["native", "organizer"],
          ownerId: nativeAsset.ownerId,
          nativeMatch: nativeLexical > 0,
          cacheMatch: true,
        });
        continue;
      }
      if (existing.ownerId !== owner.id) continue;
      existing.score = Math.min(0.999999, Math.max(existing.score, 0.6 + lexical * 0.3));
      existing.matchedBy = [...new Set([...(existing.matchedBy || []), "organizer"])];
      existing.cacheMatch = true;
    }
    // Local on-device embeddings add one more evidence source: image vectors
    // from the NAS embedding server. Like cached rows they can only promote an
    // owner's own candidates, and semantic-only hits are admitted through the
    // same live native authorization as cache-only rows.
    if (semantic?.queryVector) {
      const scored = semantic.rows
        .map((row) => ({ id: row.id, similarity: cosine(semantic.queryVector, row.vector) }))
        .filter((item) => item.similarity >= semantic.minSimilarity)
        .sort((a, b) => b.similarity - a.similarity);
      let authorized = 0;
      for (const item of scored) {
        const score = semanticScore(item.similarity, semantic.minSimilarity);
        const existing = byId.get(item.id);
        if (existing) {
          if (existing.ownerId !== owner.id) continue;
          existing.score = Math.min(0.999999, Math.max(existing.score, score));
          existing.matchedBy = [...new Set([...(existing.matchedBy || []), "semantic"])];
          existing.semanticMatch = true;
          continue;
        }
        if (authorized >= SEMANTIC_AUTHORIZE_LIMIT) break;
        authorized++;
        let nativeAsset;
        try { nativeAsset = await this.authorizeCachedCandidate(owner, item.id, filters); } catch { continue; }
        if (!nativeAsset) continue;
        byId.set(item.id, {
          assetId: item.id,
          score,
          captureAt: timestamp(nativeAsset, ["fileCreatedAt", "localDateTime"]),
          createdAt: timestamp(nativeAsset, ["createdAt"]),
          matchedBy: ["semantic"],
          ownerId: nativeAsset.ownerId,
          nativeMatch: false,
          semanticMatch: true,
        });
      }
    }
    return [...byId.values()].filter((candidate) => candidate.nativeMatch || candidate.cacheMatch || candidate.semanticMatch).sort(compareCandidates).map((candidate) => ({
      ...candidate,
      matchedBy: [...new Set(candidate.matchedBy)].sort(),
    }));
  }

  async createSnapshot(owner, request, interpretation, native, semantic = null) {
    const cachedRows = await this.sql`
      SELECT id,owner,checksum,snapshot,provenance,result,revision
      FROM assets WHERE owner=${owner.id}`;
    let semanticInput = null;
    if (semantic?.queryVector && this.config.embedding) {
      const rows = await this.sql`
        SELECT asset AS id, vector FROM asset_embeddings
        WHERE owner=${owner.id} AND model=${this.config.embedding.model}
          AND status='done' AND vector IS NOT NULL`;
      const valid = rows.filter((row) => Array.isArray(row.vector));
      if (valid.length) {
        semanticInput = { queryVector: semantic.queryVector, rows: valid, minSimilarity: this.config.embedding.minSimilarity };
      }
    }
    const candidates = await this.buildCandidates(owner, request.query, interpretation.filters, native, cachedRows, semanticInput);
    const id = randomUUID();
    const identity = normalizedSearchIdentity(request.query, interpretation.filters);
    const persistedInterpretation = {
      query: request.query,
      filters: interpretation.filters,
      confidence: interpretation.confidence,
      source: interpretation.provider === "fallback" ? "fallback" : "hybrid",
    };
    await this.sql.begin(async (tx) => {
      await tx`
        INSERT INTO search_snapshots(id,owner,query,filters,request_filters,normalized_key,interpretation,provider,fallback)
        VALUES(${id},${owner.id},${request.query},${tx.json(interpretation.filters)},${tx.json(request.filters || {})},${identity},${tx.json(persistedInterpretation)},${interpretation.provider},${interpretation.fallback})`;
      for (let offset = 0; offset < candidates.length; offset += 500) {
        const values = candidates.slice(offset, offset + 500).map((candidate, index) => [
          id,
          offset + index,
          candidate.assetId,
          candidate.score,
          candidate.captureAt,
          candidate.createdAt,
          tx.json(candidate.matchedBy),
        ]);
        if (!values.length) continue;
        await tx`INSERT INTO search_candidates(search_id,position,asset_id,score,capture_at,created_at,matched_by)
          VALUES ${tx(values, ["0", "1", "2", "3", "4", "5", "6"])}`;
      }
      // Keep continuations useful for several days while bounding the
      // candidate rows retained by repeated exploratory searches. Run this
      // after the insert so the new snapshot counts toward the limit. The
      // prune is global: an owner who never searches again must not pin
      // stale snapshots forever.
      await tx`DELETE FROM search_snapshots WHERE created_at < now() - interval '7 days'`;
      await tx`DELETE FROM search_snapshots
        WHERE id NOT IN (
          SELECT id FROM search_snapshots
          ORDER BY created_at DESC LIMIT ${MAX_SNAPSHOTS}
        )`;
    });
    return {
      id,
      owner: owner.id,
      query: request.query,
      filters: interpretation.filters,
      normalized_key: identity,
      interpretation: persistedInterpretation,
      provider: interpretation.provider,
      fallback: interpretation.fallback,
    };
  }

  async loadSnapshot(owner, searchId) {
    const [snapshot] = await this.sql`
      SELECT id,owner,query,filters,request_filters,normalized_key,interpretation,provider,fallback,created_at
      FROM search_snapshots WHERE id=${searchId} AND owner=${owner.id}`;
    if (!snapshot) throw new SearchError("search_not_found", "Search is not available", 404);
    const createdAt = snapshot.created_at instanceof Date
      ? snapshot.created_at.getTime()
      : Date.parse(snapshot.created_at);
    if (!Number.isFinite(createdAt) || createdAt < Date.now() - SNAPSHOT_RETENTION_MS) {
      throw new SearchError("expired_cursor", "Search cursor has expired");
    }
    return snapshot;
  }

  async cachedRow(owner, assetId) {
    const [row] = await this.sql`
      SELECT owner,result,revision FROM assets WHERE owner=${owner.id} AND id=${assetId}`;
    return row || null;
  }

  async page(owner, snapshot, request) {
    await this.assertAlbums(owner, snapshot.filters || {});
    let position = -1;
    let cursorValue = null;
    if (request.cursor) {
      cursorValue = decodeSearchCursor(request.cursor);
      if (cursorValue.s !== snapshot.id || cursorValue.n !== snapshot.normalized_key) {
        throw new SearchError("invalid_cursor", "Search cursor does not match this query");
      }
      const [cursorRow] = await this.sql`
        SELECT position,asset_id,score,capture_at,created_at FROM search_candidates
        WHERE search_id=${snapshot.id} AND position=${cursorValue.p}`;
      if (!cursorRow || !sameSortKey(cursorValue.k, {
        score: cursorRow.score,
        captureAt: cursorRow.capture_at?.toISOString?.() || cursorRow.capture_at || null,
        createdAt: cursorRow.created_at?.toISOString?.() || cursorRow.created_at || null,
        assetId: cursorRow.asset_id,
      })) throw new SearchError("invalid_cursor", "Search cursor is no longer valid");
      position = cursorValue.p;
    }
    const results = [];
    let last = null;
    while (results.length < request.limit) {
      const rows = await this.sql`
        SELECT position,asset_id,score,capture_at,created_at,matched_by
        FROM search_candidates WHERE search_id=${snapshot.id} AND position>${position}
        ORDER BY position ASC LIMIT 200`;
      if (!rows.length) break;
      for (const row of rows) {
        position = Number(row.position);
        last = row;
        let asset;
        try { asset = await this.engine.api(owner, `/assets/${row.asset_id}`); } catch { continue; }
        if (!asset || asset.id !== row.asset_id || !isVisibleNativeAsset(asset) || isStackCompanion(asset)) continue;
        const access = resultAccess(asset, owner.id, snapshot.filters || {});
        const matchedBy = access === "owner"
          ? [...new Set(Array.isArray(row.matched_by) ? row.matched_by : [])]
          : ["native"];
        const cached = access === "owner" ? await this.cachedRow(owner, asset.id) : null;
        const evidence = access === "owner" ? privateEvidence(cached, owner.id, asset.ownerId) : null;
        results.push({
          access,
          asset: assetSummary(asset),
          matchedBy,
          ...(evidence ? { privateEvidence: evidence } : {}),
          score: Number(row.score),
        });
        if (results.length >= request.limit) break;
      }
      if (rows.length < 200) break;
    }
    const nextCursor = last && (await this.sql`
      SELECT 1 FROM search_candidates WHERE search_id=${snapshot.id} AND position>${last.position} LIMIT 1`).length
      ? encodeSearchCursor({
        searchId: snapshot.id,
        identity: snapshot.normalized_key,
        position: Number(last.position),
        candidate: {
          assetId: last.asset_id,
          score: Number(last.score),
          captureAt: last.capture_at?.toISOString?.() || last.capture_at || null,
          createdAt: last.created_at?.toISOString?.() || last.created_at || null,
        },
      })
      : null;
    return {
      searchId: snapshot.id,
      query: snapshot.query,
      interpretation: snapshot.interpretation,
      results,
      nextCursor,
      provider: snapshot.provider,
      fallback: snapshot.fallback,
    };
  }

  async search(owner, rawRequest, { interpretProvider = true } = {}) {
    let request;
    try { request = parseSearchRequest(rawRequest); }
    catch (error) { throw new SearchError("invalid_request", error.message); }
    if (request.cursor && !request.searchId) throw new SearchError("invalid_cursor", "A cursor requires a search ID");
    const explicitFilters = request.filters || {};
    let snapshot = request.searchId ? await this.loadSnapshot(owner, request.searchId) : null;
    const normalizedRequestFilters = JSON.stringify(normalizeFilters(explicitFilters));
    const sameRequest = snapshot && normalizeText(request.query) === normalizeText(snapshot.query) &&
      (normalizedRequestFilters === JSON.stringify(normalizeFilters(snapshot.request_filters || {})) ||
        normalizedRequestFilters === JSON.stringify(normalizeFilters(snapshot.filters || {})));
    if (sameRequest) return this.page(owner, snapshot, request);
    if (snapshot && request.cursor) throw new SearchError("invalid_cursor", "A refined search cannot reuse an earlier cursor");
    const interpretation = interpretProvider
      ? await this.interpret(owner, request.query, explicitFilters)
      : { ...deterministicInterpretation(request.query, explicitFilters), provider: "fallback", fallback: true };
    let semantic = null;
    const embeddingConfig = this.config.embedding;
    if (embeddingConfig && request.query.trim()) {
      try {
        semantic = {
          queryVector: await embedText(
            { ...embeddingConfig, timeoutMs: SEARCH_TIMEOUT_MS },
            SEARCH_QUERY_PREFIX + request.query.trim(),
          ),
        };
        if (this.config.providerState) this.config.providerState.embeddingFailure = null;
      } catch {
        // Search must not fail when only the local embedding server is down;
        // the other evidence sources still answer.
        if (this.config.providerState) this.config.providerState.embeddingFailure = "Query embedding unavailable";
      }
    }
    const native = await this.nativeSearch(owner, request.query, interpretation.filters);
    snapshot = await this.createSnapshot(owner, request, interpretation, native, semantic);
    return this.page(owner, snapshot, { ...request, searchId: snapshot.id, cursor: null });
  }
}
