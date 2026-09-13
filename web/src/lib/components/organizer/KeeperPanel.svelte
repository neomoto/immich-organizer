<script lang="ts">
  import { onMount } from 'svelte';
  import {
    organizer,
    organizerAcceptSuggestion,
    organizerActivityPage,
    organizerCreateTask,
    organizerDismissSuggestion,
    organizerPauseTask,
    organizerRetryTask,
    organizerResumeTask,
    organizerTaskStop,
    organizerSuggestions,
    organizerTask,
    organizerTaskAssets,
    isKeeperContextCapabilityRejection,
    keeperCreateSession,
    keeperEnqueueContextualMessage,
    keeperEnqueueLegacyMessage,
    keeperEnqueueMessage,
    keeperEvents,
    keeperMessages,
    keeperResume,
    keeperSchedule,
    keeperSessions,
    keeperSessionRuns,
    keeperSetSchedule,
    keeperStop,
    OrganizerRequestError,
    type ActivityItem,
    type KeeperEvent,
    type KeeperMessage,
    type KeeperRun,
    type KeeperSession,
    type OrganizerStatus,
    type OrganizerTask,
    type KeeperOperation,
    type KeeperScope,
    type Suggestion,
  } from './api';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';

  type Tab = 'Inbox' | 'Tasks' | 'Review' | 'Settings';
  type TaskFilter = 'Active' | 'Scheduled' | 'Completed';
  const tabs: Tab[] = ['Inbox', 'Tasks', 'Review', 'Settings'];


  const operations: Array<{ value: KeeperOperation; label: string; description: string; comingSoon?: boolean }> = [
    {
      value: 'analyze_photos',
      label: 'Analyze photos',
      description: 'Find captions, text, objects, dates, and places.',
    },
    {
      value: 'group_events',
      label: 'Group events',
      description: 'Find private event groups with approximate dates.',
      comingSoon: true,
    },
    {
      value: 'check_dates_places',
      label: 'Check dates and places',
      description: 'Suggest corrections when evidence supports them.',
    },
    {
      value: 'find_duplicates',
      label: 'Find duplicate candidates',
      description: 'Find similar photos for your review.',
      comingSoon: true,
    },
    {
      value: 'cleanup_candidates',
      label: 'Find cleanup candidates',
      description: 'Collect reviewable cleanup suggestions.',
      comingSoon: true,
    },
    {
      value: 'reprocess_findings',
      label: 'Reprocess findings',
      description: 'Revisit selected findings with current settings.',
    },
  ];
  let activity = $state<ActivityItem[]>([]);
  let tasks = $state<OrganizerTask[]>([]);
  let suggestions = $state<Suggestion[]>([]);
  let tab = $state<Tab>('Inbox');
  let taskFilter = $state<TaskFilter>('Active');
  let selectedTaskId = $state('');
  let selectedTask = $state<OrganizerTask | null>(null);
  let taskAssets = $state<Array<{ assetId: string; state: string; error?: string | null }>>([]);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let notice = $state('');
  let settings = $state<OrganizerStatus | null>(null);
  let legacyMode = $state(false);
  let needsConnect = $state(false);
  let legacySessions = $state<KeeperSession[]>([]);
  let legacySessionId = $state('');
  let legacyRun = $state<KeeperRun | null>(null);
  let legacySchedule = $state<{ enabled: boolean; hour: number; time_zone: string } | null>(null);
  let legacyDraft = $state('');
  let legacyMessages = $state<KeeperMessage[]>([]);
  let legacyEvents = $state<KeeperEvent[]>([]);
  let legacyLoadedSession = $state('');
  let legacyLoadedRun = $state('');
  let pendingLegacy = $state('');
  let legacyNotice = $state('');
  let legacyGeneration = 0;
  let loadGeneration = 0;
  let incomingEnabled = $state(false);
  let privateEvents = $state(false);
  let backgroundProcessing = $state(true);
  let suggestDates = $state(true);
  let suggestPlaces = $state(true);
  let suggestDescriptions = $state(true);
  let suggestCleanup = $state(true);
  let permittedFrom = $state('00:00');
  let permittedTo = $state('23:59');
  let taskForm = $state({
    operation: 'analyze_photos' as KeeperOperation,
    scope: 'entire_library' as KeeperScope['kind'],
    albumId: '',
    from: '',
    to: '',
    assetIds: '',
    revisit: false,
    dates: true,
    places: true,
    descriptions: true,
    timing: 'now' as 'now' | 'once_later' | 'repeat_schedule',
    at: '',
  });

  const operation = $derived(operations.find((item) => item.value === taskForm.operation));
  const activeTasks = $derived(
    tasks.filter((task) => ['queued', 'running', 'waiting', 'paused'].includes(task.status)),
  );
  const scheduledTasks = $derived(
    tasks.filter((task) => task.timing?.mode === 'once_later' || task.timing?.mode === 'repeat_schedule'),
  );
  const completedTasks = $derived(tasks.filter((task) => ['complete', 'failed', 'stopped'].includes(task.status)));
  const visibleTasks = $derived(
    taskFilter === 'Active' ? activeTasks : taskFilter === 'Scheduled' ? scheduledTasks : completedTasks,
  );
  const attentionTasks = $derived(tasks.filter((task) => task.status === 'failed' || task.status === 'waiting'));
  // Only suggestions are reviewable; waiting or failed tasks are Inbox
  // attention, not Review items.
  const reviewCount = $derived(suggestions.length);
  const incomingActive = $derived(incomingEnabled && settings?.settings.enabled !== false);

  function labelForOperation(value?: string) {
    return operations.find((item) => item.value === value)?.label || 'Keeper task';
  }

  function isConnectRequiredError(value: unknown): value is OrganizerRequestError {
    return value instanceof OrganizerRequestError && value.status === 409 && /connect organize first/i.test(value.message);
  }

  function isUnsupportedRoutesError(value: unknown): value is OrganizerRequestError {
    return value instanceof OrganizerRequestError && value.status === 404;
  }

  function lastLegacySeq(records: Array<{ seq: string | number }>) {
    const last = records.at(-1);
    return last === undefined ? undefined : String(last.seq);
  }

  function statusLabel(status: string) {
    switch (status) {
      case 'queued':
        return 'Queued';
      case 'running':
        return 'Analyzing';
      case 'waiting':
        return 'Waiting for processing window or quota';
      case 'paused':
        return 'Paused';
      case 'complete':
        return 'Completed';
      case 'failed':
        return 'Needs attention';
      case 'stopped':
        return 'Stopped';
      default:
        return status;
    }
  }

  function progress(task: OrganizerTask) {
    const known = task.counts?.discovered || task.discovered || task.requested;
    if (!known) return null;
    return Math.min(100, Math.round(((task.counts?.analyzed || task.analyzed || 0) / known) * 100));
  }

  function formatDate(value?: string | null) {
    return value ? new Date(value).toLocaleString() : '—';
  }

  async function loadLegacy() {
    loading = true;
    const generation = ++legacyGeneration;
    try {
      const [sessionPage, nextSchedule] = await Promise.all([keeperSessions(undefined, 50), keeperSchedule()]);
      if (generation !== legacyGeneration) return;
      legacySessions = sessionPage.sessions;
      legacySchedule = nextSchedule;
      const keepCurrent = legacySessionId && legacySessions.some((session) => session.id === legacySessionId);
      const saved = legacySessions.find((session) => session.id === familyKeeperStore.activeSessionId);
      const preferred = keepCurrent ? legacySessionId : saved?.id || legacySessions[0]?.id || '';
      if (!preferred) {
        legacySessionId = '';
        legacyMessages = [];
        legacyRun = null;
        legacyEvents = [];
        legacyLoadedSession = '';
        legacyLoadedRun = '';
        return;
      }
      legacySessionId = preferred;
      await loadLegacyContent(preferred, false, generation);
    } catch (error_) {
      if (generation === legacyGeneration) error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      if (generation === legacyGeneration) loading = false;
    }
  }

  function selectLegacySession(sessionId: string) {
    if (legacySessionId === sessionId) return;
    legacySessionId = sessionId;
    familyKeeperStore.setActiveSession(sessionId);
    legacyMessages = [];
    legacyRun = null;
    legacyEvents = [];
    legacyLoadedSession = '';
    legacyLoadedRun = '';
    void loadLegacyContent(sessionId, false);
  }

  /** Loads one session's messages, latest run, and run events. Polling passes
   * `accumulate` so pages already seen are kept and only newer rows append;
   * superseded responses (a newer selection or reload) are dropped. */
  async function loadLegacyContent(sessionId: string, accumulate: boolean, parentGeneration?: number) {
    const generation = parentGeneration ?? ++legacyGeneration;
    const maxPages = 10;
    try {
      const sameSession = accumulate && legacyLoadedSession === sessionId;
      const runPage = await keeperSessionRuns(sessionId);
      if (generation !== legacyGeneration) return;
      const nextRun = runPage.runs[0] || null;
      const sameRun = sameSession && !!nextRun && legacyLoadedRun === nextRun.id;
      const messages: KeeperMessage[] = [];
      let messageCursor = sameSession ? lastLegacySeq(legacyMessages) : undefined;
      for (let page = 0; page < maxPages; page += 1) {
        const messagePage = await keeperMessages(sessionId, messageCursor, 100);
        if (generation !== legacyGeneration) return;
        messages.push(...messagePage.messages);
        if (!messagePage.nextCursor) break;
        messageCursor = messagePage.nextCursor;
      }
      legacyMessages = sameSession ? [...legacyMessages, ...messages] : messages;
      legacyLoadedSession = sessionId;
      legacyRun = nextRun;
      const events: KeeperEvent[] = [];
      if (nextRun) {
        let eventCursor = sameRun ? lastLegacySeq(legacyEvents) : undefined;
        for (let page = 0; page < maxPages; page += 1) {
          const eventPage = await keeperEvents(nextRun.id, eventCursor, 100);
          if (generation !== legacyGeneration) return;
          events.push(...eventPage.events);
          if (!eventPage.nextCursor) break;
          eventCursor = eventPage.nextCursor;
        }
      }
      legacyEvents = sameRun ? [...legacyEvents, ...events] : events;
      legacyLoadedRun = nextRun?.id || '';
    } catch (error_) {
      if (generation === legacyGeneration) error = error_ instanceof Error ? error_.message : String(error_);
    }
  }

  async function ensureLegacySession() {
    if (legacySessionId) return legacySessionId;
    const session = await keeperCreateSession();
    legacySessions = [session, ...legacySessions];
    legacySessionId = session.id;
    legacyLoadedSession = '';
    legacyLoadedRun = '';
    familyKeeperStore.setActiveSession(session.id);
    return session.id;
  }

  async function submitLegacy() {
    const content = legacyDraft.trim();
    if (!content || busy) return;
    busy = true;
    error = '';
    const signal = new AbortController().signal;
    try {
      const sessionId = await ensureLegacySession();
      const context = familyKeeperStore.hasContext ? familyKeeperStore.context : undefined;
      const assetIds = context ? [...new Set([...(context.selectedAssetIds || []), ...(context.currentAssetId ? [context.currentAssetId] : [])])] : [];
      let queued;
      try {
        queued = context
          ? await keeperEnqueueContextualMessage(sessionId, { content, assetIds, context }, signal)
          : await keeperEnqueueMessage(sessionId, content, signal);
        if (context) familyKeeperStore.markContextAccepted();
      } catch (error_) {
        if (!isKeeperContextCapabilityRejection(error_)) throw error_;
        if (assetIds.length === 0 && context && (context.album || context.search)) {
          pendingLegacy = content;
          return;
        }
        queued = await keeperEnqueueLegacyMessage(sessionId, { content, ...(assetIds.length > 0 && { assetIds }) }, signal);
        familyKeeperStore.markContextLegacy();
      }
      legacyMessages = [...legacyMessages, queued.message];
      legacyRun = queued.run;
      legacyLoadedRun = queued.run.id;
      legacyDraft = '';
      familyKeeperStore.setDraft('');
      legacyNotice = context ? 'Sent with the current library context.' : 'Sent. Keeper will keep working if you close this panel.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function sendLegacyWithoutContext() {
    if (!pendingLegacy || busy) return;
    busy = true;
    const signal = new AbortController().signal;
    try {
      const sessionId = await ensureLegacySession();
      const queued = await keeperEnqueueLegacyMessage(sessionId, { content: pendingLegacy }, signal);
      legacyMessages = [...legacyMessages, queued.message];
      legacyRun = queued.run;
      legacyLoadedRun = queued.run.id;
      pendingLegacy = '';
      legacyDraft = '';
      familyKeeperStore.setDraft('');
      legacyNotice = 'Sent without album or search context. Keeper will keep working if you close this panel.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function legacyTaskAction(action: 'stop' | 'resume') {
    if (!legacyRun || busy) return;
    busy = true;
    try {
      legacyRun = action === 'stop' ? await keeperStop(legacyRun.id) : await keeperResume(legacyRun.id);
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function updateLegacySchedule(enabled: boolean, hour: number) {
    if (busy) return;
    busy = true;
    try {
      legacySchedule = await keeperSetSchedule({ enabled, hour, timeZone: legacySchedule?.time_zone || undefined });
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function load() {
    loading = true;
    error = '';
    const generation = ++loadGeneration;
    try {
      const nextStatus = await organizer<OrganizerStatus>('/status', undefined, 'GET');
      if (generation !== loadGeneration) return;
      if (nextStatus.connected === false) {
        needsConnect = true;
        return;
      }
      const nextSuggestions = await organizerSuggestions({ status: 'pending', limit: 100 });
      if (generation !== loadGeneration) return;
      suggestions = nextSuggestions.suggestions;
      const collected: ActivityItem[] = [];
      let activityCursor: string | undefined;
      // Follow activity pages so the task collection is complete instead of
      // stopping at the first 100 mixed rows.
      for (let pages = 0; pages < 10; pages += 1) {
        const activityPage = await organizerActivityPage(activityCursor, 100);
        if (generation !== loadGeneration) return;
        collected.push(...activityPage.items);
        if (!activityPage.nextCursor) break;
        activityCursor = activityPage.nextCursor;
      }
      activity = collected;
      tasks = collected
        .filter((item): item is Extract<ActivityItem, { kind: 'task' }> => item.kind === 'task')
        .map((item) => item.task);
      settings = nextStatus;
      applySettings(nextStatus.settings);
      needsConnect = false;
      legacyMode = false;
      if (!selectedTaskId && tasks[0]) await selectTask(tasks[0].id);
      else await refreshSelectedTask();
    } catch (error_) {
      if (generation !== loadGeneration) return;
      if (isConnectRequiredError(error_)) {
        needsConnect = true;
        error = '';
        return;
      }
      if (isUnsupportedRoutesError(error_)) {
        // Older workers predate the family activity/task routes. Keep their
        // existing durable session surface usable until the worker is upgraded.
        needsConnect = false;
        legacyMode = true;
        error = '';
        void loadLegacy();
        return;
      }
      // Transient worker/network failures keep the structured UI with an error state.
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      if (generation === loadGeneration) loading = false;
    }
  }

  async function connectLibrary() {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await organizer('/connect', {}, 'POST');
      needsConnect = false;
      notice = 'Library connected. Keeper is ready.';
      await load();
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function selectTask(taskId: string) {
    selectedTaskId = taskId;
    await refreshSelectedTask();
  }

  async function refreshSelectedTask() {
    if (!selectedTaskId) return;
    try {
      const [task, page] = await Promise.all([
        organizerTask(selectedTaskId),
        organizerTaskAssets(selectedTaskId, undefined, 40),
      ]);
      selectedTask = task;
      taskAssets = page.items;
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    }
  }

  function scopeFromForm(): KeeperScope | null {
    if (taskForm.scope === 'album') return taskForm.albumId ? { kind: 'album', albumId: taskForm.albumId } : null;
    if (taskForm.scope === 'date_range')
      return taskForm.from && taskForm.to ? { kind: 'date_range', from: taskForm.from, to: taskForm.to } : null;
    if (taskForm.scope === 'selection' || taskForm.scope === 'current_selection') {
      const assetIds = taskForm.assetIds.split(/[\s,]+/u).filter(Boolean);
      if (taskForm.scope === 'current_selection' && assetIds.length === 0) {
        assetIds.push(...(familyKeeperStore.context.selectedAssetIds || []));
        if (assetIds.length === 0 && familyKeeperStore.context.currentAssetId)
          assetIds.push(familyKeeperStore.context.currentAssetId);
      }
      return assetIds.length ? { kind: taskForm.scope, assetIds } : null;
    }
    return { kind: taskForm.scope as 'unprocessed' | 'entire_library' };
  }

  async function startTask() {
    const scope = scopeFromForm();
    if (!scope) {
      error = 'Choose a complete scope before starting the task.';
      return;
    }
    busy = true;
    error = '';
    notice = '';
    try {
      const task = await organizerCreateTask({
        operation: taskForm.operation,
        scope,
        options: {
          revisit: taskForm.revisit,
          dates: taskForm.dates,
          places: taskForm.places,
          descriptions: taskForm.descriptions,
          createPrivateEvents: privateEvents,
        },
        timing: { mode: taskForm.timing, ...(taskForm.at && { at: taskForm.at }) },
      });
      tasks = [task, ...tasks.filter((item) => item.id !== task.id)];
      selectedTaskId = task.id;
      selectedTask = task;
      tab = 'Tasks';
      notice = `${labelForOperation(task.operation)} started with a fixed scope. You can keep browsing while it works.`;
      await selectTask(task.id);
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function taskAction(task: OrganizerTask, action: 'pause' | 'resume' | 'retry' | 'stop') {
    busy = true;
    error = '';
    try {
      const next =
        action === 'pause'
          ? await organizerPauseTask(task.id)
          : action === 'resume'
            ? await organizerResumeTask(task.id)
            : action === 'stop'
              ? await organizerTaskStop(task.id)
              : await organizerRetryTask(task.id);
      tasks = [next, ...tasks.filter((item) => item.id !== next.id)];
      selectedTask = next;
      notice =
        action === 'pause'
          ? 'Task paused.'
          : action === 'resume'
            ? 'Task resumed.'
            : action === 'stop'
              ? 'Task stopped. It stays stopped until you choose to run more work.'
              : 'Failed items queued again.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function review(suggestion: Suggestion, action: 'accept' | 'dismiss') {
    busy = true;
    error = '';
    try {
      const body = {
        expectedRevision: suggestion.assetRevision,
        expectedEvidenceRevision: suggestion.evidenceRevision,
        ...(action === 'accept' && { reviewed: true }),
      };
      if (action === 'accept') await organizerAcceptSuggestion(suggestion.id, body);
      else await organizerDismissSuggestion(suggestion.id, body);
      suggestions = suggestions.filter((item) => item.id !== suggestion.id);
      notice =
        action === 'accept'
          ? 'Applied the reviewed change.'
          : 'Suggestion dismissed. It stays dismissed until evidence changes.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  function applySettings(next: Record<string, boolean | number | string>) {
    incomingEnabled = next.incomingEnabled === true;
    backgroundProcessing = next.enabled !== false;
    privateEvents = next.privateEvents === true;
    suggestDates = next.suggestDates !== false;
    suggestPlaces = next.suggestPlaces !== false;
    suggestDescriptions = next.suggestDescriptions !== false;
    suggestCleanup = next.suggestCleanup !== false;
    if (typeof next.permittedFrom === 'string') permittedFrom = next.permittedFrom;
    if (typeof next.permittedTo === 'string') permittedTo = next.permittedTo;
  }

  async function updateSettings(patch: Record<string, unknown>, message: string) {
    busy = true;
    error = '';
    try {
      const response = await organizer<{ settings: Record<string, boolean | number | string> }>(
        '/settings',
        patch,
        'PUT',
      );
      if (settings) settings = { ...settings, settings: response.settings };
      applySettings(response.settings);
      notice = message;
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  function setTab(next: Tab) {
    tab = next;
    if (next === 'Review' && suggestions.length === 0) void load();
  }

  onMount(() => {
    const requestedSection = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('section')?.toLowerCase() : '';
    if (requestedSection === 'tasks') tab = 'Tasks';
    if (requestedSection === 'review') tab = 'Review';
    if (requestedSection === 'settings') tab = 'Settings';
    legacyDraft = familyKeeperStore.draft;
    if (familyKeeperStore.context.selectedAssetIds?.length || familyKeeperStore.context.currentAssetId) {
      taskForm.scope = 'current_selection';
    }
    void load();
    const timer = setInterval(() => {
      if (legacyMode) {
        // Legacy polling appends newer messages/events without disturbing the
        // selected session.
        if (legacySessionId) void loadLegacyContent(legacySessionId, true);
        return;
      }
      if (tab === 'Tasks' || tab === 'Inbox') void load();
    }, 8000);
    return () => clearInterval(timer);
  });
</script>

<section class="keeper-workspace" aria-label="Keeper">
  <header class="keeper-workspace__heading">
    <div>
      <p class="keeper-kicker">Quiet library care</p>
      <h2>Keeper</h2>
      <p>Reviewable photo work runs in the background. Search and browsing stay available while it works.</p>
    </div>
    <div class="keeper-heading-actions">
      {#if reviewCount > 0}<span class="keeper-attention-badge" aria-label={`${reviewCount} items need attention`}
          >{reviewCount} to review</span
        >{/if}<button
        type="button"
        class="keeper-button keeper-button--quiet"
        onclick={() => void load()}
        disabled={loading}>Refresh</button
      >
    </div>
  </header>
  {#if needsConnect && !legacyMode}
    <section class="keeper-connect" aria-labelledby="keeper-connect-heading">
      <p class="keeper-kicker">One-time setup</p>
      <h3 id="keeper-connect-heading">Connect your library</h3>
      <p class="keeper-muted">
        Keeper sends previews to the configured vision provider. Your existing Immich login controls access. Start
        with a pilot before enabling automatic changes.
      </p>
      <button type="button" class="keeper-button" onclick={() => void connectLibrary()} disabled={busy}
        >Connect Organize</button
      >
    </section>
  {:else}
  <nav class="keeper-tabs" aria-label="Keeper sections">
    {#each tabs as item (item)}<button
        type="button"
        class:keeper-tab--active={tab === item}
        aria-current={tab === item ? 'page' : undefined}
        onclick={() => setTab(item)}
        >{item}{item === 'Review' && reviewCount > 0 ? ` (${reviewCount})` : ''}</button
      >{/each}
  </nav>
  {#if error}<p class="keeper-feedback keeper-feedback--error" role="alert">{error}</p>{/if}
  {#if notice}<p class="keeper-feedback" role="status">{notice}</p>{/if}
  {#if loading && activity.length === 0}<p class="keeper-feedback" role="status">Loading Keeper…</p>{/if}

  {#if legacyMode}
    <section class="keeper-legacy" aria-label="Keeper legacy compatibility">
      <p class="keeper-muted">Your saved Keeper sessions are available while the structured photo workspace is being enabled.</p>
      <div class="keeper-legacy-grid">
        <aside aria-label="Keeper sessions"><h3>Sessions</h3>{#each legacySessions as session (session.id)}<button type="button" class:keeper-legacy-selected={legacySessionId === session.id} onclick={() => selectLegacySession(session.id)}>{session.title}</button>{:else}<p class="keeper-muted">No saved sessions yet.</p>{/each}</aside>
        <div>
          {#if pendingLegacy}<div class="keeper-feedback" data-testid="keeper-legacy-context-choice"><p>This message is ready to send without its album or search context.</p><button type="button" onclick={() => (pendingLegacy = '')}>Keep draft</button><button type="button" onclick={() => void sendLegacyWithoutContext()}>Send without context</button></div>{/if}
          {#if legacyNotice}<p class="keeper-feedback" role="status">{legacyNotice}</p>{/if}
          <div class="keeper-legacy-messages" aria-live="polite">{#each legacyMessages as message (message.id)}<p><strong>{message.role}</strong> {message.content}</p>{:else}<p class="keeper-muted">No messages yet.</p>{/each}</div>
          <form class="keeper-legacy-compose" onsubmit={(event) => { event.preventDefault(); void submitLegacy(); }}><label for="keeper-message">Message Keeper</label><textarea id="keeper-message" bind:value={legacyDraft} disabled={busy} oninput={(event) => familyKeeperStore.setDraft(event.currentTarget.value)}></textarea><button type="submit" disabled={busy || !legacyDraft.trim()}>Send</button></form>
          {#if legacyRun}<section class="keeper-legacy-status" aria-label="Keeper task status"><strong>Current work: {legacyRun.status}</strong>{#if legacyRun.blocked_reason === 'quota'}<p>Keeper is waiting for today’s review limit and will try again.</p>{/if}{#if legacyRun.error}<p role="alert">Keeper could not finish this request.</p>{/if}<p>{#each legacyEvents as event (event.seq)}{event.type === 'run.checkpoint' ? 'Keeper saved its progress.' : ''}{/each}</p><div>{#if ['queued', 'running', 'waiting'].includes(legacyRun.status)}<button type="button" onclick={() => void legacyTaskAction('stop')}>Stop</button>{/if}{#if ['stopped', 'failed', 'waiting'].includes(legacyRun.status)}<button type="button" onclick={() => void legacyTaskAction('resume')}>Resume</button>{/if}</div></section>{/if}
          {#if legacySchedule}<div class="keeper-legacy-schedule" role="region" aria-label="Keeper schedule"><label>Enable<input type="checkbox" checked={legacySchedule.enabled} onchange={(event) => void updateLegacySchedule(event.currentTarget.checked, legacySchedule?.hour ?? 3)} /></label><label>Start hour (server local time)<input type="number" min="0" max="23" value={legacySchedule.hour} onchange={(event) => void updateLegacySchedule(legacySchedule?.enabled ?? false, Number(event.currentTarget.value))} /></label></div>{/if}
        </div>
      </div>
    </section>
  {:else if tab === 'Inbox'}
    <section class="keeper-section" aria-labelledby="keeper-inbox-heading">
      <div class="keeper-section-heading">
        <div>
          <p class="keeper-kicker">Needs a look</p>
          <h3 id="keeper-inbox-heading">Inbox</h3>
        </div>
        <button type="button" class="keeper-link-button" onclick={() => setTab('Tasks')}>View tasks</button>
      </div>
      {#if suggestions.length > 0 || attentionTasks.length > 0}
        <div class="keeper-card-grid">
          {#each suggestions.slice(0, 6) as suggestion (suggestion.id)}<article
              class="keeper-card keeper-card--attention"
            >
              <div class="keeper-card__meta"><span>Proposal</span><span>{suggestion.kind}</span></div>
              <h4>
                {suggestion.kind === 'date'
                  ? 'Possible date correction'
                  : suggestion.kind === 'location'
                    ? 'Possible place correction'
                    : 'Possible photo improvement'}
              </h4>
              <p>One photo has evidence ready for review. The original value stays protected until you choose.</p>
              <div class="keeper-card__actions">
                <button type="button" class="keeper-button" onclick={() => setTab('Review')}>Open review</button><a
                  class="keeper-link-button"
                  href={`/photos/${suggestion.assetId}`}>Open photo</a
                >
              </div>
            </article>{/each}
          {#each attentionTasks.slice(0, 4) as task (task.id)}<article class="keeper-card">
              <div class="keeper-card__meta"><span>Task</span><span>{statusLabel(task.status)}</span></div>
              <h4>{labelForOperation(task.operation)}</h4>
              <p>
                {task.status === 'waiting'
                  ? task.waitReason || 'Waiting for a permitted processing window or quota.'
                  : task.error || 'Some photos need another attempt.'}
              </p>
              <div class="keeper-card__actions">
                <button
                  type="button"
                  class="keeper-button"
                  onclick={() => {
                    selectedTaskId = task.id;
                    setTab('Tasks');
                    void selectTask(task.id);
                  }}>Open task</button
                >
              </div>
            </article>{/each}
        </div>
      {:else}<section class="keeper-empty-state">
          <strong>You’re caught up</strong>
          <p>New proposals and completed work will appear here as grouped results.</p>
          <button type="button" class="keeper-button" onclick={() => setTab('Tasks')}>Run a task</button>
        </section>{/if}
      <div class="keeper-section-heading keeper-section-heading--recent">
        <div>
          <p class="keeper-kicker">What changed</p>
          <h3>Recent results</h3>
        </div>
      </div>
      <div class="keeper-result-list">
        {#each activity.slice(0, 8) as item (item.id)}{#if item.kind === 'task'}<button
              type="button"
              class="keeper-result-row"
              onclick={() => {
                selectedTaskId = item.task.id;
                setTab('Tasks');
                void selectTask(item.task.id);
              }}
              ><span>{labelForOperation(item.task.operation)}</span><span
                >{statusLabel(item.task.status)} · {formatDate(item.task.updatedAt)}</span
              ></button
            >{:else if item.kind === 'suggestion'}<button
              type="button"
              class="keeper-result-row"
              onclick={() => setTab('Review')}
              ><span>Photo proposal</span><span>Needs review · {formatDate(item.suggestion.updatedAt)}</span></button
            >{:else}<a class="keeper-result-row" href={`/photos/${item.assetId}`}
              ><span>Reviewed photo change</span><span>{item.status} · {formatDate(item.createdAt)}</span></a
            >{/if}{:else}<p class="keeper-muted">No recent results yet.</p>{/each}
      </div>
    </section>
  {:else if tab === 'Tasks'}
    <section class="keeper-section" aria-labelledby="keeper-tasks-heading">
      <div class="keeper-section-heading">
        <div>
          <p class="keeper-kicker">Background work</p>
          <h3 id="keeper-tasks-heading">Tasks</h3>
        </div>
        <button
          type="button"
          class="keeper-button"
          onclick={() => {
            tab = 'Inbox';
          }}>Run a task</button
        >
      </div>
      <details class="keeper-task-form" open>
        <summary>Run a structured task</summary>
        <div class="keeper-form-grid">
          <label
            >Operation
            <select bind:value={taskForm.operation}>
              {#each operations as item (item.value)}<option value={item.value} disabled={item.comingSoon}>{item.label}{item.comingSoon ? ' · coming soon' : ''}</option>{/each}
            </select>
          </label>
          <label
            >Scope
            <select bind:value={taskForm.scope}>
              <option value="current_selection">Current selection</option>
              <option value="album">Album</option>
              <option value="date_range">Date range</option>
              <option value="unprocessed">Unprocessed photos</option>
              <option value="entire_library">Entire library</option>
            </select>
          </label>
          {#if taskForm.scope === 'album'}<label
              >Album ID<input bind:value={taskForm.albumId} placeholder="Album ID" /></label
            >{/if}
          {#if taskForm.scope === 'date_range'}<label>From<input type="date" bind:value={taskForm.from} /></label><label
              >To<input type="date" bind:value={taskForm.to} /></label
            >{/if}
          {#if taskForm.scope === 'current_selection'}<p class="keeper-form-note">
              The current photo selection is captured when you start. Open Keeper from a selection to use it.
            </p>{/if}
          {#if taskForm.scope === 'selection' || taskForm.scope === 'current_selection'}<label class="keeper-form-wide"
              >Photo IDs<input
                bind:value={taskForm.assetIds}
                placeholder="Paste photo IDs separated by spaces"
              /></label
            >{/if}
          <label
            >When
            <select bind:value={taskForm.timing}
              ><option value="now">Now</option><option value="once_later">Once later</option><option
                value="repeat_schedule">Repeat schedule</option
              ></select
            >
          </label>
          {#if taskForm.timing !== 'now'}<label>Start at<input type="datetime-local" bind:value={taskForm.at} /></label
            >{/if}
        </div>
        <p class="keeper-form-description">{operation?.description}</p>
        <div class="keeper-form-options">
          <label><input type="checkbox" bind:checked={taskForm.dates} /> Dates</label><label
            ><input type="checkbox" bind:checked={taskForm.places} /> Places</label
          ><label><input type="checkbox" bind:checked={taskForm.descriptions} /> Descriptions</label><label
            ><input type="checkbox" bind:checked={taskForm.revisit} /> Revisit processed photos</label
          >
        </div>
        <div class="keeper-form-summary">
          <strong>Before starting</strong><span
            >{labelForOperation(taskForm.operation)} · {taskForm.scope.replaceAll('_', ' ')} · {taskForm.timing ===
            'now'
              ? 'starts now'
              : 'scheduled'}</span
          ><small
            >Expected outputs are proposals and private findings. Existing dates, places, descriptions, tags, albums,
            and sharing remain unchanged until review or direct action.</small
          >
        </div>
        <button type="button" class="keeper-button" onclick={() => void startTask()} disabled={busy}>Start task</button>
      </details>
      <div class="keeper-task-filters" role="tablist" aria-label="Task status">
        <span
          >{#each ['Active', 'Scheduled', 'Completed'] as filter (filter)}<button
              type="button"
              role="tab"
              aria-selected={taskFilter === filter}
              class:keeper-filter--active={taskFilter === filter}
              onclick={() => (taskFilter = filter as TaskFilter)}>{filter}</button
            >{/each}</span
        >
      </div>
      {#if visibleTasks.length === 0}<section class="keeper-empty-state">
          <strong>No {taskFilter.toLowerCase()} tasks</strong>
          <p>Choose a structured operation when you are ready.</p>
        </section>{/if}
      <div class="keeper-task-list">
        {#each visibleTasks as task (task.id)}{@const percent = progress(task)}
          <article class:keeper-task--selected={selectedTaskId === task.id} class="keeper-task-row">
            <button type="button" class="keeper-task-row__main" onclick={() => void selectTask(task.id)}
              ><span class="keeper-task-row__title">{labelForOperation(task.operation)}</span><span
                class="keeper-task-row__scope">{task.scope?.kind || task.source} · fixed when started</span
              ><span class="keeper-task-row__status"
                >{statusLabel(task.status)} {percent === null ? '' : `· ${percent}%`}</span
              >{#if percent !== null}<span class="keeper-progress" aria-label={`${percent}% analyzed`}
                  ><span style={`width:${percent}%`}></span></span
                >{/if}<span class="keeper-task-row__counts"
                >{task.analyzed || task.counts.analyzed} of {task.discovered ||
                  task.counts.discovered ||
                  task.requested ||
                  '—'} analyzed · {task.failures || task.counts.failed} failures</span
              ></button
            >
            <div class="keeper-task-row__actions">
              {#if ['queued', 'running', 'waiting'].includes(task.status)}<button
                  type="button"
                  class="keeper-link-button"
                  onclick={() => void taskAction(task, 'pause')}
                  disabled={busy}>Pause</button
                >{/if}{#if ['paused', 'waiting', 'stopped'].includes(task.status)}<button
                  type="button"
                  class="keeper-link-button"
                  onclick={() => void taskAction(task, 'resume')}
                  disabled={busy}>Resume</button
                >{/if}{#if task.status === 'failed'}<button
                  type="button"
                  class="keeper-link-button"
                  onclick={() => void taskAction(task, 'retry')}
                  disabled={busy}>Retry failed</button
                >{/if}{#if ['queued', 'running', 'waiting'].includes(task.status)}<button
                  type="button"
                  class="keeper-link-button"
                  onclick={() => void taskAction(task, 'stop')}
                  disabled={busy}>Stop</button
                >{/if}
            </div>
          </article>{/each}
      </div>
      {#if selectedTask}<article class="keeper-task-detail" aria-label="Task detail">
          <div class="keeper-section-heading">
            <div>
              <p class="keeper-kicker">Task detail</p>
              <h3>{labelForOperation(selectedTask.operation)}</h3>
            </div>
            <div class="keeper-heading-actions">
              <span>{statusLabel(selectedTask.status)}</span>
              {#if ['queued', 'running', 'waiting'].includes(selectedTask.status)}<button
                type="button"
                class="keeper-link-button"
                onclick={() => selectedTask && void taskAction(selectedTask, 'stop')}
                disabled={busy}>Stop</button
              >{/if}
            </div>
          </div>
          <p class="keeper-muted">
            Scope: {JSON.stringify(selectedTask.scope)} · Started {formatDate(selectedTask.createdAt)}
          </p>
          <p>
            {selectedTask.analyzed || selectedTask.counts.analyzed} analyzed of {selectedTask.discovered ||
              selectedTask.counts.discovered ||
              selectedTask.requested ||
              'known scope'} · {selectedTask.counts.waiting} waiting · {selectedTask.counts.failed} failed
          </p>
          {#if selectedTask.waitReason}<p class="keeper-wait">
              Waiting: {selectedTask.waitReason}
            </p>{/if}{#if selectedTask.error}<p class="keeper-feedback keeper-feedback--error">
              {selectedTask.error}
            </p>{/if}
          <details>
            <summary>Photos in this task</summary>
            <div class="keeper-asset-list">
              {#each taskAssets as asset (asset.assetId)}<a href={`/photos/${asset.assetId}`}
                  >{asset.assetId} · {asset.state}{asset.error ? ` · ${asset.error}` : ''}</a
                >{:else}<span class="keeper-muted">No task photos have been discovered yet.</span>{/each}
            </div>
          </details>
          <details>
            <summary>Diagnostics</summary>
            <p class="keeper-muted">
              Detailed provider and worker diagnostics are available to administrators. This task view keeps
              family-facing status readable.
            </p>
          </details>
        </article>{/if}
    </section>
  {:else if tab === 'Review'}
    <section class="keeper-section" aria-labelledby="keeper-review-heading">
      <div class="keeper-section-heading">
        <div>
          <p class="keeper-kicker">Evidence together</p>
          <h3 id="keeper-review-heading">Review changes</h3>
        </div>
        <span class="keeper-muted">{suggestions.length} pending</span>
      </div>
      {#if suggestions.length === 0}<section class="keeper-empty-state">
          <strong>No changes to review</strong>
          <p>Keeper will show the photo, current value, proposed value, and evidence together.</p>
        </section>{/if}
      <div class="keeper-review-list">
        {#each suggestions as suggestion (suggestion.id)}<article class="keeper-review-card">
            <div class="keeper-review-card__photo">
              <img
                src={`/api/assets/${suggestion.assetId}/thumbnail?size=thumbnail`}
                alt=""
                loading="lazy"
              /><a href={`/photos/${suggestion.assetId}`}>Open photo</a>
            </div>
            <div class="keeper-review-card__body">
              <div class="keeper-card__meta">
                <span>{suggestion.kind}</span><span>Evidence revision {suggestion.evidenceRevision.slice(0, 8)}</span>
              </div>
              <h4>Suggested {suggestion.kind} change</h4>
              <dl>
                <div>
                  <dt>Current</dt>
                  <dd>{JSON.stringify(suggestion.before)}</dd>
                </div>
                <div>
                  <dt>Proposed</dt>
                  <dd>
                    {JSON.stringify(suggestion.after)}{suggestion.kind === 'date' || suggestion.kind === 'location'
                      ? ' · estimated where shown'
                      : ''}
                  </dd>
                </div>
              </dl>
              <ul>
                {#each suggestion.evidence.slice(0, 3) as evidence, index (evidence.id ?? index)}<li>
                    {evidence.summary}
                  </li>{/each}
              </ul>
              <p class="keeper-muted">
                Field locks: {suggestion.lockedFields.length ? suggestion.lockedFields.join(', ') : 'none'}
              </p>
              <div class="keeper-card__actions">
                <button
                  type="button"
                  class="keeper-button"
                  onclick={() => void review(suggestion, 'accept')}
                  disabled={busy}>Apply selected</button
                ><button
                  type="button"
                  class="keeper-button keeper-button--quiet"
                  onclick={() => void review(suggestion, 'dismiss')}
                  disabled={busy}>Dismiss</button
                ><a class="keeper-link-button" href={`/photos/${suggestion.assetId}`}>Edit proposal</a>
              </div>
            </div>
          </article>{/each}
      </div>
    </section>
  {:else}
    <section class="keeper-section" aria-labelledby="keeper-settings-heading">
      <div class="keeper-section-heading">
        <div>
          <p class="keeper-kicker">Future work</p>
          <h3 id="keeper-settings-heading">Keeper settings</h3>
        </div>
      </div>
      <p class="keeper-muted">
        These choices affect incoming uploads and future tasks. Existing photos change only when you start an explicit
        task.
      </p>
      <div class="keeper-settings-grid">
        <label
          ><span>Process new uploads and imports</span><input
            type="checkbox"
            bind:checked={incomingEnabled}
            disabled={busy}
            onchange={(event) => {
              const value = event.currentTarget.checked;
              void updateSettings(
                { incomingEnabled: value },
                value ? 'Incoming processing enabled.' : 'Incoming processing paused.',
              );
            }}
          /></label
        ><label
          ><span>Background processing</span><input
            type="checkbox"
            bind:checked={backgroundProcessing}
            disabled={busy}
            onchange={(event) => {
              const value = event.currentTarget.checked;
              void updateSettings(
                { enabled: value },
                value ? 'Background processing resumed.' : 'Background processing paused.',
              );
            }}
          /></label
        >
        ><label
          ><span>Create private event groups</span><input
            type="checkbox"
            bind:checked={privateEvents}
            disabled={busy}
            onchange={(event) => {
              const value = event.currentTarget.checked;
              void updateSettings(
                { privateEvents: value },
                value ? 'Private event grouping enabled for future work.' : 'Private event grouping paused.',
              );
            }}
          /></label
        ><label
          ><span>Suggest date corrections</span><input
            type="checkbox"
            bind:checked={suggestDates}
            disabled={busy}
            onchange={(event) =>
              void updateSettings(
                { suggestDates: event.currentTarget.checked },
                'Date suggestion preference saved.',
              )}
          /></label
        ><label
          ><span>Suggest place corrections</span><input
            type="checkbox"
            bind:checked={suggestPlaces}
            disabled={busy}
            onchange={(event) =>
              void updateSettings(
                { suggestPlaces: event.currentTarget.checked },
                'Place suggestion preference saved.',
              )}
          /></label
        ><label
          ><span>Suggest description and tag changes</span><input
            type="checkbox"
            bind:checked={suggestDescriptions}
            disabled={busy}
            onchange={(event) =>
              void updateSettings(
                { suggestDescriptions: event.currentTarget.checked },
                'Description and tag preference saved.',
              )}
          /></label
        ><label
          ><span>Show cleanup candidates</span><input
            type="checkbox"
            bind:checked={suggestCleanup}
            disabled={busy}
            onchange={(event) =>
              void updateSettings(
                { suggestCleanup: event.currentTarget.checked },
                'Cleanup suggestion preference saved.',
              )}
          /></label
        >
      </div>
      <div class="keeper-settings-window">
        <div>
          <h4>Processing hours</h4>
          <p class="keeper-muted">
            Pause incoming work outside this window. Explicit tasks keep their own timing choice.
          </p>
        </div>
        <label
          >From <input
            type="time"
            bind:value={permittedFrom}
            onchange={(event) =>
              void updateSettings({ permittedFrom: event.currentTarget.value }, 'Processing window saved.')}
          /></label
        ><label
          >To <input
            type="time"
            bind:value={permittedTo}
            onchange={(event) =>
              void updateSettings({ permittedTo: event.currentTarget.value }, 'Processing window saved.')}
          /></label
        >
      </div>
      <section class="keeper-settings-note">
        <strong>{incomingActive ? 'Incoming processing is on' : 'Incoming processing is paused'}</strong>
        <p>Manual editing, sharing, deletion, native tags, and curated albums always remain direct user actions.</p>
      </section>
    </section>
  {/if}
  {/if}
</section>

<style>
  .keeper-workspace {
    color: var(--family-ink, inherit);
  }
  .keeper-connect {
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1.1rem;
    max-width: 40rem;
    background: color-mix(in srgb, var(--family-surface, transparent) 95%, var(--family-sage, transparent));
  }
  .keeper-connect h3 {
    margin: 0.2rem 0 0.45rem;
    font-size: 1.2rem;
  }
  .keeper-connect p {
    max-width: 38rem;
    margin: 0 0 0.9rem;
  }
  .keeper-connect .keeper-button {
    margin-top: 0.2rem;
  }
  .keeper-workspace__heading,
  .keeper-section-heading {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 1rem;
  }
  .keeper-workspace__heading {
    padding-bottom: 1rem;
    border-bottom: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
  }
  .keeper-workspace__heading h2,
  .keeper-section-heading h3 {
    margin: 0.2rem 0 0.35rem;
    font-weight: 700;
  }
  .keeper-workspace__heading h2 {
    font-size: 1.55rem;
  }
  .keeper-workspace__heading p:last-child {
    max-width: 44rem;
    margin: 0;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.9rem;
  }
  .keeper-kicker {
    margin: 0;
    color: var(--family-sage-strong, var(--immich-primary));
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .keeper-heading-actions,
  .keeper-card__actions,
  .keeper-task-row__actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.55rem;
  }
  .keeper-attention-badge {
    border-radius: 99px;
    padding: 0.32rem 0.6rem;
    background: color-mix(in srgb, #d68a35 15%, transparent);
    color: #9b5e1b;
    font-size: 0.75rem;
    font-weight: 700;
  }
  .keeper-tabs {
    display: flex;
    gap: 0.25rem;
    margin: 1rem 0 1.25rem;
    border-bottom: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    overflow: auto;
  }
  .keeper-tabs button,
  .keeper-task-filters button {
    border: 0;
    background: transparent;
    cursor: pointer;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
  }
  .keeper-tabs button {
    padding: 0.65rem 0.8rem;
    border-bottom: 2px solid transparent;
    white-space: nowrap;
  }
  .keeper-tabs button:hover,
  .keeper-tab--active {
    border-bottom-color: var(--family-sage, var(--immich-primary)) !important;
    color: var(--family-ink, inherit) !important;
  }
  .keeper-feedback {
    margin: 0 0 1rem;
    border-radius: 0.65rem;
    padding: 0.7rem 0.85rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 12%, transparent);
    font-size: 0.85rem;
  }
  .keeper-feedback--error {
    background: color-mix(in srgb, #b42318 10%, transparent);
    color: #b42318;
  }
  .keeper-section {
    min-width: 0;
  }
  .keeper-section-heading {
    margin-bottom: 0.9rem;
  }
  .keeper-section-heading--recent {
    margin-top: 2rem;
  }
  .keeper-button,
  .keeper-button--quiet {
    min-height: 2.35rem;
    border: 1px solid var(--family-sage, var(--immich-primary));
    border-radius: 0.55rem;
    padding: 0.45rem 0.75rem;
    background: var(--family-sage, var(--immich-primary));
    color: #fff;
    cursor: pointer;
    font-size: 0.82rem;
  }
  .keeper-button--quiet {
    background: transparent;
    border-color: var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    color: inherit;
  }
  .keeper-button:disabled,
  .keeper-link-button:disabled {
    cursor: wait;
    opacity: 0.55;
  }
  .keeper-link-button {
    border: 0;
    background: transparent;
    color: var(--family-sage-strong, var(--immich-primary));
    cursor: pointer;
    font-size: 0.82rem;
    text-decoration: none;
  }
  .keeper-card-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    gap: 0.8rem;
  }
  .keeper-card,
  .keeper-review-card,
  .keeper-task-detail,
  .keeper-settings-note {
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 0.9rem;
    background: color-mix(in srgb, var(--family-surface, transparent) 95%, var(--family-sage, transparent));
  }
  .keeper-card--attention {
    border-color: color-mix(in srgb, #d68a35 50%, var(--family-border, transparent));
  }
  .keeper-card h4,
  .keeper-review-card h4 {
    margin: 0.45rem 0;
    font-size: 0.95rem;
    font-weight: 700;
  }
  .keeper-card p {
    min-height: 2.6rem;
    margin: 0.35rem 0 0.8rem;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.82rem;
    line-height: 1.4;
  }
  .keeper-card__meta {
    display: flex;
    justify-content: space-between;
    gap: 0.6rem;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 60%, transparent));
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .keeper-empty-state {
    display: grid;
    place-items: center;
    gap: 0.45rem;
    min-height: 11rem;
    border: 1px dashed var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    border-radius: 0.8rem;
    padding: 1.5rem;
    text-align: center;
  }
  .keeper-empty-state strong {
    font-size: 1.05rem;
  }
  .keeper-empty-state p,
  .keeper-muted {
    margin: 0;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.82rem;
  }
  .keeper-result-list {
    display: grid;
    border-top: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
  }
  .keeper-result-row {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    border: 0;
    border-bottom: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    padding: 0.72rem 0.25rem;
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-align: start;
    text-decoration: none;
    font-size: 0.82rem;
  }
  .keeper-result-row span:last-child {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 60%, transparent));
    font-size: 0.75rem;
    text-align: end;
  }
  .keeper-task-filters {
    margin-bottom: 0.7rem;
  }
  .keeper-task-form {
    margin-bottom: 1rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 0.85rem;
  }
  .keeper-task-form summary {
    cursor: pointer;
    font-weight: 700;
  }
  .keeper-form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: 0.65rem;
    margin-top: 0.8rem;
  }
  .keeper-form-grid label {
    display: grid;
    gap: 0.3rem;
    font-size: 0.75rem;
  }
  .keeper-form-grid input,
  .keeper-form-grid select {
    min-width: 0;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    border-radius: 0.4rem;
    background: transparent;
    padding: 0.45rem;
    color: inherit;
  }
  .keeper-form-wide {
    grid-column: 1/-1;
  }
  .keeper-form-note,
  .keeper-form-description {
    grid-column: 1/-1;
    margin: 0;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.78rem;
  }
  .keeper-form-options {
    display: flex;
    flex-wrap: wrap;
    gap: 0.7rem 1rem;
    margin: 0.8rem 0;
    font-size: 0.78rem;
  }
  .keeper-form-options label {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }
  .keeper-form-summary {
    display: grid;
    gap: 0.25rem;
    margin: 0.8rem 0;
    border-radius: 0.5rem;
    padding: 0.65rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 8%, transparent);
    font-size: 0.8rem;
  }
  .keeper-form-summary small {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    line-height: 1.4;
  }
  .keeper-task-filters span {
    display: inline-flex;
    gap: 0.15rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.6rem;
    padding: 0.15rem;
  }
  .keeper-task-filters button {
    border-radius: 0.45rem;
    padding: 0.42rem 0.65rem;
    font-size: 0.78rem;
  }
  .keeper-filter--active {
    background: var(--family-sage-wash, color-mix(in srgb, var(--immich-primary) 12%, transparent)) !important;
    color: inherit !important;
  }
  .keeper-task-list {
    display: grid;
    gap: 0.55rem;
  }
  .keeper-task-row {
    display: flex;
    justify-content: space-between;
    gap: 0.8rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.65rem;
    padding: 0.75rem;
  }
  .keeper-task--selected {
    border-color: var(--family-sage, var(--immich-primary));
  }
  .keeper-task-row__main {
    display: grid;
    flex: 1;
    gap: 0.18rem;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-align: start;
  }
  .keeper-task-row__title {
    font-weight: 700;
  }
  .keeper-task-row__scope,
  .keeper-task-row__status,
  .keeper-task-row__counts {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 62%, transparent));
    font-size: 0.76rem;
  }
  .keeper-progress {
    height: 0.32rem;
    margin-top: 0.3rem;
    overflow: hidden;
    border-radius: 99px;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 15%, transparent);
  }
  .keeper-progress span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--family-sage, var(--immich-primary));
  }
  .keeper-task-detail {
    margin-top: 1rem;
  }
  .keeper-task-detail details {
    margin-top: 0.85rem;
    border-top: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    padding-top: 0.7rem;
  }
  .keeper-asset-list {
    display: grid;
    max-height: 12rem;
    gap: 0.25rem;
    margin-top: 0.5rem;
    overflow: auto;
    font-size: 0.75rem;
  }
  .keeper-asset-list a {
    color: var(--family-sage-strong, var(--immich-primary));
  }
  .keeper-wait {
    color: #9b5e1b;
    font-size: 0.82rem;
  }
  .keeper-review-list {
    display: grid;
    gap: 0.8rem;
  }
  .keeper-review-card {
    display: grid;
    grid-template-columns: minmax(7rem, 10rem) 1fr;
    gap: 1rem;
  }
  .keeper-review-card__photo img {
    width: 100%;
    aspect-ratio: 1;
    border-radius: 0.55rem;
    object-fit: cover;
    background: #ddd;
  }
  .keeper-review-card__photo a {
    display: block;
    margin-top: 0.35rem;
    color: var(--family-sage-strong, var(--immich-primary));
    font-size: 0.75rem;
    text-align: center;
  }
  .keeper-review-card__body dl {
    display: grid;
    gap: 0.4rem;
    margin: 0.8rem 0;
  }
  .keeper-review-card__body dl div {
    display: grid;
    grid-template-columns: 5rem 1fr;
    gap: 0.5rem;
    border-radius: 0.45rem;
    padding: 0.45rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 7%, transparent);
    font-size: 0.78rem;
  }
  .keeper-review-card__body dt {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
  }
  .keeper-review-card__body dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .keeper-review-card__body ul {
    margin: 0.5rem 0 0.8rem;
    padding-left: 1.1rem;
    font-size: 0.78rem;
  }
  .keeper-settings-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    gap: 0.55rem;
  }
  .keeper-settings-grid label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.8rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.65rem;
    padding: 0.8rem;
    font-size: 0.82rem;
  }
  .keeper-settings-window {
    display: flex;
    align-items: end;
    flex-wrap: wrap;
    gap: 1rem;
    margin-top: 1rem;
    border-top: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    padding-top: 1rem;
  }
  .keeper-settings-window > div {
    flex: 1 1 18rem;
  }
  .keeper-settings-window h4 {
    margin: 0 0 0.3rem;
  }
  .keeper-settings-window label {
    display: grid;
    gap: 0.3rem;
    font-size: 0.75rem;
  }
  .keeper-settings-window input {
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    border-radius: 0.4rem;
    background: transparent;
    padding: 0.4rem;
  }
  .keeper-settings-note {
    margin-top: 1rem;
  }
  .keeper-settings-note p {
    margin: 0.35rem 0 0;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.8rem;
  }
  .keeper-legacy-grid { display:grid; grid-template-columns:12rem 1fr; gap:1rem; }
  .keeper-legacy-grid aside { display:grid; align-content:start; gap:.3rem; }
  .keeper-legacy-grid aside button { border:0; border-radius:.4rem; padding:.55rem; background:transparent; color:inherit; cursor:pointer; text-align:start; }
  .keeper-legacy-selected { background:var(--family-sage-wash, color-mix(in srgb,var(--immich-primary) 12%,transparent)) !important; }
  .keeper-legacy-messages { display:grid; max-height:16rem; gap:.45rem; margin-bottom:.7rem; overflow:auto; border:1px solid var(--family-border, color-mix(in srgb,currentColor 15%,transparent)); border-radius:.6rem; padding:.65rem; font-size:.8rem; }
  .keeper-legacy-messages p { margin:0; }
  .keeper-legacy-compose { display:grid; gap:.4rem; }
  .keeper-legacy-compose label { font-size:.75rem; }
  .keeper-legacy-compose textarea { min-height:4rem; border:1px solid var(--family-border, color-mix(in srgb,currentColor 20%,transparent)); border-radius:.5rem; background:transparent; padding:.55rem; color:inherit; }
  .keeper-legacy-compose button, .keeper-legacy-status button, .keeper-feedback button { width:max-content; border:1px solid var(--family-sage, var(--immich-primary)); border-radius:.45rem; padding:.4rem .65rem; background:var(--family-sage, var(--immich-primary)); color:#fff; cursor:pointer; font-size:.78rem; }
  .keeper-legacy-status, .keeper-legacy-schedule { display:grid; gap:.45rem; margin-top:.8rem; border:1px solid var(--family-border, color-mix(in srgb,currentColor 15%,transparent)); border-radius:.6rem; padding:.7rem; font-size:.8rem; }
  .keeper-legacy-status p { margin:0; }
  .keeper-legacy-schedule label { display:flex; justify-content:space-between; gap:.7rem; }
  @media (max-width:620px) { .keeper-legacy-grid { grid-template-columns:1fr; } }
  @media (max-width: 620px) {
    .keeper-workspace__heading,
    .keeper-task-row {
      display: grid;
    }
    .keeper-heading-actions {
      justify-content: space-between;
    }
    .keeper-result-row {
      display: grid;
      gap: 0.25rem;
    }
    .keeper-result-row span:last-child {
      text-align: start;
    }
    .keeper-review-card {
      grid-template-columns: 1fr;
    }
    .keeper-review-card__photo {
      display: flex;
      align-items: end;
      gap: 0.7rem;
    }
    .keeper-review-card__photo img {
      width: 6rem;
    }
    .keeper-review-card__photo a {
      margin-bottom: 0.35rem;
    }
  }
</style>
