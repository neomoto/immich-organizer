import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { connect } from "../src/store.mjs";

test("keeper HTTP schedule is owner-scoped and removed chat routes 404", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const administration = await connect(process.env.TEST_DATABASE_URL);
  const schema = `keeper_http_${randomUUID().replaceAll("-", "")}`;
  await administration`CREATE SCHEMA ${administration(schema)}`;
  const database = new URL(process.env.TEST_DATABASE_URL);
  database.searchParams.set("options", `-c search_path=${schema}`);
  const sql = await connect(database.toString());
  const owner = randomUUID();
  const other = randomUUID();
  const secret = "synthetic-keeper-http-secret-32-characters";
  const mock = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: randomUUID(), ownerId: owner, visibility: "timeline", exifInfo: {} }));
  });
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, ["src/server.mjs"], {
    cwd: new URL("../", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      ORGANIZER_DATABASE_URL: database.toString(),
      ORGANIZER_SECRET: secret,
      IMMICH_URL: `http://127.0.0.1:${mock.address().port}`,
      VISION_API_KEY: "",
    },
    stdio: "ignore",
  });
  const call = (path, method = "GET", body, who = owner) => fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { authorization: `Bearer ${secret}`, "x-organizer-owner": who, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  try {
    let ready = false;
    for (let index = 0; index < 100; index++) {
      try {
        if ((await call("/status")).ok) { ready = true; break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(ready, true);
    await sql`INSERT INTO owners(id,credential,settings) VALUES(${owner},'test','{}'),(${other},'test','{}')`;
    const removed = [
      ["/keeper/sessions", "POST", { title: "Keeper HTTP" }],
      ["/keeper/sessions", "GET"],
      [`/keeper/sessions/${randomUUID()}`, "GET"],
      [`/keeper/sessions/${randomUUID()}/messages`, "GET"],
      [`/keeper/sessions/${randomUUID()}/messages`, "POST", { content: "hello" }],
      [`/keeper/sessions/${randomUUID()}/runs`, "GET"],
      [`/keeper/runs/${randomUUID()}`, "GET"],
      [`/keeper/runs/${randomUUID()}/events`, "GET"],
      [`/keeper/runs/${randomUUID()}/stop`, "POST", {}],
      [`/keeper/runs/${randomUUID()}/resume`, "POST", {}],
    ];
    for (const [path, method, body] of removed) {
      assert.equal((await call(path, method, body)).status, 404, `${method} ${path} chat route must be gone`);
    }
    const schedule = await (await call("/keeper/schedule")).json();
    assert.equal(schedule.enabled, false);
    const scheduled = await (await call("/keeper/schedule", "PUT", { enabled: true, hour: 3, timeZone: "UTC" })).json();
    assert.equal(scheduled.enabled, true);
    const isolated = await (await call("/keeper/schedule", "GET", undefined, other)).json();
    assert.equal(isolated.enabled, false, "keeper schedule must be owner-scoped");
    assert.equal((await call("/keeper/schedule", "PUT", { hour: 25 })).status, 400);
  } finally {
    child.kill("SIGKILL");
    await once(child, "exit");
    await new Promise((resolve) => mock.close(resolve));
    await sql`DELETE FROM keeper_events WHERE owner IN (${owner},${other})`;
    await sql`DELETE FROM keeper_messages WHERE owner IN (${owner},${other})`;
    await sql`DELETE FROM keeper_mutations USING keeper_runs WHERE keeper_mutations.run=keeper_runs.id AND keeper_runs.owner IN (${owner},${other})`;
    await sql`DELETE FROM keeper_runs WHERE owner IN (${owner},${other})`;
    await sql`DELETE FROM keeper_sessions WHERE owner IN (${owner},${other})`;
    await sql`DELETE FROM keeper_schedule WHERE owner IN (${owner},${other})`;
    await sql`DELETE FROM owners WHERE id IN (${owner},${other})`;
    await sql.end();
    await administration`DROP SCHEMA ${administration(schema)} CASCADE`;
    await administration.end();
  }
});
