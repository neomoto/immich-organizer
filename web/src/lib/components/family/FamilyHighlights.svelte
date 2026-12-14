<script lang="ts">
  import { organizer, type Event, type OrganizerStatus } from '#lib/components/organizer/api.ts';
  import { memoryManager } from '#lib/managers/memory-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl, memoryLaneTitle } from '#lib/utils.ts';
  import { getAltText } from '#lib/utils/thumbnail-util.ts';
  import { toTimelineAsset } from '#lib/utils/timeline-util.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import { Icon } from '@immich/ui';
  import { mdiCalendarStar, mdiImageMultipleOutline, mdiRobotOffOutline } from '@mdi/js';
  import { onMount } from 'svelte';

  interface Props {
    memoriesEnabled?: boolean;
  }

  let { memoriesEnabled = true }: Props = $props();
  let events = $state<Event[]>([]);
  let memoriesLoading = $state(memoriesEnabled);
  let eventsLoading = $state(true);
  let memoryError = $state('');
  let eventError = $state('');
  let mounted = false;
  let controller: AbortController | undefined;

  let memories = $derived(memoriesEnabled ? memoryManager.memories.slice(0, 6) : []);
  let hasHighlights = $derived(memories.length > 0 || events.length > 0);
  let loading = $derived(memoriesLoading || eventsLoading);

  const thumbnailUrl = (id: string, thumbhash?: string | null) =>
    getAssetMediaUrl({ id, cacheKey: thumbhash, size: AssetMediaSize.Thumbnail });

  const memoryTitle = (memory: (typeof memories)[number]) => $memoryLaneTitle(memory);

  const eventDate = (event: Event) => {
    const date = event.data.date;
    if (!date) {
      return 'Date is still being estimated';
    }
    if (date.start === date.end) {
      return date.start;
    }
    return `${date.start} – ${date.end}`;
  };

  async function loadMemories() {
    if (!memoriesEnabled) {
      memoriesLoading = false;
      return;
    }

    try {
      await memoryManager.refresh();
    } catch {
      if (mounted) {
        memoryError = 'Memories are unavailable right now.';
      }
    } finally {
      if (mounted) {
        memoriesLoading = false;
      }
    }
  }

  async function loadEvents() {
    controller = new AbortController();
    try {
      const status = await organizer<OrganizerStatus>('/status', undefined, 'GET', controller.signal);
      if (!status.connected) {
        eventError = 'Event highlights are unavailable while Organize is disconnected.';
        return;
      }
      const nextEvents = await organizer<Event[]>('/events', undefined, 'GET', controller.signal);
      events = nextEvents.slice(0, 6);
    } catch {
      if (mounted && !controller.signal.aborted) {
        eventError = 'Event highlights are unavailable right now.';
      }
    } finally {
      if (mounted) {
        eventsLoading = false;
      }
    }
  }

  onMount(() => {
    mounted = true;
    // Both sources load independently so the native timeline can initialize
    // and remain scrollable while optional highlights arrive.
    void loadMemories();
    void loadEvents();
    return () => {
      mounted = false;
      controller?.abort();
    };
  });
</script>

<section class="family-highlights" aria-label="Memories and event highlights" data-testid="family-highlights">
  <header class="family-highlights__header">
    <div>
      <p class="family-highlights__eyebrow">A little inspiration</p>
      <h2>Memories and events</h2>
    </div>
    {#if loading}
      <span class="family-highlights__status" role="status">Loading in the background…</span>
    {:else if !hasHighlights}
      <span class="family-highlights__status">Nothing new to revisit yet</span>
    {/if}
  </header>

  {#if hasHighlights}
    <div class="family-highlights__row">
      {#each memories as memory (memory.id)}
        {const asset = $derived(memory.assets[0])}
        <a
          class="family-highlight-card"
          href={Route.viewMemory({ id: memory.id, assetId: asset.id })}
          data-highlight-kind="memory"
        >
          <img
            src={thumbnailUrl(asset.id, asset.thumbhash)}
            alt={$getAltText(toTimelineAsset(asset))}
            loading="lazy"
            decoding="async"
          />
          <span class="family-highlight-card__shade"></span>
          <span class="family-highlight-card__copy">
            <span class="family-highlight-card__label">Memory</span>
            <strong>{memoryTitle(memory)}</strong>
          </span>
        </a>
      {/each}

      {#each events as event (event.id)}
        {const assetId = $derived(event.data.assetIds?.[0])}
        {#if event.album}
          <a class="family-highlight-card" href={Route.viewAlbum({ id: event.album })} data-highlight-kind="event">
            {#if assetId}
              <img src={thumbnailUrl(assetId)} alt="" loading="lazy" decoding="async" />
            {:else}
              <span class="family-highlight-card__fallback"
                ><Icon icon={mdiCalendarStar} size="2rem" aria-hidden /></span
              >
            {/if}
            <span class="family-highlight-card__shade"></span>
            <span class="family-highlight-card__copy">
              <span class="family-highlight-card__label">Event</span>
              <strong>{event.title}</strong>
              <span>{eventDate(event)}</span>
            </span>
          </a>
        {:else}
          <article class="family-highlight-card" data-highlight-kind="event">
            {#if assetId}
              <img src={thumbnailUrl(assetId)} alt="" loading="lazy" decoding="async" />
            {:else}
              <span class="family-highlight-card__fallback"
                ><Icon icon={mdiCalendarStar} size="2rem" aria-hidden /></span
              >
            {/if}
            <span class="family-highlight-card__shade"></span>
            <span class="family-highlight-card__copy">
              <span class="family-highlight-card__label">Event</span>
              <strong>{event.title}</strong>
              <span>{eventDate(event)}</span>
            </span>
          </article>
        {/if}
      {/each}
    </div>
  {:else if !loading}
    <div class="family-highlights__empty">
      <Icon icon={mdiImageMultipleOutline} size="1.5rem" aria-hidden />
      <span>No saved memories or event highlights are ready yet.</span>
    </div>
  {/if}

  {#if memoryError || eventError}
    <p class="family-highlights__unavailable" role="status">
      <Icon icon={mdiRobotOffOutline} size="1rem" aria-hidden />
      {memoryError || eventError}
    </p>
  {/if}
</section>

<style>
  .family-highlights {
    padding: 1rem 1rem 1.25rem;
    background: var(--family-surface);
    color: var(--family-ink);
  }

  .family-highlights__header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.7rem;
  }

  .family-highlights__eyebrow,
  .family-highlight-card__label {
    margin: 0;
    color: var(--family-sage-strong);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.09em;
    text-transform: uppercase;
  }

  .family-highlights h2 {
    margin: 0.15rem 0 0;
    font-size: 1.05rem;
    font-weight: 700;
  }

  .family-highlights__status {
    color: var(--family-ink-muted);
    font-size: 0.74rem;
  }

  .family-highlights__row {
    display: flex;
    gap: 0.6rem;
    overflow-x: auto;
    padding: 0.15rem 0.1rem 0.4rem;
    scrollbar-width: thin;
  }

  .family-highlight-card {
    position: relative;
    display: block;
    flex: 0 0 11rem;
    height: 7.2rem;
    overflow: hidden;
    border: 1px solid var(--family-border);
    border-radius: 0.7rem;
    background: var(--family-surface-raised);
    color: white;
    text-decoration: none;
  }

  .family-highlight-card:hover {
    border-color: var(--family-sage);
    box-shadow: 0 0 0 0.15rem color-mix(in srgb, var(--family-sage) 20%, transparent);
  }

  .family-highlight-card:focus-visible {
    outline: 0.15rem solid var(--family-focus);
    outline-offset: 0.1rem;
  }

  .family-highlight-card img,
  .family-highlight-card__fallback,
  .family-highlight-card__shade {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .family-highlight-card img {
    object-fit: cover;
    background: var(--family-surface-muted);
  }

  .family-highlight-card__fallback {
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--family-sage-strong);
    background: var(--family-surface-muted);
  }

  .family-highlight-card__shade {
    background: linear-gradient(180deg, transparent 15%, rgb(0 0 0 / 72%) 100%);
  }

  .family-highlight-card__copy {
    position: absolute;
    right: 0.65rem;
    bottom: 0.55rem;
    left: 0.65rem;
    display: flex;
    flex-direction: column;
    gap: 0.05rem;
  }

  .family-highlight-card__copy strong,
  .family-highlight-card__copy > span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .family-highlight-card__copy strong {
    font-size: 0.84rem;
  }

  .family-highlight-card__copy > span:last-child {
    color: rgb(255 255 255 / 82%);
    font-size: 0.7rem;
  }

  .family-highlights__empty,
  .family-highlights__unavailable {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
    color: var(--family-ink-muted);
    font-size: 0.78rem;
  }

  .family-highlights__unavailable {
    margin-top: 0.65rem;
    color: var(--family-danger);
  }
</style>
