<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import KeeperPanel from '#lib/components/organizer/KeeperPanel.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
</script>

<UserPageLayout title={data.meta.title}>
  <div class="keeper-page">
    <KeeperPanel />
  </div>
</UserPageLayout>

<style>
  .keeper-page {
    max-width: 76rem;
    margin: 0 auto;
    padding: 1.5rem;
  }
  @media (max-width: 767px) {
    .keeper-page {
      padding: 0.75rem;
    }
  }
</style>
