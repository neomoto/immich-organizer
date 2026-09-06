<script lang="ts">
  import { clickOutside } from '$lib/actions/click-outside';
  import { focusTrap } from '$lib/actions/focus-trap';
  import KeeperPanel from '$lib/components/organizer/KeeperPanel.svelte';
  import { mediaQueryManager } from '$lib/stores/media-query-manager.svelte';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
  import { IconButton } from '@immich/ui';
  import { mdiClose } from '@mdi/js';
  import { tick } from 'svelte';

  const closeKeeper = () => familyKeeperStore.close();

  const handleOutside = () => {
    // Desktop uses a live side panel so the family can keep browsing. The
    // mobile sheet retains its modal outside-click behavior.
    if (mediaQueryManager.maxMd) {
      closeKeeper();
    }
  };

  const handleWindowKeydown = (event: KeyboardEvent) => {
    if (!(familyKeeperStore.isOpen && event.key === 'Escape')) {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    closeKeeper();
  };

  $effect(() => {
    if (!familyKeeperStore.isOpen) {
      return;
    }
    // Close Keeper before the underlying Search or viewer shortcut runs.
    addEventListener('keydown', handleWindowKeydown, { capture: true });
    return () => removeEventListener('keydown', handleWindowKeydown, { capture: true });
  });

  let panelElement = $state<HTMLElement>();

  $effect(() => {
    if (!familyKeeperStore.isOpen || mediaQueryManager.maxMd || !panelElement) {
      return;
    }
    void tick().then(() => {
      if (familyKeeperStore.isOpen && !mediaQueryManager.maxMd) {
        panelElement?.querySelector<HTMLElement>('button, textarea, input')?.focus();
      }
    });
  });

  $effect(() => {
    const reserveDesktopSpace = familyKeeperStore.isOpen && !mediaQueryManager.maxMd;
    document.body.classList.toggle('family-keeper-open', reserveDesktopSpace);
    return () => document.body.classList.remove('family-keeper-open');
  });
</script>

{#if familyKeeperStore.isOpen}
  <div class="family-keeper-overlay" role="presentation">
    <dialog
      id="keeper-panel"
      class="family-keeper-panel"
      open
      tabindex="-1"
      bind:this={panelElement}
      aria-modal={mediaQueryManager.maxMd ? 'true' : undefined}
      aria-labelledby="family-keeper-title"
      use:clickOutside={{ onOutclick: handleOutside, onEscape: closeKeeper }}
      use:focusTrap={{ active: familyKeeperStore.isOpen && mediaQueryManager.maxMd }}
    >
      <header class="family-keeper-panel__header">
        <div>
          <p class="family-keeper-panel__eyebrow">Family library</p>
          <h2 id="family-keeper-title">Keeper</h2>
          <p>
            Ask about your library from any page. Keeper remembers the conversation and keeps work moving if you leave.
          </p>
        </div>
        <IconButton
          icon={mdiClose}
          variant="ghost"
          color="secondary"
          size="medium"
          shape="round"
          aria-label="Close Keeper"
          title="Close Keeper"
          onclick={closeKeeper}
        />
      </header>
      <div class="family-keeper-panel__body">
        <KeeperPanel />
      </div>
    </dialog>
  </div>
{/if}

<style>
  .family-keeper-overlay {
    position: fixed;
    z-index: 60;
    inset: 0;
    display: flex;
    justify-content: flex-end;
    background: transparent;
    pointer-events: none;
  }

  .family-keeper-panel {
    position: relative;
    inset: auto;
    display: flex;
    width: min(100%, 38rem);
    height: 100dvh;
    max-height: 100dvh;
    margin: 0;
    flex-direction: column;
    overflow: hidden;
    border: 0;
    padding: 0;
    background: var(--family-surface);
    color: var(--family-ink);
    pointer-events: auto;
    box-shadow: -1rem 0 3rem color-mix(in srgb, var(--family-ink) 14%, transparent);
  }

  .family-keeper-panel__header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 1.25rem;
    padding: 1.25rem 1.25rem 1rem;
    border-bottom: 1px solid var(--family-border);
  }

  .family-keeper-panel__header h2 {
    margin: 0.15rem 0 0.2rem;
    font-size: 1.35rem;
    font-weight: 700;
  }

  .family-keeper-panel__header p:last-child {
    max-width: 28rem;
    margin: 0;
    color: var(--family-ink-muted);
    font-size: 0.82rem;
    line-height: 1.45;
  }

  .family-keeper-panel__eyebrow {
    margin: 0;
    color: var(--family-sage-strong);
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .family-keeper-panel__body {
    min-height: 0;
    flex: 1;
    overflow: auto;
    padding: 1rem;
  }

  .family-keeper-panel__body :global(section[aria-label='Keeper']) {
    border: 0;
    padding: 0;
  }

  @media (max-width: 767px) {
    .family-keeper-overlay {
      align-items: flex-end;
      background: color-mix(in srgb, var(--family-ink) 30%, transparent);
      pointer-events: auto;
    }

    .family-keeper-panel {
      width: 100%;
      height: 100dvh;
      max-height: 100dvh;
      border-radius: 0;
    }
  }

  @media (min-width: 768px) {
    :global(body.family-keeper-open) {
      padding-inline-end: min(38rem, 100vw);
    }

    :global(body.family-keeper-open #immich-asset-viewer),
    :global(body.family-keeper-open [data-family-search-controls]) {
      width: calc(100vw - min(38rem, 100vw));
    }

    .family-keeper-panel :global([data-focus-trap]) {
      display: none;
    }
  }
</style>
