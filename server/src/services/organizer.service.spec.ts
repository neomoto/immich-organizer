import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { OrganizerService } from 'src/services/organizer.service.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { newTestService } from 'test/utils.js';
import { describe, expect, it, vitest } from 'vitest';

describe(OrganizerService.name, () => {
  it('falls back to native owner and partner metadata search when the worker is unavailable', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const asset = {
      id: '00000000-0000-4000-8000-000000000001',
      ownerId: authStub.user1.user.id,
      type: AssetType.Image,
      visibility: AssetVisibility.Timeline,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      fileCreatedAt: new Date('2026-01-01T00:00:00.000Z'),
      originalFileName: 'beach.jpg',
    } as {
      id: string;
      ownerId: string;
      type: AssetType;
      visibility: AssetVisibility;
      createdAt: Date;
      fileCreatedAt: Date;
      originalFileName: string;
    };
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockResolvedValue({ items: [asset as never], hasNextPage: false });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset as never]);
    vitest.spyOn(sut, 'checkAccess').mockResolvedValue(new Set([asset.id]));
    vitest.spyOn(sut, 'forward').mockRejectedValue(new ServiceUnavailableException('worker unavailable'));

    const result = (await sut.search(authStub.user1, { query: 'beach', filters: {}, limit: 10 })) as {
      provider: string;
      fallback: boolean;
      results: Array<{ access: string; matchedBy: string[]; asset: { id: string; filename: string } }>;
    };

    expect(result.provider).toBe('native');
    expect(result.fallback).toBe(true);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      access: 'owner',
      matchedBy: ['native'],
      asset: { id: asset.id, filename: asset.originalFileName },
    });
    expect(mocks.search.searchMetadata).toHaveBeenCalledTimes(6);
    expect(mocks.search.searchMetadata).toHaveBeenCalledWith(
      { page: 1, size: 1000 },
      expect.objectContaining({ userIds: [authStub.user1.user.id], originalFileName: 'beach' }),
    );
  });

  it('keeps structured worker error codes when forwarding through the native bridge', async () => {
    const { sut } = newTestService(OrganizerService);
    vitest.stubEnv('ORGANIZER_URL', 'https://organizer.test');
    vitest.stubEnv('ORGANIZER_SECRET', 'synthetic-organizer-secret');
    vitest.stubGlobal(
      'fetch',
      vitest.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: () =>
          Promise.resolve(JSON.stringify({ code: 'invalid_cursor', error: 'Search cursor does not match this query' })),
      }),
    );

    let caught: unknown;
    try {
      await sut.forward('00000000-0000-4000-8000-000000000001', '/search', 'POST', { query: 'beach' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpException);
    if (caught instanceof HttpException) {
      expect(caught.getStatus()).toBe(400);
      expect(caught.getResponse()).toEqual({
        code: 'invalid_cursor',
        error: 'Search cursor does not match this query',
      });
    }
  });

  it('returns a structured 400 for impossible fallback dates instead of leaking RangeError', async () => {
    const { sut } = newTestService(OrganizerService);
    vitest.spyOn(sut, 'forward').mockRejectedValue(new ServiceUnavailableException('worker unavailable'));
    await expect(
      sut.search(authStub.user1, { query: 'beach', filters: { date: { from: '0000-00-00', to: '0000-00-01' } } }),
    ).rejects.toMatchObject({ response: { code: 'invalid_request', error: 'Invalid date filter' } });
  });

  it('keeps an in-process native fallback snapshot stable across pages and access revocation', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const ownerId = authStub.user1.user.id;
    const partnerId = '00000000-0000-4000-8000-0000000000aa';
    const assets = Array.from({ length: 230 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      ownerId,
      type: AssetType.Image,
      visibility: AssetVisibility.Timeline,
      createdAt: new Date(Date.UTC(2020, 0, 1 + index)),
      fileCreatedAt: new Date(Date.UTC(2020, 0, 1 + index)),
      originalFileName: `beach-${index}.jpg`,
      deletedAt: null,
      isOffline: false,
    }));
    const partnerAsset = {
      ...assets.pop()!,
      id: '00000000-0000-4000-8000-0000000000ab',
      ownerId: partnerId,
      createdAt: new Date('2019-01-01T00:00:00.000Z'),
      fileCreatedAt: new Date('2019-01-01T00:00:00.000Z'),
    };
    assets.push(partnerAsset);
    const hidden = { ...assets[1], id: '00000000-0000-4000-8000-0000000000ac', visibility: 'hidden' as never };
    const offline = { ...assets[2], id: '00000000-0000-4000-8000-0000000000ad', isOffline: true };
    assets.push(hidden, offline);
    let partnerAllowed = true;
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockImplementation(({ page, size }) => {
      const items = assets.slice((page - 1) * size, page * size);
      return Promise.resolve({ items: items as never[], hasNextPage: page * size < assets.length });
    });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockImplementation((ids: string[]) =>
      Promise.resolve(assets.filter((asset) => ids.includes(asset.id)) as never[]),
    );
    vitest
      .spyOn(sut, 'checkAccess')
      .mockImplementation(({ ids }) =>
        Promise.resolve(new Set([...ids].filter((id) => id !== partnerAsset.id || partnerAllowed))),
      );
    vitest.spyOn(sut, 'forward').mockRejectedValue(new HttpException({ error: 'Connect Organize first' }, 409));

    const first = (await sut.search(authStub.user1, { query: 'beach', limit: 100 })) as {
      searchId: string;
      results: Array<{ asset: { id: string } }>;
      nextCursor: string | null;
    };
    expect(first.results).toHaveLength(100);
    expect(first.nextCursor).toBeTruthy();
    await expect(
      sut.search({ ...authStub.user1, user: { ...authStub.user1.user, id: '00000000-0000-4000-8000-0000000000ff' } }, {
        query: 'beach',
        limit: 100,
        searchId: first.searchId,
        cursor: first.nextCursor,
      }),
    ).rejects.toMatchObject({ response: { code: 'expired_cursor' } });
    const second = (await sut.search(authStub.user1, {
      query: 'beach',
      limit: 100,
      searchId: first.searchId,
      cursor: first.nextCursor,
    })) as { results: Array<{ asset: { id: string } }>; nextCursor: string | null };
    expect(second.results).toHaveLength(100);
    partnerAllowed = false;
    const third = (await sut.search(authStub.user1, {
      query: 'beach',
      limit: 100,
      searchId: first.searchId,
      cursor: second.nextCursor,
    })) as { results: Array<{ asset: { id: string } }>; nextCursor: string | null };
    // The final page scans past the hidden, offline, and revoked partner
    // candidates and still delivers every remaining authorized asset.
    expect(third.results).toHaveLength(29);
    expect(third.nextCursor).toBeNull();
    const combined = [...first.results, ...second.results, ...third.results];
    expect(combined).toHaveLength(229);
    expect(new Set(combined.map((result) => result.asset.id)).size).toBe(229);
    expect(combined.some((result) => result.asset.id === partnerAsset.id)).toBe(false);
    expect(combined.some((result) => result.asset.id === hidden.id)).toBe(false);
    expect(combined.some((result) => result.asset.id === offline.id)).toBe(false);
    const expiring = (await sut.search(authStub.user1, { query: 'beach', limit: 100 })) as {
      searchId: string;
      nextCursor: string | null;
    };
    const snapshots = (sut as never as { nativeFallbackSnapshots: Map<string, { expiresAt: number }> })
      .nativeFallbackSnapshots;
    snapshots.get(expiring.searchId)!.expiresAt = Date.now() - 1;
    let expired: unknown;
    try {
      await sut.search(authStub.user1, {
        query: 'beach',
        limit: 100,
        searchId: expiring.searchId,
        cursor: expiring.nextCursor,
      });
    } catch (error) {
      expired = error;
    }
    expect(expired).toBeInstanceOf(HttpException);
    expect((expired as HttpException).getResponse()).toEqual({
      code: 'expired_cursor',
      error: 'Search cursor has expired',
    });
  });

  it('keeps authorized album assets outside partner scope and rechecks the album on continuation', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const albumId = '00000000-0000-4000-8000-0000000000ae';
    const albumOwnerId = '00000000-0000-4000-8000-0000000000af';
    const assets = Array.from({ length: 150 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1000).padStart(12, '0')}`,
      ownerId: albumOwnerId,
      type: AssetType.Image,
      visibility: AssetVisibility.Timeline,
      createdAt: new Date(Date.UTC(2020, 0, 1 + index)),
      fileCreatedAt: new Date(Date.UTC(2020, 0, 1 + index)),
      originalFileName: `beach-album-${index}.jpg`,
      deletedAt: null,
      isOffline: false,
    }));
    let albumAllowed = true;
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockImplementation(({ page, size }, options) => {
      expect(options.userIds).toBeUndefined();
      const items = assets.slice((page - 1) * size, page * size);
      return Promise.resolve({ items: items as never[], hasNextPage: page * size < assets.length });
    });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockImplementation((ids: string[]) =>
      Promise.resolve(assets.filter((asset) => ids.includes(asset.id)) as never[]),
    );
    vitest.spyOn(sut, 'requireAccess').mockImplementation(({ ids }) => {
      if (new Set(ids).has(albumId) && !albumAllowed) {
        return Promise.reject(new Error('album revoked'));
      }
      return Promise.resolve();
    });
    vitest.spyOn(sut, 'checkAccess').mockImplementation(({ ids }) => Promise.resolve(new Set(ids)));
    vitest.spyOn(sut, 'forward').mockRejectedValue(new HttpException({ error: 'Connect Organize first' }, 409));

    const first = (await sut.search(authStub.user1, {
      query: 'beach',
      filters: { albumIds: [albumId] },
      limit: 100,
    })) as { searchId: string; results: Array<{ access: string }>; nextCursor: string | null };
    expect(first.results).toHaveLength(100);
    expect(first.results.every((result) => result.access === 'album')).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    albumAllowed = false;
    await expect(
      sut.search(authStub.user1, {
        query: 'beach',
        filters: { albumIds: [albumId] },
        limit: 100,
        searchId: first.searchId,
        cursor: first.nextCursor,
      }),
    ).rejects.toThrow('album revoked');
  });

  it('serves native searchIds after worker recovery instead of surfacing the worker 404', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const asset = {
      id: '00000000-0000-4000-8000-000000000001',
      ownerId: authStub.user1.user.id,
      type: AssetType.Image,
      visibility: AssetVisibility.Timeline,
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      fileCreatedAt: new Date('2026-01-01T00:00:00.000Z'),
      originalFileName: 'beach.jpg',
    };
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockResolvedValue({ items: [asset as never], hasNextPage: false });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset as never]);
    vitest.spyOn(sut, 'checkAccess').mockResolvedValue(new Set([asset.id]));
    let workerDown = true;
    vitest.spyOn(sut, 'forward').mockImplementation(() =>
      workerDown
        ? Promise.reject(new ServiceUnavailableException('worker down'))
        : Promise.reject(new HttpException({ code: 'search_not_found', error: 'Search is not available' }, 404)),
    );

    const first = (await sut.search(authStub.user1, { query: 'beach', limit: 10 })) as {
      searchId: string;
      fallback: boolean;
    };
    expect(first.fallback).toBe(true);
    const collected = mocks.search.searchMetadata.mock.calls.length;
    workerDown = false;
    // Same identity without a cursor: the recovered worker 404s its missing
    // snapshot; the bridge serves its own without recollecting.
    const repeat = (await sut.search(authStub.user1, { query: 'beach', limit: 10, searchId: first.searchId })) as {
      searchId: string;
      fallback: boolean;
      results: unknown[];
    };
    expect(repeat.searchId).toBe(first.searchId);
    expect(repeat.fallback).toBe(true);
    expect(repeat.results).toHaveLength(1);
    expect(mocks.search.searchMetadata).toHaveBeenCalledTimes(collected);
    // A refinement changes identity: collect fresh under the new filters.
    const refined = (await sut.search(authStub.user1, {
      query: 'beach',
      filters: { favorite: false },
      limit: 10,
      searchId: first.searchId,
    })) as { searchId: string; fallback: boolean; results: unknown[] };
    expect(refined.fallback).toBe(true);
    expect(refined.results).toHaveLength(1);
    expect(mocks.search.searchMetadata.mock.calls.length).toBeGreaterThan(collected);
    // A searchId the bridge never issued still surfaces the worker 404.
    let workerError: unknown;
    try {
      await sut.search(authStub.user1, {
        query: 'beach',
        limit: 10,
        searchId: '00000000-0000-4000-8004-0000000000ff',
      });
    } catch (error) {
      workerError = error;
    }
    expect(workerError).toBeInstanceOf(HttpException);
    if (workerError instanceof HttpException) {
      expect(workerError.getStatus()).toBe(404);
      expect(workerError.getResponse()).toEqual({ code: 'search_not_found', error: 'Search is not available' });
    }
  });

  it('fills fallback pages past unauthorized candidates instead of returning empty pages', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const partnerId = '00000000-0000-4000-8001-0000000000ba';
    const assets = [
      ...Array.from({ length: 120 }, (_, index) => ({
        id: `00000000-0000-4000-8001-${String(index + 1).padStart(12, '0')}`,
        ownerId: partnerId,
        type: AssetType.Image,
        visibility: AssetVisibility.Timeline,
        createdAt: new Date(Date.UTC(2020, 11, 1, index)),
        fileCreatedAt: new Date(Date.UTC(2020, 11, 1, index)),
        originalFileName: `partner-${index}.jpg`,
        deletedAt: null,
        isOffline: false,
      })),
      ...Array.from({ length: 206 }, (_, index) => ({
        id: `00000000-0000-4000-8002-${String(index + 1).padStart(12, '0')}`,
        ownerId: authStub.user1.user.id,
        type: AssetType.Image,
        visibility: AssetVisibility.Timeline,
        createdAt: new Date(Date.UTC(2020, 0, 1, index)),
        fileCreatedAt: new Date(Date.UTC(2020, 0, 1, index)),
        originalFileName: `beach-${index}.jpg`,
        deletedAt: null,
        isOffline: false,
      })),
    ];
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockImplementation(({ page, size }) => {
      const items = assets.slice((page - 1) * size, page * size);
      return Promise.resolve({ items: items as never[], hasNextPage: page * size < assets.length });
    });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockImplementation((ids: string[]) =>
      Promise.resolve(assets.filter((asset) => ids.includes(asset.id)) as never[]),
    );
    vitest
      .spyOn(sut, 'checkAccess')
      .mockImplementation(({ ids }) =>
        Promise.resolve(new Set([...ids].filter((id) => !id.startsWith('00000000-0000-4000-8001-')))),
      );
    vitest.spyOn(sut, 'forward').mockRejectedValue(new HttpException({ error: 'Connect Organize first' }, 409));

    // The snapshot's 120 newest candidates are partner assets the viewer can
    // no longer see; window slicing used to answer `results: []` plus a cursor.
    const first = (await sut.search(authStub.user1, { query: 'beach', limit: 100 })) as {
      searchId: string;
      results: Array<{ access: string; asset: { id: string } }>;
      nextCursor: string | null;
    };
    expect(first.results).toHaveLength(100);
    expect(first.results.every((result) => result.access === 'owner')).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    const second = (await sut.search(authStub.user1, {
      query: 'beach',
      limit: 100,
      searchId: first.searchId,
      cursor: first.nextCursor,
    })) as { results: Array<{ asset: { id: string } }>; nextCursor: string | null };
    expect(second.results).toHaveLength(100);
    const third = (await sut.search(authStub.user1, {
      query: 'beach',
      limit: 100,
      searchId: first.searchId,
      cursor: second.nextCursor,
    })) as { results: Array<{ asset: { id: string } }>; nextCursor: string | null };
    expect(third.results).toHaveLength(6);
    expect(third.nextCursor).toBeNull();
    const combined = [...first.results, ...second.results, ...third.results];
    expect(combined).toHaveLength(206);
    expect(new Set(combined.map((result) => result.asset.id)).size).toBe(206);
    expect(combined.every((result) => !result.asset.id.startsWith('00000000-0000-4000-8001-'))).toBe(true);
  });

  it('applies worker location semantics over city, state, country, and description', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    const withExif = (id: string, exifInfo: Record<string, string | null> | null) => ({
      id,
      ownerId: authStub.user1.user.id,
      type: AssetType.Image,
      visibility: AssetVisibility.Timeline,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      fileCreatedAt: new Date('2026-01-01T00:00:00.000Z'),
      originalFileName: `${id}.jpg`,
      deletedAt: null,
      isOffline: false,
      ...(exifInfo ? { exifInfo } : {}),
    });
    const assets = [
      withExif('00000000-0000-4000-8003-000000000001', {
        city: 'New York',
        state: 'NY',
        country: 'United States',
        description: null,
      }),
      withExif('00000000-0000-4000-8003-000000000002', {
        city: null,
        state: null,
        country: null,
        description: 'Weekend in NEW YORK',
      }),
      withExif('00000000-0000-4000-8003-000000000003', {
        city: 'Paris',
        state: 'IDF',
        country: 'France',
        description: null,
      }),
      withExif('00000000-0000-4000-8003-000000000004', null),
    ];
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockResolvedValue({ items: assets as never[], hasNextPage: false });
    mocks.asset.getByIdsWithAllRelationsButStacks.mockImplementation((ids: string[]) =>
      Promise.resolve(assets.filter((asset) => ids.includes(asset.id)) as never[]),
    );
    vitest.spyOn(sut, 'checkAccess').mockImplementation(({ ids }) => Promise.resolve(new Set(ids)));
    vitest.spyOn(sut, 'forward').mockRejectedValue(new ServiceUnavailableException('worker unavailable'));

    const idsFor = async (location: string) => {
      const result = (await sut.search(authStub.user1, { query: 'trip', filters: { location }, limit: 10 })) as {
        results: Array<{ asset: { id: string } }>;
      };
      return result.results.map((item) => item.asset.id);
    };
    // Case-insensitive substring across city and description, not exact city equality.
    expect(await idsFor('new york')).toEqual([assets[0].id, assets[1].id]);
    expect(await idsFor('FRANCE')).toEqual([assets[2].id]);
    expect(await idsFor('ny')).toEqual([assets[0].id]);
    const everywhere = (await sut.search(authStub.user1, { query: 'trip', limit: 10 })) as {
      results: unknown[];
    };
    expect(everywhere.results).toHaveLength(4);
    for (const call of mocks.search.searchMetadata.mock.calls) {
      expect((call[1] as Record<string, unknown>).city).toBeUndefined();
    }
  });

  it('consumes media synonyms once a media filter is inferred instead of searching them lexically', async () => {
    const { sut, mocks } = newTestService(OrganizerService);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.search.searchMetadata.mockResolvedValue({ items: [], hasNextPage: false });
    vitest.spyOn(sut, 'forward').mockRejectedValue(new ServiceUnavailableException('worker unavailable'));

    const movies = (await sut.search(authStub.user1, { query: 'movies from 2018', limit: 10 })) as {
      interpretation: { filters: Record<string, unknown>; confidence: string };
    };
    expect(movies.interpretation.filters).toMatchObject({
      mediaType: 'VIDEO',
      date: { from: '2018-01-01', to: '2018-12-31', precision: 'year' },
    });
    expect(movies.interpretation.confidence).toBe('medium');
    // 'movies', 'from', and '2018' are all consumed by the inferred filters,
    // so only the unfiltered field probe runs per visibility.
    expect(mocks.search.searchMetadata).toHaveBeenCalledTimes(2);
    for (const call of mocks.search.searchMetadata.mock.calls) {
      const options = call[1] as Record<string, unknown>;
      expect(options.type).toBe(AssetType.Video);
      expect(options.originalFileName).toBeUndefined();
      expect(options.description).toBeUndefined();
      expect(options.ocr).toBeUndefined();
      expect(options.takenAfter).toEqual(new Date('2018-01-01T00:00:00.000Z'));
      expect(options.takenBefore).toEqual(new Date('2018-12-31T23:59:59.999Z'));
    }

    mocks.search.searchMetadata.mockClear();
    await sut.search(authStub.user1, { query: 'boats', limit: 10 });
    expect(mocks.search.searchMetadata).toHaveBeenCalledTimes(6);
    expect(
      mocks.search.searchMetadata.mock.calls.filter(
        (call) => (call[1] as Record<string, unknown>).originalFileName === 'boats',
      ),
    ).toHaveLength(2);
  });
});
