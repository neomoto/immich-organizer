<script lang="ts">
  import { page } from '$app/state';
  import GlobalKeeperPanel from '$lib/components/family/GlobalKeeperPanel.svelte';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
  import UploadCover from './DragAndDropUploadOverlay.svelte';
  import { assetViewerManager } from '$lib/managers/asset-viewer-manager.svelte';
  import { untrack, type Snippet } from 'svelte';
  interface Props {
    children?: Snippet;
  }

  let { children }: Props = $props();

  $effect(() => {
    const albumMatch = /^\/albums\/([^/]+)/.exec(page.url.pathname);
    if (!albumMatch) {
      return;
    }
    try {
      const albumId = decodeURIComponent(albumMatch[1]);
      if (albumId) {
        familyKeeperStore.updateContext({ album: { id: albumId } });
      }
    } catch {
      // Keep the previous valid album context when a malformed route is shown.
    }
  });

  $effect(() => {
    const currentAssetId = assetViewerManager.isViewing ? assetViewerManager.asset?.id : undefined;
    untrack(() => familyKeeperStore.updateContext({ currentAssetId }));
  });

  // $page.data.asset is loaded by route specific +page.ts loaders if that
  // route contains the assetId path.
  $effect.pre(() => {
    if (page.data.asset) {
      assetViewerManager.setAsset(page.data.asset);
    } else {
      assetViewerManager.showAssetViewer(false);
    }
    const asset = page.url.searchParams.get('at');
    assetViewerManager.gridScrollTarget = { at: asset };
  });
</script>

<div class:display-none={assetViewerManager.isViewing}>
  {@render children?.()}
</div>
<UploadCover />
<GlobalKeeperPanel />

<style>
  :root {
    overscroll-behavior: none;
  }
  .display-none {
    display: none;
  }
</style>
