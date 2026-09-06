import {
  mdiAccountMultipleOutline,
  mdiChartTimelineVariant,
  mdiImageMultipleOutline,
  mdiImageMultiple,
  mdiMagnify,
  mdiViewGridOutline,
  mdiViewGrid,
} from '@mdi/js';
import { Route } from '$lib/route';

/**
 * The family library has five stable destinations. Their hrefs deliberately
 * point at existing or dedicated authenticated routes so the timeline,
 * search, album, sharing, and Organizer mechanics continue to own the page
 * content underneath this presentation layer.
 */
export const familyDestinations = [
  { id: 'photos', label: 'Photos', href: Route.photos(), icon: mdiImageMultipleOutline, activeIcon: mdiImageMultiple },
  { id: 'search', label: 'Search', href: Route.search(), icon: mdiMagnify },
  {
    id: 'collections',
    label: 'Collections',
    href: Route.collections(),
    icon: mdiViewGridOutline,
    activeIcon: mdiViewGrid,
  },
  {
    id: 'sharing',
    label: 'Sharing',
    href: Route.sharing(),
    icon: mdiAccountMultipleOutline,
  },
  {
    id: 'activity',
    label: 'Activity',
    href: Route.activity(),
    icon: mdiChartTimelineVariant,
  },
] as const;

export type FamilyDestinationId = (typeof familyDestinations)[number]['id'];

export const isFamilyDestinationActive = (id: FamilyDestinationId, pathname: string) => {
  switch (id) {
    case 'photos': {
      return pathname === '/photos' || pathname.startsWith('/photos/');
    }
    case 'search': {
      return pathname === '/search' || pathname.startsWith('/search/');
    }
    case 'collections': {
      return pathname === '/collections' || pathname.startsWith('/collections/');
    }
    case 'sharing': {
      return pathname === '/sharing' || pathname.startsWith('/sharing/');
    }
    case 'activity': {
      return pathname === '/activity' || pathname.startsWith('/activity/');
    }
  }
};
