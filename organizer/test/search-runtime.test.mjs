import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

const runtimeUrl = process.env.SEARCH_RUNTIME_URL;
const project = 'immich-organizer-runtime-test';
const root = new URL('../..', import.meta.url);
const password = 'Synthetic-local-test-password!';
const query = 'beach photos from summer 2018';

function compose(args) {
  return execFileSync('docker', ['compose', '-p', project, '-f', 'organizer/compose.test.yaml', ...args],
    { cwd: root, encoding: 'utf8', timeout: 60_000, stdio: 'pipe' }).trim();
}

const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";

test('real Immich search permissions, complete pagination, and optional worker', {
  skip: !runtimeUrl,
  timeout: 300_000,
}, async (t) => {
  const base = new URL(runtimeUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(base.hostname) && base.port === '18283',
    'search runtime mutations require the direct isolated backend on port18283');
  const container = compose(['ps', '-q', 'immich-server']);
  assert.ok(container && !container.includes('\n'), 'one synthetic server must be running');
  const label = execFileSync('docker', ['inspect', '--format',
    '{{index .Config.Labels "com.docker.compose.project"}}', container], { encoding: 'utf8' }).trim();
  assert.equal(label, project);

  async function api(token, path, body, method = body === undefined ? 'GET' : 'POST', extraHeaders = {}) {
    const response = await fetch(base.origin + '/api' + path, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...extraHeaders,
      },
      ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  }
  function success(result) {
    assert.ok(result.status >= 200 && result.status < 300,
      'HTTP ' + result.status + ': ' + JSON.stringify(result.data));
    return result.data;
  }
  async function login(email) {
    return success(await api(null, '/auth/login', { email, password })).accessToken;
  }
  async function createUser(adminToken, label) {
    const email = 'search-' + label + '-' + randomUUID() + '@example.invalid';
    const user = success(await api(adminToken, '/admin/users', {
      email, password, name: 'Synthetic search ' + label, shouldChangePassword: false, notify: false,
    }));
    return { id: user.id, token: await login(email) };
  }
  async function upload(owner, name, index, year = 2018) {
    const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24',
      '-video_size', '16x16', '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
    { input: randomBytes(16 * 16 * 3), timeout: 10_000 });
    const form = new FormData();
    form.append('assetData', new Blob([png], { type: 'image/png' }), name);
    form.append('deviceAssetId', randomUUID());
    form.append('deviceId', 'family-search-runtime');
    const captured = new Date(Date.UTC(year, 6, 1, 12, index)).toISOString();
    form.append('fileCreatedAt', captured);
    form.append('fileModifiedAt', captured);
    const id = success(await api(owner.token, '/assets', form)).id;
    assert.match(id, /^[0-9a-f-]{36}$/i);
    return id;
  }
  async function search(owner, body = {}) {
    return success(await api(owner.token, '/organizer/search', { query, limit: 100, ...body }));
  }
  async function remaining(owner, first, body = {}) {
    const results = [...first.results];
    const seen = new Set();
    let page = first;
    while (page.nextCursor) {
      assert.ok(!seen.has(page.nextCursor) && seen.size < 30, 'pagination must advance and terminate');
      seen.add(page.nextCursor);
      page = await search(owner, { ...body, searchId: first.searchId, cursor: page.nextCursor });
      results.push(...page.results);
    }
    assert.equal(new Set(results.map((item) => item.asset.id)).size, results.length, 'no duplicate results');
    return results;
  }
  async function assertWholeLibrary(owner, first, expected, excluded, body = {}) {
    const results = await remaining(owner, first, body);
    const ids = new Set(results.map((item) => item.asset.id));
    assert.equal(ids.size, expected.length, 'all eligible matching assets must be pageable');
    for (const id of expected) assert.ok(ids.has(id), 'missing expected asset ' + id);
    for (const id of excluded) assert.ok(!ids.has(id), 'ineligible asset leaked into search');
    return results;
  }

  const admin = await login('organizer-test@example.invalid');
  assert.equal((await api(admin, '/organizer/search', { query: '' })).status, 400,
    'rebuild the synthetic server with the family search route before seeding fixtures');
  const owner = await createUser(admin, 'owner');
  const other = await createUser(admin, 'other');
  const ids = [];
  const excluded = [];
  let workerStopped = false;
  try {
    for (let index = 0; index < 210; index++) {
      ids.push(await upload(owner, 'beach-' + index + '.png', index));
    }
    excluded.push(await upload(owner, 'beach-wrong-year.png', 1, 2017));
    const hidden = await upload(owner, 'beach-hidden.png', 300);
    success(await api(owner.token, '/assets/' + hidden, { visibility: 'hidden' }, 'PUT'));
    excluded.push(hidden);
    const locked = await upload(owner, 'beach-locked.png', 301);
    // v3.2 requires an elevated session to read back a locked asset.
    success(await api(owner.token, '/auth/pin-code', { pinCode: '424242' }));
    success(await api(owner.token, '/auth/session/unlock', { pinCode: '424242' }));
    success(await api(owner.token, '/assets/' + locked, { visibility: 'locked' }, 'PUT'));
    excluded.push(locked);
    const trashed = await upload(owner, 'beach-trash.png', 302);
    success(await api(owner.token, '/assets', { ids: [trashed] }, 'DELETE'));
    excluded.push(trashed);
    const otherAsset = await upload(other, 'beach-other-owner.png', 500);
    excluded.push(otherAsset);
    t.diagnostic('Synthetic fixture ready: 210 matching owner photos plus exclusion controls and a second account.');

    await t.test('unconnected fallback rejects impossible dates as bad requests', async () => {
      const invalid = await api(owner.token, '/organizer/search', {
        query: 'beach', filters: { date: { from: '2018-99-01', to: '2018-12-31' } },
      });
      assert.equal(invalid.status, 400);
    });

    await t.test('unconnected account gets complete native fallback with interpreted dates', async () => {
      assert.equal(success(await api(owner.token, '/organizer/status')).connected, false);
      const first = await search(owner);
      assert.equal(first.fallback, true);
      assert.ok(first.nextCursor, 'native fallback cannot report a truncated page as complete');
      const foreign = await api(other.token, '/organizer/search', {
        query, limit: 100, searchId: first.searchId, cursor: first.nextCursor,
      });
      assert.ok(foreign.status >= 400 && foreign.status < 500);
      await assertWholeLibrary(owner, first, ids, excluded);
    });

    success(await api(owner.token, '/organizer/connect', {}));
    success(await api(other.token, '/organizer/connect', {}));
    const settings = success(await api(owner.token, '/organizer/status')).settings;
    assert.equal(settings.enabled, false);
    const native = success(await api(owner.token, '/assets/' + ids[0]));
    const cacheResult = { caption: 'ultravioletsecrets', evidence: [
      { id: 'synthetic-evidence', kind: 'visual', text: 'Owner-only synthetic evidence' },
    ] };
    compose(['exec', '-T', 'organizer-db', 'psql', '-U', 'postgres', '-d', 'organizer',
      '-v', 'ON_ERROR_STOP=1', '-c',
      'INSERT INTO assets(owner,id,checksum,snapshot,result,revision,status) VALUES(' +
      [owner.id, ids[0], native.checksum, JSON.stringify(native), JSON.stringify(cacheResult)].map(literal).join(',') +
      ",1,'analyzed') ON CONFLICT(owner,id) DO UPDATE SET result=EXCLUDED.result"]);
    const before = success(await api(owner.token, '/organizer/status'));

    await t.test('connected search spans the library without enrolling or analyzing photos', async () => {
      await assertWholeLibrary(owner, await search(owner), ids, excluded);
      const cached = await search(owner, { query: 'ultravioletsecrets' });
      assert.equal(cached.results.length, 1);
      assert.equal(cached.results[0].asset.id, ids[0]);
      assert.equal(cached.results[0].privateEvidence.caption, 'ultravioletsecrets');
      const after = success(await api(owner.token, '/organizer/status'));
      assert.deepEqual(after.counts, before.counts);
      assert.equal(after.runs.length, before.runs.length);
    });

    const album = success(await api(owner.token, '/albums', {
      albumName: 'Synthetic search album', assetIds: [ids[0], ids[1]],
      albumUsers: [{ userId: other.id, role: 'viewer' }],
    }));
    await t.test('shared album is searchable without partner access and evidence stays private', async () => {
      const response = await search(other, { filters: { albumIds: [album.id] }, limit: 1 });
      assert.equal(response.results.length, 1);
      assert.ok(response.nextCursor);
      assert.equal(response.results[0].privateEvidence, undefined);
      const cache = await search(other, { query: 'ultravioletsecrets', filters: { albumIds: [album.id] } });
      assert.equal(cache.results.length, 0);
      success(await api(owner.token, '/albums/' + album.id + '/user/' + other.id, undefined, 'DELETE'));
      const revoked = await api(other.token, '/organizer/search', {
        query, filters: { albumIds: [album.id] }, limit: 1,
        searchId: response.searchId, cursor: response.nextCursor,
      });
      assert.ok([403, 404].includes(revoked.status), 'revoked album continuation must be denied');
    });
    // Isolate the later partner test even if an earlier album assertion failed.
    await api(owner.token, '/albums/' + album.id + '/user/' + other.id, undefined, 'DELETE');

    await t.test('valid public guest cannot use private family search', async () => {
      const link = success(await api(owner.token, '/shared-links', {
        type: 'ALBUM', albumId: album.id, allowUpload: false, allowDownload: false, showMetadata: false,
      }));
      const headers = { 'x-immich-share-key': link.key };
      assert.equal((await api(null, '/shared-links/me', undefined, 'GET', headers)).status, 200);
      assert.ok([401, 403].includes((await api(null, '/organizer/search', { query }, 'POST', headers)).status));
    });

    await t.test('partner revocation removes unseen candidates from continuation pages', async () => {
      success(await api(owner.token, '/partners', { sharedWithId: other.id }));
      success(await api(other.token, '/partners/' + owner.id, { inTimeline: true }, 'PUT'));
      const first = await search(other, { limit: 2 });
      assert.equal(first.results.length, 2);
      assert.ok(first.results.some((item) => item.asset.id !== otherAsset));
      assert.ok(first.nextCursor);
      success(await api(owner.token, '/partners/' + other.id, undefined, 'DELETE'));
      const rest = await search(other, { limit: 100, searchId: first.searchId, cursor: first.nextCursor });
      assert.ok(rest.results.every((item) => item.asset.id === otherAsset), 'revoked partner photos cannot survive');
      const stolen = await api(other.token, '/organizer/search', {
        query, searchId: (await search(owner)).searchId, limit: 10,
      });
      assert.ok([403, 404].includes(stolen.status), 'another owner cannot reuse a search snapshot');
    });

    await t.test('worker outage keeps native pagination useful through worker recovery', async () => {
      workerStopped = true;
      compose(['stop', '-t', '5', 'organizer']);
      const first = await search(owner);
      assert.equal(first.fallback, true);
      assert.ok(first.nextCursor);
      compose(['start', 'organizer']);
      workerStopped = false;
      let workerHealthy = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        if ((await api(owner.token, '/organizer/status')).status === 200) {
          workerHealthy = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.ok(workerHealthy, 'the worker must report healthy after recovery before continuations are retested');
      await assertWholeLibrary(owner, first, ids, excluded);
      const refined = await search(owner, { searchId: first.searchId, filters: { favorite: false } });
      await assertWholeLibrary(owner, refined, ids, excluded, { filters: { favorite: false } });
    });

    await t.test('stacked primaries stay searchable and companions stay hidden', async () => {
      const primaryId = await upload(owner, 'beach-stack-primary.png', 600);
      const childId = await upload(owner, 'beach-stack-child.png', 601);
      success(await api(owner.token, '/stacks', { assetIds: [primaryId, childId] }));
      const first = await search(owner);
      const found = new Set((await remaining(owner, first)).map((item) => item.asset.id));
      assert.ok(found.has(primaryId), 'the visible stack primary must remain searchable');
      assert.ok(!found.has(childId), 'the hidden stack companion must not leak into results');
    });
  } finally {
    if (workerStopped) compose(['start', 'organizer']);
    // Retain these synthetic users and fixtures for inspection, as the existing runtime harness does.
    t.diagnostic('Synthetic search fixtures retained; no production endpoint or credentials were used.');
  }
});
