<script lang="ts">
  import empty2Url from '#lib/assets/empty-2.svg';
  import Albums from '#lib/components/album-page/AlbumsList.svelte';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import EmptyPlaceholder from '#lib/components/shared-components/EmptyPlaceholder.svelte';
  import UserAvatar from '#lib/components/shared-components/UserAvatar.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { getAllAlbumsQuery } from '#lib/queries/album.query.ts';
  import { createPreloadedQuery } from '#lib/queries/client.ts';
  import { Route } from '#lib/route.ts';
  import { getAlbumsActions } from '#lib/services/album.service.ts';
  import { getSharedLinksActions } from '#lib/services/shared-link.service.ts';
  import {
    AlbumFilter,
    AlbumGroupBy,
    AlbumSortBy,
    AlbumViewMode,
    SortOrder,
    type AlbumViewSettings,
  } from '#lib/stores/preferences.store.ts';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const query = createPreloadedQuery(() => getAllAlbumsQuery({ isShared: true }));
  const sharedAlbums = $derived(query.data);

  const settings: AlbumViewSettings = {
    view: AlbumViewMode.Cover,
    filter: AlbumFilter.Shared,
    groupBy: AlbumGroupBy.None,
    groupOrder: SortOrder.Desc,
    sortBy: AlbumSortBy.MostRecentPhoto,
    sortOrder: SortOrder.Desc,
    collapsedGroups: {},
  };

  const { Create: CreateAlbum } = $derived(getAlbumsActions($t));
  const { ViewAll: ViewSharedLinks } = $derived(getSharedLinksActions($t));
  const albumsSharedByMe = $derived(
    authManager.authenticated
      ? sharedAlbums.filter((album) => album.albumUsers[0]?.user.id === authManager.user.id)
      : [],
  );
  const albumsSharedWithMe = $derived(
    authManager.authenticated
      ? sharedAlbums.filter((album) => album.albumUsers[0]?.user.id !== authManager.user.id)
      : sharedAlbums,
  );
</script>

<UserPageLayout title={data.meta.title} actions={[CreateAlbum, ViewSharedLinks]}>
  <div class="flex flex-col">
    <div class="family-sharing-intro">
      <p class="family-page-kicker">Sharing</p>
      <h2>Choose who can see your photos</h2>
      <p>
        Shared albums and public links stay separate from private Keeper findings. Review recipients and permissions
        before sending.
      </p>
      <div class="family-sharing-tabs" aria-label="Sharing views">
        <a href="#shared-with-me">Shared with me</a><a href="#shared-by-me">Shared by me</a
        ><a href={Route.sharedLinks()}>Public links</a>
      </div>
    </div>
    {#if data.partners.length > 0 || albumsSharedWithMe.length > 0}
      <div class="mt-2 mb-6">
        <h2 id="shared-with-me" class="mb-4 font-medium dark:text-immich-dark-fg">Shared with me</h2>
        {#if data.partners.length > 0}
          <div>
            <p class="mb-4 font-medium dark:text-immich-dark-fg">{$t('partners')}</p>
          </div>

          <div class="flex flex-row flex-wrap gap-4">
            {#each data.partners as partner (partner.id)}
              <a
                href={Route.viewPartner(partner)}
                class="flex gap-4 rounded-lg px-5 py-4 transition-all hover:bg-gray-200 dark:hover:bg-gray-700"
              >
                <UserAvatar user={partner} size="lg" />
                <div class="text-start">
                  <p class="text-immich-fg dark:text-immich-dark-fg">
                    {partner.name}
                  </p>
                  <p class="text-sm text-immich-fg/75 dark:text-immich-dark-fg/75">
                    {partner.email}
                  </p>
                </div>
              </a>
            {/each}
          </div>
        {/if}

        {#if albumsSharedWithMe.length > 0}
          <div class="mt-6">
            <Albums sharedAlbums={albumsSharedWithMe} userSettings={settings} showOwner>
              {#snippet empty()}<!-- handled by the outer section -->{/snippet}
            </Albums>
          </div>
        {/if}

        <hr class="mt-6 mb-4 dark:border-immich-dark-gray" />
      </div>
    {/if}

    <div class="mt-2 mb-6">
      <div>
        <p id="shared-by-me" class="mb-4 font-medium dark:text-immich-dark-fg">Shared by me</p>
      </div>

      <div>
        <!-- Albums you shared with others -->
        <Albums sharedAlbums={albumsSharedByMe} userSettings={settings}>
          <!-- Empty List -->
          {#snippet empty()}
            <EmptyPlaceholder text={$t('no_shared_albums_message')} src={empty2Url} class="mx-auto mt-10" />
          {/snippet}
        </Albums>
      </div>
    </div>
  </div>
</UserPageLayout>

<style>
  .family-sharing-intro {
    margin: 1rem 0 1.5rem;
  }
  .family-sharing-intro h2 {
    margin: 0.25rem 0 0.45rem;
    font-size: 1.45rem;
    font-weight: 750;
  }
  .family-sharing-intro > p:not(.family-page-kicker) {
    max-width: 42rem;
    margin: 0;
    color: var(--family-ink-muted);
    font-size: 0.85rem;
  }
  .family-sharing-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.55rem;
    margin-top: 1rem;
  }
  .family-sharing-tabs a {
    border: 1px solid var(--family-border);
    border-radius: 0.55rem;
    padding: 0.45rem 0.7rem;
    color: var(--family-sage-strong);
    font-size: 0.78rem;
    text-decoration: none;
  }
</style>
