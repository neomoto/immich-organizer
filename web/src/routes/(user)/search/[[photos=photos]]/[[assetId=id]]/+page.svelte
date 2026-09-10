<script lang="ts">
  import type { Snapshot } from '@sveltejs/kit';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import ActionMenuItem from '$lib/components/ActionMenuItem.svelte';
  import GlobalKeeperAction from '$lib/components/family/GlobalKeeperAction.svelte';
  import { organizerSearch, type SearchFilters, type SearchResponse } from '$lib/components/organizer/api';
  import ButtonContextMenu from '$lib/components/shared-components/context-menu/ButtonContextMenu.svelte';
  import ControlAppBar from '$lib/components/shared-components/ControlAppBar.svelte';
  import GalleryViewer from '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte';
  import SearchBar from '$lib/components/shared-components/search-bar/SearchBar.svelte';
  import ArchiveAction from '$lib/components/timeline/actions/ArchiveAction.svelte';
  import ChangeDate from '$lib/components/timeline/actions/ChangeDateAction.svelte';
  import ChangeDescription from '$lib/components/timeline/actions/ChangeDescriptionAction.svelte';
  import ChangeLocation from '$lib/components/timeline/actions/ChangeLocationAction.svelte';
  import DeleteAssets from '$lib/components/timeline/actions/DeleteAssetsAction.svelte';
  import DownloadAction from '$lib/components/timeline/actions/DownloadAction.svelte';
  import FavoriteAction from '$lib/components/timeline/actions/FavoriteAction.svelte';
  import SetVisibilityAction from '$lib/components/timeline/actions/SetVisibilityAction.svelte';
  import AssetSelectControlBar from '$lib/components/timeline/AssetSelectControlBar.svelte';
  import { QueryParameter } from '$lib/constants';
  import { assetMultiSelectManager } from '$lib/managers/asset-multi-select-manager.svelte';
  import { authManager } from '$lib/managers/auth-manager.svelte';
  import { searchManager } from '$lib/managers/search-manager.svelte';
  import type { Viewport } from '$lib/managers/timeline-manager/types';
  import { Route } from '$lib/route';
  import { getAssetBulkActions } from '$lib/services/asset.service';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
  import { locale } from '$lib/stores/preferences.store';
  import { parseUtcDate } from '$lib/utils/date-time';
  import { isAlbumsRoute, isPeopleRoute } from '$lib/utils/navigation';
  import { toTimelineAsset } from '$lib/utils/timeline-util';
  import {
    getAssetInfo,
    getPerson,
    getTagById,
    type AssetResponseDto,
    type MetadataSearchDto,
    type SmartSearchDto,
  } from '@immich/sdk';
  import { ActionButton, CommandPaletteDefaultProvider, Icon, IconButton, LoadingSpinner } from '@immich/ui';
  import { mdiArrowLeft, mdiClose, mdiDotsVertical, mdiImageOffOutline, mdiSelectAll } from '@mdi/js';
  import { onMount, tick, untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  const PAGE_LIMIT = 48;
  // The worker contract requires a non-empty query. A stop-word-only filler
  // keeps filter-only searches on the worker's filtered-browsing path (zero
  // lexical tokens) instead of inventing matches out of the filter values.
  const FILTER_ONLY_QUERY = 'show my';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const LEGACY_TEXT_KEYS = ['originalFileName', 'description', 'ocr', 'originalPath', 'make', 'model', 'lensModel'];

  type LegacySearchTerms = MetadataSearchDto & Pick<SmartSearchDto, 'query' | 'queryAssetId'>;
  type SearchMode = 'fresh' | 'refine' | 'more';

  interface SearchPageSnapshot {
    query: string;
    urlTerms: Record<string, unknown>;
    urlFilters: SearchFilters;
    effectiveFilters: SearchFilters;
    removedFilterKeys: string[];
    activeRequestFilters: SearchFilters;
    response: SearchResponse | null;
    assets: AssetResponseDto[];
    hasSearched: boolean;
    error: string;
    notice: string;
    scrollY: number;
    urlKey: string;
  }

  const viewport: Viewport = $state({ width: 0, height: 0 });
  let searchResultsElement: HTMLElement | undefined = $state();

  // The GalleryViewer pushes it's own history state, which causes weird
  // behavior for history.back(). To prevent that we store the previous page
  // manually and navigate back to that.
  let previousRoute = $state<string>(Route.explore());

  let query = $state('');
  let urlTerms = $state<Record<string, unknown>>({});
  let urlFilters = $state<SearchFilters>({});
  // Effective interpretation filters minus user-removed keys (M-17): chip
  // removals are local overrides, never re-inferred from the raw query.
  let effectiveFilters = $state<SearchFilters>({});
  let removedFilterKeys = $state<string[]>([]);
  let activeRequestFilters = $state<SearchFilters>({});
  let response = $state<SearchResponse | null>(null);
  let assets = $state<AssetResponseDto[]>([]);
  let hasSearched = $state(false);
  let isLoading = $state(false);
  let loadingMore = $state(false);
  let error = $state('');
  let notice = $state('');
  let scrollY = $state(0);
  let scrollYHistory = 0;

  // Stale-response guard (M-18): only the newest request generation may write
  // results, cursor, or loading state. Superseded requests are also aborted.
  let requestGeneration = 0;
  let requestController: AbortController | undefined;
  let lastStartedUrlKey: string | undefined;
  let hadSearchSelection = false;

  const searchParam = $derived(page.url.searchParams.get(QueryParameter.QUERY) ?? '');
  const interpretation = $derived(response?.interpretation);
  const filterEntries = $derived(Object.entries(effectiveFilters) as [keyof SearchFilters, unknown][]);

  /**
   * Decode the shared `?query=` contract: either the JSON metadata/smart
   * search DTO produced by SearchBar, SearchFilterModal, Places, and camera
   * links, or plain free text.
   */
  function decodeSearchUrl(value: string): { query: string; filters: SearchFilters; terms: Record<string, unknown> } {
    const trimmed = value.trim();
    if (!trimmed) {
      return { query: '', filters: {}, terms: {} };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { query: trimmed, filters: {}, terms: {} };
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { query: trimmed, filters: {}, terms: {} };
    }
    const terms = parsed as Record<string, unknown>;
    return { ...organizerSearchFrom(terms), terms };
  }

  /** Map the legacy metadata search terms onto the organizer search model. */
  function organizerSearchFrom(source: Record<string, unknown>): { query: string; filters: SearchFilters } {
    const filters: SearchFilters = {};
    const text: string[] = [];

    const stringValue = (key: string) => {
      const value = source[key];
      return typeof value === 'string' && value.trim() ? value : undefined;
    };
    const dateOnly = (key: string) => {
      const value = stringValue(key);
      return value && /^\d{4}-\d{2}-\d{2}/u.test(value) ? value.slice(0, 10) : undefined;
    };

    const takenAfter = dateOnly('takenAfter');
    const takenBefore = dateOnly('takenBefore');
    if (takenAfter || takenBefore) {
      // Open-ended legacy ranges stay honest through sentinel bounds instead
      // of leaking date noise into the free-text query.
      filters.date = {
        from: takenAfter ?? '0001-01-01',
        to: takenBefore ?? '9999-12-31',
        precision: 'range',
      };
    }

    const location = ['city', 'state', 'country']
      .map((key) => stringValue(key))
      .filter((value): value is string => !!value)
      .join(', ');
    if (location) {
      filters.location = location;
    }
    for (const key of ['albumIds', 'personIds', 'tagIds'] as const) {
      const ids = Array.isArray(source[key])
        ? (source[key] as unknown[]).filter((id): id is string => typeof id === 'string' && UUID.test(id))
        : [];
      if (ids.length > 0) {
        filters[key] = ids;
      }
    }
    if (source.type === 'IMAGE' || source.type === 'VIDEO') {
      filters.mediaType = source.type;
    }
    if (typeof source.isFavorite === 'boolean') {
      filters.favorite = source.isFavorite;
    }
    if (typeof source.isArchived === 'boolean') {
      filters.archived = source.isArchived;
    }

    const freeText = stringValue('query');
    if (freeText) {
      text.push(freeText);
    }
    for (const key of LEGACY_TEXT_KEYS) {
      const value = stringValue(key);
      if (value) {
        text.push(value);
      }
    }
    return { query: text.join(' ').trim(), filters };
  }

  function omitFilters(filters: SearchFilters, keys: string[]): SearchFilters {
    const next = { ...filters };
    for (const key of keys) {
      delete next[key as keyof SearchFilters];
    }
    return next;
  }

  /**
   * Organizer search results carry private summaries; hydrate the full assets
   * (same call the deep-link loader uses) so GalleryViewer, the asset viewer,
   * and the bulk actions have everything they need. Result order is kept.
   */
  async function hydrateAssets(ids: string[], generation: number, append: boolean) {
    const unique = [...new Set(ids)];
    const hydrated: AssetResponseDto[] = [];
    const CHUNK_SIZE = 8;
    for (let offset = 0; offset < unique.length; offset += CHUNK_SIZE) {
      if (generation !== requestGeneration) {
        return;
      }
      const chunk = await Promise.all(
        unique.slice(offset, offset + CHUNK_SIZE).map(async (id) => {
          try {
            return await getAssetInfo({ ...authManager.params, id });
          } catch {
            return null;
          }
        }),
      );
      for (const asset of chunk) {
        if (asset) {
          hydrated.push(asset);
        }
      }
    }
    if (generation !== requestGeneration) {
      return;
    }
    assets = append ? [...assets, ...hydrated] : hydrated;
  }

  async function runSearch(mode: SearchMode) {
    if (mode === 'more' && (isLoading || loadingMore || !response?.searchId || !response.nextCursor)) {
      return;
    }
    const text = query.trim();
    if (mode === 'fresh' && !text && Object.keys(urlFilters).length === 0) {
      // A bare /search stays idle instead of browsing the whole library.
      requestGeneration += 1;
      requestController?.abort();
      hasSearched = false;
      response = null;
      assets = [];
      effectiveFilters = {};
      removedFilterKeys = [];
      activeRequestFilters = {};
      error = '';
      notice = '';
      assetMultiSelectManager.clear();
      return;
    }

    const requestFilters =
      mode === 'fresh' ? urlFilters : mode === 'refine' ? { ...effectiveFilters } : activeRequestFilters;
    const previous = response;
    const generation = ++requestGeneration;
    requestController?.abort();
    const controller = new AbortController();
    requestController = controller;

    if (mode === 'more') {
      loadingMore = true;
    } else {
      isLoading = true;
      hasSearched = true;
      assets = [];
      response = null;
      error = '';
      notice = '';
      assetMultiSelectManager.clear();
    }

    try {
      const next = await organizerSearch(
        {
          query: text || FILTER_ONLY_QUERY,
          filters: requestFilters,
          limit: PAGE_LIMIT,
          ...(mode !== 'fresh' && previous?.searchId && { searchId: previous.searchId }),
          ...(mode === 'more' && previous?.nextCursor && { cursor: previous.nextCursor }),
        },
        controller.signal,
      );
      if (generation !== requestGeneration) {
        return;
      }
      response = next;
      activeRequestFilters = requestFilters;
      if (mode !== 'more') {
        // Keep user removals authoritative over re-inferred filters.
        effectiveFilters = omitFilters(next.interpretation.filters, removedFilterKeys);
      }
      if (next.fallback) {
        notice = 'AI interpretation is unavailable. Native photo search is still showing authorized matches.';
      }
      await hydrateAssets(
        next.results.map((result) => result.asset.id),
        generation,
        mode === 'more',
      );
    } catch (error_) {
      if (generation !== requestGeneration) {
        return;
      }
      error = error_ instanceof Error && error_.message ? error_.message : $t('loading_search_results_failed');
    } finally {
      if (generation === requestGeneration) {
        isLoading = false;
        loadingMore = false;
      }
    }
  }

  /** Removing an inferred chip refines the existing search (searchId + the
   * remaining explicit filters); it never re-runs the raw query, which would
   * re-infer and restore the chip. */
  function removeFilter(key: keyof SearchFilters) {
    if (!removedFilterKeys.includes(key)) {
      removedFilterKeys = [...removedFilterKeys, key];
    }
    effectiveFilters = omitFilters(effectiveFilters, [key]);
    assetMultiSelectManager.clear();
    void runSearch('refine');
  }

  function getFilterLabel(key: keyof SearchFilters) {
    const keyMap: Partial<Record<keyof SearchFilters, string>> = {
      date: $t('date'),
      location: $t('location'),
      mediaType: $t('media_type'),
      favorite: $t('favorite'),
      archived: $t('archive'),
      albumIds: $t('albums'),
      personIds: $t('people'),
      tagIds: $t('tags'),
    };
    return keyMap[key] || key;
  }

  function readableDateRange(date: { from: string; to: string }) {
    const hasFrom = Number(date.from.slice(0, 4)) > 1000;
    const hasTo = Number(date.to.slice(0, 4)) < 9000;
    if (hasFrom && hasTo) {
      return `${getHumanReadableDate(date.from)} – ${getHumanReadableDate(date.to)}`;
    }
    if (hasFrom) {
      return `after ${getHumanReadableDate(date.from)}`;
    }
    if (hasTo) {
      return `before ${getHumanReadableDate(date.to)}`;
    }
    return '';
  }

  $effect(() => {
    const selectedAssets = assetMultiSelectManager.assets;
    const navigationSelection = selectedAssets.length > 0 ? [] : assetMultiSelectManager.takeNavigationSelection();
    const selectedAssetIds = (selectedAssets.length > 0 ? selectedAssets : navigationSelection).map(({ id }) => id);
    if (selectedAssetIds.length > 0) {
      hadSearchSelection = true;
    }
    const hasSearch = !!query.trim() || Object.keys(effectiveFilters).length > 0;
    const currentAssetId = page.params.assetId;
    const contextPatch = {
      ...(currentAssetId && { currentAssetId }),
      search: hasSearch
        ? {
            ...(response?.searchId && { searchId: response.searchId }),
            query: query.trim() || FILTER_ONLY_QUERY,
            filters: { ...effectiveFilters },
          }
        : undefined,
      ...((selectedAssetIds.length > 0 || hadSearchSelection) && { selectedAssetIds }),
    };
    untrack(() => familyKeeperStore.updateContext(contextPatch));
  });

  // URL-driven search (H-09): decode `?query=` (JSON terms or plain text),
  // initialize state from it, and re-run whenever it changes — including
  // filter-only searches. `lastStartedUrlKey` keeps each URL occurrence
  // single-run and lets snapshot restores (M-31) skip a redundant request.
  $effect(() => {
    const urlKey = searchParam;
    if (urlKey === lastStartedUrlKey) {
      return;
    }
    lastStartedUrlKey = urlKey;
    const decoded = decodeSearchUrl(urlKey);
    query = decoded.query;
    urlTerms = decoded.terms;
    urlFilters = decoded.filters;
    searchManager.setQuery(urlTerms as Parameters<typeof searchManager.setQuery>[0]);
    removedFilterKeys = [];
    effectiveFilters = {};
    untrack(() => void runSearch('fresh'));
  });

  $effect(() => {
    if (scrollY) {
      scrollYHistory = scrollY;
    }
  });

  afterNavigate(({ from }) => {
    // Prevent setting previousRoute to the current page.
    if (from?.url && from.route.id !== page.route.id) {
      previousRoute = from.url.href;
    }
    const route = from?.route?.id;

    if (isPeopleRoute(route)) {
      previousRoute = Route.photos();
    }

    if (isAlbumsRoute(route)) {
      previousRoute = Route.explore();
    }

    tick()
      .then(() => {
        window.scrollTo(0, scrollYHistory);
      })
      .catch(() => {
        // do nothing
      });
  });

  /** Back navigation (M-31): restore the prior search without a remount or a
   * new worker request, including the scroll position. */
  export const snapshot: Snapshot<SearchPageSnapshot> = {
    capture: () => ({
      query,
      urlTerms,
      urlFilters,
      effectiveFilters,
      removedFilterKeys,
      activeRequestFilters,
      response,
      assets,
      hasSearched,
      error,
      notice,
      scrollY: scrollYHistory,
      urlKey: lastStartedUrlKey ?? '',
    }),
    restore: (value) => {
      // Supersede any in-flight request for this URL.
      requestGeneration += 1;
      requestController?.abort();
      query = value.query;
      urlTerms = value.urlTerms;
      urlFilters = value.urlFilters;
      effectiveFilters = value.effectiveFilters;
      removedFilterKeys = value.removedFilterKeys;
      activeRequestFilters = value.activeRequestFilters;
      response = value.response;
      assets = value.assets;
      hasSearched = value.hasSearched;
      error = value.error;
      notice = value.notice;
      scrollYHistory = value.scrollY;
      lastStartedUrlKey = value.urlKey;
      isLoading = false;
      loadingMore = false;
    },
  };

  const onAssetDelete = (assetIds: string[]) => {
    const assetIdSet = new Set(assetIds);
    assets = assets.filter((asset) => !assetIdSet.has(asset.id));
  };

  const handleSetVisibility = (assetIds: string[]) => {
    assetMultiSelectManager.clear();
    onAssetDelete(assetIds);
  };

  const handleSelectAll = () => {
    assetMultiSelectManager.selectAssets(assets.map((asset) => toTimelineAsset(asset)));
  };

  const loadNextPage = () => {
    void runSearch('more');
  };

  const onSearchReload = () => {
    void runSearch('fresh');
  };

  // While a continuation is pending, block new search submissions (M-18).
  const blockSubmitWhileLoadingMore = (event: KeyboardEvent) => {
    if (loadingMore && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  function getHumanReadableDate(dateString: string) {
    const date = parseUtcDate(dateString).startOf('day');
    return date.toLocaleString(
      {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      },
      { locale: $locale },
    );
  }

  async function getPersonName(personIds: string[]) {
    const personNames = await Promise.all(
      personIds.map(async (personId) => {
        const person = await getPerson({ id: personId });

        if (person.name === '') {
          return $t('no_name');
        }

        return person.name;
      }),
    );

    return personNames.join(', ');
  }

  async function getTagNames(tagIds: string[]) {
    const tagNames = await Promise.all(
      tagIds.map(async (tagId) => {
        const tag = await getTagById({ id: tagId });

        return tag.value;
      }),
    );

    return tagNames.join(', ');
  }

  onMount(() => searchManager.setQuery(urlTerms as Parameters<typeof searchManager.setQuery>[0]));
</script>

<svelte:window bind:scrollY />

{#if filterEntries.length > 0}
  <section id="search-chips" class="mx-auto mt-24 w-full max-w-7xl px-4 sm:px-8 lg:px-12">
    <div class="flex w-full flex-wrap place-content-center place-items-center gap-2.5 sm:gap-3">
      {#each filterEntries as [filterKey, filterValue] (filterKey)}
        <div
          class="inline-flex max-w-full items-center rounded-full bg-primary/10 py-1 ps-1 pe-1 text-xs text-primary ring-1 ring-primary/15 transition-shadow hover:ring-primary/25 dark:bg-immich-dark-primary/15 dark:text-immich-dark-primary dark:ring-immich-dark-primary/20 dark:hover:ring-immich-dark-primary/30"
        >
          <span
            class="shrink-0 rounded-full bg-primary px-3 py-1.5 font-medium text-light dark:bg-immich-dark-primary dark:text-immich-dark-gray"
          >
            {getFilterLabel(filterKey)}
          </span>

          {#if filterValue !== true}
            <span class="max-w-[min(36rem,55vw)] min-w-0 truncate px-3 py-1.5 text-immich-fg dark:text-immich-dark-fg">
              {#if filterKey === 'date' && filterValue && typeof filterValue === 'object'}
                {readableDateRange(filterValue as { from: string; to: string })}
              {:else if filterKey === 'personIds' && Array.isArray(filterValue)}
                {#await getPersonName(filterValue) then personName}
                  {personName}
                {/await}
              {:else if filterKey === 'tagIds' && Array.isArray(filterValue)}
                {#await getTagNames(filterValue) then tagNames}
                  {tagNames}
                {/await}
              {:else if filterValue === null || filterValue === undefined || filterValue === ''}
                {$t('unknown')}
              {:else}
                {filterValue}
              {/if}
            </span>
          {/if}

          <button
            type="button"
            class="ms-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-primary outline-offset-2 outline-immich-primary transition-colors hover:bg-primary/15 focus-visible:outline-2 dark:text-immich-dark-primary dark:outline-immich-dark-primary dark:hover:bg-immich-dark-primary/20"
            aria-label={$t('remove_filter')}
            title={$t('remove_filter')}
            onclick={() => removeFilter(filterKey)}
          >
            <Icon icon={mdiClose} size="14" />
          </button>
        </div>
      {/each}
    </div>
  </section>
{/if}

{#if error || notice || response}
  <section
    class="mx-auto mt-4 w-full max-w-7xl px-4 text-sm text-immich-fg/70 dark:text-immich-dark-fg/70 sm:px-8 lg:px-12"
    aria-live="polite"
  >
    {#if error}
      <p class="text-red-600 dark:text-red-400" role="alert">{error}</p>
    {/if}
    {#if notice}
      <p role="status">{notice}</p>
    {/if}
    {#if response}
      <p class="mt-1">
        {assets.length} results{response.nextCursor ? ' so far' : ''}{interpretation
          ? ` · ${interpretation.confidence || 'medium'} confidence · ${interpretation.source}`
          : ''}
      </p>
    {/if}
  </section>
{/if}

<section
  class="m-4 mb-12 max-h-screen bg-immich-bg dark:bg-immich-dark-bg"
  bind:clientHeight={viewport.height}
  bind:clientWidth={viewport.width}
  bind:this={searchResultsElement}
>
  <section id="search-content">
    {#if assets.length > 0}
      <GalleryViewer
        bind:assets
        assetInteraction={assetMultiSelectManager}
        onEndReached={loadNextPage}
        showArchiveIcon={true}
        {viewport}
        onReload={onSearchReload}
        slidingWindowOffset={searchResultsElement.offsetTop}
      />
    {:else if !isLoading}
      <div class="flex min-h-[calc(66vh-11rem)] w-full place-content-center items-center dark:text-white">
        <div class="flex flex-col content-center items-center text-center">
          <Icon icon={mdiImageOffOutline} size="3.5em" />
          {#if hasSearched}
            <p class="mt-5 text-3xl font-medium">{$t('no_results')}</p>
            <p class="text-base font-normal">{$t('no_results_description')}</p>
          {:else}
            <p class="mt-5 text-3xl font-medium">Search is ready</p>
            <p class="text-base font-normal">
              Type a description to find photos across your authorized library. Typing never starts analysis or edits.
            </p>
          {/if}
        </div>
      </div>
    {/if}

    {#if isLoading}
      <div class="flex items-center justify-center py-16">
        <LoadingSpinner size="giant" />
      </div>
    {/if}
  </section>

  <section>
    {#if assetMultiSelectManager.selectionActive}
      <div class="fixed inset-s-0 top-0 z-2 w-full" data-family-search-controls>
        <AssetSelectControlBar>
          {@const Actions = getAssetBulkActions($t)}
          <CommandPaletteDefaultProvider name={$t('assets')} actions={Object.values(Actions)} />

          <ActionButton action={Actions.CreateSharedLink} />
          <IconButton
            shape="round"
            color="secondary"
            variant="ghost"
            aria-label={$t('select_all')}
            icon={mdiSelectAll}
            onclick={handleSelectAll}
          />
          <ActionButton action={Actions.AddToAlbum} />
          {#if assetMultiSelectManager.isAllUserOwned}
            <FavoriteAction
              removeFavorite={assetMultiSelectManager.isAllFavorite}
              onFavorite={(ids, isFavorite) => {
                for (const id of ids) {
                  const asset = assets.find((asset) => asset.id === id);
                  if (asset) {
                    asset.isFavorite = isFavorite;
                  }
                }
              }}
            />

            <ButtonContextMenu icon={mdiDotsVertical} title={$t('menu')}>
              <ActionMenuItem action={Actions.AddToAlbum} />
              <DownloadAction menuItem />
              <ChangeDate menuItem />
              <ChangeDescription menuItem />
              <ChangeLocation menuItem />
              <ArchiveAction menuItem unarchive={assetMultiSelectManager.isAllArchived} />
              <SetVisibilityAction menuItem onVisibilitySet={handleSetVisibility} />
              <ActionMenuItem action={Actions.Tag} />
              <DeleteAssets menuItem {onAssetDelete} onUndoDelete={onSearchReload} />
              <hr />
              <ActionMenuItem action={Actions.RegenerateThumbnailJob} />
              <ActionMenuItem action={Actions.RefreshMetadataJob} />
              <ActionMenuItem action={Actions.TranscodeVideoJob} />
            </ButtonContextMenu>
          {:else}
            <DownloadAction />
          {/if}
        </AssetSelectControlBar>
      </div>
    {:else}
      <div class="fixed inset-s-0 top-0 z-2 w-full" data-family-search-controls>
        <ControlAppBar onClose={() => goto(previousRoute)} backIcon={mdiArrowLeft}>
          {#snippet trailing()}
            <GlobalKeeperAction />
          {/snippet}
          <div
            class="mx-auto w-full max-w-2xl pe-2"
            aria-disabled={loadingMore}
            class:search-bar-locked={loadingMore}
            onkeydowncapture={blockSubmitWhileLoadingMore}
          >
            <SearchBar grayTheme={false} />
          </div>
        </ControlAppBar>
      </div>
    {/if}
  </section>
</section>

<style>
  /* Disable search submission while a continuation is pending (M-18). */
  .search-bar-locked :global(button[type='submit']) {
    opacity: 0.5;
    pointer-events: none;
  }
</style>
