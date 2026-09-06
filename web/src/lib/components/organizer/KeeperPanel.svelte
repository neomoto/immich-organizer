<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import {
    keeperCreateSession,
    isKeeperContextCapabilityRejection,
    keeperEnqueueContextualMessage,
    keeperEnqueueLegacyMessage,
    keeperEnqueueMessage,
    keeperEvents,
    keeperMessages,
    keeperResume,
    keeperRun,
    keeperSchedule,
    keeperSessions,
    keeperSessionRuns,
    keeperSetSchedule,
    keeperStop,
    type KeeperEvent,
    type KeeperMessage,
    type KeeperQueuedMessage,
    type KeeperRun,
    type KeeperSchedule,
    type KeeperSession,
  } from './api';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';

  let sessions = $state<KeeperSession[]>([]);
  let selectedSessionId = $state(familyKeeperStore.activeSessionId);
  let messages = $state<KeeperMessage[]>([]);
  let events = $state<KeeperEvent[]>([]);
  let runs = $state<KeeperRun[]>([]);
  let schedule = $state<KeeperSchedule | null>(null);
  let draft = $state(familyKeeperStore.draft);
  let newSessionTitle = $state('');
  let busy = $state(false);
  let loading = $state(true);
  let error = $state('');
  let notice = $state('');
  let pendingLegacyContent = $state('');
  let messageCursor = $state('');
  let eventCursor = $state('');
  let generation = 0;
  let mounted = false;
  let loadedOwnerRevision = familyKeeperStore.ownerRevision;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let controller: AbortController | undefined;

  let currentRun = $derived(runs[0]);
  let scheduleReport = $derived(
    messages.findLast(
      (message) =>
        message.role === 'assistant' && runs.some((run) => run.source === 'schedule' && run.id === message.run),
    )?.content,
  );

  function resetStream() {
    messageCursor = '';
    eventCursor = '';
    messages = [];
    events = [];
    runs = [];
  }

  function addMessages(next: KeeperMessage[]) {
    if (next.length === 0) {
      return;
    }
    const byId = new SvelteMap(messages.map((message) => [message.id, message]));
    for (const message of next) {
      byId.set(message.id, message);
    }
    messages = [...byId.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
    messageCursor = String(Math.max(...next.map((message) => Number(message.seq))));
  }

  function addEvents(next: KeeperEvent[]) {
    if (next.length === 0) {
      return;
    }
    const bySeq = new SvelteMap(events.map((event) => [String(event.seq), event]));
    for (const event of next) {
      bySeq.set(String(event.seq), event);
    }
    events = [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
    eventCursor = String(Math.max(...next.map((event) => Number(event.seq))));
  }

  async function refreshRun(runId: string, request = generation) {
    const signal = controller?.signal;
    try {
      const [nextRun, nextEvents, nextMessages] = await Promise.all([
        keeperRun(runId, signal),
        keeperEvents(runId, eventCursor || undefined, 100, signal),
        selectedSessionId
          ? keeperMessages(selectedSessionId, messageCursor || undefined, 100, signal)
          : Promise.resolve({ messages: [], nextCursor: null }),
      ]);
      if (request !== generation || !mounted) {
        return;
      }
      runs = [nextRun, ...runs.filter((run) => run.id !== nextRun.id)];
      addEvents(nextEvents.events);
      addMessages(nextMessages.messages);
    } catch (error_) {
      if (request === generation && mounted && !signal?.aborted) {
        error = String(error_);
      }
    }
  }

  function startPolling(runId: string) {
    if (pollTimer) {
      clearInterval(pollTimer);
    }
    pollTimer = setInterval(() => void refreshRun(runId), 2000);
  }

  async function selectSession(sessionId: string) {
    const request = ++generation;
    controller?.abort();
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    controller = new AbortController();
    resetStream();
    selectedSessionId = sessionId;
    familyKeeperStore.setActiveSession(sessionId);
    loading = true;
    error = '';
    try {
      const [nextMessages, nextRuns] = await Promise.all([
        keeperMessages(sessionId, undefined, 100, controller.signal),
        keeperSessionRuns(sessionId, undefined, 50, controller.signal),
      ]);
      if (request !== generation || !mounted) {
        return;
      }
      addMessages(nextMessages.messages);
      runs = nextRuns.runs;
      const run = runs[0];
      if (run) {
        const nextEvents = await keeperEvents(run.id, undefined, 100, controller.signal);
        if (request !== generation || !mounted) {
          return;
        }
        addEvents(nextEvents.events);
        startPolling(run.id);
      }
    } catch (error_) {
      if (request === generation && mounted && !controller.signal.aborted) {
        error = String(error_);
      }
    } finally {
      if (request === generation && mounted) {
        loading = false;
      }
    }
  }

  async function load() {
    const request = ++generation;
    controller?.abort();
    controller = new AbortController();
    loading = true;
    error = '';
    try {
      const [nextSessions, nextSchedule] = await Promise.all([
        keeperSessions(undefined, 50, controller.signal),
        keeperSchedule(controller.signal),
      ]);
      if (request !== generation || !mounted) {
        return;
      }
      sessions = nextSessions.sessions;
      schedule = nextSchedule;
      const selected =
        selectedSessionId && sessions.some((session) => session.id === selectedSessionId)
          ? selectedSessionId
          : sessions[0]?.id || '';
      if (selected) {
        await selectSession(selected);
      } else {
        resetStream();
      }
    } catch (error_) {
      if (request === generation && mounted && !controller.signal.aborted) {
        error = String(error_);
      }
    } finally {
      if (request === generation && mounted) {
        loading = false;
      }
    }
  }

  async function createSession() {
    if (busy) {
      return;
    }
    busy = true;
    error = '';
    try {
      const session = await keeperCreateSession(newSessionTitle.trim() || undefined, controller?.signal);
      sessions = [session, ...sessions];
      newSessionTitle = '';
      await selectSession(session.id);
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  async function submit() {
    const content = draft.trim();
    if (!content || busy) {
      return;
    }
    busy = true;
    error = '';
    notice = '';
    let contextAccepted = false;
    try {
      if (!selectedSessionId) {
        const session = await keeperCreateSession(undefined, controller?.signal);
        sessions = [session, ...sessions];
        selectedSessionId = session.id;
        familyKeeperStore.setActiveSession(session.id);
      }
      const context = familyKeeperStore.hasContext ? familyKeeperStore.context : undefined;
      const assetIds = context
        ? [
            ...new Set([
              ...(context.selectedAssetIds ?? []),
              ...(context.currentAssetId ? [context.currentAssetId] : []),
            ]),
          ]
        : [];
      let queued: KeeperQueuedMessage;
      if (context) {
        try {
          queued = await keeperEnqueueContextualMessage(
            selectedSessionId,
            { content, ...(assetIds.length > 0 && { assetIds }), context },
            controller?.signal,
          );
          familyKeeperStore.markContextAccepted();
          contextAccepted = true;
        } catch (error_) {
          if (!isKeeperContextCapabilityRejection(error_)) {
            throw error_;
          }
          if (assetIds.length === 0 && (context.album || context.search)) {
            pendingLegacyContent = content;
            notice =
              'This server cannot save album or search context yet. Choose “Send without context” to send this message on its own.';
            return;
          }
          queued = await keeperEnqueueLegacyMessage(
            selectedSessionId,
            { content, ...(assetIds.length > 0 && { assetIds }) },
            controller?.signal,
          );
          familyKeeperStore.markContextLegacy();
          notice =
            assetIds.length > 0
              ? 'Sent with the current photo IDs. This server cannot save the album or search context yet.'
              : 'Sent. This server cannot save page context yet.';
        }
      } else {
        queued = await keeperEnqueueMessage(selectedSessionId, content, controller?.signal);
      }
      addMessages([queued.message]);
      runs = [queued.run, ...runs.filter((run) => run.id !== queued.run.id)];
      events = [];
      eventCursor = '';
      draft = '';
      familyKeeperStore.setDraft('');
      if (!notice) {
        notice = contextAccepted
          ? 'Sent with the current library context. Keeper will keep working if you close this panel.'
          : 'Sent. Keeper will keep working if you close this panel.';
      }
      startPolling(queued.run.id);
      await refreshRun(queued.run.id);
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  async function sendLegacyWithoutContext() {
    const content = pendingLegacyContent.trim();
    if (!content || busy || !selectedSessionId) {
      return;
    }
    busy = true;
    error = '';
    try {
      const queued = await keeperEnqueueLegacyMessage(selectedSessionId, { content }, controller?.signal);
      familyKeeperStore.markContextLegacy();
      addMessages([queued.message]);
      runs = [queued.run, ...runs.filter((run) => run.id !== queued.run.id)];
      events = [];
      eventCursor = '';
      pendingLegacyContent = '';
      draft = '';
      familyKeeperStore.setDraft('');
      notice = 'Sent without album or search context. Keeper will keep working if you close this panel.';
      startPolling(queued.run.id);
      await refreshRun(queued.run.id);
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  async function stop() {
    if (!currentRun || busy) {
      return;
    }
    busy = true;
    try {
      runs = [await keeperStop(currentRun.id), ...runs.filter((run) => run.id !== currentRun?.id)];
      notice = 'Stop requested. Any action already in progress may finish.';
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  async function resume() {
    if (!currentRun || busy) {
      return;
    }
    busy = true;
    try {
      const resumed = await keeperResume(currentRun.id);
      runs = [resumed, ...runs.filter((run) => run.id !== resumed.id)];
      notice = 'Keeper continued from where it left off.';
      startPolling(resumed.id);
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  async function updateSchedule(enabled: boolean, hour: number) {
    if (busy) {
      return;
    }
    busy = true;
    try {
      schedule = await keeperSetSchedule({ enabled, hour, timeZone: schedule?.time_zone || undefined });
      notice = enabled
        ? `Daily housekeeping is scheduled for ${String(hour).padStart(2, '0')}:00 server local time.`
        : 'Daily housekeeping is paused.';
    } catch (error_) {
      error = String(error_);
    } finally {
      busy = false;
    }
  }

  function eventLabel(event: KeeperEvent): string {
    const data = event.data || {};
    const name = typeof data.name === 'string' ? data.name : 'library check';
    const text = typeof data.text === 'string' ? data.text : '';
    switch (event.type) {
      case 'assistant.message': {
        return text || 'Keeper replied';
      }
      case 'tool.started': {
        return `Keeper started ${name}`;
      }
      case 'tool.completed': {
        return `${name} finished`;
      }
      case 'tool.failed': {
        return `${name} could not finish. Try again later.`;
      }
      case 'tool.images_hydrated': {
        return `Looked at ${Number(data.count) || 0} authorized photo preview(s)`;
      }
      case 'analysis.queued': {
        return 'Photo review is queued; progress will appear here as it completes.';
      }
      case 'run.checkpoint': {
        return 'Keeper saved its progress.';
      }
      case 'run.waiting': {
        return data.quota ? 'Waiting for the daily model quota window.' : 'Waiting to retry a recoverable operation.';
      }
      case 'run.completed': {
        return 'Keeper task completed.';
      }
      case 'run.stopped': {
        return 'Keeper stopped this work.';
      }
      default: {
        return 'Keeper updated the library.';
      }
    }
  }

  $effect(() => {
    const ownerRevision = familyKeeperStore.ownerRevision;
    if (!mounted || ownerRevision === loadedOwnerRevision) {
      return;
    }
    loadedOwnerRevision = ownerRevision;
    selectedSessionId = familyKeeperStore.activeSessionId;
    draft = familyKeeperStore.draft;
    pendingLegacyContent = '';
    resetStream();
    sessions = [];
    schedule = null;
    error = '';
    controller?.abort();
    void load();
  });

  onMount(() => {
    mounted = true;
    loadedOwnerRevision = familyKeeperStore.ownerRevision;
    void load();
    return () => {
      mounted = false;
      generation++;
      controller?.abort();
      if (pollTimer) {
        clearInterval(pollTimer);
      }
    };
  });
</script>

<section class="rounded-xl border border-immich-primary/20 p-4" aria-label="Keeper">
  <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
    <div>
      <h2 class="text-xl font-semibold">Keeper</h2>
      <p class="text-sm opacity-70">
        A private conversation about your library. Keeper keeps your chat and ongoing work available as you move around.
      </p>
    </div>
    <button
      type="button"
      class="rounded-lg border border-immich-primary/30 px-3 py-2"
      onclick={() => void load()}
      disabled={busy || loading}>Refresh</button
    >
  </div>
  {#if error}<p role="alert" class="mb-4 rounded-lg bg-red-500/10 p-3">{error}</p>{/if}
  {#if notice}<p role="status" class="mb-4 rounded-lg bg-immich-primary/10 p-3">{notice}</p>{/if}
  {#if pendingLegacyContent}
    <div
      class="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-immich-primary/20 p-3"
      data-testid="keeper-legacy-context-choice"
    >
      <p class="m-0 text-sm">This message is ready to send without its album or search context.</p>
      <div class="flex gap-2">
        <button
          type="button"
          class="rounded-lg border border-immich-primary/30 px-3 py-2 text-sm"
          onclick={() => (pendingLegacyContent = '')}>Keep draft</button
        >
        <button
          type="button"
          class="rounded-lg bg-immich-primary px-3 py-2 text-sm text-white"
          onclick={() => void sendLegacyWithoutContext()}
          disabled={busy}>Send without context</button
        >
      </div>
    </div>
  {/if}
  <div class="grid gap-5 lg:grid-cols-[220px_1fr]">
    <aside aria-label="Keeper sessions" class="min-w-0">
      <h3 class="mb-2 font-medium">Sessions</h3>
      <div class="mb-3 flex gap-2">
        <input
          class="min-w-0 flex-1 rounded-sm border bg-transparent p-2 text-sm"
          aria-label="New session title"
          bind:value={newSessionTitle}
          maxlength="200"
          placeholder="New session"
        />
        <button
          type="button"
          class="rounded-sm border px-2"
          aria-label="Create Keeper session"
          onclick={() => void createSession()}
          disabled={busy}>+</button
        >
      </div>
      <div class="space-y-1">
        {#each sessions as session (session.id)}
          <button
            type="button"
            class={`w-full rounded-sm p-2 text-left text-sm ${selectedSessionId === session.id ? 'bg-immich-primary/10' : ''}`}
            aria-current={selectedSessionId === session.id ? 'page' : undefined}
            onclick={() => void selectSession(session.id)}>{session.title}</button
          >
        {:else}<p class="text-sm opacity-60">No sessions yet. Create one to start a persistent conversation.</p>{/each}
      </div>
    </aside>
    <div class="min-w-0">
      {#if !selectedSessionId}
        <p class="rounded-lg border border-dashed border-immich-primary/30 p-6 text-center opacity-70">
          Create a session to ask Keeper about your library.
        </p>
      {:else}
        <div
          class="mb-4 max-h-112 space-y-3 overflow-y-auto rounded-lg border border-immich-primary/20 p-3"
          aria-live="polite"
        >
          {#if loading}<p role="status">Loading Keeper history…</p>{/if}
          {#each messages as message (message.id)}
            <article class={`rounded-lg p-3 ${message.role === 'user' ? 'bg-immich-primary/10' : 'bg-gray-500/5'}`}>
              <p class="mb-1 text-xs font-medium uppercase opacity-60">
                {message.role === 'tool' ? 'Tool result' : message.role}
              </p>
              <p class="text-sm wrap-break-word whitespace-pre-wrap">{message.content}</p>
            </article>
          {:else}<p class="text-sm opacity-60">No messages yet.</p>{/each}
        </div>
        {#if familyKeeperStore.hasContext}
          {@const context = familyKeeperStore.context}
          <section
            class="mb-4 rounded-lg border border-immich-primary/20 p-3"
            aria-label="Current library context"
            data-testid="keeper-context"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="m-0 text-sm font-medium">Current library context</h3>
              {#if familyKeeperStore.contextDelivery === 'accepted'}
                <span class="text-xs text-immich-primary">Included with the last message</span>
              {:else if familyKeeperStore.contextDelivery === 'legacy'}
                <span class="text-xs opacity-70">Photo IDs sent; page context is not saved here yet</span>
              {/if}
            </div>
            <div class="mt-2 flex flex-wrap gap-2 text-xs opacity-75">
              {#if context.currentAssetId}<span class="rounded-full bg-immich-primary/10 px-2 py-1">Current photo</span
                >{/if}
              {#if context.selectedAssetIds?.length}<span class="rounded-full bg-immich-primary/10 px-2 py-1"
                  >{context.selectedAssetIds.length} selected photos</span
                >{/if}
              {#if context.album}<span class="rounded-full bg-immich-primary/10 px-2 py-1"
                  >Album: {context.album.title || 'selected album'}</span
                >{/if}
              {#if context.search?.query}<span class="max-w-full truncate rounded-full bg-immich-primary/10 px-2 py-1"
                  >Search: {context.search.query}</span
                >{/if}
            </div>
          </section>
        {/if}
        <form
          class="mb-4 flex gap-2"
          onsubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label class="sr-only" for="keeper-message">Message Keeper</label>
          <textarea
            id="keeper-message"
            class="min-h-16 min-w-0 flex-1 rounded-lg border bg-transparent p-3"
            bind:value={draft}
            oninput={(event) => familyKeeperStore.setDraft((event.currentTarget as HTMLTextAreaElement).value)}
            maxlength="32000"
            placeholder="Ask Keeper to inspect evidence or plan safe housekeeping…"
            disabled={busy}></textarea>
          <button
            type="submit"
            class="self-end rounded-lg bg-immich-primary px-4 py-2 text-white"
            disabled={busy || !draft.trim()}>Send</button
          >
        </form>
        {#if currentRun}
          <div class="mb-4 rounded-lg border border-immich-primary/20 p-3" aria-label="Keeper task status">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="font-medium">Current work: {currentRun.status}</p>
              <div class="flex gap-3">
                {#if ['queued', 'running', 'waiting'].includes(currentRun.status)}<button
                    type="button"
                    class="text-immich-primary"
                    onclick={() => void stop()}
                    disabled={busy}>Stop</button
                  >{/if}
                {#if ['stopped', 'failed', 'waiting'].includes(currentRun.status)}<button
                    type="button"
                    class="text-immich-primary"
                    onclick={() => void resume()}
                    disabled={busy}>Resume</button
                  >{/if}
              </div>
            </div>
            {#if currentRun.blocked_reason === 'quota'}<p role="status" class="mt-2 text-sm">
                Keeper is waiting for today’s review limit and will try again. You can leave this panel open or closed.
              </p>{/if}
            {#if currentRun.error}<p role="alert" class="mt-2 text-sm">
                Keeper could not finish this request. Try again later.
              </p>{/if}
            <p class="mt-2 text-xs opacity-70">
              Handled {currentRun.total_turns} conversation step(s), completed {currentRun.total_tool_calls} Keeper action(s),
              and changed {currentRun.total_mutations} photo(s).
            </p>
          </div>
        {/if}
        <details class="mb-4 rounded-lg border border-immich-primary/20 p-3" open>
          <summary class="cursor-pointer font-medium">Library updates</summary>
          <div class="mt-2 space-y-2 text-sm">
            {#each events as event (event.seq)}<p>
                <span class="opacity-60">{new Date(event.created_at).toLocaleTimeString()}</span> · {eventLabel(event)}
              </p>{:else}<p class="opacity-60">No updates yet.</p>{/each}
          </div>
        </details>
        {#if schedule}
          <div class="rounded-lg border border-immich-primary/20 p-3" role="region" aria-label="Keeper schedule">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 class="font-medium">Daily housekeeping</h3>
                <p class="text-sm opacity-70">Runs in your server’s local time and continues in the background.</p>
              </div>
              <label class="flex items-center gap-2 text-sm"
                ><span>Enable</span><input
                  type="checkbox"
                  checked={schedule.enabled}
                  disabled={busy}
                  onchange={(event) => void updateSchedule(event.currentTarget.checked, schedule?.hour ?? 3)}
                /></label
              >
            </div>
            <label class="mt-3 flex max-w-xs items-center justify-between gap-3 text-sm"
              >Start hour (server local time)<input
                class="w-20 rounded-sm border bg-transparent p-2"
                type="number"
                min="0"
                max="23"
                value={schedule.hour}
                disabled={busy}
                onchange={(event) => void updateSchedule(schedule?.enabled ?? false, Number(event.currentTarget.value))}
              /></label
            >
            <p class="mt-2 text-xs opacity-70">
              Next run: {schedule.next_at ? new Date(schedule.next_at).toLocaleString() : 'not scheduled'} · Last run: {schedule.last_run_at
                ? new Date(schedule.last_run_at).toLocaleString()
                : 'none'}
            </p>
            {#if scheduleReport}<p class="mt-2 text-sm">Latest report: {scheduleReport}</p>{/if}
            {#if schedule.last_error}<p role="alert" class="mt-2 text-sm">
                Last schedule error: {schedule.last_error}
              </p>{/if}
          </div>
        {/if}
      {/if}
    </div>
  </div>
</section>
