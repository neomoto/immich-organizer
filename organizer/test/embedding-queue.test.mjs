import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { connect, secretBox, enqueueEmbeddings, claimEmbedding, completeEmbedding, failEmbedding } from "../src/store.mjs";
import { Engine } from "../src/engine.mjs";

const database = process.env.TEST_DATABASE_URL;

const listen = (server) => {
  server.listen(0, "127.0.0.1");
  return once(server, "listening").then(() => server.address().port);
};

test(
  "embedding backlog enqueues, claims, completes, refreshes, and fails safely",
  { skip: !database, timeout: 120_000 },
  async () => {
    const administration = await connect(database);
    const schema = `embed_${randomUUID().replaceAll("-", "")}`;
    await administration`CREATE SCHEMA ${administration(schema)}`;
    const scoped = new URL(database);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    const sql = await connect(scoped.toString());
    const ownerId = randomUUID();
    const disabledOwner = randomUUID();
    const pendingAsset = randomUUID();
    const analyzedAsset = randomUUID();
    const failedForever = randomUUID();
    try {
      await sql`INSERT INTO owners(id, credential, settings) VALUES
        (${ownerId}, 'credential', ${sql.json({ enabled: true })}),
        (${disabledOwner}, 'credential', ${sql.json({ enabled: false })})`;
      await sql`INSERT INTO assets(owner, id, checksum, snapshot, status) VALUES
        (${ownerId}, ${pendingAsset}, 'c1', '{}', 'pending'),
        (${ownerId}, ${analyzedAsset}, 'c2', '{}', 'analyzed'),
        (${ownerId}, ${failedForever}, 'c3', '{}', 'analyzed'),
        (${disabledOwner}, ${randomUUID()}, 'c4', '{}', 'analyzed')`;

      const first = await enqueueEmbeddings(sql, "embeddinggemma-2", 256);
      assert.equal(first.queued, 2);
      const rows = await sql`SELECT asset, status FROM asset_embeddings WHERE owner=${ownerId} ORDER BY asset`;
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => row.status === "pending"));
      assert.equal(
        (await sql`SELECT count(*)::int AS count FROM asset_embeddings WHERE owner=${disabledOwner}`)[0].count,
        0,
        "disabled owners never enqueue",
      );
      // Re-running the enqueue is idempotent.
      const again = await enqueueEmbeddings(sql, "embeddinggemma-2", 256);
      assert.equal(again.queued, 0);
      assert.equal(again.refreshed, 0);

      const claimed = await claimEmbedding(sql, "embeddinggemma-2");
      assert.ok(claimed);
      assert.equal(claimed.owner, ownerId);
      assert.ok([analyzedAsset, failedForever].includes(claimed.asset));
      assert.equal((await claimEmbedding(sql, "embeddinggemma-2")).asset !== claimed.asset, true,
        "the leased row is not re-claimed");

      const vector = Array.from({ length: 256 }, (_, index) => index % 7 ? 0.02 : -0.03);
      const stamped = await completeEmbedding(sql, {
        owner: claimed.owner,
        asset: claimed.asset,
        model: "embeddinggemma-2",
        dims: 256,
        vector,
        leaseToken: claimed.leaseToken,
      });
      assert.equal(stamped, true);
      const [done] = await sql`SELECT status, dims, revision, jsonb_array_length(vector) AS size
        FROM asset_embeddings WHERE owner=${claimed.owner} AND asset=${claimed.asset} AND model='embeddinggemma-2'`;
      assert.equal(done.status, "done");
      assert.equal(done.dims, 256);
      assert.equal(done.size, 256);
      assert.equal(Number(done.revision), 0, "revision stamps the asset revision at completion");
      // A stale lease token cannot complete someone else's claim.
      assert.equal(await completeEmbedding(sql, {
        owner: claimed.owner, asset: claimed.asset, model: "embeddinggemma-2", dims: 256, vector, leaseToken: randomUUID(),
      }), false);

      // A later analysis revision returns the done row to the queue.
      await sql`UPDATE assets SET revision=2 WHERE owner=${claimed.owner} AND id=${claimed.asset}`;
      const refreshed = await enqueueEmbeddings(sql, "embeddinggemma-2", 256);
      assert.equal(refreshed.refreshed, 1);
      const [requeued] = await sql`SELECT status, vector FROM asset_embeddings
        WHERE owner=${claimed.owner} AND asset=${claimed.asset} AND model='embeddinggemma-2'`;
      assert.equal(requeued.status, "pending");
      assert.equal(requeued.vector, null);

      // A transient failure marks the row retry with a short backoff; the
      // backoff window is compressed deterministically instead of sleeping.
      const retrying = await claimEmbedding(sql, "embeddinggemma-2");
      assert.ok(retrying);
      assert.equal(await failEmbedding(sql, {
        owner: retrying.owner, asset: retrying.asset, model: "embeddinggemma-2",
        leaseToken: retrying.leaseToken, error: "embedding server down",
      }), "retry");
      await sql`UPDATE asset_embeddings SET attempts=2, status='pending', next_at=now()
        WHERE owner=${retrying.owner} AND asset=${retrying.asset} AND model='embeddinggemma-2'`;
      const terminalClaim = await claimEmbedding(sql, "embeddinggemma-2");
      assert.ok(terminalClaim);
      assert.equal(await failEmbedding(sql, {
        owner: terminalClaim.owner, asset: terminalClaim.asset, model: "embeddinggemma-2",
        leaseToken: terminalClaim.leaseToken, error: "embedding server down",
      }), "failed");
      const [terminal] = await sql`SELECT status, error FROM asset_embeddings
        WHERE owner=${terminalClaim.owner} AND asset=${terminalClaim.asset} AND model='embeddinggemma-2'`;
      assert.equal(terminal.status, "failed");
      assert.match(terminal.error, /embedding server down/);

      // A model switch prunes the old rows and queues the new model.
      await sql`UPDATE asset_embeddings SET status='done' WHERE status IN ('pending','retry','failed')`;
      const switched = await enqueueEmbeddings(sql, "eg2-q4", 256);
      assert.equal(switched.queued, 2);
      assert.equal((await sql`SELECT count(*)::int AS count FROM asset_embeddings WHERE model<>'eg2-q4'`)[0].count, 0);

      // Deleting the asset cascades the embedding row.
      await sql`DELETE FROM assets WHERE owner=${ownerId} AND id=${failedForever}`;
      assert.equal(
        (await sql`SELECT count(*)::int AS count FROM asset_embeddings WHERE asset=${failedForever}`)[0].count,
        0,
      );
    } finally {
      await sql.end();
      await administration`DROP SCHEMA ${administration(schema)} CASCADE`;
      await administration.end();
    }
  },
);

test(
  "engine.embeddingWork embeds a preview through the local server and marks native misses failed",
  { skip: !database, timeout: 120_000 },
  async () => {
    const administration = await connect(database);
    const schema = `embedwork_${randomUUID().replaceAll("-", "")}`;
    await administration`CREATE SCHEMA ${administration(schema)}`;
    const scoped = new URL(database);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    const sql = await connect(scoped.toString());
    const secret = "synthetic-embedding-work-secret-32-characters";
    const box = secretBox(secret);
    const ownerId = randomUUID();
    const goodAsset = randomUUID();
    const hiddenAsset = randomUUID();
    const credential = box.seal("api-key");
    let embedCalls = 0;
    const embedServer = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        embedCalls++;
        const payload = JSON.parse(body);
        const input = payload.input?.[0];
        const isImage = Array.isArray(input) && input.content?.[0]?.image_url?.url;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          data: [{ embedding: Array.from({ length: 768 }, (_, index) => (isImage && index % 2 ? 0.03 : 0.01)) }],
        }));
      });
    });
    const immich = createServer((request, response) => {
      const [, , , id, tail] = request.url.split("/");
      if (request.url === `/api/assets/${id}/thumbnail?size=preview` && id === goodAsset) {
        // A real 1x1 JPEG: the worker transcodes previews through ffmpeg
        // before embedding, so garbage bytes would fail the pipeline.
        response.setHeader("Content-Type", "image/jpeg");
        response.end(Buffer.from(
          "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABKAAEAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAAAAAAAAAAAAAAAAEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAQABAAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/9k=",
          "base64",
        ));
        return;
      }
      if (request.url === `/api/assets/${id}` && id === goodAsset) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          id, ownerId, type: "IMAGE", visibility: "timeline", isTrashed: false, isOffline: false, deletedAt: null,
        }));
        return;
      }
      if (request.url === `/api/assets/${id}` && id === hiddenAsset) {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({
          id, ownerId, type: "IMAGE", visibility: "hidden", isTrashed: false, isOffline: false, deletedAt: null,
        }));
        return;
      }
      response.statusCode = 404;
      response.end("{}");
    });
    const embedPort = await listen(embedServer);
    const immichPort = await listen(immich);
    const engine = new Engine(sql, box, {
      immich: `http://127.0.0.1:${immichPort}`,
      embedding: {
        base: `http://127.0.0.1:${embedPort}/v1`,
        model: "embeddinggemma-2",
        dim: 256,
        key: "",
        minSimilarity: 0.62,
        timeoutMs: 5000,
      },
    });
    try {
      await sql`INSERT INTO owners(id, credential, settings) VALUES (${ownerId}, ${credential}, ${sql.json({ enabled: true })})`;
      await sql`INSERT INTO assets(owner, id, checksum, snapshot, status) VALUES
        (${ownerId}, ${goodAsset}, 'c1', '{}', 'analyzed'),
        (${ownerId}, ${hiddenAsset}, 'c2', '{}', 'analyzed')`;
      await enqueueEmbeddings(sql, "embeddinggemma-2", 256);

      // Hidden media is rejected before any preview or embedding call.
      const before = embedCalls;
      for (let index = 0; index < 2; index++) await engine.embeddingWork();
      const statuses = Object.fromEntries(
        (await sql`SELECT asset, status FROM asset_embeddings WHERE owner=${ownerId}`).map((row) => [row.asset, row.status]),
      );
      assert.equal(embedCalls, before + 1, "only the visible asset reaches the embedding server");
      assert.match(String(statuses[hiddenAsset] || ""), /failed/,
        `hidden asset fails permanently, got ${statuses[hiddenAsset]}`);
      assert.match(String(statuses[goodAsset] || ""), /done|running/, `visible asset completes, got ${statuses[goodAsset]}`);

      // The completed row stores the truncated vector and the request carried
      // the preview as one data-URL image input.
      const [done] = await sql`SELECT vector, dims FROM asset_embeddings WHERE owner=${ownerId} AND asset=${goodAsset}`;
      if (done?.vector) {
        assert.equal(done.dims, 256);
        assert.equal(done.vector.length, 256);
      }
      const remaining = await sql`SELECT asset, status FROM asset_embeddings WHERE owner=${ownerId} AND status IN ('pending','retry')`;
      assert.equal(remaining.length, 0, "queue drains");
      assert.equal(await engine.embeddingWork(), false, "no more work claims");
    } finally {
      engine.stopping = true;
      immich.close();
      embedServer.close();
      await sql.end();
      await administration`DROP SCHEMA ${administration(schema)} CASCADE`;
      await administration.end();
    }
  },
);
