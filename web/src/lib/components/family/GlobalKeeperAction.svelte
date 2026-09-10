<script lang="ts">
  import { organizerActivityPage } from '$lib/components/organizer/api';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
  import { Button, IconButton } from '@immich/ui';
  import { mdiRobotOutline } from '@mdi/js';

  let statusOpen = $state(false);
  let activeCount = $state(0);
  let failureCount = $state(0);
  let reviewCount = $state(0);
  let loading = $state(false);

  const openKeeper = () => familyKeeperStore.open();
  async function refreshStatus() {
    if (loading) return;
    loading = true;
    try {
      const page = await organizerActivityPage(undefined, 50);
      const taskStatuses = page.items
        .filter((item): item is Extract<typeof item, { kind: 'task' }> => item.kind === 'task')
        .map((item) => item.task.status);
      activeCount = taskStatuses.filter((status) => ['queued', 'running', 'waiting', 'paused'].includes(status)).length;
      failureCount = taskStatuses.filter((status) => status === 'failed').length;
      reviewCount = page.items.filter((item) => item.kind === 'suggestion').length;
    } catch {
      activeCount = 0;
      failureCount = 0;
      reviewCount = 0;
    } finally {
      loading = false;
    }
  }
</script>

<div class="family-keeper-action-wrap">
  <Button
    leadingIcon={mdiRobotOutline}
    variant="outline"
    color="secondary"
    size="small"
    class="family-keeper-action hidden sm:inline-flex"
    aria-label="Open Keeper"
    aria-controls="keeper-panel"
    aria-expanded={familyKeeperStore.isOpen}
    onclick={(event: MouseEvent) => {
      event.preventDefault();
      openKeeper();
      void refreshStatus();
    }}>Keeper{#if activeCount + failureCount + reviewCount > 0}<span class="family-keeper-badge"
        >{activeCount + failureCount + reviewCount}</span
      >{/if}</Button
  >
  <IconButton
    icon={mdiRobotOutline}
    variant="ghost"
    color="secondary"
    size="medium"
    shape="round"
    class="family-keeper-action sm:hidden"
    aria-label="Open Keeper"
    aria-controls="keeper-panel"
    aria-expanded={familyKeeperStore.isOpen}
    title="Open Keeper"
    onclick={(event: MouseEvent) => {
      event.preventDefault();
      openKeeper();
      void refreshStatus();
    }}
  />
  <button
    type="button"
    class="family-keeper-status-trigger"
    aria-label="Keeper status"
    aria-expanded={statusOpen}
    onclick={() => {
      statusOpen = !statusOpen;
      if (statusOpen) void refreshStatus();
    }}
  >{activeCount + failureCount + reviewCount || '·'}</button>
  {#if statusOpen}
    <div class="family-keeper-status-popover" role="status">
      <strong>Keeper status</strong>
      <span>{activeCount} active task{activeCount === 1 ? '' : 's'}</span>
      {#if failureCount > 0}<span>{failureCount} task{failureCount === 1 ? '' : 's'} needing attention</span>{/if}
      <span>{reviewCount} item{reviewCount === 1 ? '' : 's'} to review</span>
      <button type="button" onclick={() => { statusOpen = false; openKeeper(); }}>Open Keeper</button>
    </div>
  {/if}
</div>

<style>
  .family-keeper-action-wrap { position:relative; display:inline-flex; align-items:center; gap:.1rem; }
  .family-keeper-badge { display:inline-flex; min-width:1.15rem; height:1.15rem; align-items:center; justify-content:center; margin-inline-start:.35rem; border-radius:99px; background:var(--family-sage, var(--immich-primary)); color:white; font-size:.65rem; }
  .family-keeper-status-trigger { width:1.25rem; height:1.25rem; border:1px solid var(--family-border, color-mix(in srgb,currentColor 20%,transparent)); border-radius:99px; background:transparent; color:var(--family-ink-muted, currentColor); cursor:pointer; font-size:.72rem; }
  .family-keeper-status-popover { position:absolute; z-index:70; top:calc(100% + .5rem); right:0; display:grid; min-width:12rem; gap:.35rem; border:1px solid var(--family-border, color-mix(in srgb,currentColor 20%,transparent)); border-radius:.65rem; padding:.7rem; background:var(--family-surface, Canvas); color:var(--family-ink, CanvasText); box-shadow:0 .5rem 1.5rem rgb(0 0 0 / 15%); font-size:.76rem; }
  .family-keeper-status-popover span { color:var(--family-ink-muted, color-mix(in srgb,currentColor 65%,transparent)); }
  .family-keeper-status-popover button { margin-top:.25rem; border:0; background:transparent; color:var(--family-sage-strong, var(--immich-primary)); cursor:pointer; text-align:start; }
</style>
