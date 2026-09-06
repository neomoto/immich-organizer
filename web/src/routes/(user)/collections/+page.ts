import { getAllAlbums } from '@immich/sdk';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const [albums, sharedAlbums] = await Promise.all([getAllAlbums({ isOwned: true }), getAllAlbums({ isShared: true })]);
  const $t = await getFormatter();

  return {
    albums,
    sharedAlbums,
    meta: {
      title: 'Collections',
    },
    labels: {
      albums: $t('albums'),
      people: $t('people'),
      places: $t('places'),
      recentlyAdded: $t('recently_added'),
      view: $t('view_all'),
    },
  };
}) satisfies PageLoad;
