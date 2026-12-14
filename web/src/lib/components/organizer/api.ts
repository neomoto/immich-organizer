import type {
  KeeperTaskRequest,
  OrganizerActivityPage,
  OrganizerTask,
  ProviderConnectionTestResponse,
  ProviderSettingsStatus,
  ProviderSettingsWrite,
  SearchRequest,
  SearchResponse,
  Suggestion,
  SuggestionListQuery,
  SuggestionMutationRequest,
  SuggestionMutationResponse,
  TaskAssetsPage,
} from './contracts';

export * from './contracts';

export interface AnalysisResult {
  caption: string;
  tags: string[];
  objects?: string[];
  activities?: string[];
  ocr?: string[];
  category?: string;
  date?: { start: string; end: string; precision: string; kind: string; confidence: string };
  location?: { name: string; precision: string; kind: string; confidence: string };
  evidence: { id?: string; kind: string; text: string }[];
  webSources?: { url: string; title: string }[];
  model: string;
  promptVersion: string;
}
export type LockField = 'date' | 'location' | 'description' | 'suppressed';
export interface AssetAnalysis {
  id: string;
  filename?: string;
  status: string;
  result?: AnalysisResult | null;
  proposal?: { estimatedLocation?: AnalysisResult['location']; locationApproximate?: boolean };
  error?: string;
  locks: Partial<Record<LockField, boolean>>;
  facts: { captureDay?: string | null; note?: string; suspectDate?: boolean; suspectLocation?: boolean };
  provenance?: unknown;
}
export interface Run {
  id: string;
  status: string;
  count: number;
  error?: string;
  created_at: string;
}
export interface RecentAnalysis {
  assetId: string;
  status: string;
  model?: string | null;
  caption: string;
  locationName?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  dateStart?: string | null;
  datePrecision?: string | null;
  tagCount: number;
  ocrCount: number;
  objectCount: number;
  error?: string | null;
  updatedAt?: string | null;
}

export interface OrganizerStatus {
  connected: boolean;
  settings: Record<string, boolean | number | string>;
  counts: { status: string; count: number }[];
  usage: { day: string; calls: number }[];
  models?: { model: string; count: number }[];
  recent?: RecentAnalysis[];
  runs: Run[];
  provider: {
    model: string;
    configured: boolean;
    mode?: string;
    vision?: { model?: string; endpoint?: string; transport?: string; configured?: boolean; failure?: string | null };
    text?: { model?: string; endpoint?: string; configured?: boolean; failure?: string | null };
  };
}
export interface Change {
  id: string;
  asset: string;
  kind: string;
  status: string;
  created_at: string;
  before_value: unknown;
  after_value: unknown;
}
export interface Event {
  id: string;
  album?: string;
  title: string;
  data: Pick<AnalysisResult, 'date' | 'location'> & { assetIds?: string[] };
}
export interface QueuedRun {
  runId: string;
  requested: number;
}

/** Additive family-library API calls. The corresponding worker routes are
intentionally implemented by later backend tasks. */
export function organizerSearch(body: SearchRequest, signal?: AbortSignal) {
  return organizer<SearchResponse>('/search', body, 'POST', signal);
}

export function organizerSuggestions(query: SuggestionListQuery = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  for (const key of ['cursor', 'limit', 'status', 'assetId', 'kind'] as const) {
    const value = query[key];
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  return organizer<{ suggestions: Suggestion[]; nextCursor: string | null }>(
    `/suggestions?${params}`,
    undefined,
    'GET',
    signal,
  );
}

export function organizerSuggestion(id: string, signal?: AbortSignal) {
  return organizer<Suggestion>(`/suggestions/${id}`, undefined, 'GET', signal);
}

export function organizerAcceptSuggestion(id: string, body: SuggestionMutationRequest, signal?: AbortSignal) {
  return organizer<SuggestionMutationResponse>(`/suggestions/${id}/accept`, body, 'POST', signal);
}

export function organizerDismissSuggestion(id: string, body: SuggestionMutationRequest, signal?: AbortSignal) {
  return organizer<SuggestionMutationResponse>(`/suggestions/${id}/dismiss`, body, 'POST', signal);
}

export function organizerActivity(cursor?: string, limit = 50, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<OrganizerActivityPage>(`/activity?${params}`, undefined, 'GET', signal);
}

export function organizerTask(id: string, signal?: AbortSignal) {
  return organizer<OrganizerTask>(`/tasks/${id}`, undefined, 'GET', signal);
}

export function organizerCreateTask(body: KeeperTaskRequest, signal?: AbortSignal) {
  return organizer<OrganizerTask>('/tasks', body, 'POST', signal);
}

export function organizerTaskAssets(id: string, cursor?: string, limit = 100, state?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  if (state) {
    params.set('state', state);
  }
  return organizer<TaskAssetsPage>(`/tasks/${id}/assets?${params}`, undefined, 'GET', signal);
}

export function organizerPauseTask(id: string, signal?: AbortSignal) {
  return organizer<OrganizerTask>(`/tasks/${id}/pause`, {}, 'POST', signal);
}

export function organizerResumeTask(id: string, signal?: AbortSignal) {
  return organizer<OrganizerTask>(`/tasks/${id}/resume`, {}, 'POST', signal);
}

export function organizerRetryTask(id: string, signal?: AbortSignal) {
  return organizer<OrganizerTask>(`/tasks/${id}/retry`, {}, 'POST', signal);
}

export function organizerUndoChange(id: string, signal?: AbortSignal) {
  return organizer<{ undone: boolean }>(`/undo/${id}`, {}, 'POST', signal);
}

export function organizerTaskStop(id: string, signal?: AbortSignal) {
  return organizer<OrganizerTask>(`/tasks/${id}/stop`, {}, 'POST', signal);
}

export function organizerActivityPage(cursor?: string, limit = 50, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<OrganizerActivityPage>(`/activity?${params}`, undefined, 'GET', signal);
}

export function organizerProviderSettings(signal?: AbortSignal) {
  return organizer<ProviderSettingsStatus>('/admin/provider', undefined, 'GET', signal);
}

export function organizerUpdateProviderSettings(body: ProviderSettingsWrite, signal?: AbortSignal) {
  return organizer<ProviderSettingsStatus>('/admin/provider', body, 'PUT', signal);
}

export function organizerTestProviderSettings(body: ProviderSettingsWrite, signal?: AbortSignal) {
  return organizer<ProviderConnectionTestResponse>('/admin/provider/test', body, 'POST', signal);
}

export function organizerResetProviderSettings(signal?: AbortSignal) {
  return organizer<ProviderSettingsStatus>('/admin/provider/reset', {}, 'POST', signal);
}

export class OrganizerRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'OrganizerRequestError';
  }
}

const ERROR_CODE_MESSAGES: Record<string, string> = {
  already_resolved: 'This change was already applied or resolved.',
  stale_revision: 'This photo changed since the suggestion was created.',
  evidence_changed: 'The suggestion evidence changed. Reload suggestions to review the latest version.',
  value_changed: 'This photo was edited in Immich since analysis ran.',
  locked: 'This field is locked on the photo.',
  review_required: 'Explicit review confirmation is required before applying this change.',
  access_revoked: 'This photo is no longer accessible.',
};

function parseErrorCode(input: unknown): string | undefined {
  let value = input;
  for (let depth = 0; depth <= 3; depth += 1) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
        return;
      }
      try {
        value = JSON.parse(trimmed) as unknown;
        continue;
      } catch {
        return;
      }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return;
    }
    const objectValue = value as Record<string, unknown>;
    if (typeof objectValue.code === 'string' && objectValue.code.trim()) {
      return objectValue.code.trim();
    }
    if (!Object.hasOwn(objectValue, 'message')) {
      return;
    }
    value = objectValue.message;
  }
}

function parseErrorPayload(value: unknown, depth = 0): string | undefined {
  if (depth > 3) {
    return;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }
    try {
      return parseErrorPayload(JSON.parse(trimmed) as unknown, depth + 1);
    } catch {
      return trimmed;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return;
  }
  const objectValue = value as Record<string, unknown>;
  for (const key of ['error', 'message']) {
    if (!Object.hasOwn(objectValue, key)) {
      continue;
    }
    const detail = parseErrorPayload(objectValue[key], depth + 1);
    if (detail) {
      return detail;
    }
  }
}

export function safeSourceUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export async function organizer<T = unknown>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/organizer${path}`, {
    method,
    signal,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    let data: unknown = raw;
    try {
      data = JSON.parse(raw) as unknown;
    } catch {
      // Keep the plain response text for the error detail.
    }
    const detail = parseErrorPayload(data);
    const code = parseErrorCode(data);
    throw new OrganizerRequestError(
      detail ||
        (code && ERROR_CODE_MESSAGES[code]) ||
        (response.status === 503
          ? 'Organizer worker is not configured.'
          : `Organizer request failed (${response.status})`),
      response.status,
      code,
    );
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json();
}
