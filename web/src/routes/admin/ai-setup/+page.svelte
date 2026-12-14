<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import {
    organizerProviderSettings,
    organizerResetProviderSettings,
    organizerTestProviderSettings,
    organizerUpdateProviderSettings,
    type ProviderMode,
    type ProviderSettingsStatus,
  } from '#lib/components/organizer/api.ts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  let status = $state<ProviderSettingsStatus | null>(null);
  let mode = $state<ProviderMode>('direct');
  let textEndpoint = $state('');
  let textModel = $state('');
  let visionTransport = $state<'http' | 'mcp'>('http');
  let visionEndpoint = $state('');
  let visionModel = $state('');
  let key = $state('');
  let dailyLimit = $state(5000);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let message = $state('');
  let testResult = $state('');

  async function load() {
    loading = true;
    error = '';
    try {
      status = await organizerProviderSettings();
      mode = status.mode;
      textEndpoint = status.text.endpoint;
      textModel = status.text.model;
      visionTransport = status.vision.transport;
      visionEndpoint = status.vision.endpoint === 'zai-mcp-server' ? '' : status.vision.endpoint;
      visionModel = status.vision.model;
      dailyLimit = status.dailyLimit;
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      loading = false;
    }
  }

  async function save() {
    busy = true;
    error = '';
    message = '';
    try {
      status = await organizerUpdateProviderSettings({
        mode,
        textEndpoint,
        textModel,
        visionTransport,
        ...(visionEndpoint && { visionEndpoint }),
        visionModel,
        ...(key && { key }),
        dailyLimit,
      });
      key = '';
      message = 'AI settings saved. The key is write-only and is never shown again.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function test() {
    busy = true;
    error = '';
    testResult = '';
    try {
      const result = await organizerTestProviderSettings({ mode, textEndpoint, textModel, visionTransport, visionEndpoint, visionModel, ...(key && { key }), dailyLimit });
      testResult = result.ok ? `Connection succeeded · text ${result.text?.latencyMs ?? '—'} ms · vision ${result.vision?.latencyMs ?? '—'} ms` : result.error || 'Connection failed';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function reset() {
    busy = true;
    error = '';
    try {
      status = await organizerResetProviderSettings();
      key = '';
      message = 'Saved overrides cleared. Environment defaults are active.';
      await load();
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  $effect(() => { if (loading && !status) void load(); });
</script>

<UserPageLayout title={data.meta.title}>
  <div class="ai-setup-page">
    <header><p class="ai-setup-kicker">Administrator only</p><h2>Keeper AI setup</h2><p>Configure the shared text and vision providers. Credentials are encrypted at rest and accepted only as write-only input.</p></header>
    {#if error}<p class="ai-setup-feedback ai-setup-feedback--error" role="alert">{error}</p>{/if}
    {#if message}<p class="ai-setup-feedback" role="status">{message}</p>{/if}
    {#if loading}<p role="status">Loading provider status…</p>{:else}
      <form onsubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>Provider mode<select bind:value={mode}><option value="direct">Direct compatible API</option><option value="zai-coding-plan">Coding Plan text + Vision MCP</option></select></label>
        <div class="ai-setup-grid"><label>Text endpoint<input bind:value={textEndpoint} type="url" autocomplete="off" /></label><label>Text model<input bind:value={textModel} autocomplete="off" /></label><label>Vision transport<select bind:value={visionTransport}><option value="http">Direct HTTP</option><option value="mcp">Vision MCP</option></select></label><label>Vision endpoint<input bind:value={visionEndpoint} type="url" autocomplete="off" placeholder={visionTransport === 'mcp' ? 'Bundled Vision MCP' : ''} /></label><label>Vision model<input bind:value={visionModel} autocomplete="off" /></label><label>Provider key (write only)<input bind:value={key} type="password" autocomplete="new-password" placeholder={status?.text.configured ? 'Configured — enter to replace' : 'Enter a key'} /></label><label>Daily usage limit<input bind:value={dailyLimit} type="number" min="1" max="100000" /></label></div>
        <div class="ai-setup-actions"><button type="submit" disabled={busy}>Save settings</button><button type="button" disabled={busy} onclick={() => void test()}>Test connection</button><button type="button" disabled={busy} onclick={() => void reset()}>Reset to environment</button></div>
      </form>
      {#if testResult}<p class="ai-setup-feedback" role="status">{testResult}</p>{/if}
      {#if status}<section class="ai-setup-status" aria-label="Provider status"><strong>{status.source === 'saved' ? 'Saved provider override' : 'Environment provider'}</strong><span>Text: {status.text.configured ? 'configured' : 'unavailable'} · {status.text.model}</span><span>Vision: {status.vision.configured ? 'configured' : 'unavailable'} · {status.vision.transport}</span><span>{status.providerSlots} shared provider slots · {status.dailyLimit.toLocaleString()} requests per day</span></section>{/if}
    {/if}
  </div>
</UserPageLayout>

<style>
  .ai-setup-page { max-width:64rem; margin:0 auto; padding:1.25rem; }
  .ai-setup-page header { margin-bottom:1.25rem; }
  .ai-setup-page h2 { margin:.2rem 0 .4rem; font-size:1.6rem; font-weight:750; }
  .ai-setup-page header p:last-child { max-width:42rem; margin:0; color:var(--family-ink-muted); font-size:.85rem; }
  .ai-setup-kicker { margin:0; color:var(--family-sage-strong); font-size:.7rem; font-weight:700; letter-spacing:.1em; text-transform:uppercase; }
  form { display:grid; gap:1rem; }
  label { display:grid; gap:.35rem; color:var(--family-ink-muted); font-size:.78rem; }
  input, select { min-height:2.55rem; border:1px solid var(--family-border); border-radius:.5rem; background:var(--family-surface); padding:.55rem; color:var(--family-ink); }
  .ai-setup-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(15rem,1fr)); gap:.75rem; }
  .ai-setup-actions { display:flex; flex-wrap:wrap; gap:.6rem; }
  .ai-setup-actions button { min-height:2.5rem; border:1px solid var(--family-sage); border-radius:.55rem; padding:.55rem .8rem; background:var(--family-sage); color:#fff; cursor:pointer; }
  .ai-setup-actions button + button { background:transparent; color:var(--family-sage-strong); }
  .ai-setup-feedback { margin:1rem 0; border-radius:.55rem; padding:.7rem; background:var(--family-sage-wash); font-size:.82rem; }
  .ai-setup-feedback--error { background:#feeceb; color:#a5322b; }
  .ai-setup-status { display:grid; gap:.3rem; margin-top:1.25rem; border:1px solid var(--family-border); border-radius:.7rem; padding:.8rem; color:var(--family-ink-muted); font-size:.8rem; }
  @media (max-width:620px) { .ai-setup-actions { display:grid; } }
</style>
