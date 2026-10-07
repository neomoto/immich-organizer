import { describe, expect, it } from 'vitest';
import { ORGANIZER_BRIDGE_CONTRACT, ORGANIZER_INTERNAL_HEADERS } from 'src/services/organizer-contract.js';

describe('family Organizer bridge contract', () => {
  it('maps additive browser routes to private worker paths', () => {
    const search = ORGANIZER_BRIDGE_CONTRACT.find(({ name }) => name === 'search');
    expect(search).toMatchObject({
      method: 'POST',
      browserPath: '/api/organizer/search',
      workerPath: '/search',
      auth: 'session',
      recheck: 'asset-read',
    });

    const accept = ORGANIZER_BRIDGE_CONTRACT.find(({ name }) => name === 'suggestion-accept');
    expect(accept?.recheck).toBe('asset-update');
    expect(ORGANIZER_BRIDGE_CONTRACT.some(({ workerPath }) => workerPath === '/tasks/:id/pause')).toBe(true);
    expect(ORGANIZER_BRIDGE_CONTRACT.some(({ workerPath }) => workerPath === '/tasks/:id/resume')).toBe(true);
  });

  it('requires a separate native administrator session for provider routes', () => {
    const providerRoutes = ORGANIZER_BRIDGE_CONTRACT.filter(({ name }) => name.startsWith('admin-provider'));
    expect(providerRoutes.length).toBe(4);
    expect(providerRoutes.every(({ auth, recheck }) => auth === 'admin-session' && recheck === 'none')).toBe(true);
    expect(ORGANIZER_INTERNAL_HEADERS).toEqual({
      owner: 'x-organizer-owner',
      actor: 'x-organizer-actor',
      admin: 'x-organizer-admin',
    });
  });
});
