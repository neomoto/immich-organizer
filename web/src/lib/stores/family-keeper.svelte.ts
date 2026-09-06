import { untrack } from 'svelte';
import { browser } from '$app/environment';
import type { KeeperContext } from '$lib/components/organizer/contracts';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';

export type KeeperContextDelivery = 'unknown' | 'accepted' | 'legacy';

const storageKey = (ownerId: string, field: 'session' | 'draft') => `family-keeper:${ownerId}:${field}`;

const readStorage = (ownerId: string | undefined, field: 'session' | 'draft') => {
  if (!browser || !ownerId) {
    return '';
  }
  try {
    return localStorage.getItem(storageKey(ownerId, field)) ?? '';
  } catch {
    return '';
  }
};

const writeStorage = (ownerId: string | undefined, field: 'session' | 'draft', value: string) => {
  if (browser && ownerId) {
    try {
      localStorage.setItem(storageKey(ownerId, field), value);
    } catch {
      // Keep the in-memory state usable when storage is blocked or full.
    }
  }
};

const copyContext = (context: KeeperContext = {}): KeeperContext => ({
  ...(context.currentAssetId && { currentAssetId: context.currentAssetId }),
  ...(context.selectedAssetIds && { selectedAssetIds: [...context.selectedAssetIds] }),
  ...(context.album && { album: { ...context.album } }),
  ...(context.search && {
    search: {
      ...(context.search.searchId && { searchId: context.search.searchId }),
      ...(context.search.query && { query: context.search.query }),
      ...(context.search.filters && { filters: { ...context.search.filters } }),
    },
  }),
});

class FamilyKeeperStore {
  isOpen = $state(false);
  activeSessionId = $state('');
  draft = $state('');
  context = $state<KeeperContext>({});
  contextDelivery = $state<KeeperContextDelivery>('unknown');
  ownerRevision = $state(0);
  #ownerId = $state<string | undefined>();

  constructor() {
    eventManager.on({
      AuthUserLoaded: (user) => this.switchOwner(user.id),
      AuthLogout: () => {
        this.activeSessionId = '';
        this.draft = '';
        this.context = {};
        this.contextDelivery = 'unknown';
        this.#ownerId = undefined;
        this.isOpen = false;
        this.ownerRevision += 1;
      },
    });
    if (authManager.authenticated) {
      this.switchOwner(authManager.user.id);
    }
  }

  get hasContext() {
    return Object.keys(this.context).length > 0;
  }

  open(context?: KeeperContext) {
    if (context) {
      this.updateContext(context);
    }
    this.isOpen = true;
  }

  close() {
    this.isOpen = false;
  }

  toggle() {
    this.isOpen = !this.isOpen;
  }

  setActiveSession(sessionId: string) {
    this.activeSessionId = sessionId;
    writeStorage(this.#ownerId, 'session', sessionId);
  }

  setDraft(value: string) {
    this.draft = value;
    writeStorage(this.#ownerId, 'draft', value);
  }

  private switchOwner(ownerId: string) {
    if (!ownerId || ownerId === this.#ownerId) {
      return;
    }
    const ownerChanged = !!this.#ownerId;
    this.#ownerId = ownerId;
    this.activeSessionId = readStorage(ownerId, 'session');
    this.draft = readStorage(ownerId, 'draft');
    this.context = {};
    this.contextDelivery = 'unknown';
    this.ownerRevision += 1;
    if (ownerChanged) {
      this.isOpen = false;
    }
  }

  updateContext(patch: KeeperContext) {
    const next = untrack(() => copyContext(this.context));
    if ('currentAssetId' in patch) {
      if (patch.currentAssetId) {
        next.currentAssetId = patch.currentAssetId;
      } else {
        delete next.currentAssetId;
      }
    }
    if ('selectedAssetIds' in patch) {
      if (patch.selectedAssetIds?.length) {
        next.selectedAssetIds = [...new Set(patch.selectedAssetIds)];
      } else {
        delete next.selectedAssetIds;
      }
    }
    if ('album' in patch) {
      if (patch.album?.id) {
        next.album = { ...patch.album };
      } else {
        delete next.album;
      }
    }
    if ('search' in patch) {
      if (patch.search && (patch.search.searchId || patch.search.query || patch.search.filters)) {
        next.search = {
          ...(patch.search.searchId && { searchId: patch.search.searchId }),
          ...(patch.search.query && { query: patch.search.query }),
          ...(patch.search.filters && { filters: { ...patch.search.filters } }),
        };
      } else {
        delete next.search;
      }
    }
    this.context = next;
    this.contextDelivery = 'unknown';
  }

  markContextAccepted() {
    this.contextDelivery = 'accepted';
  }

  markContextLegacy() {
    this.contextDelivery = 'legacy';
  }
}

export const familyKeeperStore = new FamilyKeeperStore();
