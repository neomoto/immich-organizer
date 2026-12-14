import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { connect, secretBox } from "../src/store.mjs";

const database = process.env.TEST_DATABASE_URL;

function listen(server) {
  server.listen(0, "127.0.0.1");
  return once(server, "listening").then(() => server.address().port);
}

test(
  "whole-library search uses native permission checks, owner evidence, cursors, and fallback",
  { skip: !database, timeout: 120_000 },
  async () => {
    const administration = await connect(database);
    const schema = `search_${randomUUID().replaceAll("-", "")}`;
    await administration`CREATE SCHEMA ${administration(schema)}`;
    const scoped = new URL(database);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    const sql = await connect(scoped.toString());
    const owner = randomUUID();
    const foreignOwner = randomUUID();
    const album = randomUUID();
    const secret = "synthetic-search-test-secret-at-least-32-characters";
    const box = secretBox(secret);
    let native = null;
    let provider = null;
    let child = null;
    try {
    const ownerAssets = Array.from({ length: 220 }, (_, index) => ({
      id: randomUUID(),
      ownerId: owner,
      type: "IMAGE",
      visibility: "timeline",
      isTrashed: false,
      isOffline: false,
      deletedAt: null,
      originalFileName: `beach-${index}.jpg`,
      createdAt: `2018-08-${String((index % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
      fileCreatedAt: `2018-08-${String((index % 28) + 1).padStart(2, "0")}T12:00:00.000Z`,
      exifInfo: { description: "ordinary beach photo" },
    }));
    const partnerAsset = {
      id: randomUUID(),
      ownerId: foreignOwner,
      type: "IMAGE",
      visibility: "timeline",
      isTrashed: false,
      isOffline: false,
      deletedAt: null,
      originalFileName: "beach-partner.jpg",
      createdAt: "2018-08-15T12:00:00.000Z",
      fileCreatedAt: "2018-08-15T12:00:00.000Z",
      exifInfo: { description: "shared beach photo" },
    };
    // Put the partner candidate after the first two pages so revocation is
    // checked on a persisted continuation rather than only on a fresh query.
    const nativeAssets = [...ownerAssets, partnerAsset];
    const hidden = { ...ownerAssets[1], id: randomUUID(), visibility: "hidden", originalFileName: "beach-hidden.mp4" };
    const offline = { ...ownerAssets[2], id: randomUUID(), isOffline: true, originalFileName: "beach-offline.jpg" };
    const deleted = { ...ownerAssets[3], id: randomUUID(), deletedAt: "2026-09-05T00:00:00.000Z", originalFileName: "beach-deleted.jpg" };
    nativeAssets.push(hidden, offline, deleted);
    // A visible stack: the primary must remain searchable while the hidden
    // companion must not. Native search items never carry the stack
    // relation; asset detail does.
    const stackId = randomUUID();
    const stackPrimaryId = randomUUID();
    const stackPrimary = {
      id: stackPrimaryId,
      ownerId: owner,
      type: "IMAGE",
      visibility: "timeline",
      isTrashed: false,
      isOffline: false,
      deletedAt: null,
      originalFileName: "beach-stack-primary.jpg",
      createdAt: "2018-08-16T12:00:00.000Z",
      fileCreatedAt: "2018-08-16T12:00:00.000Z",
      exifInfo: { description: "stacked beach photo" },
      stack: { id: stackId, primaryAssetId: stackPrimaryId, assetCount: 2 },
    };
    const stackChild = {
      ...stackPrimary,
      id: randomUUID(),
      originalFileName: "beach-stack-child.jpg",
      createdAt: "2018-08-17T12:00:00.000Z",
      fileCreatedAt: "2018-08-17T12:00:00.000Z",
      stack: { id: stackId, primaryAssetId: stackPrimaryId, assetCount: 2 },
    };
    // Location fixtures: a filename-only match and an OCR-only match, both
    // with a valid EXIF location that a location filter must not discard.
    const lisbonFilename = {
      ...ownerAssets[5],
      id: randomUUID(),
      originalFileName: "beach-lisbon.jpg",
      exifInfo: { description: "sunny beach photo", city: "Lisbon", country: "Portugal" },
    };
    const lisbonOcr = {
      ...ownerAssets[6],
      id: randomUUID(),
      originalFileName: "IMG_0701.jpg",
      exifInfo: { description: "", city: "Lisbon", country: "Portugal" },
      ocr: "boarding pass lisbon airport",
    };
    nativeAssets.push(stackPrimary, stackChild, lisbonFilename, lisbonOcr);
    let partnerVisible = true;
    let albumVisible = true;
    let metadataCalls = 0;
    let smartCalls = 0;
    let providerCalls = 0;
    let assetCalls = 0;
    let thumbnailCalls = 0;
    native = createServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      const url = new URL(req.url, "http://native");
      const path = url.pathname;
      if (path === "/api/search/metadata" && req.method === "POST") {
        metadataCalls++;
        const body = await new Promise((resolve, reject) => {
          const chunks = [];
          req.on("data", (chunk) => chunks.push(chunk));
          req.on("end", () => resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}));
          req.on("error", reject);
        });
        const page = Number(body.page || 1);
        const size = Number(body.size || 1000);
        // Honor the native search projections: album/id/date/type and the
        // text fields the worker probes, EXIF only when requested, and the
        // stack relation never — native search items do not carry it.
        let matching = body.albumIds?.includes(album) ? [ownerAssets[0], partnerAsset] : nativeAssets;
        if (body.id) matching = matching.filter((item) => item.id === body.id);
        if (body.type) matching = matching.filter((item) => item.type === body.type);
        if (body.originalFileName) {
          matching = matching.filter((item) => item.originalFileName.toLowerCase().includes(body.originalFileName.toLowerCase()));
        }
        if (body.description) {
          matching = matching.filter((item) => (item.exifInfo?.description || "").toLowerCase().includes(body.description.toLowerCase()));
        }
        if (body.ocr) {
          matching = matching.filter((item) => (item.ocr || "").toLowerCase().includes(body.ocr.toLowerCase()));
        }
        const takenAfter = body.takenAfter ? new Date(body.takenAfter).getTime() : -Infinity;
        const takenBefore = body.takenBefore ? new Date(body.takenBefore).getTime() : Infinity;
        matching = matching.filter((item) => {
          const taken = new Date(item.fileCreatedAt).getTime();
          return taken >= takenAfter && taken <= takenBefore;
        });
        const filtered = matching.map(({ stack, ...item }) =>
          body.withExif === false ? { ...item, exifInfo: undefined } : item);
        const items = filtered.slice((page - 1) * size, page * size);
        res.end(JSON.stringify({ assets: { items, nextPage: page * size < filtered.length ? String(page + 1) : null } }));
        return;
      }
      if (path === "/api/search/smart" && req.method === "POST") {
        smartCalls++;
        res.statusCode = 503;
        res.end(JSON.stringify({ error: "CLIP unavailable" }));
        return;
      }
      if (path.startsWith("/api/assets/") && req.method === "GET") {
        const id = path.split("/")[3];
        if (path.endsWith("/thumbnail")) {
          thumbnailCalls++;
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "thumbnail must not be requested by search" }));
          return;
        }
        assetCalls++;
        const item = nativeAssets.find((candidate) => candidate.id === id) || (id === partnerAsset.id ? partnerAsset : null);
        if (!item || (item.id === partnerAsset.id && !partnerVisible)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "not available" }));
          return;
        }
        res.end(JSON.stringify(item));
        return;
      }
      if (path === `/api/albums/${album}` && req.method === "GET") {
        if (!albumVisible) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "not available" }));
          return;
        }
        res.end(JSON.stringify({ id: album, albumUsers: [] }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });
    provider = createServer((_req, res) => {
      providerCalls++;
      res.statusCode = 503;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "provider unavailable" }));
    });
    const nativePort = await listen(native);
    const providerPort = await listen(provider);
    await sql`INSERT INTO owners(id,credential,settings) VALUES(${owner},${box.seal("synthetic-immich-api-key")},'{"enabled":false}')`;
    const evidenceAsset = ownerAssets[0];
    await sql`INSERT INTO assets(owner,id,checksum,snapshot,result,revision,status)
      VALUES(${owner},${evidenceAsset.id},'hash',${sql.json({ ...evidenceAsset, ownerId: owner })},${sql.json({ caption: "private owner beach", evidence: [{ id: "owner-evidence", kind: "visual", text: "Private owner evidence" }] })},4,'analyzed')`;
    // This row intentionally claims the partner belongs to the viewer. Native
    // ownerId remains authoritative, so it must neither boost nor disclose it.
    await sql`INSERT INTO assets(owner,id,checksum,snapshot,result,revision,status)
      VALUES(${owner},${partnerAsset.id},'partner-hash',${sql.json({ ...partnerAsset, ownerId: owner })},${sql.json({ caption: "private partner evidence", evidence: [{ id: "partner-evidence", kind: "visual", text: "Should never appear" }] })},9,'analyzed')`;
    const probe = createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));
    child = spawn(process.execPath, ["src/server.mjs"], {
      cwd: new URL("../", import.meta.url),
      env: {
        ...process.env,
        PORT: String(port),
        ORGANIZER_DATABASE_URL: scoped.toString(),
        ORGANIZER_SECRET: secret,
        IMMICH_URL: `http://127.0.0.1:${nativePort}`,
        VISION_BASE_URL: `http://127.0.0.1:${providerPort}/v1`,
        VISION_API_KEY: "synthetic-provider-key",
      },
      stdio: process.env.SEARCH_DEBUG ? "inherit" : "ignore",
    });
    const call = (body, who = owner) => fetch(`http://127.0.0.1:${port}/search`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "x-organizer-owner": who,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
      let ready = false;
      for (let index = 0; index < 100; index++) {
        try {
          if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) { ready = true; break; }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(ready, true);
      const beforeAssets = await sql`SELECT id,status,revision FROM assets WHERE owner=${owner} ORDER BY id`;
      const firstResponse = await call({ query: "beach photos", limit: 100 });
      const firstText = await firstResponse.text();
      assert.equal(firstResponse.status, 200, firstText);
      const first = JSON.parse(firstText);
      assert.equal(providerCalls, 1, "the initial query makes one bounded text interpretation attempt");
      assert.equal(first.fallback, true);
      assert.equal(first.provider, "fallback");
      assert.equal(first.results.length, 100);
      assert.match(first.results.find((result) => result.asset.id === evidenceAsset.id).privateEvidence.caption, /private owner/);
      assert.equal(first.results.some((result) => result.asset.id === hidden.id), false);
      assert.equal(first.results.some((result) => result.asset.id === offline.id), false);
      assert.equal(first.results.some((result) => result.asset.id === deleted.id), false);
      assert.equal(first.results.some((result) => result.asset.id === partnerAsset.id), false);
      assert.ok(first.nextCursor);
      const secondResponse = await call({ query: "beach photos", filters: first.interpretation.filters, limit: 100, searchId: first.searchId, cursor: first.nextCursor });
      assert.equal(secondResponse.status, 200);
      const second = await secondResponse.json();
      assert.equal(new Set([...first.results, ...second.results].map((result) => result.asset.id)).size, first.results.length + second.results.length);
      const tampered = JSON.parse(Buffer.from(first.nextCursor, "base64url").toString("utf8"));
      tampered.p += 1;
      const invalidCursor = await call({ query: "beach photos", filters: first.interpretation.filters, limit: 100, searchId: first.searchId, cursor: Buffer.from(JSON.stringify(tampered)).toString("base64url") });
      assert.equal(invalidCursor.status, 400);
      assert.equal((await invalidCursor.json()).code, "invalid_cursor");
      const partnerResponse = await call({ query: "partner", limit: 10 });
      assert.equal(partnerResponse.status, 200);
      const partnerBeforeRevoke = (await partnerResponse.json()).results.find((result) => result.asset.id === partnerAsset.id);
      assert.ok(partnerBeforeRevoke);
      assert.equal(partnerBeforeRevoke.access, "partner");
      assert.equal(partnerBeforeRevoke.privateEvidence, undefined);
      partnerVisible = false;
      const thirdResponse = await call({ query: "beach photos", filters: first.interpretation.filters, limit: 100, searchId: first.searchId, cursor: second.nextCursor });
      assert.equal(thirdResponse.status, 200);
      const third = await thirdResponse.json();
      assert.equal(third.results.some((result) => result.asset.id === partnerAsset.id), false);
      const combined = [...first.results, ...second.results, ...third.results];
      assert.equal(combined.length, 222, "the snapshot returns every visible owner asset beyond the pilot");
      assert.equal(new Set(combined.map((result) => result.asset.id)).size, 222);
      assert.equal(combined.some((result) => result.asset.id === stackPrimary.id), true,
        "a visible stack primary must remain searchable");
      assert.equal(combined.some((result) => result.asset.id === stackChild.id), false,
        "a hidden stack companion must stay excluded");
      assert.equal(combined.some((result) => result.asset.id === lisbonFilename.id), true);
      assert.equal(combined.some((result) => result.asset.id === ownerAssets.at(-1).id), true);
      assert.equal(third.nextCursor, null, "the terminal page must close the persisted snapshot");
      albumVisible = false;
      const albumRevoked = await call({ query: "beach", filters: { albumIds: [album] }, limit: 10 });
      assert.equal(albumRevoked.status, 404);
      assert.equal((await albumRevoked.json()).code, "album_access_denied");
      const locatedResponse = await call({ query: "beach", filters: { location: "lisbon" }, limit: 100 });
      assert.equal(locatedResponse.status, 200);
      const located = await locatedResponse.json();
      assert.deepEqual(located.results.map((result) => result.asset.id), [lisbonFilename.id],
        "a filename-only match with a valid location must survive the location filter");
      const ocrResponse = await call({ query: "boarding", filters: { location: "lisbon" }, limit: 100 });
      assert.equal(ocrResponse.status, 200);
      const ocrLocated = await ocrResponse.json();
      assert.deepEqual(ocrLocated.results.map((result) => result.asset.id), [lisbonOcr.id],
        "an OCR-only match with a valid location must survive the location filter");
      const snapshotCount = (await sql`SELECT count(*)::int AS count FROM search_snapshots WHERE owner=${owner}`)[0].count;
      assert.ok(snapshotCount > 2, "retention must be exercised across several snapshots for one owner");
      await sql`INSERT INTO owners(id,credential) VALUES(${foreignOwner},${box.seal("synthetic-foreign-owner-key")})`;
      const staleForeign = randomUUID();
      const staleOwn = randomUUID();
      await sql`INSERT INTO search_snapshots(id,owner,query,filters,request_filters,normalized_key,interpretation,provider,fallback,created_at)
        VALUES(${staleForeign},${foreignOwner},'stale foreign',${sql.json({})},${sql.json({})},'stale',${sql.json({})},'fallback',true,now() - interval '8 days')`;
      await sql`INSERT INTO search_snapshots(id,owner,query,filters,request_filters,normalized_key,interpretation,provider,fallback,created_at)
        VALUES(${staleOwn},${owner},'stale own',${sql.json({})},${sql.json({})},'stale',${sql.json({})},'fallback',true,now() - interval '8 days')`;
      const expired = await call({ query: "beach photos", searchId: staleOwn, limit: 10 });
      assert.equal(expired.status, 400);
      assert.equal((await expired.json()).code, "expired_cursor");
      const pruneTrigger = await call({ query: "beach photos", limit: 1 });
      assert.equal(pruneTrigger.status, 200);
      assert.equal((await sql`SELECT count(*)::int AS count FROM search_snapshots WHERE id IN (${staleForeign},${staleOwn})`)[0].count, 0,
        "a fresh search must prune stale snapshots of every owner, not only its own");
      assert.equal(metadataCalls > 0, true);
      assert.equal(smartCalls > 0, true);
      assert.equal(providerCalls, 6, "each fresh query makes one bounded interpretation attempt");
      assert.equal(thumbnailCalls, 0);
      assert.deepEqual(await sql`SELECT id,status,revision FROM assets WHERE owner=${owner} ORDER BY id`, beforeAssets, "search must not enroll or mutate analysis rows");
      assert.equal((await sql`SELECT count(*)::int AS count FROM search_snapshots WHERE owner=${owner}`)[0].count <= 32, true);
    } finally {
      if (child) {
        child.kill("SIGKILL");
        await once(child, "exit");
      }
      if (native) await new Promise((resolve) => native.close(resolve));
      if (provider) await new Promise((resolve) => provider.close(resolve));
      try {
        await sql`DELETE FROM search_candidates USING search_snapshots WHERE search_candidates.search_id=search_snapshots.id AND search_snapshots.owner=${owner}`;
        await sql`DELETE FROM search_snapshots WHERE owner=${owner}`;
        await sql`DELETE FROM assets WHERE owner=${owner}`;
        await sql`DELETE FROM owners WHERE id IN (${owner},${foreignOwner})`;
        await sql.end();
      } catch {
        // Setup may fail before the schema tables exist; the cascade drop below is the backstop.
      }
      await administration`DROP SCHEMA ${administration(schema)} CASCADE`;
      await administration.end();
    }
  },
);
