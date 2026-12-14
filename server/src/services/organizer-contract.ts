/**
 * The native-to-worker half of the family-library contract.
 *
 * Keep this table next to the authenticated bridge so adding a worker route
 * cannot accidentally make it available to API keys or shared links. The
 * worker path is private; browser callers only use the `/api/organizer` path.
 */

export type OrganizerBridgeAuth = 'session' | 'admin-session';
export type OrganizerNativeRecheck = 'none' | 'asset-read' | 'asset-update';

export type OrganizerBridgeRoute = {
  name: string;
  method: 'GET' | 'POST' | 'PUT';
  browserPath: string;
  workerPath: string;
  auth: OrganizerBridgeAuth;
  recheck: OrganizerNativeRecheck;
};

export const ORGANIZER_INTERNAL_HEADERS = {
  owner: 'x-organizer-owner',
  actor: 'x-organizer-actor',
  admin: 'x-organizer-admin',
} as const;

/** Internal marker used to preserve the worker's structured error body. */
export const ORGANIZER_FORWARD_ERROR = Symbol('organizer-forward-error');

export const ORGANIZER_BRIDGE_CONTRACT = [
  {
    name: 'search',
    method: 'POST',
    browserPath: '/api/organizer/search',
    workerPath: '/search',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'suggestions',
    method: 'GET',
    browserPath: '/api/organizer/suggestions',
    workerPath: '/suggestions',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'suggestion',
    method: 'GET',
    browserPath: '/api/organizer/suggestions/:id',
    workerPath: '/suggestions/:id',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'suggestion-accept',
    method: 'POST',
    browserPath: '/api/organizer/suggestions/:id/accept',
    workerPath: '/suggestions/:id/accept',
    auth: 'session',
    recheck: 'asset-update',
  },
  {
    name: 'suggestion-dismiss',
    method: 'POST',
    browserPath: '/api/organizer/suggestions/:id/dismiss',
    workerPath: '/suggestions/:id/dismiss',
    auth: 'session',
    recheck: 'asset-update',
  },
  {
    name: 'activity',
    method: 'GET',
    browserPath: '/api/organizer/activity',
    workerPath: '/activity',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'task',
    method: 'GET',
    browserPath: '/api/organizer/tasks/:id',
    workerPath: '/tasks/:id',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'task-assets',
    method: 'GET',
    browserPath: '/api/organizer/tasks/:id/assets',
    workerPath: '/tasks/:id/assets',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'task-pause',
    method: 'POST',
    browserPath: '/api/organizer/tasks/:id/pause',
    workerPath: '/tasks/:id/pause',
    auth: 'session',
    recheck: 'none',
  },
  {
    name: 'task-resume',
    method: 'POST',
    browserPath: '/api/organizer/tasks/:id/resume',
    workerPath: '/tasks/:id/resume',
    auth: 'session',
    recheck: 'none',
  },
  {
    name: 'task-create',
    method: 'POST',
    browserPath: '/api/organizer/tasks',
    workerPath: '/tasks',
    auth: 'session',
    recheck: 'asset-read',
  },
  {
    name: 'task-retry',
    method: 'POST',
    browserPath: '/api/organizer/tasks/:id/retry',
    workerPath: '/tasks/:id/retry',
    auth: 'session',
    recheck: 'none',
  },
  {
    name: 'task-stop',
    method: 'POST',
    browserPath: '/api/organizer/tasks/:id/stop',
    workerPath: '/tasks/:id/stop',
    auth: 'session',
    recheck: 'none',
  },
  {
    name: 'admin-provider',
    method: 'GET',
    browserPath: '/api/organizer/admin/provider',
    workerPath: '/admin/provider',
    auth: 'admin-session',
    recheck: 'none',
  },
  {
    name: 'admin-provider-update',
    method: 'PUT',
    browserPath: '/api/organizer/admin/provider',
    workerPath: '/admin/provider',
    auth: 'admin-session',
    recheck: 'none',
  },
  {
    name: 'admin-provider-test',
    method: 'POST',
    browserPath: '/api/organizer/admin/provider/test',
    workerPath: '/admin/provider/test',
    auth: 'admin-session',
    recheck: 'none',
  },
  {
    name: 'admin-provider-reset',
    method: 'POST',
    browserPath: '/api/organizer/admin/provider/reset',
    workerPath: '/admin/provider/reset',
    auth: 'admin-session',
    recheck: 'none',
  },
] as const satisfies readonly OrganizerBridgeRoute[];

export type OrganizerForwardOptions = {
  actor?: string;
  admin?: boolean;
};
