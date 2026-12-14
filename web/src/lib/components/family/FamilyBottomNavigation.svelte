<script lang="ts">
  import { familyDestinations, isFamilyDestinationActive } from '#lib/components/family/family-navigation.ts';
  import { Icon } from '@immich/ui';
  import { page } from '$app/state';

  interface Props {
    hidden?: boolean;
  }

  let { hidden = false }: Props = $props();
  let pathname = $derived(page.url.pathname);
</script>

{#if !hidden}
  <nav class="family-bottom-navigation" aria-label="Family library">
    <div class="family-bottom-navigation__inner">
      {#each familyDestinations as destination (destination.id)}
        {const active = $derived(isFamilyDestinationActive(destination.id, pathname))}
        <a
          href={destination.href}
          class:family-bottom-navigation__link--active={active}
          aria-current={active ? 'page' : undefined}
          data-family-destination={destination.id}
        >
          <Icon
            icon={active && 'activeIcon' in destination ? destination.activeIcon : destination.icon}
            size="1.4rem"
            aria-hidden
          />
          <span>{destination.label}</span>
        </a>
      {/each}
    </div>
  </nav>
{/if}

<style>
  .family-bottom-navigation {
    display: none;
  }

  @media (max-width: 767px) {
    .family-bottom-navigation {
      position: fixed;
      right: 0;
      bottom: 0;
      left: 0;
      z-index: 20;
      display: block;
      padding: 0.4rem 0.75rem calc(0.4rem + env(safe-area-inset-bottom));
      border-top: 1px solid var(--family-border);
      background: color-mix(in srgb, var(--family-surface-raised) 92%, transparent);
      box-shadow: 0 -0.5rem 1.5rem color-mix(in srgb, var(--family-ink) 8%, transparent);
      -webkit-backdrop-filter: blur(1rem);
      backdrop-filter: blur(1rem);
    }

    .family-bottom-navigation__inner {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 0.25rem;
      max-width: 32rem;
      margin: 0 auto;
    }

    .family-bottom-navigation a {
      display: flex;
      min-width: 3rem;
      min-height: 3rem;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.15rem;
      border-radius: 0.8rem;
      color: var(--family-ink-muted);
      font-size: 0.68rem;
      font-weight: 600;
      line-height: 1.1;
      text-decoration: none;
      transition:
        background-color 120ms ease,
        color 120ms ease;
    }

    .family-bottom-navigation a:hover {
      background: var(--family-surface-muted);
      color: var(--family-sage-strong);
    }

    .family-bottom-navigation a:focus-visible {
      outline: 0.15rem solid var(--family-focus);
      outline-offset: -0.15rem;
    }

    .family-bottom-navigation a.family-bottom-navigation__link--active {
      background: var(--family-sage-wash);
      color: var(--family-sage-strong);
    }
  }
</style>
