import type {
  ActivityPage,
  KeeperCard,
  KeeperContext,
  KeeperMessageRequest,
  OrganizerTask,
  OrganizerActivityPage,
  KeeperTaskRequest,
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
export interface OrganizerStatus {
  connected: boolean;
  settings: Record<string, boolean | number | string>;
  counts: { status: string; count: number }[];
  usage: { day: string; calls: number }[];
  runs: Run[];
  provider: { model: string; configured: boolean };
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

export interface KeeperSession {
  id: string;
  owner?: string;
  title: string;
  summary: string;
  summary_seq: string | number;
  created_at: string;
  updated_at: string;
}

export interface KeeperMessage {
  seq: string | number;
  id: string;
  session: string;
  run: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  message?: Record<string, unknown> & { context?: KeeperContext; cards?: KeeperCard[] };
  created_at: string;
}

export interface KeeperRun {
  id: string;
  owner?: string;
  session: string;
  source: 'chat' | 'schedule' | string;
  status: 'queued' | 'running' | 'waiting' | 'complete' | 'failed' | 'stopped' | string;
  prompt: string;
  asset_ids: string[];
  options?: Record<string, unknown>;
  lease_until?: string | null;
  next_at?: string | null;
  stop_requested: boolean;
  slice_turns: number;
  slice_tool_calls: number;
  slice_mutations: number;
  total_turns: number;
  total_tool_calls: number;
  total_mutations: number;
  checkpoint: Record<string, unknown>;
  context?: KeeperContext;
  cards?: KeeperCard[];
  blocked_reason?: string | null;
  error?: string | null;
  created_at: string;
  ended_at?: string | null;
}

export interface KeeperEvent {
  seq: string | number;
  owner?: string;
  run: string;
  type: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface KeeperSchedule {
  owner?: string;
  enabled: boolean;
  hour: number;
  time_zone: string;
  next_at?: string | null;
  last_run_at?: string | null;
  last_run_id?: string | null;
  last_error?: string | null;
  updated_at?: string;
}

export interface KeeperPage<T> {
  [key: string]: T[] | string | null;
  nextCursor: string | null;
}

export interface KeeperQueuedMessage {
  run: KeeperRun;
  message: KeeperMessage;
}

/** Additive family-library API calls. The corresponding worker routes are
 * intentionally implemented by later backend tasks. */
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
  return organizer<ActivityPage>(`/activity?${params}`, undefined, 'GET', signal);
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
  if (cursor) params.set('cursor', cursor);
  return organizer<OrganizerActivityPage>(`/activity?${params}`, undefined, 'GET', signal);
}

export function keeperEnqueueContextualMessage(sessionId: string, body: KeeperMessageRequest, signal?: AbortSignal) {
  return organizer<KeeperQueuedMessage>(`/keeper/sessions/${sessionId}/messages`, body, 'POST', signal);
}

/** Send a message using the fields understood by the current worker. Context
 * support is negotiated by the caller so an older worker can keep receiving
 * usable chat without pretending that page context was stored. */
export function keeperEnqueueLegacyMessage(
  sessionId: string,
  body: Pick<KeeperMessageRequest, 'content' | 'assetIds' | 'options'>,
  signal?: AbortSignal,
) {
  return organizer<KeeperQueuedMessage>(
    `/keeper/sessions/${sessionId}/messages`,
    {
      content: body.content,
      ...(body.assetIds && body.assetIds.length > 0 && { assetIds: body.assetIds }),
      ...(body.options && { options: body.options }),
    },
    'POST',
    signal,
  );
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

export function keeperSessions(cursor?: string, limit = 50, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<{ sessions: KeeperSession[]; nextCursor: string | null }>(
    `/keeper/sessions?${params}`,
    undefined,
    'GET',
    signal,
  );
}

export function keeperCreateSession(title?: string, signal?: AbortSignal) {
  return organizer<KeeperSession>('/keeper/sessions', { ...(title && { title }) }, 'POST', signal);
}

export function keeperMessages(sessionId: string, cursor?: string, limit = 100, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<{ messages: KeeperMessage[]; nextCursor: string | null }>(
    `/keeper/sessions/${sessionId}/messages?${params}`,
    undefined,
    'GET',
    signal,
  );
}

export function keeperEnqueueMessage(sessionId: string, content: string, signal?: AbortSignal) {
  return organizer<KeeperQueuedMessage>(`/keeper/sessions/${sessionId}/messages`, { content }, 'POST', signal);
}

export function keeperSessionRuns(sessionId: string, cursor?: string, limit = 50, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<{ runs: KeeperRun[]; nextCursor: string | null }>(
    `/keeper/sessions/${sessionId}/runs?${params}`,
    undefined,
    'GET',
    signal,
  );
}

export function keeperRun(runId: string, signal?: AbortSignal) {
  return organizer<KeeperRun>(`/keeper/runs/${runId}`, undefined, 'GET', signal);
}

export function keeperEvents(runId: string, cursor?: string, limit = 100, signal?: AbortSignal) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', cursor);
  }
  return organizer<{ events: KeeperEvent[]; nextCursor: string | null }>(
    `/keeper/runs/${runId}/events?${params}`,
    undefined,
    'GET',
    signal,
  );
}

export function keeperStop(runId: string, signal?: AbortSignal) {
  return organizer<KeeperRun>(`/keeper/runs/${runId}/stop`, {}, 'POST', signal);
}

export function keeperResume(runId: string, signal?: AbortSignal) {
  return organizer<KeeperRun>(`/keeper/runs/${runId}/resume`, {}, 'POST', signal);
}

export function keeperSchedule(signal?: AbortSignal) {
  return organizer<KeeperSchedule>('/keeper/schedule', undefined, 'GET', signal);
}

export function keeperSetSchedule(
  body: Partial<Pick<KeeperSchedule, 'enabled' | 'hour' | 'time_zone'>> & { timeZone?: string },
  signal?: AbortSignal,
) {
  const { time_zone: _timeZone, ...rest } = body;
  return organizer<KeeperSchedule>(
    '/keeper/schedule',
    { ...rest, ...(body.timeZone && { timeZone: body.timeZone }), ...(_timeZone && { time_zone: _timeZone }) },
    'PUT',
    signal,
  );
}

export class OrganizerRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'OrganizerRequestError';
  }
}

export function isKeeperContextCapabilityRejection(error: unknown): error is OrganizerRequestError {
  if (!(error instanceof OrganizerRequestError) || ![400, 422].includes(error.status)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes('invalid keeper message') ||
    message.includes('unsupported keeper context') ||
    message.includes('unknown keeper context') ||
    message.includes('unknown field context') ||
    (message.includes('context') && (message.includes('unsupported') || message.includes('unknown')))
  );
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
    throw new OrganizerRequestError(
      detail ||
        (response.status === 503
          ? 'Organizer worker is not configured.'
          : `Organizer request failed (${response.status})`),
      response.status,
    );
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return response.json();
}
