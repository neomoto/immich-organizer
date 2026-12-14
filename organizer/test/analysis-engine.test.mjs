import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/engine.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { connect } from "../src/store.mjs";
const row = { owner:"owner", id:"asset", revision:4, lease_token:"lease", attempts:2, provenance:{},facts:{},locks:{},result:null };
function harness(respond) {
  const queries=[];
  const sql=async (strings,...values)=>{const query=strings.join("?");queries.push({query,values});return respond(query,values);};
  sql.json=x=>x;
  sql.begin=fn=>fn(sql);
  return {sql,queries};
}
test("missing previews remain retryable beyond the normal attempt limit",async()=>{
  const {sql,queries}=harness(q=>q.includes("RETURNING *")?[{...row}]:[]);
  const engine=new Engine(sql,{}, {vision:{key:"fake"}});
  engine.owner=async()=>({id:"owner",settings:{}});
  engine.asset=async()=>({id:"asset"});
  engine.context=async()=>({neighbors:[]});
  engine.images=async()=>{throw Error("Immich /assets/asset/thumbnail HTTP 404");};
  assert.equal(await engine.work(),true);
  const retry=queries.find(q=>q.query.includes("attempts="));
  assert.equal(retry.values[0],"retry");
  assert.equal(retry.values[1],2);
  assert.ok(retry.query.includes("lease_token="));
});
test("storage probe failures pause processing before any writes",async()=>{
  const {sql,queries}=harness(q=>q.includes("SELECT a.id")?[{id:"asset"}]:[]);
  const engine=new Engine(sql,{}, {});
  const calls=[];
  engine.api=async(_,path)=>{calls.push(path);throw Error("storage offline");};
  await assert.rejects(()=>engine.apply({id:"owner"},{id:"asset"},row,{}, {patch:{description:"AI"},tags:[]}),/paused/);
  assert.deepEqual(calls,["/organizer/storage/asset"]);
  assert.ok(queries.some(q=>q.query.includes("UPDATE owners")));
});
test("superseded analysis does not even probe storage or apply metadata",async()=>{
  const {sql}=harness(()=>[]);
  const engine=new Engine(sql,{},{});
  engine.api=async()=>assert.fail("stale application reached Immich");
  await assert.rejects(()=>engine.apply({id:"owner"},{id:"asset"},row,{}, {patch:{},tags:[]}),/superseded/);
});
test("neighbor context omits newly hidden assets before sharing source metadata",async()=>{
  const {sql}=harness(()=>[{id:"visible",provenance:{filename:"one"}},{id:"locked",provenance:{filename:"private"}}]);
  const engine=new Engine(sql,{},{});
  engine.asset=async(_,id)=>{if(id==="locked")throw Error("ineligible");return {id};};
  const context=await engine.context({id:"owner"},{provenance:{group:"g",filename:"target"},facts:{}},{id:"target"});
  assert.deepEqual(context.neighbors.map(n=>n.id),["visible"]);
});
test("hidden assets stop before provider or media access", async () => {
  const hidden = {
    ...row,
    owner: "owner",
    id: "asset",
    snapshot: { id: "asset", ownerId: "owner", visibility: "hidden", type: "VIDEO" },
  };
  const { sql, queries } = harness((query) => query.includes("RETURNING *") ? [hidden] : []);
  const engine = new Engine(sql, {}, { aiProvider: "direct", vision: { key: "synthetic" } });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true } });
  let providerCalls = 0;
  let mediaCalls = 0;
  engine.modelCall = async () => { providerCalls++; };
  engine.images = async () => { mediaCalls++; };
  engine.api = async (_owner, path) => {
    if (path === "/assets/asset") return { ...hidden.snapshot };
    if (path.includes("thumbnail") || path.endsWith("/original")) mediaCalls++;
    return {};
  };

  assert.equal(await engine.work(), true);
  assert.equal(providerCalls, 0);
  assert.equal(mediaCalls, 0);
  assert.ok(queries.some(({ query }) => query.includes("attempts=")), "the queued row is retried without analysis");
});
test("oversize original response is cancelled before downloading bytes",async t=>{
  let cancelled=false;
  t.mock.method(globalThis,"fetch",async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{"content-length":String(33*1024*1024)}}));
  const engine=new Engine({}, {open:()=>"synthetic"}, {immich:"http://localhost"});
  await assert.rejects(()=>engine.api({credential:"sealed"},"/assets/fixture/original",null,"GET",true),/32 MiB/);
  assert.equal(cancelled,true);
});
test("daily quota exhaustion never submits a model request",async()=>{
  const {sql}=harness(()=>[]);
  const engine=new Engine(sql,{}, {timeZone:"UTC"});
  await assert.rejects(()=>engine.reserve({id:"owner",settings:{dailyLimit:5000}}),e=>e.quota === true);
});
test("photo conversion produces a bounded target and two labelled detail crops",async()=>{
  const run=promisify(execFile);
  const {stdout}=await run("ffmpeg",["-v","error","-f","lavfi","-i","color=c=blue:s=320x240","-frames:v","1","-f","image2pipe","-vcodec","mjpeg","pipe:1"],{encoding:"buffer"});
  const engine=new Engine({}, {}, {});
  engine.api=async()=>({bytes:stdout});
  const images=await engine.images({},{id:"fixture",type:"IMAGE"});
  assert.equal(images.length,3);
  assert.deepEqual(images.map(i=>i.label.role),["target","target-detail","target-detail"]);
  assert.ok(images.every(i=>i.url.startsWith("data:image/jpeg;base64,")));
  assert.ok(images.slice(1).every(i=>i.label.resolutionSource === "original"));
  engine.api=async(_,path)=>{if(path.endsWith("/original"))throw Error("unavailable");return {bytes:stdout};};
  const fallback=await engine.images({},{id:"fixture",type:"IMAGE"});
  assert.ok(fallback.slice(1).every(i=>i.label.resolutionSource === "preview-fallback"));
});
test("application holds an asset row lock while independent journal commits remain durable", {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const sql=await connect(process.env.TEST_DATABASE_URL);
  const owner=randomUUID(),id=randomUUID(),change=randomUUID();
  try {
    await sql`INSERT INTO owners(id,credential) VALUES(${owner},'synthetic')`;
    await sql`INSERT INTO assets(owner,id,checksum,snapshot) VALUES(${owner},${id},'fixture','{}')`;
    const engine=new Engine(sql,{},{});
    engine.applyLocked=async()=>{
      await sql`INSERT INTO changes(id,owner,asset,before_value,after_value) VALUES(${change},${owner},${id},'{}','{}')`;
      await assert.rejects(()=>sql.begin(async tx=>{
        await tx`SET LOCAL lock_timeout='100ms'`;
        await tx`UPDATE assets SET revision=revision+1 WHERE owner=${owner} AND id=${id}`;
      }),e=>e.code==="55P03");
      throw Error("simulate application disconnect");
    };
    await assert.rejects(()=>engine.apply({id:owner},{id}, {},{},{}),/disconnect/);
    assert.equal((await sql`SELECT status FROM changes WHERE id=${change}`)[0].status,"pending");
    await sql`UPDATE assets SET revision=revision+1 WHERE owner=${owner} AND id=${id}`;
  } finally {
    await sql`DELETE FROM changes WHERE owner=${owner}`;
    await sql`DELETE FROM assets WHERE owner=${owner}`;
    await sql`DELETE FROM owners WHERE id=${owner}`;
    await sql.end();
  }
});

test("direct webLookup runs pass-2 refinement with modelCall signal and records webSources", async (t) => {
  const original = {
    caption: "Pier 39 sea lions in San Francisco",
    objects: ["sea lion"],
    activities: [],
    tags: [],
    ocr: [],
    category: "photo",
    evidence: [{ id: "e1", kind: "visual", text: "Wooden dock with sea lions" }],
    date: null,
    location: { name: "Pier 39, San Francisco", latitude: 37.81, longitude: -122.41, precision: "venue", kind: "capture", confidence: "high", evidenceIds: ["e1"] },
    event: null,
  };
  const refined = {
    ...original,
    evidence: [
      ...original.evidence,
      { id: "e2", kind: "web", text: "Pier 39 article", url: "https://en.wikipedia.org/wiki/Pier_39" },
    ],
  };
  const contexts = [];
  let chatCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = String(url);
    if (target.startsWith("https://en.wikipedia.org/w/api.php")) {
      return new Response(JSON.stringify({
        query: {
          pages: {
            1: { title: "Pier 39", fullurl: "https://en.wikipedia.org/wiki/Pier_39", extract: "Pier 39 is a shopping center in San Francisco.", coordinates: [{ lat: 37.8087, lon: -122.4098 }] },
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    chatCalls += 1;
    const body = JSON.parse(init.body);
    const textPart = body.messages[1].content.find((part) => part.type === "text");
    contexts.push(JSON.parse(textPart.text));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(chatCalls === 1 ? original : refined) } }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const { sql, queries } = harness((q) => (q.includes("RETURNING *") && !q.includes("UPDATE assets SET result="))
    ? [{ ...row, attempts: 0 }]
    : q.includes("UPDATE assets SET result=") ? [{ id: row.id }] : []);
  const engine = new Engine(sql, {}, {
    aiProvider: "direct",
    vision: { key: "fake", base: "http://qwen.test/v1", model: "qwen4" },
  });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true, webLookup: true } });
  engine.asset = async () => ({ id: "asset", type: "IMAGE", originalFileName: "img.jpg", exifInfo: {} });
  engine.context = async () => ({ neighbors: [] });
  engine.images = async () => [{ label: { role: "target" }, url: "data:image/jpeg;base64,AAAA" }];
  engine.modelCall = async (_owner, send) => send(new AbortController().signal);

  assert.equal(await engine.work(), true);
  assert.equal(chatCalls, 2);
  assert.equal(contexts[0].webEvidence, undefined);
  assert.equal(contexts[1].webEvidence[0].url, "https://en.wikipedia.org/wiki/Pier_39");
  const checkpoint = queries.filter((q) => q.query.includes("UPDATE assets SET result=") && q.query.includes("proposal=")).at(-1);
  assert.equal(checkpoint.values[0].webSources[0].url, "https://en.wikipedia.org/wiki/Pier_39");
});

test("single-image mode skips original download and detail crops when includeDetails is false", async () => {
  const run = promisify(execFile);
  const { stdout } = await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x240", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"], { encoding: "buffer" });
  const calls = [];
  const engine = new Engine({}, {}, {});
  engine.api = async (_, path) => {
    calls.push(path);
    if (path.endsWith("/original")) assert.fail("includeDetails:false must not fetch /original");
    return { bytes: stdout };
  };
  const images = await engine.images({}, { id: "fixture", type: "IMAGE" }, { includeDetails: false, maxDimension: 1024 });
  assert.equal(images.length, 1);
  assert.equal(images[0].label.role, "target");
  assert.deepEqual(calls, ["/assets/fixture/thumbnail?size=preview"]);
});

test("verified GPS uses medium reasoning and skips webLookup pass-2 while missing GPS keeps xhigh and text-only webLookup", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const target = String(url);
    if (target.startsWith("https://en.wikipedia.org/w/api.php")) {
      return new Response(JSON.stringify({
        query: { pages: { 1: { title: "Pier 39", fullurl: "https://en.wikipedia.org/wiki/Pier_39", extract: "Pier 39", coordinates: [] } } },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const body = JSON.parse(init.body);
    requests.push(body);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            caption: "Pier 39 view",
            objects: ["dock"],
            activities: [],
            tags: ["sf"],
            ocr: [],
            category: "photo",
            evidence: [{ id: "e1", kind: "visual", text: "Wooden pier" }],
            date: null,
            location: { name: "Pier 39", latitude: 37.81, longitude: -122.41, precision: "venue", kind: "capture", confidence: "high", evidenceIds: ["e1"] },
            event: null,
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const { sql } = harness((q) => (q.includes("RETURNING *") && !q.includes("UPDATE assets SET result="))
    ? [{ ...row, attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } }]
    : q.includes("UPDATE assets SET result=") ? [{ id: row.id }] : []);
  const engine = new Engine(sql, {}, {
    aiProvider: "direct",
    vision: { key: "fake", base: "http://qwen.test/v1", model: "qwen4", reasoningEffort: "xhigh", batchSize: 1 },
  });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true, webLookup: true } });
  engine.context = async () => ({ neighbors: [] });
  engine.images = async () => [{ label: { role: "target" }, url: "data:image/jpeg;base64,AAAA" }];
  engine.modelCall = async (_owner, send) => send(new AbortController().signal);

  // Case 1: photo WITH verified EXIF GPS -> 1 pass, reasoning_effort downshifted to "medium".
  engine.asset = async () => ({
    id: "asset",
    type: "IMAGE",
    originalFileName: "IMG_1001.jpg",
    exifInfo: { latitude: 37.81, longitude: -122.41, dateTimeOriginal: "2026-06-08T12:00:00Z" },
  });
  await engine.work();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].reasoning_effort, "medium");

  // Case 2: photo WITHOUT GPS -> pass 1 with "xhigh" + image, pass 2 text-only with "medium" and NO images.
  requests.length = 0;
  engine.asset = async () => ({
    id: "asset",
    type: "IMAGE",
    originalFileName: "IMG_1002.jpg",
    exifInfo: { dateTimeOriginal: "2026-06-08T12:00:00Z" },
  });
  await engine.work();
  assert.equal(requests.length, 2);
  assert.equal(requests[0].reasoning_effort, "xhigh");
  assert.ok(requests[0].messages[1].content.some((part) => part.type === "image_url"));
  assert.equal(requests[1].reasoning_effort, "medium");
  assert.equal(requests[1].messages[1].content.some((part) => part.type === "image_url"), false);
});

test("multi-photo batching processes multiple geotagged images in one completion and releases missing entries", async (t) => {
  const row1 = { ...row, id: "asset-1", attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } };
  const row2 = { ...row, id: "asset-2", attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } };
  const row3 = { ...row, id: "asset-3", attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } };
  let completions = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    completions += 1;
    const body = JSON.parse(init.body);
    assert.equal(body.reasoning_effort, "medium");
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            results: [
              {
                assetId: "asset-1",
                caption: "Beach sunrise",
                objects: ["ocean"],
                activities: [],
                tags: ["beach"],
                ocr: [],
                category: "photo",
                evidence: [{ id: "e1", kind: "visual", text: "Sunrise over water" }],
                date: null,
                location: null,
                event: null,
              },
              {
                assetId: "asset-2",
                caption: "Mountain trail",
                objects: ["mountain"],
                activities: ["hiking"],
                tags: ["hike"],
                ocr: [],
                category: "photo",
                evidence: [{ id: "e1", kind: "visual", text: "Dirt path up hill" }],
                date: null,
                location: null,
                event: null,
              },
              // asset-3 intentionally omitted to verify clean release back to pending.
            ],
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const released = [];
  const analyzed = [];
  const { sql } = harness((q, values) => {
    if (q.includes("RETURNING *")) return [row1];
    if (q.includes("RETURNING target.*")) return [row2, row3];
    if (q.includes("UPDATE assets SET status='pending'")) released.push(values.at(-2));
    if (q.includes("UPDATE assets SET status='analyzed'")) analyzed.push(values[1]);
    if (q.includes("UPDATE assets SET result=")) return [{ id: values[2] }];
    return [];
  });
  const engine = new Engine(sql, {}, {
    aiProvider: "direct",
    vision: { key: "fake", base: "http://qwen.test/v1", model: "qwen4", reasoningEffort: "xhigh", batchSize: 4 },
  });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true } });
  engine.asset = async (_o, id) => ({
    id,
    type: "IMAGE",
    originalFileName: `${id}.jpg`,
    exifInfo: { latitude: 40.7, longitude: -74.0, dateTimeOriginal: "2026-06-08T12:00:00Z" },
  });
  engine.context = async (_o, _row, asset) => ({ assetId: asset.id, neighbors: [] });
  engine.images = async (_o, asset) => [{ label: { role: "target", assetId: asset.id }, url: "data:image/jpeg;base64,AAAA" }];
  engine.modelCall = async (_owner, send) => send(new AbortController().signal);

  assert.equal(await engine.work(), true);
  assert.equal(completions, 1);
  assert.deepEqual(analyzed, ["asset-1", "asset-2"]);
  assert.deepEqual(released, ["asset-3"]);
});

test("context populates same-day ±2h seriesNeighbors, omits hidden assets and >2h outliers", async () => {
  const targetRow = {
    owner: "owner",
    id: "target-photo",
    provenance: {},
    facts: {},
    snapshot: { type: "IMAGE", originalFileName: "IMG_0003.jpg", exifInfo: { dateTimeOriginal: "2026-06-08T14:00:00Z" } },
  };
  const { sql } = harness((q) => {
    if (q.includes("AS capture_time")) {
      return [
        {
          id: "prev-wide",
          capture_time: "2026-06-08T13:55:00Z",
          snapshot: {
            originalFileName: "IMG_0002.jpg",
            exifInfo: { latitude: 37.8087, longitude: -122.4098, city: "San Francisco", country: "USA" },
          },
          result: { caption: "Wide shot of Pier 39 harbor", location: { name: "Pier 39" }, event: "Pier visit", tags: ["pier", "harbor"] },
        },
        {
          id: "hidden-peer",
          capture_time: "2026-06-08T13:58:00Z",
          snapshot: { originalFileName: "IMG_PRIVATE.jpg", exifInfo: {} },
          result: { caption: "Private photo" },
        },
        {
          id: "too-old",
          capture_time: "2026-06-08T10:30:00Z",
          snapshot: { originalFileName: "IMG_0001.jpg", exifInfo: {} },
          result: null,
        },
        {
          id: "next-sign",
          capture_time: "2026-06-08T14:04:00Z",
          snapshot: { originalFileName: "IMG_0004.jpg", exifInfo: {} },
          result: null,
        },
      ];
    }
    return [];
  });
  const engine = new Engine(sql, {}, {});
  engine.asset = async (_o, id) => {
    if (id === "hidden-peer") throw Error("ineligible");
    return {
      id,
      type: "IMAGE",
      originalFileName: `${id}.jpg`,
      exifInfo: id === "prev-wide" ? { latitude: 37.8087, longitude: -122.4098, city: "San Francisco" } : {},
    };
  };

  const ctx = await engine.context(
    { id: "owner" },
    targetRow,
    { id: "target-photo", originalFileName: "IMG_0003.jpg", exifInfo: { dateTimeOriginal: "2026-06-08T14:00:00Z" } },
  );
  assert.equal(ctx.seriesNeighbors.length, 2);
  assert.deepEqual(ctx.seriesNeighbors.map((n) => [n.id, n.relation, n.minutesOffset]), [
    ["next-sign", "next", 4],
    ["prev-wide", "previous", -5],
  ]);
  assert.equal(ctx.seriesNeighbors[1].exifGps.latitude, 37.8087);
  assert.equal(ctx.seriesNeighbors[1].analyzed.location, "Pier 39");
});

test("claimBatchPeers prefers same-day geotagged peers and work sends batch items in chronological order", async (t) => {
  const rowLater = { ...row, id: "asset-late", attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } };
  const rowEarly = { ...row, id: "asset-early", attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } };
  const times = {
    "asset-late": "2026-06-08T15:10:00Z",
    "asset-early": "2026-06-08T15:02:00Z",
  };
  let seenOrder = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    seenOrder = body.messages[1].content
      .filter((part) => part.type === "text")
      .map((part) => JSON.parse(part.text).assetId);
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            results: [rowEarly.id, rowLater.id].map((assetId) => ({
              assetId,
              caption: `Shot ${assetId}`,
              objects: ["building"],
              activities: [],
              tags: ["city"],
              ocr: [],
              category: "photo",
              evidence: [{ id: "e1", kind: "visual", text: "Street view" }],
              date: null,
              location: null,
              event: null,
            })),
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const { sql, queries } = harness((q, values) => {
    if (q.includes("RETURNING *")) return [rowLater];
    if (q.includes("RETURNING target.*") && q.includes("ORDER BY coalesce")) return [rowEarly];
    if (q.includes("UPDATE assets SET result=")) return [{ id: values[2] }];
    return [];
  });
  const engine = new Engine(sql, {}, {
    aiProvider: "direct",
    vision: { key: "fake", base: "http://qwen.test/v1", model: "qwen4", reasoningEffort: "xhigh", batchSize: 4 },
  });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true } });
  engine.asset = async (_o, id) => ({
    id,
    type: "IMAGE",
    originalFileName: `${id}.jpg`,
    exifInfo: { latitude: 40.7, longitude: -74.0, dateTimeOriginal: times[id] },
  });
  engine.context = async (_o, _row, asset) => ({ assetId: asset.id, neighbors: [] });
  engine.images = async (_o, asset) => [{ label: { role: "target", assetId: asset.id }, url: "data:image/jpeg;base64,AAAA" }];
  engine.modelCall = async (_owner, send) => send(new AbortController().signal);

  assert.equal(await engine.work(), true);
  assert.ok(queries.some((q) => q.query.includes("RETURNING target.*") && q.query.includes("ORDER BY coalesce")));
  assert.deepEqual(seenOrder, ["asset-early", "asset-late"]);
});

test("deep single-photo analysis attaches up to 2 compact ±15 min visual series neighbors", async (t) => {
  const imageRequests = [];
  let sentContent = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    sentContent = JSON.parse(init.body).messages[1].content;
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            caption: "Close-up of engraved fountain plaque",
            objects: ["plaque"],
            activities: [],
            tags: ["monument"],
            ocr: ["FOUNTAIN"],
            category: "photo",
            evidence: [{ id: "e1", kind: "visual", text: "Engraved bronze plaque" }],
            date: null,
            location: null,
            event: null,
          }),
        },
      }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  });

  const { sql } = harness((q, values) => (q.includes("RETURNING *") && !q.includes("UPDATE assets SET result="))
    ? [{ ...row, attempts: 0, provenance: { verified: true, captureDate: "2026-06-08" } }]
    : q.includes("UPDATE assets SET result=") ? [{ id: values[2] }] : []);
  const engine = new Engine(sql, {}, {
    aiProvider: "direct",
    vision: { key: "fake", base: "http://qwen.test/v1", model: "qwen4", reasoningEffort: "xhigh", batchSize: 4 },
  });
  engine.owner = async () => ({ id: "owner", settings: { enabled: true, webLookup: false } });
  engine.asset = async (_o, id) => ({
    id,
    type: "IMAGE",
    originalFileName: `${id}.jpg`,
    exifInfo: { dateTimeOriginal: "2026-06-08T14:00:00Z" },
  });
  engine.context = async () => ({
    neighbors: [],
    seriesNeighbors: [
      { id: "prev-near", relation: "previous", minutesOffset: -3, exifGps: { latitude: 48.85, longitude: 2.35 } },
      { id: "next-near", relation: "next", minutesOffset: 6 },
      { id: "prev-far", relation: "previous", minutesOffset: -45 },
    ],
  });
  engine.images = async (_o, asset, opts) => {
    imageRequests.push({ id: asset.id, opts });
    return [{ label: { role: "target", assetId: asset.id }, url: `data:image/jpeg;base64,${asset.id}` }];
  };
  engine.modelCall = async (_owner, send) => send(new AbortController().signal);

  assert.equal(await engine.work(), true);
  assert.deepEqual(imageRequests, [
    { id: "asset", opts: { includeDetails: false, maxDimension: 1280 } },
    { id: "prev-near", opts: { includeDetails: false, maxDimension: 768 } },
    { id: "next-near", opts: { includeDetails: false, maxDimension: 768 } },
  ]);
  const labels = sentContent
    .filter((part) => part.type === "text")
    .slice(1)
    .map((part) => JSON.parse(part.text));
  assert.equal(labels[0].role, "target");
  assert.equal(labels[1].role, "neighbor");
  assert.equal(labels[1].relation, "previous");
  assert.equal(labels[1].minutesOffset, -3);
  assert.equal(labels[1].exifGps.latitude, 48.85);
  assert.equal(labels[2].role, "neighbor");
  assert.equal(labels[2].relation, "next");
  assert.equal(labels[2].minutesOffset, 6);
});
