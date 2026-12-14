import { authenticate } from '#lib/utils/auth.ts';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url, { admin: true });
  return { meta: { title: 'Keeper AI setup' } };
}) satisfies PageLoad;
