import { createHash } from "node:crypto";

export const VERSION = 1;
export const DEFAULTS = Object.freeze({
  enabled: false,
  continuous: false,
  automatic: false,
  geolocation: true,
  approximatePins: true,
  webLookup: true,
  incomingEnabled: false,
  permittedFrom: null,
  permittedTo: null,
  suggestDates: true,
  suggestPlaces: true,
  suggestDescriptions: true,
  suggestCleanup: false,
  privateEvents: false,
  dailyLimit: 5000,
  language: "English",
});
const CLOCK = /^\d{2}:\d{2}$/;
const minutesOfDay = (value) => {
  if (typeof value !== "string" || !CLOCK.test(value)) return null;
  const [hour, minute] = value.split(":").map(Number);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
};
/**
 * Automation may only spend model calls inside the configured daily window.
 * A window applies when both ends parse; `from` past `to` (e.g. 22:00–06:00)
 * wraps midnight. Absent or degenerate windows never block processing.
 */
export function withinPermittedHours(
  settings = {},
  now = new Date(),
  timeZone = "UTC",
) {
  const from = minutesOfDay(settings.permittedFrom);
  const to = minutesOfDay(settings.permittedTo);
  if (from === null || to === null || from === to) return true;
  let clock;
  try {
    clock = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
  } catch {
    clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
  }
  const current = (Number(clock.slice(0, 2)) % 24) * 60 + Number(clock.slice(3));
  return from < to
    ? current >= from && current <= to
    : current >= from || current <= to;
}
export const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const eligible = (a) =>
  !a.isTrashed && !a.isOffline && !a.deletedAt &&
  !["locked", "hidden"].includes(a.visibility);
export function validDay(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  );
}
export function validateObservation(o) {
  if (
    !o ||
    typeof o !== "object" ||
    typeof o.caption !== "string" ||
    o.caption.length > 4000
  )
    throw Error("Invalid caption");
  for (const key of ["objects", "activities", "tags", "ocr"]) {
    if (
      !Array.isArray(o[key]) ||
      o[key].length > 100 ||
      o[key].some((x) => typeof x !== "string" || x.length > 1000)
    )
      throw Error(`Invalid ${key}`);
  }
  if (
    ![
      "photo",
      "screenshot",
      "document",
      "scan",
      "illustration",
      "meme",
      "video",
      "unknown",
    ].includes(o.category)
  )
    throw Error("Invalid category");
  if (!Array.isArray(o.evidence) || o.evidence.length > 50)
    throw Error("Invalid evidence");
  for (const e of o.evidence) {
    if (
      !e ||
      typeof e.id !== "string" ||
      e.id.length > 100 || typeof e.text !== "string" || e.text.length > 4000 ||
      !["visual", "text", "metadata", "context", "web"].includes(e.kind)
    )
      throw Error("Invalid evidence item");
  }
  if (new Set(o.evidence.map(e => e.id)).size !== o.evidence.length)
    throw Error("Duplicate evidence IDs");
  for (const e of o.evidence) {
    if (e.kind === "web" && (typeof e.url !== "string" || !/^https:\/\//.test(e.url)))
      throw Error("Web evidence requires a citation URL");
  }
  for (const field of ["date", "location"]) {
    const v = o[field];
    if (v === null) continue;
    if (
      !v ||
      !["low", "medium", "high"].includes(v.confidence) ||
      !Array.isArray(v.evidenceIds) ||
      !v.evidenceIds.length ||
      v.evidenceIds.some((id) => !o.evidence.some((e) => e.id === id))
    )
      throw Error(`Invalid ${field} provenance`);
  }
  if (o.date) {
    if (
      !["day", "month", "year", "range"].includes(o.date.precision) ||
      !validDay(o.date.start) ||
      !validDay(o.date.end) ||
      o.date.end < o.date.start
    )
      throw Error("Invalid date range");
    if (o.date.precision === "day" && o.date.start !== o.date.end)
      throw Error("Day range mismatch");
    if (o.date.precision === "month") {
      const end = new Date(Date.UTC(Number(o.date.start.slice(0,4)), Number(o.date.start.slice(5,7)), 0)).toISOString().slice(0,10);
      if (!o.date.start.endsWith("-01") || o.date.end !== end) throw Error("Month range mismatch");
    }
    if (o.date.precision === "year" && (!o.date.start.endsWith("-01-01") || o.date.end !== o.date.start.slice(0,4) + "-12-31"))
      throw Error("Year range mismatch");
    if (!["capture", "depicted", "unknown"].includes(o.date.kind))
      throw Error("Invalid date meaning");
  }
  if (o.location) {
    const l = o.location;
    if (
      typeof l.name !== "string" ||
      !Number.isFinite(l.latitude) ||
      !Number.isFinite(l.longitude) ||
      Math.abs(l.latitude) > 90 ||
      Math.abs(l.longitude) > 180 ||
      !["country", "region", "city", "venue", "camera"].includes(l.precision) ||
      !["capture", "depicted", "unknown"].includes(l.kind)
    )
      throw Error("Invalid location");
  }
  if (o.event !== null && (typeof o.event !== "string" || o.event.length > 200))
    throw Error("Invalid event");
  return o;
}

const SPECIAL_CATEGORIES = new Set(["screenshot", "document", "scan", "illustration", "meme"]);

export function formatNativeDescription(observation) {
  const caption = String(observation?.caption || "").trim();
  const lower = caption.toLowerCase();
  const lines = caption ? [caption] : [];
  const locName = observation?.location?.confidence !== "low"
    ? String(observation?.location?.name || "").trim()
    : "";
  if (locName && !lower.includes(locName.toLowerCase())) {
    lines.push(`Place: ${locName}`);
  }
  const event = String(observation?.event || "").trim();
  if (event && !lower.includes(event.toLowerCase())) {
    lines.push(`Event: ${event}`);
  }
  const ocrItems = [...new Set(
    (Array.isArray(observation?.ocr) ? observation.ocr : [])
      .map((entry) => String(entry || "").replace(/\s+/g, " ").trim())
      .filter(Boolean),
  )];
  if (ocrItems.length) {
    const ocrText = ocrItems.join(" | ").slice(0, 500);
    if (ocrText && !lower.includes(ocrText.toLowerCase())) {
      lines.push(`Text: ${ocrText}`);
    }
  }
  return lines.join("\n").slice(0, 3800);
}

export function formatNativeTags(observation) {
  const out = [];
  const seen = new Set();
  const pushTag = (raw) => {
    const value = String(raw || "").trim().slice(0, 100);
    if (!value) return false;
    const tag = `AI/${value}`;
    const key = tag.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    out.push(tag);
    return true;
  };
  for (const tag of Array.isArray(observation?.tags) ? observation.tags.slice(0, 15) : []) {
    pushTag(tag);
  }
  if (SPECIAL_CATEGORIES.has(observation?.category)) {
    pushTag(`Type/${observation.category}`);
  }
  let activityCount = 0;
  for (const activity of Array.isArray(observation?.activities) ? observation.activities : []) {
    const cleaned = String(activity || "").trim();
    if (!cleaned || cleaned.length > 60) continue;
    if (!pushTag(`Activity/${cleaned}`)) continue;
    activityCount += 1;
    if (activityCount >= 3) break;
  }
  return out;
}

// Only independently supplied, original capture metadata is an anchor. The model
// cannot grant itself permission to replace existing metadata by declaring it bad.
export function propose(
  asset,
  observation,
  { original = {}, facts = {}, locks = {}, settings = DEFAULTS } = {},
) {
  const exif = asset.exifInfo || {};
  const patch = {};
  // Owner suggestion preferences gate what analysis may propose at all; an
  // unset flag keeps the previous behavior so partial settings stay permissive.
  const suggestDescriptions = settings.suggestDescriptions !== false;
  const suggestDates = settings.suggestDates !== false;
  const suggestPlaces = settings.suggestPlaces !== false;
  if (suggestDescriptions && !locks.description && !exif.description?.trim()) {
    const desc = formatNativeDescription(observation);
    if (desc) patch.description = desc;
  }
  const currentDay = (exif.dateTimeOriginal || asset.fileCreatedAt || "").slice(
    0,
    10,
  );
  const originalDay = String(original.captureDate || "")
    .slice(0, 10)
    .replaceAll(":", "-");
  const importDay = String(original.fileModifiedAt || "").slice(0, 10);
  const suspectDate =
    !currentDay ||
    /^000[01]-|^1970-01-01/.test(currentDay) ||
    (original.verified === true && validDay(originalDay) && importDay === currentDay && originalDay !== currentDay && !exif.dateTimeOriginal) ||
    (!original.captureDate &&
      original.verified === true &&
      importDay === currentDay &&
      facts.suspectDate === true);
  const d = observation.date;
  // A literal date in a picture can describe the subject, rather than its capture.
  // Context/model confidence never suffices to assign an exact day on its own.
  const groundedDay =
    facts.captureDay || (original.verified === true && validDay(originalDay) ? originalDay : null);
  const captureMedia = ["photo", "video"].includes(observation.category);
  if (
    suggestDates &&
    !locks.date &&
    captureMedia &&
    suspectDate &&
    d?.kind === "capture" &&
    d.precision === "day" &&
    d.confidence === "high" &&
    groundedDay === d.start
  ) {
    patch.dateTimeOriginal = `${d.start}T12:00:00.000Z`;
  }
  const inferredLocation = observation.location;
  const originalGPS = original.originalExif || {};
  const cameraAnchored = original.verified === true &&
    Number.isFinite(originalGPS.GPSLatitude) && Number.isFinite(originalGPS.GPSLongitude) &&
    Math.abs(originalGPS.GPSLatitude - inferredLocation?.latitude) < 0.00001 &&
    Math.abs(originalGPS.GPSLongitude - inferredLocation?.longitude) < 0.00001;
  // A model's coordinate decimals do not establish exact camera precision.
  const l = inferredLocation?.precision === "camera" && !cameraAnchored
    ? { ...inferredLocation, precision: "venue" } : inferredLocation;
  const missingGPS = exif.latitude == null || exif.longitude == null;
  if (
    suggestPlaces &&
    !locks.location &&
    captureMedia &&
    settings.geolocation &&
    l?.kind === "capture" &&
    l.confidence !== "low" &&
    (missingGPS || (facts.suspectLocation === true && original.verified === true && original.originalExif?.GPSLatitude == null)) &&
    (settings.approximatePins || l.precision === "camera")
  ) {
    patch.latitude = l.latitude;
    patch.longitude = l.longitude;
  }
  return {
    version: VERSION,
    patch,
    estimatedDate: d,
    tags: suggestDescriptions ? formatNativeTags(observation) : [],
    estimatedLocation: l,
    locationApproximate: l ? l.precision !== "camera" : null,
    evidence: observation.evidence,
  };
}

export function patchBefore(asset, patch) {
  const e = asset.exifInfo || {};
  return Object.fromEntries(
    Object.keys(patch).map((k) => [
      k,
      e[k] ?? null,
    ]),
  );
}
export function unchanged(asset, expected) {
  return Object.entries(expected).every(
    ([k, v]) => {
      const current = patchBefore(asset, { [k]: true })[k];
      return current === v || (k === "dateTimeOriginal" && current != null && v != null && Number.isFinite(Date.parse(current)) && Date.parse(current) === Date.parse(v));
    },
  );
}
export function eventKey(owner, observation, provenance = {}, fallbackDay = null) {
  if (!observation.event) return null;
  const d = observation.date;
  const sourceDay = provenance?.verified && validDay(String(provenance.captureDate || "").slice(0, 10))
    ? provenance.captureDate.slice(0, 10)
    : null;
  const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const location = observation.location?.kind === "capture" && observation.location.confidence !== "low"
    ? observation.location : null;
  // Scene and place must agree as well as date. Conservatively split distinct
  // labels instead of merging unrelated same-day scenes in an archive folder.
  const scene = normalize(observation.event);
  const place = location ? [normalize(location.name), location.precision,
    Number(location.latitude.toFixed(2)), Number(location.longitude.toFixed(2))] : null;
  if (provenance?.group) {
    if (d?.kind !== "capture" || d.confidence === "low") return null;
    return digest([
      owner,
      provenance.group,
      sourceDay || d.start,
      sourceDay || d.end,
      scene,
      place,
    ]);
  }
  const exactDay = sourceDay
    || (validDay(fallbackDay) ? fallbackDay : null)
    || (d?.kind === "capture" && d.precision === "day" && d.confidence !== "low" && validDay(d.start) ? d.start : null);
  if (!exactDay) return null;
  return digest([
    owner,
    `day:${exactDay}`,
    exactDay,
    exactDay,
    scene,
    place,
  ]);
}

export function corroboratedDay(provenance, neighbors, inference) {
  if (inference?.kind !== "capture" || inference.precision !== "day")
    return null;
  const candidates = neighbors.filter(
    (p) =>
      p.verified &&
      validDay(p.captureDate?.slice(0, 10)) &&
      p.group === provenance.group &&
      p.camera &&
      p.camera === provenance.camera,
  );
  const name = provenance.filename;
  const before = candidates.filter(p => p.filename < name).sort((a,b) => b.filename.localeCompare(a.filename))[0];
  const after = candidates.filter(p => p.filename > name).sort((a,b) => a.filename.localeCompare(b.filename))[0];
  if (
    !name ||
    !before || !after || before.captureDate.slice(0,10) !== inference.start ||
    after.captureDate.slice(0,10) !== inference.start ||
    (before.checksum && before.checksum === after.checksum)
  )
    return null;
  return inference.start;
}
