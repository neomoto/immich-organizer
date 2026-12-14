import test from "node:test";
import assert from "node:assert/strict";
import {
  validateObservation,
  propose,
  DEFAULTS,
  eligible,
  unchanged,
  eventKey,
  formatNativeDescription,
  formatNativeTags,
} from "../src/policy.mjs";
import { secretBox } from "../src/store.mjs";
import { analyze, lookupPlace, normalizeObservation } from "../src/vision.mjs";
const asset = {
  id: "test",
  fileCreatedAt: "2024-09-12T00:00:00Z",
  exifInfo: {
    dateTimeOriginal: "2024-09-12T00:00:00Z",
    latitude: 40,
    longitude: 20,
    description: "My description",
  },
};
const observation = () => ({
  caption: "People beside a lake.",
  objects: ["lake"],
  activities: ["walking"],
  tags: ["Outdoors"],
  ocr: ["Казахстан"],
  category: "photo",
  evidence: [{ id: "v1", kind: "visual", text: "A lake and mountain ridge" }],
  event: "Trip",
  date: {
    start: "2014-08-01",
    end: "2014-08-31",
    precision: "month",
    kind: "capture",
    confidence: "high",
    evidenceIds: ["v1"],
  },
  location: {
    name: "Almaty",
    latitude: 43.24,
    longitude: 76.89,
    precision: "city",
    kind: "capture",
    confidence: "medium",
    evidenceIds: ["v1"],
  },
});
test("validates Unicode observations and date ranges", () =>
  assert.equal(validateObservation(observation()).ocr[0], "Казахстан"));
test("rejects hallucinated provenance", () => {
  const o = observation();
  o.date.evidenceIds = ["fake"];
  assert.throws(() => validateObservation(o));
});
test("rejects impossible dates and coordinates", () => {
  let o = observation();
  o.date.start = "2024-02-31";
  assert.throws(() => validateObservation(o));
  o = observation();
  o.location.latitude = 190;
  assert.throws(() => validateObservation(o));
});
test("preserves valid existing EXIF and human description", () =>
  assert.deepEqual(propose(asset, observation()).patch, {}));
test("month inference never invents an exact date", () => {
  const p = propose({ ...asset, exifInfo: {} }, observation());
  assert.equal(p.patch.dateTimeOriginal, undefined);
});
test("a common import date alone is not proof it is wrong", () => {
  const o = observation();
  o.date.end = o.date.start;
  o.date.precision = "day";
  assert.equal(
    propose(asset, o, { facts: { captureDay: o.date.start } }).patch
      .dateTimeOriginal,
    undefined,
  );
});
test("corrects independently verified suspect dates", () => {
  const o = observation();
  o.date.end = o.date.start;
  o.date.precision = "day";
  const p = propose(asset, o, {
    original: { verified: true, fileModifiedAt: "2024-09-12" },
    facts: { captureDay: o.date.start, suspectDate: true },
  });
  assert.equal(p.patch.dateTimeOriginal, "2014-08-01T12:00:00.000Z");
});
test("depicted dates and locations do not become capture facts", () => {
  const o = observation();
  o.date.kind = o.location.kind = "depicted";
  const p = propose({ ...asset, exifInfo: {} }, o);
  assert.equal(p.patch.latitude, undefined);
  assert.equal(p.patch.dateTimeOriginal, undefined);
});
test("approximate coordinates honor preference and locks", () => {
  const a = { ...asset, exifInfo: {} };
  assert.equal(propose(a, observation()).patch.latitude, 43.24);
  assert.equal(
    propose(a, observation(), {
      settings: { ...DEFAULTS, approximatePins: false },
    }).patch.latitude,
    undefined,
  );
  assert.equal(
    propose(a, observation(), { locks: { location: true } }).patch.latitude,
    undefined,
  );
});
test("rejects overwriting a newer edit during undo", () =>
  assert.equal(unchanged(asset, { description: "Something else" }), false));
test("locked and hidden assets are excluded while timeline and archive remain eligible", () => {
  assert.equal(eligible({ visibility: "locked" }), false);
  for (const type of ["IMAGE", "VIDEO"])
    assert.equal(eligible({ visibility: "hidden", type }), false);
  assert.equal(eligible({ visibility: "timeline" }), true);
  assert.equal(eligible({ visibility: "archive" }), true);
  assert.equal(eligible({ isTrashed: true, visibility: "timeline" }), false);
  assert.equal(eligible({ isOffline: true, visibility: "timeline" }), false);
  assert.equal(eligible({ deletedAt: "2026-09-05T00:00:00.000Z", visibility: "timeline" }), false);
});
test("events do not cross owner or source groups", () => {
  const o = observation();
  assert.notEqual(
    eventKey("a", o, { group: "one" }),
    eventKey("b", o, { group: "one" }),
  );
  assert.notEqual(
    eventKey("a", o, { group: "one" }),
    eventKey("a", o, { group: "two" }),
  );
});
test("encrypted credentials authenticate ciphertext", () => {
  const box = secretBox("a".repeat(32));
  const sealed = box.seal("not-a-real-key");
  assert.equal(box.open(sealed), "not-a-real-key");
  assert.throws(() => secretBox("b".repeat(32)).open(sealed));
});
test("provider request uses image content and validates response", async () => {
  let request;
  const result = await analyze(
    ["data:image/jpeg;base64,AA=="],
    { filename: "test" },
    { base: "https://example.test/v1", model: "test", key: "fake" },
    async (url, options) => {
      request = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(observation()) } }],
        }),
      );
    },
  );
  assert.equal(request.messages[1].content[1].type, "image_url");
  assert.equal(result.caption, observation().caption);
});
test("provider failures do not leak secret response bodies", async () => {
  await assert.rejects(
    () =>
      analyze(
        [],
        {},
        { base: "https://example.test", model: "test", key: "private" },
        async () => new Response("sensitive", { status: 429 }),
      ),
    (e) => e.message === "Vision provider HTTP 429" && e.retryable,
  );
});
test("web lookup uses a fixed public endpoint", async () => {
  let used;
  await lookupPlace("test", async (url) => {
    used = url;
    return new Response('{"query":{"pages":{}}}');
  });
  assert.equal(used.hostname, "en.wikipedia.org");
});
test("normalizeObservation repairs minor JSON formatting slips without fabricating evidence", () => {
  const repaired = normalizeObservation({
    caption: "  Street scene  ",
    objects: null,
    activities: [{ name: "walking" }, "walking", ""],
    tags: ["tokyo", null],
    ocr: undefined,
    category: "PHOTO",
    evidence: [
      { id: "e1", kind: "visual", text: "Shibuya crossing" },
      { id: "e1", kind: "text", text: "Signage" },
      { id: "badweb", kind: "web", text: "Missing URL" },
    ],
    date: { start: "2024-02-15", end: "2024-02-18", precision: "month", kind: "capture", confidence: "high", evidenceIds: ["e1", "ghost"] },
    location: { name: "Tokyo", latitude: 35.66, longitude: 139.7, precision: "city", kind: "capture", confidence: "medium", evidenceIds: ["ghost"] },
    event: "",
  });
  const validated = validateObservation(repaired);
  assert.equal(validated.caption, "Street scene");
  assert.deepEqual(validated.objects, []);
  assert.deepEqual(validated.activities, ["walking"]);
  assert.deepEqual(validated.tags, ["tokyo"]);
  assert.deepEqual(validated.ocr, []);
  assert.equal(validated.category, "photo");
  assert.equal(validated.evidence.length, 2);
  assert.equal(validated.evidence[1].id, "e1_2");
  assert.deepEqual(validated.date, {
    start: "2024-02-01",
    end: "2024-02-29",
    precision: "month",
    kind: "capture",
    confidence: "high",
    evidenceIds: ["e1"],
  });
  assert.equal(validated.location, null);
  assert.equal(validated.event, null);
});
test("analyze forwards reasoningEffort and maxTokens and parses fenced JSON", async () => {
  let sent;
  const obs = observation();
  const result = await analyze(
    ["data:image/jpeg;base64,AA=="],
    { filename: "test" },
    { base: "http://192.168.1.191:8000/v1", model: "qwen4", key: "local", reasoningEffort: "xhigh", maxTokens: 16384 },
    async (_url, options) => {
      sent = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "```json\n" + JSON.stringify({ ...obs, activities: null }) + "\n```" } }],
        }),
      );
    },
  );
  assert.equal(sent.reasoning_effort, "xhigh");
  assert.equal(sent.max_tokens, 16384);
  assert.deepEqual(result.activities, []);
});
test("formatNativeDescription appends Place, Event, and Text without duplicating caption content", () => {
  const obs = {
    ...observation(),
    caption: "People walking in Almaty on a sunny afternoon.",
    location: { name: "Almaty", latitude: 43.24, longitude: 76.89, precision: "city", kind: "capture", confidence: "high", evidenceIds: ["v1"] },
    event: "Mountain Hike",
    ocr: ["  KAZAKHSTAN  ", "KAZAKHSTAN", "Trail 12"],
  };
  const desc = formatNativeDescription(obs);
  assert.equal(desc, "People walking in Almaty on a sunny afternoon.\nEvent: Mountain Hike\nText: KAZAKHSTAN | Trail 12");

  const lowConfidence = formatNativeDescription({
    ...obs,
    location: { ...obs.location, name: "Unknown Guess", confidence: "low" },
    event: null,
    ocr: [Array(80).fill("word").join(" ")],
  });
  assert.equal(lowConfidence.includes("Place: Unknown Guess"), false);
  assert.ok(lowConfidence.includes("\nText: "));
  assert.ok(lowConfidence.length <= 3800);
});
test("formatNativeTags produces AI tags, special Type hierarchy, and bounded unique Activities", () => {
  const tags = formatNativeTags({
    tags: ["Receipt", "receipt", "Finance"],
    category: "document",
    activities: ["Scanning", "scanning", "Archiving", "Sorting", "IgnoredFourth"],
  });
  assert.deepEqual(tags, [
    "AI/Receipt",
    "AI/Finance",
    "AI/Type/document",
    "AI/Activity/Scanning",
    "AI/Activity/Archiving",
    "AI/Activity/Sorting",
  ]);
  const photoTags = formatNativeTags({
    tags: ["Portrait"],
    category: "photo",
    activities: [],
  });
  assert.deepEqual(photoTags, ["AI/Portrait"]);
});
test("eventKey supports EXIF fallbackDay without provenance.group and splits days/events/places", () => {
  const baseObs = {
    ...observation(),
    date: null,
    location: { name: "Lisbon", latitude: 38.72, longitude: -9.14, precision: "city", kind: "capture", confidence: "high", evidenceIds: ["v1"] },
    event: "City Walk",
  };
  const dayOne = eventKey("owner-1", baseObs, {}, "2026-06-08");
  const dayOneAgain = eventKey("owner-1", baseObs, {}, "2026-06-08");
  const dayTwo = eventKey("owner-1", baseObs, {}, "2026-06-09");
  const otherEvent = eventKey("owner-1", { ...baseObs, event: "Dinner" }, {}, "2026-06-08");
  const otherPlace = eventKey("owner-1", { ...baseObs, location: { ...baseObs.location, name: "Porto", latitude: 41.15, longitude: -8.61 } }, {}, "2026-06-08");
  assert.ok(dayOne);
  assert.equal(dayOne, dayOneAgain);
  assert.notEqual(dayOne, dayTwo);
  assert.notEqual(dayOne, otherEvent);
  assert.notEqual(dayOne, otherPlace);
  assert.equal(eventKey("owner-1", baseObs, {}, null), null);
});
