import { getAllAlbums } from '@immich/sdk';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const [albums, sharedAlbums] = await Promise.all([getAllAlbums({ isOwned: true }), getAllAlbums({ isShared: true })]);
  let events: Array<{ id: string; title: string; album?: string; data?: { date?: { start?: string; end?: string }; location?: { name?: string } } }> = [];
  try {
    const response = await fetch('/api/organizer/events');
    if (response.ok) events = (await response.json()) as typeof events;
  } catch {
    // Collections remain useful while Organizer is paused.
  }
  const $t = await getFormatter();

  return {
    albums,
    sharedAlbums,
    events,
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
