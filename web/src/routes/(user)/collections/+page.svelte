<script lang="ts">
  import { scrollMemory } from '$lib/actions/scroll-memory';
  import Albums from '$lib/components/album-page/AlbumsList.svelte';
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import EmptyPlaceholder from '$lib/components/shared-components/EmptyPlaceholder.svelte';
  import GroupTab from '$lib/elements/GroupTab.svelte';
  import SearchBar from '$lib/elements/SearchBar.svelte';
  import { Route } from '$lib/route';
  import { AlbumFilter, albumViewSettings } from '$lib/stores/preferences.store';
  import { createAlbumAndRedirect } from '$lib/utils/album-utils';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();
  let searchQuery = $state('');
  let albumGroups: string[] = $state([]);
</script>

<UserPageLayout title={data.meta.title} use={[[scrollMemory, { routeStartsWith: Route.collections() }]]}>
  {#snippet buttons()}
    <div class="hidden h-10 items-center gap-2 xl:flex">
      <GroupTab
        label={$t('show_albums')}
        filters={Object.keys(AlbumFilter)}
        selected={$albumViewSettings.filter}
        onSelect={(selected) => ($albumViewSettings.filter = selected)}
      />
      <SearchBar placeholder={$t('search_albums')} bind:name={searchQuery} showLoadingSpinner={false} />
      <button
        type="button"
        class="family-secondary-button"
        onclick={() => createAlbumAndRedirect()}
        aria-label={$t('create_album')}>+ {$t('create_album')}</button
      >
    </div>
  {/snippet}

  <div class="family-page-content">
    <header class="family-page-intro">
      <div>
        <p class="family-page-kicker">Your library</p>
        <h2>Collections for the people and places you remember</h2>
        <p>Keep albums close, then jump to the people, places, and recent moments that give them context.</p>
      </div>
      <div class="family-collection-links" aria-label="Collection views">
        <a href={Route.people()}>{data.labels.people}</a>
        <a href={Route.places()}>{data.labels.places}</a>
        <a href={Route.recentlyAdded()}>{data.labels.recentlyAdded}</a>
      </div>
    </header>

    <div class="family-mobile-controls">
      <GroupTab
        label={$t('show_albums')}
        filters={Object.keys(AlbumFilter)}
        selected={$albumViewSettings.filter}
        onSelect={(selected) => ($albumViewSettings.filter = selected)}
      />
      <SearchBar placeholder={$t('search_albums')} bind:name={searchQuery} showLoadingSpinner={false} />
      <button type="button" class="family-secondary-button" onclick={() => createAlbumAndRedirect()}>
        + {$t('create_album')}
      </button>
    </div>

    <Albums
      ownedAlbums={data.albums}
      sharedAlbums={data.sharedAlbums}
      userSettings={$albumViewSettings}
      allowEdit
      {searchQuery}
      bind:albumGroupIds={albumGroups}
    >
      {#snippet empty()}
        <EmptyPlaceholder
          text={$t('no_albums_message')}
          onClick={() => createAlbumAndRedirect()}
          class="mx-auto mt-10"
        />
      {/snippet}
    </Albums>
  </div>
</UserPageLayout>

<style>
  .family-page-content {
    max-width: 84rem;
    margin: 0 auto;
    padding: 1.25rem;
  }

  .family-page-intro {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 2rem;
    margin-bottom: 1.5rem;
  }

  .family-page-intro h2 {
    max-width: 38rem;
    margin: 0.25rem 0 0.5rem;
    color: var(--family-ink);
    font-size: clamp(1.3rem, 2vw, 1.8rem);
    font-weight: 700;
    line-height: 1.2;
  }

  .family-page-intro p:last-child {
    max-width: 38rem;
    margin: 0;
    color: var(--family-ink-muted);
  }

  .family-page-kicker {
    margin: 0;
    color: var(--family-sage-strong);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }

  .family-collection-links {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .family-collection-links a,
  .family-secondary-button {
    display: inline-flex;
    min-height: 2.75rem;
    align-items: center;
    border: 1px solid var(--family-border);
    border-radius: 0.7rem;
    padding: 0.5rem 0.8rem;
    color: var(--family-sage-strong);
    font-size: 0.85rem;
    font-weight: 650;
    text-decoration: none;
  }

  .family-collection-links a:hover,
  .family-secondary-button:hover {
    border-color: var(--family-sage);
    background: var(--family-sage-wash);
  }

  .family-collection-links a:focus-visible,
  .family-secondary-button:focus-visible {
    outline: 0.15rem solid var(--family-focus);
    outline-offset: 0.1rem;
  }

  .family-mobile-controls {
    display: none;
  }

  @media (max-width: 1279px) {
    .family-mobile-controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }

    .family-mobile-controls :global(.search-bar) {
      min-width: min(100%, 15rem);
      flex: 1;
    }
  }

  @media (max-width: 639px) {
    .family-page-content {
      padding: 1rem 0.75rem 2rem;
    }

    .family-page-intro {
      display: block;
      margin-bottom: 1rem;
    }

    .family-collection-links {
      justify-content: flex-start;
      margin-top: 1rem;
    }
  }
</style>
