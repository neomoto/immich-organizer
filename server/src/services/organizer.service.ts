import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Kysely, Updateable, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { MapAsset } from 'src/dtos/asset-response.dto.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import type { AssetSearchOptions } from 'src/repositories/search.repository.js';
import { LockableProperty } from 'src/database.js';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, AssetVisibility, JobName, Permission } from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { AlbumService } from 'src/services/album.service.js';
import { BaseService } from 'src/services/base.service.js';
import {
  ORGANIZER_FORWARD_ERROR,
  ORGANIZER_INTERNAL_HEADERS,
  OrganizerForwardOptions,
} from 'src/services/organizer-contract.js';
import { TagService } from 'src/services/tag.service.js';
import { TrashService } from 'src/services/trash.service.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';

type MetadataValues = Partial<
  Record<'description' | 'latitude' | 'longitude' | 'dateTimeOriginal' | 'timeZone', string | number | null>
>;
type OrganizerChange = {
  asset: string;
  kind: string;
  status: string;
  before_value: MetadataValues & { tagId: string; albumId: string };
  after_value: MetadataValues;
};
type NativeFallbackSnapshot = {
  id: string;
  ownerId: string;
  identity: string;
  query: string;
  filters: Record<string, unknown>;
  assetIds: string[];
  createdAt: number;
  expiresAt: number;
};
const normal = (key: string, value: unknown) =>
  key === 'description'
    ? (value ?? '')
    : key === 'dateTimeOriginal' && value !== null && value !== undefined
      ? new Date(String(value)).toISOString()
      : (value ?? null);
// Worker parity for location matching (search.mjs normalizeText): the native
// `city` option is exact case-sensitive equality and cannot express the
// substring semantics the worker applies over city/state/country/description.
const normalizeSearchText = (value: unknown) =>
  String(value || '')
    .normalize('NFKC')
    .trim()
    .replaceAll(/\s+/gu, ' ')
    .toLocaleLowerCase();
const ORGANIZER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NATIVE_FALLBACK_TTL_MS = 10 * 60 * 1000;
const NATIVE_FALLBACK_MAX_SNAPSHOTS = 32;
const nativeFallbackError = (code: string, message: string, status = 400) => {
  const exception =
    status === 503
      ? new ServiceUnavailableException({ code, error: message })
      : new BadRequestException({ code, error: message });
  Object.defineProperty(exception, ORGANIZER_FORWARD_ERROR, { value: true });
  return exception;
};

@Injectable()
export class OrganizerService extends BaseService {
  @InjectKysely()
  private db!: Kysely<DB>;
  private nativeFallbackSnapshots = new Map<string, NativeFallbackSnapshot>();

  async metadata(auth: AuthDto, id: string, body: { before: MetadataValues; after: MetadataValues }) {
    if (auth.sharedLink) {
      throw new ForbiddenException();
    }
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });
    const asset = await this.assetRepository.getById(id);
    if (!asset || asset.ownerId !== auth.user.id) {
      throw new ForbiddenException();
    }
    if (asset.visibility === AssetVisibility.Locked || asset.deletedAt || asset.isOffline) {
      throw new ForbiddenException('Asset is not available to Organize');
    }
    const storage = await this.storage(auth, id);
    if (!storage.writable) {
      throw new ServiceUnavailableException('Storage is read-only');
    }
    const fields = ['description', 'latitude', 'longitude', 'dateTimeOriginal', 'timeZone'] as const;
    for (const values of [body.before, body.after]) {
      if (
        !values ||
        typeof values !== 'object' ||
        Array.isArray(values) ||
        Object.keys(values).some((k) => !fields.includes(k as (typeof fields)[number]))
      ) {
        throw new BadRequestException('Invalid metadata');
      }
      for (const [key, value] of Object.entries(values)) {
        if (value === null) {
          continue;
        }
        if (key === 'latitude' || key === 'longitude') {
          if (
            typeof value !== 'number' ||
            !Number.isFinite(value) ||
            Math.abs(value) > (key === 'latitude' ? 90 : 180)
          ) {
            throw new BadRequestException('Invalid coordinates');
          }
        } else if (
          typeof value !== 'string' ||
          value.length > 10_000 ||
          (key === 'dateTimeOriginal' && !Number.isFinite(Date.parse(value)))
        ) {
          throw new BadRequestException('Invalid metadata value');
        }
      }
    }
    if (Object.keys(body.before).sort().join(',') !== Object.keys(body.after).sort().join(',')) {
      throw new BadRequestException('Metadata comparison fields must match');
    }
    const updateMetadata = async () =>
      this.db.transaction().execute(async (tx) => {
        // Lock the parent too: an asset without EXIF must not race first insertion.
        const lockedAsset = await tx
          .selectFrom('asset')
          .select(['id', 'visibility', 'deletedAt', 'isOffline'])
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirstOrThrow();
        if (lockedAsset.visibility === AssetVisibility.Locked || lockedAsset.deletedAt || lockedAsset.isOffline) {
          throw new ForbiddenException('Asset is not available to Organize');
        }
        await tx
          .insertInto('asset_exif')
          .values({ assetId: id })
          .onConflict((oc) => oc.column('assetId').doNothing())
          .execute();
        const current = await tx
          .selectFrom('asset_exif')
          .selectAll()
          .where('assetId', '=', id)
          .forUpdate()
          .executeTakeFirstOrThrow();
        const matches = (values: MetadataValues) =>
          Object.entries(values).every(
            ([key, value]) => normal(key, current[key as keyof typeof current]) === normal(key, value),
          );
        if (matches(body.after)) {
          return;
        }
        if (!matches(body.before)) {
          throw new ConflictException('A newer edit prevents this change');
        }
        const update: Updateable<AssetExifTable> = {};
        for (const key of fields) {
          if (!(key in body.after)) {
            continue;
          }
          const value = body.after[key];
          Object.assign(update, {
            [key]:
              key === 'dateTimeOriginal' && value !== null && value !== undefined
                ? new Date(String(value))
                : key === 'description'
                  ? (value ?? '')
                  : value,
          });
        }
        const locks = [
          ...new Set([...(current.lockedProperties || []), ...Object.keys(body.after)]),
        ] as LockableProperty[];
        await tx
          .updateTable('asset_exif')
          .set({ ...update, lockedProperties: locks })
          .where('assetId', '=', id)
          .execute();
      });
    if (typeof this.assetRepository.withMetadataLock === 'function') {
      await this.assetRepository.withMetadataLock(id, updateMetadata);
    } else {
      await updateMetadata();
    }
    // Always retry the durable queue acknowledgment, even after an idempotent replay.
    await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id } });
    return { updated: true };
  }
  async storage(auth: AuthDto, id: string) {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const asset = await this.assetRepository.getById(id);
    if (!asset || asset.ownerId !== auth.user.id) {
      throw new ForbiddenException();
    }
    const mountInfo = await readFile('/proc/self/mountinfo', 'utf8');
    const mounts = mountInfo
      .trim()
      .split('\n')
      .map((line) => {
        const [left, right] = line.split(' - ', 2);
        const fields = left.split(' ');
        return { path: fields[4].replaceAll(String.raw`\040`, ' '), options: fields[5] + ',' + right.split(' ', 3)[2] };
      })
      .filter((m) => asset.originalPath === m.path || asset.originalPath.startsWith(m.path.replace(/\/$/, '') + '/'))
      .sort((a, b) => b.path.length - a.path.length);
    return { writable: !!mounts[0] && !mounts[0].options.split(',').includes('ro') };
  }

  /**
   * Search is additive to Immich's native API. If the optional worker is not
   * connected or cannot be reached, use the authenticated native repository
   * so a family member never has to switch to the legacy Organizer dashboard.
   */
  async search(auth: AuthDto, body: Record<string, unknown>) {
    this.session(auth);
    try {
      return await this.forward(auth.user.id, '/search', 'POST', body);
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 0;
      const response = error instanceof HttpException ? error.getResponse() : null;
      const detail = response && typeof response === 'object' ? (response as Record<string, unknown>) : {};
      const workerNotConnected = status === 409 && detail.error === 'Connect Organize first';
      const workerRouteMissing =
        status === 404 && !body.searchId && !body.cursor && (!detail.code || detail.code === 'not_found');
      // A worker restart loses its in-process search snapshots. A searchId the
      // bridge itself issued still resolves through the native snapshot store,
      // so refinements and continuations survive worker recovery.
      const nativeSnapshot =
        typeof body.searchId === 'string' ? this.nativeFallbackSnapshots.get(body.searchId) : undefined;
      const workerSnapshotMissing =
        status === 404 &&
        detail.code === 'search_not_found' &&
        (!!body.cursor || nativeSnapshot?.ownerId === auth.user.id);
      const workerUnavailable =
        !status ||
        [502, 503, 504].includes(status) ||
        workerNotConnected ||
        workerRouteMissing ||
        workerSnapshotMissing;
      if (!workerUnavailable) {
        throw error;
      }
      return this.nativeSearchFallbackSnapshot(auth, body);
    }
  }

  private fallbackIdentity(query: string, filters: Record<string, unknown>) {
    const stable = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.map((item) => stable(item)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      }
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, stable(item)]),
        );
      }
      return value;
    };
    return createHmac('sha256', 'immich-organizer-native-search-v1')
      .update(
        JSON.stringify({ query: query.toLocaleLowerCase().replaceAll(/\s+/gu, ' ').trim(), filters: stable(filters) }),
      )
      .digest('hex');
  }

  private pruneNativeFallbackSnapshots(ownerId: string) {
    const now = Date.now();
    const owned: NativeFallbackSnapshot[] = [];
    for (const [id, snapshot] of this.nativeFallbackSnapshots) {
      if (snapshot.expiresAt <= now) {
        this.nativeFallbackSnapshots.delete(id);
      }
      if (snapshot.ownerId === ownerId && snapshot.expiresAt > now) {
        owned.push(snapshot);
      }
    }
    owned.sort((a, b) => b.createdAt - a.createdAt);
    for (const snapshot of owned.slice(NATIVE_FALLBACK_MAX_SNAPSHOTS)) {
      this.nativeFallbackSnapshots.delete(snapshot.id);
    }
  }

  private async collectNativeFallbackAssets(
    auth: AuthDto,
    filters: Record<string, unknown>,
    queryTerms: string[],
    scopes: AssetVisibility[],
  ) {
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
      timelineEnabled: true,
    });
    const date =
      filters.date && typeof filters.date === 'object' && !Array.isArray(filters.date)
        ? (filters.date as Record<string, unknown>)
        : null;
    const baseOptions: Record<string, unknown> = {
      userIds:
        Array.isArray(filters.albumIds) && filters.albumIds.length > 0 ? undefined : [auth.user.id, ...partnerIds],
      albumIds: Array.isArray(filters.albumIds) ? filters.albumIds : undefined,
      personIds: Array.isArray(filters.personIds) ? filters.personIds : undefined,
      tagIds: Array.isArray(filters.tagIds) ? filters.tagIds : undefined,
      type:
        filters.mediaType === 'IMAGE' ? AssetType.Image : filters.mediaType === 'VIDEO' ? AssetType.Video : undefined,
      isFavorite: typeof filters.favorite === 'boolean' ? filters.favorite : undefined,
      isOffline: false,
      ...(date && typeof date.from === 'string' && { takenAfter: new Date(`${date.from}T00:00:00.000Z`) }),
      ...(date && typeof date.to === 'string' && { takenBefore: new Date(`${date.to}T23:59:59.999Z`) }),
    };
    const all = new Map<string, MapAsset>();
    for (const visibility of scopes) {
      for (const term of queryTerms.length > 0 ? queryTerms : ['']) {
        const fields = term
          ? [
              { originalFileName: term, withExif: false },
              { description: term, withExif: true },
              { ocr: term, withExif: false },
            ]
          : [{ withExif: false }];
        for (const field of fields) {
          for (let page = 1; page <= 1000; page++) {
            const result = await this.searchRepository.searchMetadata({ page, size: 1000 }, {
              ...baseOptions,
              visibility,
              ...field,
            } as AssetSearchOptions);
            for (const asset of result.items) {
              all.set(asset.id, asset);
            }
            if (!result.hasNextPage || result.items.length === 0) {
              break;
            }
          }
        }
      }
    }
    return all
      .values()
      .toArray()
      .sort((a, b) => {
        const aDate = a.fileCreatedAt instanceof Date ? a.fileCreatedAt.valueOf() : new Date(a.fileCreatedAt).valueOf();
        const bDate = b.fileCreatedAt instanceof Date ? b.fileCreatedAt.valueOf() : new Date(b.fileCreatedAt).valueOf();
        return bDate - aDate || a.id.localeCompare(b.id);
      });
  }

  /**
   * Advance through snapshot candidates from the cursor position until the
   * page holds `limit` authorized, visible, location-matching results or the
   * snapshot ends. Authorization is rechecked per page so revoked partners or
   * albums drop out without occupying page slots, and the cursor records the
   * scan position instead of a page number.
   */
  private async nativeSearchFallbackPage(
    auth: AuthDto,
    snapshot: NativeFallbackSnapshot,
    limit: number,
    position: number,
  ) {
    if (snapshot.expiresAt <= Date.now()) {
      this.nativeFallbackSnapshots.delete(snapshot.id);
      throw nativeFallbackError('expired_cursor', 'Search cursor has expired');
    }
    const albumIds = Array.isArray(snapshot.filters.albumIds) ? snapshot.filters.albumIds : [];
    if (albumIds.length > 0) {
      await this.requireAccess({ auth, ids: albumIds, permission: Permission.AlbumRead });
    }
    const location =
      typeof snapshot.filters.location === 'string' && snapshot.filters.location.trim()
        ? normalizeSearchText(snapshot.filters.location)
        : '';
    const results: Array<{
      access: string;
      asset: {
        id: string;
        filename: string;
        mediaType: AssetType;
        createdAt: string;
        captureDate: string;
        thumbnailUrl: string;
      };
      matchedBy: string[];
      score: number;
    }> = [];
    let scanned = position;
    while (results.length < limit && scanned < snapshot.assetIds.length) {
      const candidates = snapshot.assetIds.slice(scanned, scanned + limit - results.length);
      const allowed = await this.checkAccess({ auth, permission: Permission.AssetRead, ids: candidates });
      const candidateAssets = await this.assetRepository.getByIdsWithAllRelationsButStacks(candidates);
      const byId = new Map(candidateAssets.map((asset) => [asset.id, asset]));
      for (let offset = 0; offset < candidates.length && results.length < limit; offset++) {
        const id = candidates[offset];
        const asset = byId.get(id);
        const exif = asset?.exifInfo;
        const located =
          !location ||
          [exif?.city, exif?.state, exif?.country, exif?.description]
            .filter((value) => value !== null && value !== undefined)
            .some((value) => normalizeSearchText(value).includes(location));
        if (
          !asset ||
          !allowed.has(id) ||
          !located ||
          ![AssetVisibility.Timeline, AssetVisibility.Archive].includes(asset.visibility) ||
          asset.deletedAt ||
          asset.isOffline
        ) {
          continue;
        }
        results.push({
          access: asset.ownerId === auth.user.id ? 'owner' : albumIds.length > 0 ? 'album' : 'partner',
          asset: {
            id: asset.id,
            filename: asset.originalFileName,
            mediaType: asset.type,
            createdAt: new Date(asset.createdAt).toISOString(),
            captureDate: new Date(asset.fileCreatedAt).toISOString(),
            thumbnailUrl: `/api/assets/${asset.id}/thumbnail`,
          },
          matchedBy: ['native'],
          score: Math.max(0.000001, 0.5 - (scanned + offset) / 1_000_000),
        });
      }
      scanned += candidates.length;
    }
    const nextCursor =
      scanned < snapshot.assetIds.length ? this.encodeNativeFallbackCursor(auth, snapshot, scanned, limit) : null;
    return {
      searchId: snapshot.id,
      query: snapshot.query,
      interpretation: {
        query: snapshot.query,
        filters: snapshot.filters,
        confidence: snapshot.filters.date || snapshot.filters.mediaType ? 'medium' : 'low',
        source: 'native',
      },
      results,
      nextCursor,
      provider: 'native',
      fallback: true,
    };
  }

  // v2: `p` is the last scanned candidate index (v1 encoded a page number);
  // stale v1 cursors are rejected instead of being misread as positions.
  private encodeNativeFallbackCursor(auth: AuthDto, snapshot: NativeFallbackSnapshot, position: number, limit: number) {
    const mac = createHmac('sha256', auth.user.id)
      .update(`${snapshot.id}:${snapshot.identity}:${position}:${limit}`)
      .digest('hex');
    return Buffer.from(
      JSON.stringify({ v: 2, s: snapshot.id, n: snapshot.identity, p: position, l: limit, mac }),
    ).toString('base64url');
  }

  private decodeNativeFallbackCursor(auth: AuthDto, cursor: string, snapshot: NativeFallbackSnapshot, limit: number) {
    try {
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (
        value.v !== 2 ||
        value.s !== snapshot.id ||
        value.n !== snapshot.identity ||
        value.l !== limit ||
        !Number.isSafeInteger(value.p) ||
        (value.p as number) < 0
      ) {
        throw new Error('Invalid native fallback cursor');
      }
      const mac = typeof value.mac === 'string' ? value.mac : '';
      const expected = createHmac('sha256', auth.user.id)
        .update(`${snapshot.id}:${snapshot.identity}:${value.p}:${limit}`)
        .digest('hex');
      if (mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) {
        throw new Error('Invalid native fallback cursor signature');
      }
      return value.p as number;
    } catch {
      throw nativeFallbackError('invalid_cursor', 'Invalid search cursor');
    }
  }

  private async nativeSearchFallbackSnapshot(auth: AuthDto, body: Record<string, unknown>) {
    if (Object.keys(body).some((key) => !['query', 'filters', 'cursor', 'limit', 'searchId'].includes(key))) {
      throw nativeFallbackError('invalid_request', 'Invalid search request');
    }
    if (
      body.filters !== undefined &&
      (!body.filters || typeof body.filters !== 'object' || Array.isArray(body.filters))
    ) {
      throw nativeFallbackError('invalid_request', 'Invalid search filters');
    }
    let filters =
      body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters)
        ? (body.filters as Record<string, unknown>)
        : {};
    const allowedFilterKeys = new Set([
      'date',
      'location',
      'albumIds',
      'personIds',
      'tagIds',
      'mediaType',
      'favorite',
      'archived',
    ]);
    if (Object.keys(filters).some((key) => !allowedFilterKeys.has(key))) {
      throw nativeFallbackError('invalid_request', 'Invalid search filters');
    }
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query || query.length > 500) {
      throw nativeFallbackError('invalid_request', 'Invalid search query');
    }
    const normalizedQuery = query.toLocaleLowerCase();
    const year = normalizedQuery.match(/\b(19\d{2}|20\d{2})\b/u)?.[1];
    const season = normalizedQuery.match(/\b(spring|summer|fall|autumn|winter)\b/u)?.[1];
    if (!filters.date && year && season !== 'winter') {
      const seasonRange: Record<string, [string, string]> = {
        spring: ['03-01', '05-31'],
        summer: ['06-01', '08-31'],
        fall: ['09-01', '11-30'],
        autumn: ['09-01', '11-30'],
      };
      const range = season ? seasonRange[season] : null;
      filters = {
        ...filters,
        date: range
          ? { from: `${year}-${range[0]}`, to: `${year}-${range[1]}`, precision: 'range' }
          : { from: `${year}-01-01`, to: `${year}-12-31`, precision: 'year' },
      };
    }
    if (!filters.mediaType) {
      filters = {
        ...filters,
        ...(/\b(videos?|movies?|clips?)\b/u.test(normalizedQuery)
          ? { mediaType: 'VIDEO' }
          : /\b(photos?|pictures?|images?)\b/u.test(normalizedQuery)
            ? { mediaType: 'IMAGE' }
            : {}),
      };
    }
    if (
      body.limit !== undefined &&
      (!Number.isSafeInteger(body.limit) || (body.limit as number) < 1 || (body.limit as number) > 100)
    ) {
      throw nativeFallbackError('invalid_request', 'Invalid search limit');
    }
    const limit = body.limit === undefined ? 50 : (body.limit as number);
    const identity = this.fallbackIdentity(query, filters);
    for (const key of ['albumIds', 'personIds', 'tagIds']) {
      const values = filters[key];
      if (
        values !== undefined &&
        (!Array.isArray(values) ||
          values.length > 100 ||
          values.some((id) => typeof id !== 'string' || !ORGANIZER_UUID.test(id)))
      ) {
        throw nativeFallbackError('invalid_request', `Invalid ${key}`);
      }
    }
    if (filters.mediaType !== undefined && filters.mediaType !== 'IMAGE' && filters.mediaType !== 'VIDEO') {
      throw nativeFallbackError('invalid_request', 'Invalid media type filter');
    }
    for (const key of ['favorite', 'archived']) {
      if (filters[key] !== undefined && typeof filters[key] !== 'boolean') {
        throw nativeFallbackError('invalid_request', `Invalid ${key} filter`);
      }
    }
    if (filters.location !== undefined && (typeof filters.location !== 'string' || filters.location.length > 200)) {
      throw nativeFallbackError('invalid_request', 'Invalid location filter');
    }
    if (filters.date !== undefined) {
      const date = filters.date;
      if (!date || typeof date !== 'object' || Array.isArray(date)) {
        throw nativeFallbackError('invalid_request', 'Invalid date filter');
      }
      const from = (date as Record<string, unknown>).from;
      const to = (date as Record<string, unknown>).to;
      const precision = (date as Record<string, unknown>).precision;
      const validDay = (value: unknown) => {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
          return false;
        }
        const date = new Date(`${value}T00:00:00.000Z`);
        return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(`${value}T`);
      };
      if (
        !validDay(from) ||
        !validDay(to) ||
        (to as string) < (from as string) ||
        (precision !== undefined && !['day', 'month', 'year', 'range'].includes(String(precision)))
      ) {
        throw nativeFallbackError('invalid_request', 'Invalid date filter');
      }
    }
    if (body.searchId !== undefined || body.cursor !== undefined) {
      if (typeof body.searchId !== 'string') {
        throw nativeFallbackError('expired_cursor', 'Search cursor has expired');
      }
      const existing = this.nativeFallbackSnapshots.get(body.searchId);
      if (!existing || existing.ownerId !== auth.user.id || existing.expiresAt <= Date.now()) {
        if (existing?.ownerId === auth.user.id) {
          this.nativeFallbackSnapshots.delete(existing.id);
        }
        throw nativeFallbackError('expired_cursor', 'Search cursor has expired');
      }
      if (existing.identity === identity) {
        const position =
          body.cursor === undefined ? 0 : this.decodeNativeFallbackCursor(auth, String(body.cursor), existing, limit);
        return this.nativeSearchFallbackPage(auth, existing, limit, position);
      }
      if (body.cursor !== undefined) {
        throw nativeFallbackError('invalid_cursor', 'Search cursor does not match this query');
      }
    }
    const albumIds = Array.isArray(filters.albumIds) ? (filters.albumIds as string[]) : [];
    if (albumIds.length > 0) {
      await this.requireAccess({ auth, ids: albumIds, permission: Permission.AlbumRead });
    }
    const visibilities =
      filters.archived === true
        ? [AssetVisibility.Archive]
        : filters.archived === false
          ? [AssetVisibility.Timeline]
          : [AssetVisibility.Timeline, AssetVisibility.Archive];
    const temporalTerms = filters.date ? ['spring', 'summer', 'fall', 'autumn', 'winter', year || ''] : [];
    // Mirror the worker token consumption (search.mjs tokens()): once a media
    // filter is in play, every synonym that implies it stops being a lexical
    // term, so "movies from 2018" is an ordinary 2018 video search.
    const mediaTerms =
      filters.mediaType === 'VIDEO'
        ? ['video', 'videos', 'movie', 'movies', 'clip', 'clips']
        : filters.mediaType === 'IMAGE'
          ? ['photo', 'photos', 'picture', 'pictures', 'image', 'images']
          : [];
    const queryTerms = [...new Set(normalizedQuery.match(/[\p{L}\p{N}]+/gu) || [])]
      .filter(
        (term) =>
          term.length > 1 &&
          !temporalTerms.includes(term) &&
          !mediaTerms.includes(term) &&
          ![
            'a',
            'an',
            'and',
            'from',
            'for',
            'in',
            'of',
            'on',
            'or',
            'photo',
            'photos',
            'picture',
            'pictures',
            'the',
            'to',
            'with',
            'image',
            'images',
            'video',
            'videos',
            'show',
            'find',
          ].includes(term),
      )
      .slice(0, 4);
    const assetList = await this.collectNativeFallbackAssets(auth, filters, queryTerms, visibilities);
    this.pruneNativeFallbackSnapshots(auth.user.id);
    const now = Date.now();
    const snapshot: NativeFallbackSnapshot = {
      id: randomUUID(),
      ownerId: auth.user.id,
      identity,
      query,
      filters,
      assetIds: assetList.map((asset) => asset.id),
      createdAt: now,
      expiresAt: now + NATIVE_FALLBACK_TTL_MS,
    };
    this.nativeFallbackSnapshots.set(snapshot.id, snapshot);
    this.pruneNativeFallbackSnapshots(auth.user.id);
    return this.nativeSearchFallbackPage(auth, snapshot, limit, 0);
  }

  async forward<T = Record<string, unknown>>(
    owner: string,
    path: string,
    method = 'GET',
    body?: unknown,
    options: OrganizerForwardOptions = {},
  ): Promise<T> {
    const url = process.env.ORGANIZER_URL;
    const secret = process.env.ORGANIZER_SECRET;
    if (!url || !secret) {
      throw new ServiceUnavailableException('Organizer worker is not configured');
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${secret}`,
      [ORGANIZER_INTERNAL_HEADERS.owner]: owner,
      'Content-Type': 'application/json',
    };
    if (options.actor) {
      headers[ORGANIZER_INTERNAL_HEADERS.actor] = options.actor;
    }
    if (options.admin) {
      headers[ORGANIZER_INTERNAL_HEADERS.admin] = 'true';
    }
    const response = await fetch(`${url.replace(/\/$/, '')}${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(path === '/event' ? 2000 : 120_000),
    });
    if (!response.ok) {
      const raw = await response.text();
      let detail: string | Record<string, unknown> = raw;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          detail = parsed as Record<string, unknown>;
        }
      } catch {
        // Preserve a plain-text legacy worker error below.
      }
      const exception = new HttpException(detail || { error: 'Organizer operation failed' }, response.status);
      Object.defineProperty(exception, ORGANIZER_FORWARD_ERROR, { value: true });
      throw exception;
    }
    return response.json();
  }

  /**
   * Forward a global provider operation only after the native bridge has
   * authenticated an administrator's session. The worker receives the owner
   * identity for auditing and a separate actor/admin assertion; it must not
   * infer administrator authority from the owner header.
   */
  adminForward<T = Record<string, unknown>>(auth: AuthDto, path: string, method = 'GET', body?: unknown): Promise<T> {
    this.session(auth);
    if (!auth.user.isAdmin) {
      throw new ForbiddenException('Administrator session required');
    }
    return this.forward(auth.user.id, path, method, body, { actor: auth.user.id, admin: true });
  }

  session(auth: AuthDto) {
    if (!auth.session || auth.sharedLink || auth.apiKey) {
      throw new ForbiddenException('Use your Immich login to manage Organize');
    }
  }

  async connect(auth: AuthDto) {
    this.session(auth);
    // Cross-process serialization avoids provisioning concurrent losing keys.
    return this.db.transaction().execute(async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`organizer-connect:${auth.user.id}`},0))`.execute(tx);
      const status = await this.forward(auth.user.id, '/status');
      const secret = process.env.ORGANIZER_SECRET;
      if (!secret || secret.length < 32) {
        throw new ServiceUnavailableException('Organizer secret is not configured');
      }
      // Stable, domain-separated credentials make a process crash between the two
      // databases recoverable without leaving an unused provisioned API key.
      const token = createHmac('sha256', secret).update(`organizer-api-key:${auth.user.id}`).digest('base64url');
      const hex = createHmac('sha256', secret).update(`organizer-key-id:${auth.user.id}`).digest('hex');
      const connectionId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      if (status.connected && status.connectionId !== connectionId) {
        return status;
      }
      await tx
        .insertInto('api_key')
        .values({
          id: connectionId,
          userId: auth.user.id,
          key: this.cryptoRepository.hashSha256(token),
          name: 'Immich Organize worker',
          permissions: [
            Permission.AssetRead,
            Permission.AssetView,
            Permission.AssetDownload,
            Permission.AssetUpdate,
            Permission.AlbumRead,
            Permission.AlbumCreate,
            Permission.AlbumUpdate,
            Permission.AlbumAssetCreate,
            Permission.AlbumAssetDelete,
            Permission.TagRead,
            Permission.TagCreate,
            Permission.TagAsset,
            Permission.UserRead,
            Permission.ServerAbout,
          ],
        })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute();
      try {
        const connected = await this.forward(auth.user.id, '/connect', 'POST', {
          key: token,
          connectionId,
        });
        if (connected.connectionId !== connectionId) {
          await tx.deleteFrom('api_key').where('id', '=', connectionId).where('userId', '=', auth.user.id).execute();
        }
        return { connected: true };
      } catch (error) {
        // A timed-out response may follow a successful worker commit.
        const connected = await this.forward(auth.user.id, '/status').catch(() => null);
        if (connected?.connectionId === connectionId) {
          return { connected: true };
        }
        throw error;
      }
    });
  }

  async undo(auth: AuthDto, id: string) {
    this.session(auth);
    const change = await this.forward<OrganizerChange>(auth.user.id, `/undo/${id}/prepare`, 'POST', {});
    if (change.status === 'undone') {
      return { undone: true };
    }
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [change.asset] });
    const asset = await this.assetRepository.getById(change.asset);
    if (!asset || asset.ownerId !== auth.user.id) {
      throw new ForbiddenException();
    }
    const before = change.before_value;
    if (change.kind === 'tag') {
      await BaseService.create(TagService, this).removeAssets(auth, before.tagId, { ids: [asset.id] });
      return this.forward(auth.user.id, `/undo/${id}/complete`, 'POST', {});
    }
    if (change.kind === 'album') {
      await BaseService.create(AlbumService, this).removeAssets(auth, before.albumId, { ids: [asset.id] });
      return this.forward(auth.user.id, `/undo/${id}/complete`, 'POST', {});
    }
    if (change.kind === 'cleanup') {
      // The worker's prepare refuses to close until the duplicate is out of
      // trash, so restore it natively before acknowledging.
      await BaseService.create(TrashService, this).restoreAssets(auth, { ids: [asset.id] });
      return this.forward(auth.user.id, `/undo/${id}/complete`, 'POST', {});
    }
    // Native update DTOs cannot restore null GPS/description. Use the same
    // repository and sidecar job as AssetService, with explicitly allowed fields.
    await this.metadata(auth, asset.id, { before: change.after_value, after: before });
    return this.forward(auth.user.id, `/undo/${id}/complete`, 'POST', {});
  }

  @OnEvent({ name: 'AssetCreate' })
  async onOrganizerAssetCreate({ asset }: ArgOf<'AssetCreate'>) {
    if (!process.env.ORGANIZER_URL) {
      return;
    }
    try {
      await this.forward(asset.ownerId, '/event', 'POST', { assetId: asset.id });
    } catch {
      this.logger.warn('Organizer event delivery failed; periodic inventory will retry');
    }
  }
}
