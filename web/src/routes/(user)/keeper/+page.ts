import { authenticate } from '#lib/utils/auth.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  return { meta: { title: 'Keeper' } };
}) satisfies PageLoad;
