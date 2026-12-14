import type { KeeperContext } from '#lib/components/organizer/contracts.ts';
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { untrack } from 'svelte';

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

/** Library context the Keeper workspace consumes: the current photo, an open
selection, an album, or an active search. Written by the photos, albums,
search, and user-layout routes; read by the Keeper task composer. */
class FamilyKeeperStore {
  context = $state<KeeperContext>({});
  ownerRevision = $state(0);
  #ownerId = $state<string | undefined>();

  constructor() {
    eventManager.on({
      AuthUserLoaded: (user) => this.switchOwner(user.id),
      AuthLogout: () => {
        this.context = {};
        this.#ownerId = undefined;
        this.ownerRevision += 1;
      },
    });
    if (authManager.authenticated) {
      this.switchOwner(authManager.user.id);
    }
  }

  private switchOwner(ownerId: string) {
    if (!ownerId || ownerId === this.#ownerId) {
      return;
    }
    this.#ownerId = ownerId;
    this.context = {};
    this.ownerRevision += 1;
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
  }
}

export const familyKeeperStore = new FamilyKeeperStore();
