<script lang="ts">
  import { onMount } from 'svelte';
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { organizer, organizerUndoChange, type Change, type Event, type OrganizerStatus } from '#lib/components/organizer/api.ts';
  import { Route } from '#lib/route.ts';
  import type { PageData } from './$types';

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();
  let status = $state<OrganizerStatus | null>(null);
  let events = $state<Event[]>([]);
  let history = $state<Change[]>([]);
  let undoingId = $state<string | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let error = $state('');
  let mounted = false;

  const refresh = async () => {
    if (refreshing) {
      return;
    }

    refreshing = true;
    error = '';
    try {
      const nextStatus = await organizer<OrganizerStatus>('/status', undefined, 'GET');
      status = nextStatus;
      if (nextStatus.connected) {
        [events, history] = await Promise.all([
          organizer<Event[]>('/events', undefined, 'GET'),
          organizer<Change[]>('/history?offset=0', undefined, 'GET'),
        ]);
      } else {
        events = [];
        history = [];
      }
    } catch (error_) {
      if (mounted) {
        error = String(error_);
      }
    } finally {
      if (mounted) {
        loading = false;
        refreshing = false;
      }
    }
  };

  onMount(() => {
    mounted = true;
    void refresh();
    return () => {
      mounted = false;
    };
  });

  const formatDate = (value: string) => new Date(value).toLocaleString();
</script>

<UserPageLayout title={data.meta.title}>
  <div class="family-page-content" data-testid="family-activity">
    <header class="family-page-intro">
      <div>
        <p class="family-page-kicker">A clear record of library work</p>
        <h2>See what Keeper and Organize have learned</h2>
        <p>Suggestions, event discovery, and reviewed changes stay linked to the photos they came from.</p>
      </div>
      <button type="button" class="family-secondary-button" onclick={() => void refresh()} disabled={refreshing}>
        {refreshing ? 'Refreshing…' : 'Refresh'}
      </button>
    </header>

    {#if error}
      <p class="family-feedback family-feedback--error" role="alert">{error}</p>
    {:else if loading}
      <p class="family-feedback" role="status">Loading activity…</p>
    {:else if !status?.connected}
      <section class="family-empty-state">
        <p class="family-page-kicker">Organizer is paused</p>
        <h3>Connect Organize to see activity</h3>
        <p>Photos and the native library remain available while Organizer is disconnected.</p>
        <a href={`${Route.keeper()}?section=settings`}>Open Organizer settings</a>
      </section>
    {:else}
      <section class="family-activity-summary" aria-label="Activity summary">
        <article>
          <span>Tracked assets</span>
          <strong>{status.counts.reduce((sum, count) => sum + count.count, 0).toLocaleString()}</strong>
          <small>Organizer records</small>
        </article>
        <article>
          <span>Events found</span>
          <strong>{events.length.toLocaleString()}</strong>
          <small>Approximate groups</small>
        </article>
        <article>
          <span>Recent changes</span>
          <strong>{history.length.toLocaleString()}</strong>
          <small>Latest journal page</small>
        </article>
      </section>

      <div class="family-activity-grid">
        <section class="family-activity-section" aria-labelledby="family-runs-heading">
          <div class="family-section-heading">
            <div>
              <p class="family-page-kicker">Progress</p>
              <h3 id="family-runs-heading">Recent runs</h3>
            </div>
            <a href={Route.keeper()}>Open tools</a>
          </div>
          <div class="family-activity-list">
            {#each status.runs ?? [] as run (run.id)}
              <article>
                <div>
                  <strong>{run.status}</strong>
                  <span>{formatDate(run.created_at)}</span>
                </div>
                <p>{run.count.toLocaleString()} assets queued</p>
                {#if run.error}<p class="family-list-error" role="alert">{run.error}</p>{/if}
              </article>
            {:else}
              <p class="family-list-empty">No runs have been recorded.</p>
            {/each}
          </div>
        </section>

        <section class="family-activity-section" aria-labelledby="family-events-heading">
          <div class="family-section-heading">
            <div>
              <p class="family-page-kicker">Discovery</p>
              <h3 id="family-events-heading">Events</h3>
            </div>
            <a href={Route.collections()}>Collections</a>
          </div>
          <div class="family-activity-list">
            {#each events as event (event.id)}
              {#if event.album}
                <a href={Route.viewAlbum({ id: event.album })}>
                  <strong>{event.title}</strong>
                  <span
                    >{event.data.date
                      ? `${event.data.date.start} – ${event.data.date.end}`
                      : 'Date being estimated'}</span
                  >
                </a>
              {:else}
                <article>
                  <strong>{event.title}</strong>
                  <span
                    >{event.data.date
                      ? `${event.data.date.start} – ${event.data.date.end}`
                      : 'Date being estimated'}</span
                  >
                </article>
              {/if}
            {:else}
              <p class="family-list-empty">No events have been identified yet.</p>
            {/each}
          </div>
        </section>
      </div>

      <section class="family-activity-section" aria-labelledby="family-history-heading">
        <div class="family-section-heading">
          <div>
            <p class="family-page-kicker">Review trail</p>
            <h3 id="family-history-heading">Recent changes</h3>
          </div>
          <a href={Route.keeper()}>History tools</a>
        </div>
        <div class="family-activity-list family-activity-list--changes">
          {#each history.slice(0, 12) as change (change.id)}
            <div class="family-activity-change">
              <a href={Route.viewAsset({ id: change.asset })}>
                <strong>{change.kind}</strong>
                <span>{change.status} · {formatDate(change.created_at)}</span>
              </a>
              {#if change.status === 'applied'}
                <button
                  type="button"
                  class="family-change-undo"
                  disabled={undoingId === change.id}
                  onclick={async () => {
                    undoingId = change.id;
                    try {
                      await organizerUndoChange(change.id);
                      await refresh();
                    } finally {
                      undoingId = null;
                    }
                  }}>Undo</button
                >
              {/if}
            </div>
          {:else}
            <p class="family-list-empty">No reviewed changes have been recorded.</p>
          {/each}
        </div>
      </section>
    {/if}
  </div>
</UserPageLayout>

<style>
  .family-page-content {
    max-width: 84rem;
    margin: 0 auto;
    padding: 1.25rem;
  }

  .family-page-intro,
  .family-section-heading {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 1.5rem;
  }

  .family-page-intro {
    margin-bottom: 1.5rem;
  }

  .family-page-intro h2 {
    max-width: 38rem;
    margin: 0.25rem 0 0.5rem;
    color: var(--family-ink);
    font-size: clamp(1.3rem, 2vw, 1.8rem);
    font-weight: 700;
    line-height: 1.2;
  }

  .family-page-intro p:last-child {
    max-width: 38rem;
    margin: 0;
    color: var(--family-ink-muted);
  }

  .family-page-kicker {
    margin: 0;
    color: var(--family-sage-strong);
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }

  .family-secondary-button,
  .family-section-heading a,
  .family-activity-list a,
  .family-empty-state a {
    color: var(--family-sage-strong);
    text-decoration: none;
  }

  .family-secondary-button {
    min-height: 2.75rem;
    border: 1px solid var(--family-border);
    border-radius: 0.7rem;
    padding: 0.5rem 0.8rem;
    font-size: 0.85rem;
    font-weight: 650;
  }

  .family-secondary-button:hover,
  .family-section-heading a:hover,
  .family-activity-list a:hover,
  .family-empty-state a:hover {
    background: var(--family-sage-wash);
  }

  .family-feedback,
  .family-empty-state,
  .family-activity-section,
  .family-activity-summary article {
    border: 1px solid var(--family-border);
    border-radius: 1rem;
    background: var(--family-surface-raised);
  }

  .family-feedback {
    padding: 1rem;
  }

  .family-feedback--error,
  .family-list-error {
    color: var(--family-danger);
  }

  .family-empty-state {
    max-width: 40rem;
    margin: 2rem auto;
    padding: 2rem;
    text-align: center;
  }

  .family-empty-state h3 {
    margin: 0.35rem 0;
    font-size: 1.25rem;
  }

  .family-empty-state p:not(.family-page-kicker) {
    margin: 0 0 1.25rem;
    color: var(--family-ink-muted);
  }

  .family-empty-state a {
    display: inline-flex;
    min-height: 2.75rem;
    align-items: center;
    border: 1px solid var(--family-border);
    border-radius: 0.7rem;
    padding: 0.5rem 0.8rem;
  }

  .family-activity-summary {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .family-activity-summary article {
    display: flex;
    min-height: 7rem;
    flex-direction: column;
    justify-content: center;
    padding: 1rem;
  }

  .family-activity-summary span,
  .family-activity-summary small,
  .family-activity-list span,
  .family-activity-list p {
    color: var(--family-ink-muted);
    font-size: 0.82rem;
  }

  .family-activity-summary strong {
    margin: 0.2rem 0;
    color: var(--family-ink);
    font-size: 1.7rem;
  }

  .family-activity-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1rem;
    margin-bottom: 1rem;
  }

  .family-activity-section {
    min-width: 0;
    padding: 1.1rem;
  }

  .family-section-heading {
    align-items: center;
    margin-bottom: 0.8rem;
  }

  .family-section-heading h3 {
    margin: 0.2rem 0 0;
    font-size: 1.15rem;
  }

  .family-section-heading a {
    min-height: 2.75rem;
    display: inline-flex;
    align-items: center;
    border-radius: 0.65rem;
    padding: 0.45rem 0.6rem;
    font-size: 0.82rem;
    font-weight: 650;
  }

  .family-activity-list {
    display: flex;
    flex-direction: column;
  }

  .family-activity-list article,
  .family-activity-list a {
    display: flex;
    min-height: 3.5rem;
    flex-direction: column;
    justify-content: center;
    gap: 0.15rem;
    border-top: 1px solid var(--family-border);
    padding: 0.55rem 0.25rem;
  }

  .family-activity-list article:first-child,
  .family-activity-list a:first-child {
    border-top: 0;
  }

  .family-activity-list strong {
    color: var(--family-ink);
    font-size: 0.9rem;
  }

  .family-activity-list p {
    margin: 0;
  }

  .family-list-empty {
    margin: 0;
    padding: 1.25rem 0;
    text-align: center;
  }

  @media (max-width: 767px) {
    .family-page-content {
      padding: 1rem 0.75rem 2rem;
    }

    .family-page-intro,
    .family-section-heading {
      display: block;
    }

    .family-page-intro .family-secondary-button {
      margin-top: 1rem;
    }

    .family-activity-summary,
    .family-activity-grid {
      grid-template-columns: 1fr;
    }

    .family-activity-summary article {
      min-height: 5rem;
    }

    .family-section-heading a {
      margin-top: 0.4rem;
      padding-inline: 0;
    }
  }
</style>
