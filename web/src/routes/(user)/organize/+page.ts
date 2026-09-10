import { authenticate } from '$lib/utils/auth';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  const tab = url.searchParams.get('tab');
  throw redirect(307, tab && tab.toLowerCase() === 'settings' ? '/keeper?section=settings' : '/keeper');
}) satisfies PageLoad;
