import { createHash, randomUUID } from "node:crypto";
import { unchanged } from "./policy.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OPERATIONS = new Set(["analyze_photos", "check_dates_places", "reprocess_findings"]);
// Advertised in the UI but not implemented yet; rejected at task creation.
const COMING_SOON_OPERATIONS = new Set(["group_events", "find_duplicates", "cleanup_candidates"]);

/** Task options can narrow which suggestion kinds a task emits. Absent
 * options keep the full set for older callers; `check_dates_places` always
 * narrows to date and location corrections. */
const OPTION_KINDS = { dates: "date", places: "location", descriptions: "description" };
const taskKinds = (task) => {
  if (task.operation === "check_dates_places") return new Set(["date", "location"]);
  const options = task.options || {};
  const present = Object.keys(OPTION_KINDS).filter((key) => key in options);
  if (!present.length) return null;
  return new Set(present.filter((key) => options[key] !== false).map((key) => OPTION_KINDS[key]));
};

const TASK_STATUSES = new Set(["queued", "running", "waiting", "paused", "complete", "failed", "stopped"]);
const SUGGESTION_KINDS = new Set(["description", "date", "location", "tag", "album", "cleanup", "share"]);
const SUGGESTION_STATUSES = new Set(["pending", "accepted", "dismissed", "stale"]);
// Only these kinds are generated and appliable; tag/album/share/cleanup are
// suppressed until the operations that own them exist.
const APPLIABLE_KINDS = new Set(["description", "date", "location"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const PILOT_LIMIT_REASON = "Pilot limit reached; let existing photos finish or clear them first";

class InvalidRequest extends Error {
  constructor(message, code = "invalid_request") {
    super(message);
    this.status = 400;
    this.code = code;
  }
}

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, name, max = 500) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new InvalidRequest(`Invalid ${name}`);
  return value.trim();
};
const id = (value, name) => {
  if (typeof value !== "string" || !UUID.test(value)) throw new InvalidRequest(`Invalid ${name}`);
  return value;
};
const safeNumber = (value, fallback = 0) => (Number.isSafeInteger(Number(value)) ? Number(value) : fallback);

function json(value, fallback) {
  return value && typeof value === "object" ? value : fallback;
}

function taskResult(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    operation: row.operation,
    source: row.scope?.kind === "album" ? "album" : row.scope?.kind === "selection" || row.scope?.kind === "current_selection" ? "selection" : "library",
    scope: json(row.scope, {}),
    options: json(row.options, {}),
    timing: json(row.timing, {}),
    counts: {
      discovered: safeNumber(row.discovered),
      analyzed: safeNumber(row.analyzed),
      failed: safeNumber(row.failures),
      waiting: safeNumber(row.waiting),
      skipped: safeNumber(row.skipped),
    },
    requested: safeNumber(row.requested),
    discovered: safeNumber(row.discovered),
    analyzed: safeNumber(row.analyzed),
    failures: safeNumber(row.failures),
    quotaWaits: safeNumber(row.quota_waits),
    waitReason: row.wait_reason || null,
    error: row.error || null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
  };
}

// Evidence is stored in the model's native {text,url} shape and projected to
// the review card's {summary,sourceUrl} contract on serialization. The id is
// preserved: analysis evidence ids are unique (policy enforces it) and the
// review card's keyed each aborts the whole render on duplicate keys.
function evidenceItem(item) {
  if (!object(item)) return item;
  return { id: item.id ?? null, summary: item.text ?? item.summary ?? null, sourceUrl: item.url ?? item.sourceUrl ?? null };
}

function suggestionResult(row) {
  if (!row) return null;
  return {
    id: row.id,
    assetId: row.asset,
    kind: row.kind,
    status: row.status,
    assetRevision: String(row.asset_revision),
    evidenceRevision: row.evidence_revision,
    before: json(row.before_value, {}),
    after: json(row.after_value, {}),
    lockedFields: Array.isArray(row.locked_fields) ? row.locked_fields : [],
    evidence: (Array.isArray(row.evidence) ? row.evidence : []).map(evidenceItem),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function taskAssetResult(row) {
  return {
    assetId: row.asset,
    state: row.state,
    discoveredAt: row.discovered_at ? new Date(row.discovered_at).toISOString() : null,
    analyzedAt: row.analyzed_at ? new Date(row.analyzed_at).toISOString() : null,
    error: row.error || null,
  };
}

function validateScope(scope) {
  if (!object(scope)) throw new InvalidRequest("Invalid task scope");
  const kind = text(scope.kind || scope.type, "task scope", 40);
  const allowed = new Set(["selection", "album", "date_range", "unprocessed", "entire_library", "current_selection"]);
  if (!allowed.has(kind)) throw new InvalidRequest("Invalid task scope");
  if (kind === "selection" || kind === "current_selection") {
    if (!Array.isArray(scope.assetIds) || scope.assetIds.length < 1 || scope.assetIds.length > 1000 || !scope.assetIds.every((value) => UUID.test(value))) {
      throw new InvalidRequest("Invalid task selection");
    }
  }
  if (kind === "album") id(scope.albumId, "task album");
  if (kind === "date_range") {
    if (typeof scope.from !== "string" || typeof scope.to !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(scope.from) || !/^\d{4}-\d{2}-\d{2}$/u.test(scope.to) || scope.from > scope.to) {
      throw new InvalidRequest("Invalid task date range");
    }
  }
  return { ...scope, kind };
}

function validScheduleAt(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 40 && Number.isFinite(Date.parse(value));
}

/** Task timing is either immediate, a single future start, or a recurring
 * start. `at` is the datetime-local string the panel sends; a repeat without
 * `at` starts now and recurs daily from its first completion. */
function validateTaskBody(body) {
  if (!object(body)) throw new InvalidRequest("Invalid task request");
  const operation = text(body.operation, "task operation", 60);
  if (COMING_SOON_OPERATIONS.has(operation)) throw new InvalidRequest(`${operation} is not available yet`, "invalid_operation");
  if (!OPERATIONS.has(operation)) throw new InvalidRequest("Invalid task operation", "invalid_operation");
  const scope = validateScope(body.scope || { kind: "entire_library" });
  const options = body.options === undefined ? {} : body.options;
  if (!object(options)) throw new InvalidRequest("Invalid task options");
  const timing = body.timing === undefined ? { mode: "now" } : body.timing;
  if (!object(timing)) throw new InvalidRequest("Invalid task timing");
  const mode = timing.mode || timing.kind || "now";
  if (!new Set(["now", "once_later", "repeat_schedule"]).has(mode)) throw new InvalidRequest("Invalid task timing");
  if (mode === "once_later" && !validScheduleAt(timing.at)) throw new InvalidRequest("Invalid task schedule time");
  if (mode === "repeat_schedule" && timing.at !== undefined && !validScheduleAt(timing.at)) throw new InvalidRequest("Invalid task schedule time");
  return {
    operation,
    scope,
    options,
    timing: { ...timing, mode },
  };
}

async function taskRow(sql, owner, taskId) {
  const [row] = await sql`SELECT * FROM organizer_tasks WHERE owner=${owner} AND id=${taskId}`;
  return row || null;
}

async function updateTaskCounts(sql, taskId) {
  await sql`UPDATE organizer_tasks t SET
    discovered=(SELECT count(*)::int FROM organizer_task_assets a WHERE a.task=t.id),
    analyzed=(SELECT count(*)::int FROM organizer_task_assets a WHERE a.task=t.id AND a.state='analyzed'),
    failures=(SELECT count(*)::int FROM organizer_task_assets a WHERE a.task=t.id AND a.state='failed'),
    waiting=(SELECT count(*)::int FROM organizer_task_assets a WHERE a.task=t.id AND a.state='waiting'),
    skipped=(SELECT count(*)::int FROM organizer_task_assets a WHERE a.task=t.id AND a.state='skipped'),
    updated_at=now()
    WHERE t.id=${taskId}`;
}

async function nativeScopeAssets(sql, engine, owner, scope) {
  if (scope.kind === "selection" || scope.kind === "current_selection") {
    const rows = [];
    let inaccessible = 0;
    for (const assetId of scope.assetIds) {
      // Native access is authoritative: individual failures are skipped, but
      // a scope where nothing was reachable must not "complete" at zero.
      try { rows.push(await engine.asset(owner, assetId)); } catch { inaccessible++; }
    }
    if (!rows.length && inaccessible) throw new Error(`None of the ${inaccessible} selected photos are accessible`);
    return rows;
  }
  if (scope.kind === "album") return engine.albumAssets(owner, scope.albumId, 100_000);
  if (scope.kind === "unprocessed") {
    // The Organizer cache is not the library. Discover from the native
    // library (bounded metadata pages, like the default scope) and exclude
    // only ids already cached as analyzed.
    const analyzed = new Set((await sql`SELECT id FROM assets WHERE owner=${owner.id} AND status='analyzed'`).map((row) => row.id));
    const rows = [];
    for (let page = 1; page <= 1000; page++) {
      const response = await engine.api(owner, "/search/metadata", { page, size: 1000, withExif: true });
      const items = response?.assets?.items || response?.items || [];
      rows.push(...items.filter((item) => item?.id && !analyzed.has(item.id)));
      if (!response?.assets?.nextPage || !items.length) break;
    }
    return rows;
  }
  const body = { withExif: true };
  if (scope.kind === "date_range") {
    body.takenAfter = `${scope.from}T00:00:00.000Z`;
    body.takenBefore = `${scope.to}T23:59:59.999Z`;
  }
  const rows = [];
  for (let page = 1; page <= 1000; page++) {
    const response = await engine.api(owner, "/search/metadata", { ...body, page, size: 1000 });
    const items = response?.assets?.items || response?.items || [];
    rows.push(...items);
    if (!response?.assets?.nextPage || !items.length) break;
  }
  return rows;
}

const taskWantsRevisit = (task) => task.options?.revisit === true || task.operation === "reprocess_findings";

export async function discoverTask(sql, engine, owner, taskId) {
  const task = await taskRow(sql, owner.id, taskId);
  if (!task || ["paused", "stopped", "complete"].includes(task.status)) return task;
  // A future `at` defers discovery for both single and recurring starts; the
  // deferred-discovery pass in processTask picks the task up when due.
  if (task.timing?.at && Date.parse(task.timing.at) > Date.now()) {
    await sql`UPDATE organizer_tasks SET status='waiting',wait_reason='Scheduled for a later time',next_at=${new Date(task.timing.at)},lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE owner=${owner.id} AND id=${taskId} AND status IN ('queued','running','waiting')`;
    return taskRow(sql, owner.id, taskId);
  }
  try {
    const assets = await nativeScopeAssets(sql, engine, owner, task.scope);
    const eligible = assets.filter((asset) => asset?.id && asset.ownerId === owner.id && asset.visibility !== "hidden" && asset.visibility !== "locked" && !asset.deletedAt && !asset.isOffline);
    const rows = eligible.slice(0, 100_000);
    await sql.begin(async (tx) => {
      for (const asset of rows) {
        const existing = await tx`SELECT id,status FROM assets WHERE owner=${owner.id} AND id=${asset.id}`;
        const state = existing[0]?.status === "analyzed" && !taskWantsRevisit(task) ? "analyzed" : "queued";
        await tx`INSERT INTO organizer_task_assets(task,asset,state) VALUES(${taskId},${asset.id},${state}) ON CONFLICT(task,asset) DO NOTHING`;
      }
      await tx`UPDATE organizer_tasks SET requested=${rows.length},status=${rows.length ? "queued" : "complete"},ended_at=CASE WHEN ${rows.length}=0 THEN now() ELSE NULL END,updated_at=now()
        WHERE id=${taskId} AND owner=${owner.id} AND status IN ('queued','running','waiting')`;
    });
    await updateTaskCounts(sql, taskId);
  } catch (error) {
    await sql`UPDATE organizer_tasks SET status='failed',error=${String(error?.message || error).slice(0,300)},updated_at=now(),ended_at=now()
      WHERE owner=${owner.id} AND id=${taskId} AND status IN ('queued','running','waiting')`;
  }
  return taskRow(sql, owner.id, taskId);
}

export async function createTask(sql, engine, owner, body) {
  const request = validateTaskBody(body);
  const startAt = request.timing.at ? new Date(request.timing.at) : null;
  const deferred = startAt && startAt.getTime() > Date.now();
  const taskId = randomUUID();
  await sql`INSERT INTO organizer_tasks(id,owner,operation,scope,options,timing,status,next_at) VALUES(${taskId},${owner.id},${request.operation},${sql.json(request.scope)},${sql.json(request.options)},${sql.json(request.timing)},${deferred ? "waiting" : "queued"},${startAt || new Date()})`;
  await discoverTask(sql, engine, owner, taskId);
  return taskResult(await taskRow(sql, owner.id, taskId));
}

export async function getTask(sql, owner, taskId) {
  const row = await taskRow(sql, owner.id, id(taskId, "task"));
  if (!row) return null;
  await updateTaskCounts(sql, row.id);
  return taskResult(await taskRow(sql, owner.id, row.id));
}

export async function getTaskAssets(sql, owner, taskId, { cursor = "0", limit = 100, state = "" } = {}) {
  const parsedLimit = Math.max(1, Math.min(100, Number(limit) || 100));
  const offset = Math.max(0, Number(cursor) || 0);
  const task = await taskRow(sql, owner.id, id(taskId, "task"));
  if (!task) return null;
  // L-01: members whose cached asset vanished (deleted, trashed, reconciled
  // away) stop being listed. Members not yet inventoried never had a cached
  // row, so they stay visible until the task touches them.
  const rows = state
    ? await sql`SELECT * FROM organizer_task_assets ta WHERE ta.task=${task.id} AND ta.state=${state} AND (ta.state IN ('discovered','queued') OR EXISTS (SELECT 1 FROM assets a WHERE a.owner=${owner.id} AND a.id=ta.asset)) ORDER BY ta.asset LIMIT ${parsedLimit + 1} OFFSET ${offset}`
    : await sql`SELECT * FROM organizer_task_assets ta WHERE ta.task=${task.id} AND (ta.state IN ('discovered','queued') OR EXISTS (SELECT 1 FROM assets a WHERE a.owner=${owner.id} AND a.id=ta.asset)) ORDER BY ta.asset LIMIT ${parsedLimit + 1} OFFSET ${offset}`;
  return {
    taskId: task.id,
    items: rows.slice(0, parsedLimit).map(taskAssetResult),
    nextCursor: rows.length > parsedLimit ? String(offset + parsedLimit) : null,
    counts: taskResult(await taskRow(sql, owner.id, task.id)).counts,
  };
}

export async function changeTask(sql, owner, taskId, action) {
  const uuidValue = id(taskId, "task");
  const task = await taskRow(sql, owner.id, uuidValue);
  if (!task) return null;
  const guarded = async (statement, code) => {
    const rows = await statement;
    // The read above can race a concurrent completion; every transition is
    // conditional on the status it was checked against.
    if (!rows.length) return { conflict: true, code };
    return null;
  };
  let raced;
  if (action === "pause") {
    if (!["queued", "running", "waiting"].includes(task.status)) return { conflict: true, code: "task_not_pausable" };
    raced = await guarded(sql`UPDATE organizer_tasks SET status='paused',updated_at=now(),wait_reason=NULL,lease_token=NULL,lease_until=NULL
      WHERE owner=${owner.id} AND id=${uuidValue} AND status=${task.status} RETURNING id`, "task_not_pausable");
  } else if (action === "stop") {
    // Terminal: the processing loop abandons the task at its next member
    // recheck, and resume-from-stopped remains the only way back.
    if (!["queued", "running", "waiting"].includes(task.status)) return { conflict: true, code: "task_not_stoppable" };
    raced = await guarded(sql`UPDATE organizer_tasks SET status='stopped',wait_reason=NULL,ended_at=now(),lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE owner=${owner.id} AND id=${uuidValue} AND status=${task.status} RETURNING id`, "task_not_stoppable");
  } else if (action === "resume") {
    if (!["paused", "waiting", "stopped"].includes(task.status)) return { conflict: true, code: "task_not_resumable" };
    raced = await guarded(sql`UPDATE organizer_tasks SET status='queued',error=NULL,wait_reason=NULL,ended_at=NULL,next_at=now(),updated_at=now()
      WHERE owner=${owner.id} AND id=${uuidValue} AND status=${task.status} RETURNING id`, "task_not_resumable");
  } else if (action === "retry") {
    if (task.status !== "failed" && task.failures < 1) return { conflict: true, code: "task_not_retryable" };
    raced = await guarded(sql`UPDATE organizer_tasks SET status='queued',error=NULL,wait_reason=NULL,ended_at=NULL,next_at=now(),updated_at=now()
      WHERE owner=${owner.id} AND id=${uuidValue} AND status=${task.status} RETURNING id`, "task_not_retryable");
  } else {
    throw new InvalidRequest("Invalid task action");
  }
  if (raced) return raced;
  if (action === "resume") {
    await sql`UPDATE organizer_task_assets SET state='queued',error=NULL WHERE task=${uuidValue} AND state IN ('waiting','failed','analyzing')`;
  } else if (action === "retry") {
    await sql`UPDATE organizer_task_assets SET state='queued',error=NULL WHERE task=${uuidValue} AND state='failed'`;
  }
  await updateTaskCounts(sql, uuidValue);
  return taskResult(await taskRow(sql, owner.id, uuidValue));
}

/** Advance one durable task checkpoint. Task membership, rather than the
 * global analysis queue, owns the reported counts. This makes a browser close
 * or worker restart observable as a normal continuation. The claim carries a
 * lease: pause and stop issued mid-batch always win, and a worker that dies
 * has its running row recovered on a later tick. */
export async function processTask(sql, engine) {
  const leaseToken = randomUUID();
  const [task] = await sql`
    WITH candidate AS (
      SELECT id FROM organizer_tasks
      WHERE next_at <= now() AND (status IN ('queued','waiting')
        OR (status='running' AND (lease_until IS NULL OR lease_until < now())))
      ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE organizer_tasks target SET status='running',lease_token=${leaseToken},lease_until=now()+interval '2 minutes',updated_at=now()
    FROM candidate WHERE target.id=candidate.id
    RETURNING target.*`;
  if (!task) return false;
  let owner;
  try {
    owner = await engine.owner(task.owner);
  } catch (error) {
    if (!/Enable Organize first/u.test(String(error?.message || error))) throw error;
    await sql`UPDATE organizer_tasks SET status='failed',error='Owner is not connected',ended_at=now(),lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken}`;
    return true;
  }
  if (!owner.settings.enabled) {
    await sql`UPDATE organizer_tasks SET status='waiting',wait_reason='Processing is paused in Keeper settings',next_at=now()+interval '30 seconds',lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken}`;
    return true;
  }
  // Deferred starts, recurring occurrences, and any task a worker claimed but
  // never discovered discover their scope when they come due.
  if (!Number(task.discovered)) {
    await discoverTask(sql, engine, owner, task.id);
    return true;
  }
  const revisit = taskWantsRevisit(task);
  const members = await sql`SELECT * FROM organizer_task_assets WHERE task=${task.id} AND state IN ('queued','analyzing','waiting') ORDER BY asset LIMIT 32`;
  let pilotRefusal = false;
  for (const member of members) {
    // Renew the lease and recheck ownership around every member so a pause or
    // stop wins mid-batch instead of being overwritten by the final write.
    const held = await sql`UPDATE organizer_tasks SET lease_until=now()+interval '2 minutes',updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken} RETURNING id`;
    if (!held.length) return true;
    try {
      const [source] = await sql`SELECT status,error,revision FROM assets WHERE owner=${task.owner} AND id=${member.asset}`;
      if (!source) {
        const outcome = await engine.inventory(owner, { assetIds: [member.asset], limit: 1, reanalyze: revisit });
        if (refusedInventory(outcome)) {
          pilotRefusal = true;
          await sql`UPDATE organizer_task_assets SET state='waiting',error=${refusalReason(outcome)} WHERE task=${task.id} AND asset=${member.asset}`;
        } else {
          const [fresh] = await sql`SELECT revision FROM assets WHERE owner=${task.owner} AND id=${member.asset}`;
          await sql`UPDATE organizer_task_assets SET state='analyzing',error=NULL,enqueued_revision=${fresh?.revision ?? null} WHERE task=${task.id} AND asset=${member.asset}`;
        }
        continue;
      }
      if (source.status === 'analyzed') {
        if (!revisit) {
          await sql`UPDATE organizer_task_assets SET state='analyzed',analyzed_at=coalesce(analyzed_at,now()),error=NULL WHERE task=${task.id} AND asset=${member.asset}`;
        } else if (member.enqueued_revision == null) {
          // Revisiting must observe a NEW analysis: capture the revision at
          // enqueue time and complete the member only when it advances.
          const outcome = await engine.inventory(owner, { assetIds: [member.asset], limit: 1, reanalyze: true });
          if (refusedInventory(outcome)) {
            pilotRefusal = true;
            await sql`UPDATE organizer_task_assets SET state='waiting',error=${refusalReason(outcome)} WHERE task=${task.id} AND asset=${member.asset}`;
          } else {
            await sql`UPDATE organizer_task_assets SET state='waiting',error=NULL,enqueued_revision=${source.revision} WHERE task=${task.id} AND asset=${member.asset}`;
          }
        } else if (Number(source.revision) > Number(member.enqueued_revision)) {
          await sql`UPDATE organizer_task_assets SET state='analyzed',analyzed_at=coalesce(analyzed_at,now()),error=NULL,enqueued_revision=${source.revision} WHERE task=${task.id} AND asset=${member.asset}`;
        } else {
          await sql`UPDATE organizer_task_assets SET state='waiting',error=NULL WHERE task=${task.id} AND asset=${member.asset}`;
        }
      } else if (source.status === 'failed') {
        await sql`UPDATE organizer_task_assets SET state='failed',error=${source.error || 'Analysis failed'} WHERE task=${task.id} AND asset=${member.asset}`;
      } else if (source.status === 'retry') {
        await sql`UPDATE organizer_task_assets SET state='waiting',error=${source.error || 'Waiting to retry'} WHERE task=${task.id} AND asset=${member.asset}`;
      } else if (source.status === 'pending' || source.status === 'running') {
        await sql`UPDATE organizer_task_assets SET state='waiting',error=NULL WHERE task=${task.id} AND asset=${member.asset}`;
      } else {
        const outcome = await engine.inventory(owner, { assetIds: [member.asset], limit: 1, reanalyze: revisit });
        if (refusedInventory(outcome)) {
          pilotRefusal = true;
          await sql`UPDATE organizer_task_assets SET state='waiting',error=${refusalReason(outcome)} WHERE task=${task.id} AND asset=${member.asset}`;
        } else {
          await sql`UPDATE organizer_task_assets SET state='analyzing',error=NULL WHERE task=${task.id} AND asset=${member.asset}`;
        }
      }
    } catch (error) {
      await sql`UPDATE organizer_task_assets SET state='failed',error=${String(error?.message || error).slice(0,300)} WHERE task=${task.id} AND asset=${member.asset}`;
    }
  }
  await updateTaskCounts(sql, task.id);
  const [counts] = await sql`SELECT
    count(*)::int AS total,
    count(*) FILTER (WHERE state IN ('analyzed','failed','skipped'))::int AS terminal,
    count(*) FILTER (WHERE state='waiting')::int AS waiting,
    count(*) FILTER (WHERE state='failed')::int AS failed
    FROM organizer_task_assets WHERE task=${task.id}`;
  if (Number(counts.total) === 0 || Number(counts.terminal) >= Number(counts.total)) {
    const failed = Number(counts.failed) > 0;
    const finished = await sql`UPDATE organizer_tasks SET status=${failed ? 'failed' : 'complete'},wait_reason=NULL,ended_at=now(),lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken} RETURNING id`;
    if (finished.length && !failed) await scheduleNextOccurrence(sql, task);
  } else if (Number(counts.waiting) > 0) {
    await sql`UPDATE organizer_tasks SET status='waiting',wait_reason=${pilotRefusal ? PILOT_LIMIT_REASON : 'Waiting for analysis to finish'},next_at=now()+interval '15 seconds',lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken}`;
  } else {
    await sql`UPDATE organizer_tasks SET status='queued',wait_reason=NULL,next_at=now()+interval '2 seconds',lease_token=NULL,lease_until=NULL,updated_at=now()
      WHERE id=${task.id} AND status='running' AND lease_token=${leaseToken}`;
  }
  const kinds = taskKinds(task);
  if (kinds) {
    for (const member of members) await syncSuggestions(sql, owner, member.asset, kinds);
  } else {
    await syncSuggestions(sql, owner, null);
  }
  await autoAcceptFillSuggestions(sql, engine, owner);
  return true;
}

// Inventory refusal means nothing was queued: either the pilot cap held the
// member out or processing was paused. Both are wait states, never failures,
// and the pilot cap is never lifted silently.
const refusedInventory = (outcome) => Boolean(outcome?.paused) || !Number(outcome?.queued);
const refusalReason = (outcome) => (outcome?.paused ? "Processing is paused in Keeper settings" : PILOT_LIMIT_REASON);

/** Minimal recurrence: one occurrence per day, anchored to the start time so
 * the wall-clock slot is preserved; an unanchored repeat recurs from now. */
function nextTaskOccurrence(timing) {
  const parsed = typeof timing?.at === "string" ? Date.parse(timing.at) : NaN;
  let next = Number.isFinite(parsed) ? parsed : Date.now();
  while (next <= Date.now()) next += DAY_MS;
  return new Date(next);
}

async function scheduleNextOccurrence(sql, task) {
  const timing = json(task.timing, {});
  if (timing.mode !== "repeat_schedule") return;
  const at = nextTaskOccurrence(timing);
  await sql`INSERT INTO organizer_tasks(id,owner,operation,scope,options,timing,status,next_at)
    VALUES(${randomUUID()},${task.owner},${task.operation},${sql.json(task.scope)},${sql.json(task.options)},${sql.json({ ...timing, mode: "repeat_schedule", at: at.toISOString() })},'waiting',${at})`;
}

function suggestionId(owner, asset, revision, kind) {
  const digest = createHash("sha256").update(`${owner}:${asset}:${revision}:${kind}`).digest("hex");
  // Deterministic but v4-shaped: the Immich bridge's route validation pipe
  // rejects non-v4 UUID params, so accept/dismiss would 400 for every suggestion.
  const variant = [8, 9, 10, 11][parseInt(digest[16], 16) & 3].toString(16);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export async function syncSuggestions(sql, owner, assetId = null, kinds = APPLIABLE_KINDS) {
  const rows = assetId
    ? await sql`SELECT * FROM assets WHERE owner=${owner.id} AND id=${assetId} AND proposal IS NOT NULL AND result IS NOT NULL`
    : await sql`SELECT * FROM assets WHERE owner=${owner.id} AND proposal IS NOT NULL AND result IS NOT NULL ORDER BY updated_at DESC LIMIT 500`;
  for (const row of rows) {
    const proposal = json(row.proposal, {});
    const patch = json(proposal.patch, {});
    const exif = json(row.snapshot?.exifInfo, {});
    const before = Object.fromEntries(Object.keys(patch).map((key) => [key, exif[key] ?? null]));
    // Only appliable kinds are generated; a proposal without one of these
    // patches (tags-only, album, share, cleanup) is never suggested.
    const kind = Object.hasOwn(patch, "description") ? "description" : Object.hasOwn(patch, "dateTimeOriginal") ? "date" : Object.hasOwn(patch, "latitude") || Object.hasOwn(patch, "longitude") ? "location" : null;
    if (!kind || !kinds.has(kind)) continue;
    const evidence = json(row.result?.evidence, []);
    const evidenceRevision = createHash("sha256").update(JSON.stringify({ result: row.result, proposal })).digest("hex");
    const existing = await sql`SELECT id FROM organizer_suggestions WHERE owner=${owner.id} AND asset=${row.id} AND kind=${kind} AND evidence_revision=${evidenceRevision}`;
    if (!existing.length) {
      await sql`INSERT INTO organizer_suggestions(id,owner,asset,kind,status,asset_revision,evidence_revision,before_value,after_value,locked_fields,evidence)
        VALUES(${suggestionId(owner.id,row.id,row.revision,kind)},${owner.id},${row.id},${kind},'pending',${row.revision},${evidenceRevision},${sql.json(before)},${sql.json(patch)},${sql.json(Object.keys(row.locks || {}).filter((key) => row.locks[key]))},${sql.json(Array.isArray(evidence) ? evidence : [])})
        ON CONFLICT(id) DO UPDATE SET
          asset_revision=excluded.asset_revision,
          evidence_revision=excluded.evidence_revision,
          before_value=excluded.before_value,
          after_value=excluded.after_value,
          locked_fields=excluded.locked_fields,
          evidence=excluded.evidence,
          status=CASE WHEN organizer_suggestions.status='accepted' THEN 'accepted' ELSE 'pending' END,
          updated_at=now()`;
      // Fresh evidence supersedes older pending suggestions of the same kind;
      // dismissed rows resurface only through the upsert above when their
      // evidence actually changes.
      await sql`UPDATE organizer_suggestions SET status='stale',updated_at=now()
        WHERE owner=${owner.id} AND asset=${row.id} AND kind=${kind} AND status='pending' AND evidence_revision<>${evidenceRevision}`;
    }
  }
}

const emptyValue = (value) => value === null || value === undefined || value === "";

/** A proposal that only fills previously-empty fields never overwrites user
 * data. With automatic processing on, such suggestions apply themselves
 * through the same CAS-protected acceptance path and land in the history
 * journal for rollback; anything that would replace an existing value, or
 * that trips a lock/conflict, stays pending for review. */
function fillsOnlyEmptyFields(before, after) {
  const keys = Object.keys(after);
  return keys.length > 0 && keys.every((key) => emptyValue(before[key]));
}

export async function autoAcceptFillSuggestions(sql, engine, owner) {
  if (owner.settings?.enabled === false || owner.settings?.automatic !== true) return;
  const rows = await sql`SELECT * FROM organizer_suggestions WHERE owner=${owner.id} AND status='pending'`;
  for (const row of rows) {
    if (!fillsOnlyEmptyFields(json(row.before_value, {}), json(row.after_value, {}))) continue;
    try {
      await mutateSuggestion(sql, engine, owner, row.id, {
        expectedRevision: String(row.asset_revision),
        expectedEvidenceRevision: row.evidence_revision,
      }, "accept");
    } catch {
      // Operational failures (native unreachable) leave the suggestion
      // pending; the next sync retries.
    }
  }
}

export async function listSuggestions(sql, owner, { cursor = "0", limit = 50, status = "pending", assetId: assetIdValue, kind } = {}) {
  if (status && !SUGGESTION_STATUSES.has(status)) throw new InvalidRequest("Invalid suggestion status");
  if (kind && !SUGGESTION_KINDS.has(kind)) throw new InvalidRequest("Invalid suggestion kind");
  await syncSuggestions(sql, owner, assetIdValue || null);
  const parsedLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const offset = Math.max(0, Number(cursor) || 0);
  // L-01: suggestions whose cached asset vanished are not listed.
  const cached = sql`AND EXISTS (SELECT 1 FROM assets a WHERE a.owner=${owner.id} AND a.id=s.asset)`;
  const rows = assetIdValue
    ? kind
      ? await sql`SELECT * FROM organizer_suggestions s WHERE s.owner=${owner.id} AND s.status=${status} AND s.asset=${assetIdValue} AND s.kind=${kind} ${cached} ORDER BY s.updated_at DESC,s.id LIMIT ${parsedLimit + 1} OFFSET ${offset}`
      : await sql`SELECT * FROM organizer_suggestions s WHERE s.owner=${owner.id} AND s.status=${status} AND s.asset=${assetIdValue} ${cached} ORDER BY s.updated_at DESC,s.id LIMIT ${parsedLimit + 1} OFFSET ${offset}`
    : kind
      ? await sql`SELECT * FROM organizer_suggestions s WHERE s.owner=${owner.id} AND s.status=${status} AND s.kind=${kind} ${cached} ORDER BY s.updated_at DESC,s.id LIMIT ${parsedLimit + 1} OFFSET ${offset}`
      : await sql`SELECT * FROM organizer_suggestions s WHERE s.owner=${owner.id} AND s.status=${status} ${cached} ORDER BY s.updated_at DESC,s.id LIMIT ${parsedLimit + 1} OFFSET ${offset}`;
  return { suggestions: rows.slice(0, parsedLimit).map(suggestionResult), nextCursor: rows.length > parsedLimit ? String(offset + parsedLimit) : null };
}

export async function getSuggestion(sql, owner, suggestionIdValue) {
  const suggestionIdValue_ = id(suggestionIdValue, "suggestion");
  const [row] = await sql`SELECT * FROM organizer_suggestions WHERE owner=${owner.id} AND id=${suggestionIdValue_}`;
  return suggestionResult(row);
}

const PATCH_LOCKS = {
  description: "description",
  dateTimeOriginal: "date",
  latitude: "location",
  longitude: "location",
};


export async function mutateSuggestion(sql, engine, owner, suggestionIdValue, body, action) {
  const suggestionIdValue_ = id(suggestionIdValue, "suggestion");
  if (!object(body)) throw new InvalidRequest("Invalid suggestion mutation");
  const expectedRevision = String(body.expectedRevision || "");
  const expectedEvidenceRevision = String(body.expectedEvidenceRevision || "");
  if (!expectedRevision || !expectedEvidenceRevision) throw new InvalidRequest("Invalid suggestion mutation");
  const conflict = (code, row, extra = {}) => ({ conflict: true, code, ...extra, suggestion: suggestionResult(row) });
  // Phase one locks the suggestion and the cached asset, rechecks freshness
  // against the CURRENT asset state, reconciles interrupted changes, and
  // commits a pending journal row before any native write.
  const plan = await sql.begin(async (tx) => {
    const [row] = await tx`SELECT * FROM organizer_suggestions WHERE owner=${owner.id} AND id=${suggestionIdValue_} FOR UPDATE`;
    if (!row) return null;
    if (row.status !== "pending") return conflict("already_resolved", row);
    if (String(row.asset_revision) !== expectedRevision) return conflict("stale_revision", row, { currentRevision: String(row.asset_revision) });
    if (row.evidence_revision !== expectedEvidenceRevision) return conflict("evidence_changed", row);
    if (action === "dismiss") {
      await tx`UPDATE organizer_suggestions SET status='dismissed',updated_at=now() WHERE owner=${owner.id} AND id=${suggestionIdValue_}`;
      const [dismissed] = await tx`SELECT * FROM organizer_suggestions WHERE owner=${owner.id} AND id=${suggestionIdValue_}`;
      return { suggestion: suggestionResult(dismissed) };
    }
    if (action !== "accept") throw new InvalidRequest("Invalid suggestion action");
    if (["share", "cleanup"].includes(row.kind) && body.reviewed !== true) return conflict("review_required", row);
    // A combined patch (e.g. description + GPS) must respect every field it
    // touches, not just the lock named by the suggestion kind.
    const lockedFields = [...new Set(Object.keys(json(row.after_value, {})).map((key) => PATCH_LOCKS[key]).filter(Boolean))];
    if (!lockedFields.length) return conflict("unsupported_kind", row);
    const [assetRow] = await tx`SELECT * FROM assets WHERE owner=${owner.id} AND id=${row.asset} FOR UPDATE`;
    if (!assetRow) return conflict("access_revoked", row);
    // The suggestion must still describe the current revision of the asset,
    // and its evidence must still hash to what the asset row holds.
    if (String(assetRow.revision) !== String(row.asset_revision)) return conflict("stale_revision", row, { currentRevision: String(assetRow.revision) });
    const evidenceRevision = createHash("sha256").update(JSON.stringify({ result: assetRow.result, proposal: assetRow.proposal })).digest("hex");
    if (evidenceRevision !== row.evidence_revision) return conflict("evidence_changed", row);
    if (lockedFields.some((name) => assetRow.locks?.[name])) return conflict("locked", row);
    const before = json(row.before_value, {});
    const after = json(row.after_value, {});
    try {
      // Write-ahead reconciliation: an interrupted change (worker died
      // between journal and native write, or the PUT landed but the journal
      // was never marked applied) must settle before the before-check.
      const pending = await tx`SELECT * FROM changes WHERE owner=${owner.id} AND asset=${row.asset} AND status='pending' AND kind='metadata' ORDER BY created_at`;
      for (const change of pending) {
        const state = await engine.asset(owner, row.asset);
        if (unchanged(state, change.after_value)) {
          await tx`UPDATE changes SET status='applied',updated_at=now() WHERE id=${change.id}`;
        } else if (unchanged(state, change.before_value)) {
          await engine.api(owner, `/organizer/metadata/${row.asset}`, { before: change.before_value, after: change.after_value }, "PUT");
          await tx`UPDATE changes SET status='applied',updated_at=now() WHERE id=${change.id}`;
        } else {
          return conflict("value_changed", row);
        }
      }
      const current = await engine.asset(owner, row.asset);
      if (!unchanged(current, before) && !unchanged(current, after)) return conflict("value_changed", row);
      if (Object.keys(after).length && !unchanged(current, after)) {
        const changeId = randomUUID();
        await tx`INSERT INTO changes(id,owner,asset,kind,before_value,after_value,status) VALUES(${changeId},${owner.id},${row.asset},'metadata',${tx.json(before)},${tx.json(after)},'pending')`;
        return { row, apply: { changeId, before, after } };
      }
      return { row, apply: null };
    } catch (error) {
      const message = String(error?.message || error);
      if (/HTTP 409/u.test(message)) return conflict("value_changed", row);
      if (/HTTP (401|403|404)/u.test(message)) return conflict("access_revoked", row);
      throw error;
    }
  });
  if (!plan) return null;
  if (plan.conflict) return plan;
  if (plan.suggestion) return plan;
  // Phase two performs the native write with the journal already durable; a
  // crash here leaves a pending row the next attempt reconciles.
  if (plan.apply) {
    const { changeId, before, after } = plan.apply;
    try {
      await engine.api(owner, `/organizer/metadata/${plan.row.asset}`, { before, after }, "PUT");
    } catch (error) {
      const message = String(error?.message || error);
      if (/HTTP (401|403|404)/u.test(message) || /HTTP 409/u.test(message)) {
        // The change definitively did not land; drop our own journal row.
        await sql`DELETE FROM changes WHERE id=${changeId} AND owner=${owner.id} AND status='pending'`;
        return /HTTP 409/u.test(message)
          ? conflict("value_changed", plan.row)
          : conflict("access_revoked", plan.row);
      }
      throw error;
    }
    await sql`UPDATE changes SET status='applied',updated_at=now() WHERE id=${changeId} AND owner=${owner.id}`;
  }
  const [resolved] = await sql`UPDATE organizer_suggestions SET status='accepted',updated_at=now() WHERE owner=${owner.id} AND id=${suggestionIdValue_} AND status='pending' RETURNING *`;
  if (!resolved) return conflict("already_resolved", await getSuggestionRow(sql, owner.id, suggestionIdValue_));
  return { suggestion: suggestionResult(resolved) };
}

async function getSuggestionRow(sql, owner, suggestionIdValue) {
  const [row] = await sql`SELECT * FROM organizer_suggestions WHERE owner=${owner} AND id=${suggestionIdValue}`;
  return row;
}

export async function activity(sql, owner, { cursor = "0", limit = 50 } = {}) {
  const parsedLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const offset = Math.max(0, Number(cursor) || 0);
  const tasks = await sql`SELECT * FROM organizer_tasks WHERE owner=${owner.id} ORDER BY updated_at DESC LIMIT 200`;
  const suggestions = await sql`SELECT * FROM organizer_suggestions WHERE owner=${owner.id} AND status='pending' ORDER BY updated_at DESC LIMIT 200`;
  const changes = await sql`SELECT id,asset,status,created_at FROM changes WHERE owner=${owner.id} ORDER BY created_at DESC LIMIT 200`;
  const items = [
    ...tasks.map((task) => ({ kind: "task", id: task.id, task: taskResult(task), at: new Date(task.updated_at).valueOf() })),
    ...suggestions.map((suggestion) => ({ kind: "suggestion", id: suggestion.id, suggestion: suggestionResult(suggestion), at: new Date(suggestion.updated_at).valueOf() })),
    ...changes.map((change) => ({ kind: "change", id: change.id, assetId: change.asset, status: change.status, createdAt: new Date(change.created_at).toISOString(), at: new Date(change.created_at).valueOf() })),
  ].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  return { items: items.slice(offset, offset + parsedLimit).map(({ at: _at, ...item }) => item), nextCursor: items.length > offset + parsedLimit ? String(offset + parsedLimit) : null };
}

function providerUrl(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 500) throw new InvalidRequest(`Invalid ${name}`);
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new InvalidRequest(`Invalid ${name}`);
  return parsed.toString().replace(/\/$/u, "");
}

export async function loadProviderSettings(sql, box) {
  const [row] = await sql`SELECT "values" FROM organizer_provider_settings WHERE id=1`;
  const values = json(row?.values, {});
  if (values.key) {
    try { values.key = box.open(values.key); } catch { delete values.key; }
  }
  return values;
}

export function providerStatus(config, saved = {}, source = "environment") {
  const mode = saved.mode || config.mode;
  const textEndpoint = saved.textEndpoint || config.keeper?.base;
  const textModel = saved.textModel || config.keeper?.model;
  const visionTransport = saved.visionTransport || config.vision?.transport || "http";
  const visionEndpoint = visionTransport === "mcp" ? "zai-mcp-server" : saved.visionEndpoint || config.vision?.base;
  const visionModel = saved.visionModel || config.vision?.model;
  const configured = Boolean(saved.key || config.keeper?.key);
  return {
    mode,
    text: { endpoint: textEndpoint, model: textModel, configured, failure: null },
    vision: { endpoint: visionEndpoint, model: visionModel, transport: visionTransport, configured, failure: null },
    source,
    dailyLimit: Number(saved.dailyLimit || 5000),
    providerSlots: 2,
    updatedAt: saved.updatedAt || null,
  };
}

export async function writeProviderSettings(sql, box, current, body) {
  if (!object(body)) throw new InvalidRequest("Invalid provider settings");
  const allowed = new Set(["mode", "textEndpoint", "textModel", "visionTransport", "visionEndpoint", "visionModel", "key", "dailyLimit"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) throw new InvalidRequest("Invalid provider settings");
  if (body.mode !== undefined && !["direct", "zai-coding-plan"].includes(body.mode)) throw new InvalidRequest("Invalid provider mode");
  if (body.visionTransport !== undefined && !["http", "mcp"].includes(body.visionTransport)) throw new InvalidRequest("Invalid vision transport");
  const next = { ...current };
  for (const key of ["mode", "textModel", "visionTransport", "visionModel"]) {
    if (body[key] !== undefined) {
      if (typeof body[key] !== "string" || body[key].length > 300 || !body[key].trim()) throw new InvalidRequest(`Invalid ${key}`);
      next[key] = body[key].trim();
    }
  }
  for (const key of ["textEndpoint", "visionEndpoint"]) {
    const value = providerUrl(body[key], key);
    if (value !== undefined) next[key] = value;
  }
  if (body.key !== undefined) {
    if (typeof body.key !== "string" || body.key.length < 8 || body.key.length > 1000) throw new InvalidRequest("Invalid provider key");
    next.key = body.key;
  }
  if (body.dailyLimit !== undefined) {
    if (!Number.isSafeInteger(body.dailyLimit) || body.dailyLimit < 1 || body.dailyLimit > 100_000) throw new InvalidRequest("Invalid daily limit");
    next.dailyLimit = body.dailyLimit;
  }
  // The engine picks its vision path from the mode; a transport label that
  // disagrees would describe a path that is never taken.
  const codingPlan = next.mode === "zai-coding-plan";
  if (codingPlan !== ((next.visionTransport || "http") === "mcp")) {
    throw new InvalidRequest(codingPlan
      ? "zai-coding-plan requires the mcp vision transport"
      : "direct mode requires the http vision transport");
  }
  const stored = { ...next };
  if (stored.key) stored.key = box.seal(stored.key);
  stored.updatedAt = new Date().toISOString();
  await sql`INSERT INTO organizer_provider_settings(id,"values") VALUES(1,${sql.json(stored)}) ON CONFLICT(id) DO UPDATE SET "values"=excluded."values",updated_at=now()`;
  return next;
}

export async function resetProviderSettings(sql) {
  await sql`DELETE FROM organizer_provider_settings WHERE id=1`;
  return {};
}

export { TASK_STATUSES, taskResult, suggestionResult, validateTaskBody };

