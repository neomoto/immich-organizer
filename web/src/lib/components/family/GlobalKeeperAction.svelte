<script lang="ts">
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
  import { Button, IconButton } from '@immich/ui';
  import { mdiRobotOutline } from '@mdi/js';

  const openKeeper = () => familyKeeperStore.open();
</script>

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
  }}>Keeper</Button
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
  }}
/>
