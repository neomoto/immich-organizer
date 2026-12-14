/**
Family-library Organizer API contracts.

The native bridge and worker document the same JSON shapes in
`organizer/FAMILY-API.md`. These types intentionally describe responses
without provider credentials or executable card data.
*/

export type OrganizerCursor = string;

export interface OrganizerPage<T> {
  items: T[];
  nextCursor: OrganizerCursor | null;
}

export interface SearchDateFilter {
  from: string;
  to: string;
  precision?: 'day' | 'month' | 'year' | 'range';
}

export interface SearchFilters {
  date?: SearchDateFilter;
  location?: string;
  albumIds?: string[];
  personIds?: string[];
  tagIds?: string[];
  mediaType?: 'IMAGE' | 'VIDEO';
  favorite?: boolean;
  archived?: boolean;
}

export interface SearchRequest {
  query: string;
  filters?: SearchFilters;
  cursor?: OrganizerCursor;
  limit?: number;
  /** Set for a refinement of a prior result set. */
  searchId?: string;
}

export interface SearchInterpretation {
  query: string;
  filters: SearchFilters;
  confidence?: 'low' | 'medium' | 'high';
  source: 'native' | 'organizer' | 'hybrid' | 'fallback';
}

export interface SearchAssetSummary {
  id: string;
  filename: string;
  mediaType: 'IMAGE' | 'VIDEO' | string;
  createdAt?: string | null;
  captureDate?: string | null;
  thumbnailUrl?: string | null;
}

export interface PrivateAssetEvidence {
  caption?: string;
  tags?: string[];
  objects?: string[];
  activities?: string[];
  ocr?: string[];
  date?: unknown;
  location?: unknown;
  evidence: Array<{ id: string; kind: string; text: string; url?: string }>;
  revision: string;
}

export type SearchResult =
  | {
      asset: SearchAssetSummary;
      access: 'owner';
      score?: number;
      matchedBy: string[];
      privateEvidence?: PrivateAssetEvidence | null;
    }
  | {
      asset: SearchAssetSummary;
      access: 'partner' | 'album';
      score?: number;
      matchedBy: string[];
      /** Partner and album viewers never receive the owner's AI evidence. */
      privateEvidence?: never;
    };

export interface SearchResponse {
  searchId: string;
  query: string;
  interpretation: SearchInterpretation;
  results: SearchResult[];
  nextCursor: OrganizerCursor | null;
  provider: 'native' | 'hybrid' | 'fallback';
  fallback: boolean;
}

export type SuggestionKind = 'description' | 'date' | 'location' | 'tag' | 'album' | 'cleanup' | 'share';
export type SuggestionStatus = 'pending' | 'accepted' | 'dismissed' | 'stale';

export interface SuggestionEvidence {
  id: string;
  kind: 'visual' | 'text' | 'metadata' | 'context' | 'web';
  summary: string;
  sourceUrl?: string;
  confidence?: 'low' | 'medium' | 'high';
}

export interface SuggestionValues {
  description?: string | null;
  dateTimeOriginal?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tagIds?: string[];
  tags?: string[];
  albumId?: string;
}

export interface Suggestion {
  id: string;
  assetId: string;
  kind: SuggestionKind;
  status: SuggestionStatus;
  /** JSON strings keep bigint revisions lossless in browser code. */
  assetRevision: string;
  evidenceRevision: string;
  before: SuggestionValues;
  after: SuggestionValues;
  lockedFields: string[];
  evidence: SuggestionEvidence[];
  createdAt: string;
  updatedAt: string;
}

export interface SuggestionListQuery {
  cursor?: OrganizerCursor;
  limit?: number;
  status?: SuggestionStatus;
  assetId?: string;
  kind?: SuggestionKind;
}

export interface SuggestionMutationRequest {
  expectedRevision: string;
  expectedEvidenceRevision: string;
  /** Required for share/cleanup suggestions before a native handoff. */
  reviewed?: boolean;
}

export interface SuggestionMutationResponse {
  suggestion: Suggestion;
  changeId?: string;
  reviewHandoff?: { kind: 'share' | 'cleanup'; assetId: string; albumId?: string };
}

export type SuggestionConflictCode =
  'stale_revision' | 'evidence_changed' | 'locked' | 'value_changed' | 'access_revoked' | 'already_resolved';

export interface SuggestionConflict {
  error: string;
  code: SuggestionConflictCode;
  currentRevision?: string;
  suggestion?: Suggestion;
}

export type OrganizerTaskStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'complete' | 'failed' | 'stopped';
export type TaskAssetState = 'discovered' | 'queued' | 'analyzing' | 'analyzed' | 'failed' | 'waiting' | 'skipped';

export type KeeperOperation =
  | 'analyze_photos'
  | 'group_events'
  | 'check_dates_places'
  | 'find_duplicates'
  | 'cleanup_candidates'
  | 'reprocess_findings';

export type KeeperScope =
  | { kind: 'current_selection' | 'selection'; assetIds: string[] }
  | { kind: 'album'; albumId: string; title?: string }
  | { kind: 'date_range'; from: string; to: string }
  | { kind: 'unprocessed' }
  | { kind: 'entire_library' };

export interface KeeperTaskRequest {
  operation: KeeperOperation;
  scope: KeeperScope;
  options?: {
    revisit?: boolean;
    createPrivateEvents?: boolean;
    dates?: boolean;
    places?: boolean;
    descriptions?: boolean;
    ocr?: boolean;
    duplicates?: boolean;
    cleanup?: boolean;
    [key: string]: unknown;
  };
  timing?: { mode: 'now' | 'once_later' | 'repeat_schedule'; at?: string; cron?: string };
}

export interface TaskCounts {
  discovered: number;
  analyzed: number;
  failed: number;
  waiting: number;
  skipped: number;
}

export interface OrganizerTask {
  id: string;
  status: OrganizerTaskStatus;
  operation?: KeeperOperation | string;
  scope?: KeeperScope | Record<string, unknown>;
  options?: Record<string, unknown>;
  timing?: Record<string, unknown>;
  source: 'library' | 'album' | 'selection' | 'keeper' | string;
  counts: TaskCounts;
  requested: number;
  /** Discovery and analysis are separate counters. */
  discovered: number;
  analyzed: number;
  failures: number;
  quotaWaits: number;
  waitReason?: string | null;
  createdAt: string;
  updatedAt: string;
  endedAt?: string | null;
  error?: string | null;
}

export interface TaskAssetMembership {
  assetId: string;
  state: TaskAssetState;
  discoveredAt?: string | null;
  analyzedAt?: string | null;
  error?: string | null;
}

export interface ActivityTaskItem {
  kind: 'task';
  id: string;
  task: OrganizerTask;
}

export interface ActivitySuggestionItem {
  kind: 'suggestion';
  id: string;
  suggestion: Suggestion;
}

export interface ActivityChangeItem {
  kind: 'change';
  id: string;
  assetId: string;
  status: string;
  createdAt: string;
}

export type ActivityItem = ActivityTaskItem | ActivitySuggestionItem | ActivityChangeItem;

export interface TaskAssetsPage extends OrganizerPage<TaskAssetMembership> {
  taskId: string;
  counts: TaskCounts;
}

export type OrganizerActivityPage = OrganizerPage<ActivityItem>;

export interface KeeperContext {
  currentAssetId?: string;
  selectedAssetIds?: string[];
  album?: { id: string; title?: string };
  search?: { searchId?: string; query?: string; filters?: SearchFilters };
}

export interface PhotoGroupCard {
  type: 'photo_group';
  id: string;
  title: string;
  assetIds: string[];
  reason?: string;
}

export interface ProposedChangeCard {
  type: 'proposed_change';
  id: string;
  title: string;
  suggestionId: string;
  assetId: string;
  before: SuggestionValues;
  after: SuggestionValues;
}

export interface TaskCard {
  type: 'task';
  id: string;
  title: string;
  taskId: string;
  status: OrganizerTaskStatus;
  counts: Partial<TaskCounts>;
}

export type KeeperCard = PhotoGroupCard | ProposedChangeCard | TaskCard;

export interface KeeperContextEnvelope {
  context?: KeeperContext;
  cards?: KeeperCard[];
}

export type ProviderMode = 'direct' | 'zai-coding-plan';
export type VisionTransport = 'http' | 'mcp';

export interface ProviderSettingsWrite {
  mode?: ProviderMode;
  textEndpoint?: string;
  textModel?: string;
  visionTransport?: VisionTransport;
  visionEndpoint?: string;
  visionModel?: string;
  reasoningEffort?: string | null;
  /** Accepted on writes only; never returned. */
  key?: string;
  dailyLimit?: number;
}

export interface ProviderSettingsStatus {
  mode: ProviderMode;
  text: { endpoint: string; model: string; configured: boolean; failure?: string | null };
  vision: { endpoint: string; model: string; transport: VisionTransport; configured: boolean; failure?: string | null };
  embedding?: {
    endpoint: string | null;
    model: string | null;
    dims: number | null;
    configured: boolean;
    failure?: string | null;
  };
  reasoningEffort?: string | null;
  source: 'saved' | 'environment' | 'none';
  dailyLimit: number;
  providerSlots: 2;
  updatedAt?: string | null;
}

export interface ProviderConnectionTestResponse {
  ok: boolean;
  mode: ProviderMode;
  text?: { model: string; latencyMs?: number };
  vision?: { transport: VisionTransport; model: string; latencyMs?: number };
  error?: string;
}
