<script lang="ts">
  import { onMount, tick } from 'svelte';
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
    type SuggestionValues,
  } from './api';
  import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';

  type Tab = 'Overview' | 'Review' | 'Tasks' | 'Settings';
  type TaskFilter = 'Active' | 'Scheduled' | 'Completed';
  const tabs: Tab[] = ['Overview', 'Review', 'Tasks', 'Settings'];

  // Only operations the worker accepts today. Coming-soon operations stay out
  // of this action list; they are not offered as disabled menu noise.
  const operations: Array<{ value: KeeperOperation; label: string; description: string }> = [
    {
      value: 'analyze_photos',
      label: 'Analyze photos',
      description: 'Find captions, text, objects, dates, and places.',
    },
    {
      value: 'check_dates_places',
      label: 'Check dates and places',
      description: 'Suggest corrections when evidence supports them.',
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
  let tab = $state<Tab>('Overview');
  let taskFilter = $state<TaskFilter>('Active');
  let selectedTaskId = $state('');
  let selectedTask = $state<OrganizerTask | null>(null);
  let taskAssets = $state<Array<{ assetId: string; state: string; error?: string | null }>>([]);
  let loading = $state(true);
  let hasLoadedOnce = $state(false);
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
  let autoFillFields = $state(false);
  let suggestDates = $state(true);
  let suggestPlaces = $state(true);
  let suggestDescriptions = $state(true);
  let suggestCleanup = $state(true);
  let selectedSuggestionId = $state('');
  let suggestionErrors = $state<Record<string, string>>({});
  let failedThumbnails = $state<Record<string, boolean>>({});
  let taskComposerOpen = $state(false);
  let taskFormError = $state('');
  let taskForm = $state({
    operation: 'analyze_photos' as KeeperOperation,
    scope: 'unprocessed' as KeeperScope['kind'] | 'selection',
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
  let root: HTMLElement | null = null;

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
  const reviewCount = $derived(suggestions.length);
  const incomingActive = $derived(incomingEnabled && settings?.settings.enabled !== false);
  const overviewSuggestions = $derived(suggestions.slice(0, 3));
  const overviewTasks = $derived.by(() => {
    const rows: OrganizerTask[] = [];
    for (const task of [...attentionTasks, ...activeTasks]) {
      if (rows.some((row) => row.id === task.id)) {
        continue;
      }
      rows.push(task);
    }
    return rows.slice(0, 4);
  });

  type NextActionState = {
    key: 'loading' | 'review' | 'failed' | 'working' | 'idle';
    heading: string;
    body: string;
    primaryLabel?: string;
    run?: () => void;
  };

  const nextAction = $derived.by((): NextActionState => {
    if (loading && !hasLoadedOnce) {
      return { key: 'loading', heading: 'Checking your library', body: 'Loading Keeper…' };
    }
    if (suggestions.length > 0) {
      return {
        key: 'review',
        heading: 'Photos ready for your review',
        body: `Showing ${suggestions.length} suggestion${suggestions.length === 1 ? '' : 's'} with evidence attached.`,
        primaryLabel: 'Review suggestions',
        run: () => openReviewList(),
      };
    }
    const failed = tasks.find((task) => task.status === 'failed');
    if (failed) {
      return {
        key: 'failed',
        heading: 'Some work needs attention',
        body: failed.error || `${labelForOperation(failed.operation)} could not finish every photo.`,
        primaryLabel: 'View task',
        run: () => openTaskDetail(failed.id),
      };
    }
    if (activeTasks.length > 0) {
      const task = activeTasks[0];
      const percent = progress(task);
      return {
        key: 'working',
        heading: 'Keeper is working in the background',
        body: `${labelForOperation(task.operation)} · ${statusLabel(task.status)}${percent === null ? '' : ` · ${percent}% analyzed`}`,
        primaryLabel: 'View progress',
        run: () => openTaskDetail(task.id),
      };
    }
    return {
      key: 'idle',
      heading: 'No suggestions to review',
      body: 'Run analysis to collect reviewable proposals. Browsing and search stay available while it works.',
      primaryLabel: 'Analyze photos',
      run: () => void openTaskComposer(),
    };
  });

  function labelForOperation(value?: string) {
    return operations.find((item) => item.value === value)?.label || 'Keeper task';
  }

  function kindLabel(kind: Suggestion['kind']) {
    switch (kind) {
      case 'date': {
        return 'Date';
      }
      case 'location': {
        return 'Place';
      }
      case 'description': {
        return 'Description';
      }
      case 'tag': {
        return 'Tags';
      }
      case 'album': {
        return 'Album';
      }
      case 'cleanup': {
        return 'Cleanup';
      }
      case 'share': {
        return 'Sharing';
      }
      default: {
        return 'Photo';
      }
    }
  }

  function formatDateTime(value: string | null | undefined): string {
    if (!value) {
      return 'Not set';
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      return value;
    }
    return parsed.toLocaleString();
  }

  function formatCoordinate(value: number | null | undefined): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return null;
    }
    return String(value);
  }

  /** Readable field rows for one side (before/after) of a suggestion. */
  function suggestionValueRows(values: SuggestionValues | undefined): Array<{ label: string; text: string }> {
    if (!values || typeof values !== 'object') {
      return [{ label: 'Value', text: 'Not provided' }];
    }
    const rows: Array<{ label: string; text: string }> = [];
    if ('description' in values) {
      rows.push({ label: 'Description', text: values.description || 'Not set' });
    }
    if ('dateTimeOriginal' in values) {
      rows.push({ label: 'Date', text: formatDateTime(values.dateTimeOriginal ?? undefined) });
    }
    if ('latitude' in values || 'longitude' in values) {
      const parts: string[] = [];
      const latitude = formatCoordinate(values.latitude);
      const longitude = formatCoordinate(values.longitude);
      if (latitude !== null) {
        parts.push(`Latitude ${latitude}`);
      }
      if (longitude !== null) {
        parts.push(`Longitude ${longitude}`);
      }
      rows.push({ label: 'Place', text: parts.length > 0 ? parts.join(' · ') : 'Not set' });
    }
    if ('tagIds' in values) {
      const tagIds = values.tagIds ?? [];
      rows.push({ label: 'Tags', text: tagIds.length > 0 ? tagIds.map((id) => `Tag ${id}`).join(', ') : 'None' });
    }
    if ('albumId' in values) {
      rows.push({ label: 'Album', text: values.albumId ? `Album ${values.albumId}` : 'Not set' });
    }
    if (rows.length === 0) {
      return [{ label: 'Value', text: 'Not provided' }];
    }
    return rows;
  }

  function suggestionText(values: SuggestionValues | undefined): string {
    return suggestionValueRows(values)
      .map((row) => row.text)
      .join(' · ');
  }

  function suggestionPreviewText(suggestion: Suggestion): string {
    const text = suggestionText(suggestion.after).replaceAll(/\s+/g, ' ').trim();
    if (['Not provided', 'Not set', 'None'].includes(text)) {
      if (suggestion.kind === 'cleanup') {
        return 'Cleanup candidate for this photo';
      }
      if (suggestion.kind === 'share') {
        return 'Sharing review for this photo';
      }
    }
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  }

  function scopeLabel(scope: OrganizerTask['scope']): string {
    if (!scope || typeof scope !== 'object') {
      return 'Scope not recorded';
    }
    const record = scope as Record<string, unknown>;
    switch (record.kind) {
      case 'current_selection':
      case 'selection': {
        const count = Array.isArray(record.assetIds) ? record.assetIds.length : 0;
        return count > 0 ? `${count} selected photo${count === 1 ? '' : 's'}` : 'Selected photos';
      }
      case 'album': {
        const title = typeof record.title === 'string' ? record.title : '';
        const albumId = typeof record.albumId === 'string' ? record.albumId : '';
        if (title) {
          return `Album ${title}`;
        }
        if (albumId) {
          return `Album ${albumId}`;
        }
        return 'One album';
      }
      case 'date_range': {
        const from = typeof record.from === 'string' ? record.from : '?';
        const to = typeof record.to === 'string' ? record.to : '?';
        return `Dates ${from} to ${to}`;
      }
      case 'unprocessed': {
        return 'Unprocessed photos';
      }
      case 'entire_library': {
        return 'Entire library';
      }
      default: {
        return String(record.kind ?? 'scope').replaceAll('_', ' ');
      }
    }
  }

  function isConnectRequiredError(value: unknown): value is OrganizerRequestError {
    return (
      value instanceof OrganizerRequestError && value.status === 409 && /connect organize first/i.test(value.message)
    );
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
      case 'queued': {
        return 'Queued';
      }
      case 'running': {
        return 'Analyzing';
      }
      case 'waiting': {
        return 'Waiting for processing window or quota';
      }
      case 'paused': {
        return 'Paused';
      }
      case 'complete': {
        return 'Completed';
      }
      case 'failed': {
        return 'Needs attention';
      }
      case 'stopped': {
        return 'Stopped';
      }
      default: {
        return status;
      }
    }
  }

  function progress(task: OrganizerTask) {
    const known = task.counts?.discovered || task.discovered || task.requested;
    if (!known) {
      return null;
    }
    return Math.min(100, Math.round(((task.counts?.analyzed || task.analyzed || 0) / known) * 100));
  }

  function formatDate(value?: string | null) {
    return value ? new Date(value).toLocaleString() : '—';
  }

  async function focusAfterTick(selector: string) {
    await tick();
    const target = root?.querySelector<HTMLElement>(selector);
    target?.focus();
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function openReviewList() {
    setTab('Review');
    void focusAfterTick('.keeper-review-list article, #keeper-review-empty');
  }

  function openSuggestion(suggestionId: string) {
    selectedSuggestionId = suggestionId;
    setTab('Review');
    void focusAfterTick(`[data-suggestion-id="${suggestionId}"]`);
  }

  function openTaskDetail(taskId: string) {
    selectedTaskId = taskId;
    setTab('Tasks');
    void selectTask(taskId);
    void focusAfterTick('.keeper-task-detail');
  }

  async function openTaskComposer() {
    tab = 'Tasks';
    taskFormError = '';
    taskComposerOpen = true;
    await focusAfterTick('#keeper-composer-heading');
  }

  async function loadLegacy() {
    loading = true;
    const generation = ++legacyGeneration;
    try {
      const [sessionPage, nextSchedule] = await Promise.all([keeperSessions(undefined, 50), keeperSchedule()]);
      if (generation !== legacyGeneration) {
        return;
      }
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
      if (generation === legacyGeneration) {
        error = error_ instanceof Error ? error_.message : String(error_);
      }
    } finally {
      if (generation === legacyGeneration) {
        loading = false;
      }
    }
  }

  function selectLegacySession(sessionId: string) {
    if (legacySessionId === sessionId) {
      return;
    }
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
      if (generation !== legacyGeneration) {
        return;
      }
      const nextRun = runPage.runs[0] || null;
      const sameRun = sameSession && !!nextRun && legacyLoadedRun === nextRun.id;
      const messages: KeeperMessage[] = [];
      let messageCursor = sameSession ? lastLegacySeq(legacyMessages) : undefined;
      for (let page = 0; page < maxPages; page += 1) {
        const messagePage = await keeperMessages(sessionId, messageCursor, 100);
        if (generation !== legacyGeneration) {
          return;
        }
        messages.push(...messagePage.messages);
        if (!messagePage.nextCursor) {
          break;
        }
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
          if (generation !== legacyGeneration) {
            return;
          }
          events.push(...eventPage.events);
          if (!eventPage.nextCursor) {
            break;
          }
          eventCursor = eventPage.nextCursor;
        }
      }
      legacyEvents = sameRun ? [...legacyEvents, ...events] : events;
      legacyLoadedRun = nextRun?.id || '';
    } catch (error_) {
      if (generation === legacyGeneration) {
        error = error_ instanceof Error ? error_.message : String(error_);
      }
    }
  }

  async function ensureLegacySession() {
    if (legacySessionId) {
      return legacySessionId;
    }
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
    if (!content || busy) {
      return;
    }
    busy = true;
    error = '';
    const signal = new AbortController().signal;
    try {
      const sessionId = await ensureLegacySession();
      const context = familyKeeperStore.hasContext ? familyKeeperStore.context : undefined;
      const assetIds = context
        ? [
            ...new Set([
              ...(context.selectedAssetIds || []),
              ...(context.currentAssetId ? [context.currentAssetId] : []),
            ]),
          ]
        : [];
      let queued;
      try {
        queued = context
          ? await keeperEnqueueContextualMessage(sessionId, { content, assetIds, context }, signal)
          : await keeperEnqueueMessage(sessionId, content, signal);
        if (context) {
          familyKeeperStore.markContextAccepted();
        }
      } catch (error_) {
        if (!isKeeperContextCapabilityRejection(error_)) {
          throw error_;
        }
        if (assetIds.length === 0 && context && (context.album || context.search)) {
          pendingLegacy = content;
          return;
        }
        queued = await keeperEnqueueLegacyMessage(
          sessionId,
          { content, ...(assetIds.length > 0 && { assetIds }) },
          signal,
        );
        familyKeeperStore.markContextLegacy();
      }
      legacyMessages = [...legacyMessages, queued.message];
      legacyRun = queued.run;
      legacyLoadedRun = queued.run.id;
      legacyDraft = '';
      familyKeeperStore.setDraft('');
      legacyNotice = context
        ? 'Sent with the current library context.'
        : 'Sent. Keeper will keep working if you close this panel.';
    } catch (error_) {
      error = error_ instanceof Error ? error_.message : String(error_);
    } finally {
      busy = false;
    }
  }

  async function sendLegacyWithoutContext() {
    if (!pendingLegacy || busy) {
      return;
    }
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
    if (!legacyRun || busy) {
      return;
    }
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
    if (busy) {
      return;
    }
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
      if (generation !== loadGeneration) {
        return;
      }
      if (!nextStatus.connected) {
        needsConnect = true;
        return;
      }
      const nextSuggestions = await organizerSuggestions({ status: 'pending', limit: 100 });
      if (generation !== loadGeneration) {
        return;
      }
      suggestions = nextSuggestions.suggestions;
      const collected: ActivityItem[] = [];
      let activityCursor: string | undefined;
      // Follow activity pages so the task collection is complete instead of
      // stopping at the first 100 mixed rows.
      for (let pages = 0; pages < 10; pages += 1) {
        const activityPage = await organizerActivityPage(activityCursor, 100);
        if (generation !== loadGeneration) {
          return;
        }
        collected.push(...activityPage.items);
        if (!activityPage.nextCursor) {
          break;
        }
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
      if (!selectedTaskId && tasks[0]) {
        await selectTask(tasks[0].id);
      } else {
        await refreshSelectedTask();
      }
    } catch (error_) {
      if (generation !== loadGeneration) {
        return;
      }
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
      if (generation === loadGeneration) {
        loading = false;
        hasLoadedOnce = true;
      }
    }
  }

  async function connectLibrary() {
    if (busy) {
      return;
    }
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
    if (!selectedTaskId) {
      return;
    }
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
    if (taskForm.scope === 'album') {
      return taskForm.albumId ? { kind: 'album', albumId: taskForm.albumId } : null;
    }
    if (taskForm.scope === 'date_range') {
      return taskForm.from && taskForm.to ? { kind: 'date_range', from: taskForm.from, to: taskForm.to } : null;
    }
    if (taskForm.scope === 'selection' || taskForm.scope === 'current_selection') {
      const assetIds = taskForm.assetIds.split(/[\s,]+/u).filter(Boolean);
      if (taskForm.scope === 'current_selection' && assetIds.length === 0) {
        assetIds.push(...(familyKeeperStore.context.selectedAssetIds || []));
        if (assetIds.length === 0 && familyKeeperStore.context.currentAssetId) {
          assetIds.push(familyKeeperStore.context.currentAssetId);
        }
      }
      return assetIds.length > 0 ? { kind: taskForm.scope, assetIds } : null;
    }
    return { kind: taskForm.scope as 'unprocessed' | 'entire_library' };
  }

  /** Field-level validation before any task request. Returns an error message
   * for the composer, or an empty string when the form can submit. */
  function validateTaskForm(): string {
    if (taskForm.scope === 'album' && !taskForm.albumId.trim()) {
      return 'Enter the album identifier, or choose a different set of photos.';
    }
    if (taskForm.scope === 'date_range') {
      if (!taskForm.from || !taskForm.to) {
        return 'Choose both the start date and the end date.';
      }
      if (taskForm.from > taskForm.to) {
        return 'The end date is before the start date.';
      }
    }
    if (
      ['selection', 'current_selection'].includes(taskForm.scope) &&
      taskForm.assetIds.split(/[\s,]+/u).filter(Boolean).length === 0 &&
      !(
        taskForm.scope === 'current_selection' &&
        (familyKeeperStore.context.selectedAssetIds?.length || familyKeeperStore.context.currentAssetId)
      )
    ) {
      return 'Paste at least one photo ID, or choose a different set of photos.';
    }
    if (taskForm.timing !== 'now' && !taskForm.at) {
      return 'Choose a start time for the scheduled work.';
    }
    return '';
  }

  async function startTask() {
    taskFormError = validateTaskForm();
    if (taskFormError) {
      return;
    }
    const scope = scopeFromForm();
    if (!scope) {
      taskFormError = 'Choose a complete scope before starting the task.';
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
      taskComposerOpen = false;
      taskFormError = '';
      notice = `${labelForOperation(task.operation)} started with a fixed scope. You can keep browsing while it works.`;
      await selectTask(task.id);
      void focusAfterTick('.keeper-task-detail');
    } catch (error_) {
      // Keep the composer open with all entered values so nothing is lost.
      taskFormError = error_ instanceof Error ? error_.message : String(error_);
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
    const index = suggestions.findIndex((item) => item.id === suggestion.id);
    try {
      const body = {
        expectedRevision: suggestion.assetRevision,
        expectedEvidenceRevision: suggestion.evidenceRevision,
        ...(action === 'accept' && { reviewed: true }),
      };
      if (action === 'accept') {
        await organizerAcceptSuggestion(suggestion.id, body);
      } else {
        await organizerDismissSuggestion(suggestion.id, body);
      }
      suggestions = suggestions.filter((item) => item.id !== suggestion.id);
      const remainingErrors = { ...suggestionErrors };
      delete remainingErrors[suggestion.id];
      suggestionErrors = remainingErrors;
      notice =
        action === 'accept'
          ? 'Applied the reviewed change.'
          : 'Suggestion dismissed. It stays dismissed until evidence changes.';
      // Advance focus to the next card, or to the empty state when the list is done.
      await tick();
      const cards = root?.querySelectorAll<HTMLElement>('[data-suggestion-id]');
      const target =
        cards && cards.length > 0
          ? cards[Math.min(Math.max(index, 0), cards.length - 1)]
          : (root?.querySelector<HTMLElement>('#keeper-review-empty') ?? undefined);
      target?.focus();
    } catch (error_) {
      // Revision conflicts and transient failures keep the card with the
      // reason beside its actions; nothing is retried automatically.
      suggestionErrors = {
        ...suggestionErrors,
        [suggestion.id]: error_ instanceof Error ? error_.message : String(error_),
      };
    } finally {
      busy = false;
    }
  }

  function reloadSuggestions() {
    suggestionErrors = {};
    void load();
  }

  function applySettings(next: Record<string, boolean | number | string>) {
    incomingEnabled = next.incomingEnabled === true;
    backgroundProcessing = next.enabled !== false;
    autoFillFields = next.automatic === true;
    privateEvents = next.privateEvents === true;
    suggestDates = next.suggestDates !== false;
    suggestPlaces = next.suggestPlaces !== false;
    suggestDescriptions = next.suggestDescriptions !== false;
    suggestCleanup = next.suggestCleanup !== false;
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
      if (settings) {
        settings = { ...settings, settings: response.settings };
      }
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
    if (next === 'Review' && suggestions.length === 0) {
      void load();
    }
  }

  onMount(() => {
    const requestedSection =
      typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('section')?.toLowerCase();
    switch (requestedSection) {
      case 'tasks': {
        tab = 'Tasks';
        break;
      }
      case 'review': {
        tab = 'Review';
        break;
      }
      case 'settings': {
        tab = 'Settings';
        break;
      }
      default: {
        tab = 'Overview';
        break;
      }
    }
    legacyDraft = familyKeeperStore.draft;
    if (familyKeeperStore.context.selectedAssetIds?.length || familyKeeperStore.context.currentAssetId) {
      taskForm.scope = 'current_selection';
    } else if (familyKeeperStore.context.album) {
      taskForm.scope = 'album';
      taskForm.albumId = familyKeeperStore.context.album.id;
    }
    void load();
    const timer = setInterval(() => {
      if (legacyMode) {
        // Legacy polling appends newer messages/events without disturbing the
        // selected session.
        if (legacySessionId) {
          void loadLegacyContent(legacySessionId, true);
        }
        return;
      }
      if (tab === 'Tasks' || tab === 'Overview') {
        void load();
      }
    }, 8000);
    return () => clearInterval(timer);
  });
</script>

<section class="keeper-workspace" aria-label="Keeper" bind:this={root}>
  {#if error}<p class="keeper-feedback keeper-feedback--error" role="alert">{error}</p>{/if}
  {#if notice}<p class="keeper-feedback" role="status">{notice}</p>{/if}
  {#if loading && !hasLoadedOnce && !needsConnect && !legacyMode}
    <p class="keeper-feedback" role="status">Loading Keeper…</p>
  {/if}

  {#if needsConnect && !legacyMode}
    <section class="keeper-connect" aria-labelledby="keeper-connect-heading">
      <h2 id="keeper-connect-heading">Connect your library</h2>
      <p class="keeper-muted">
        Keeper sends previews to the configured vision provider. Your existing Immich login controls access. Start with
        a pilot before enabling automatic changes.
      </p>
      <button type="button" class="keeper-button" onclick={() => void connectLibrary()} disabled={busy}>
        Connect library
      </button>
    </section>
  {:else if legacyMode}
    <section class="keeper-legacy" aria-label="Keeper legacy compatibility">
      <p class="keeper-muted">
        Your saved Keeper sessions are available while the structured photo workspace is being enabled.
      </p>
      <div class="keeper-legacy-grid">
        <aside aria-label="Keeper sessions">
          <h3>Sessions</h3>
          {#each legacySessions as session (session.id)}<button
              type="button"
              class:keeper-legacy-selected={legacySessionId === session.id}
              onclick={() => selectLegacySession(session.id)}>{session.title}</button
            >{:else}<p class="keeper-muted">No saved sessions yet.</p>{/each}
        </aside>
        <div>
          {#if pendingLegacy}<div class="keeper-feedback" data-testid="keeper-legacy-context-choice">
              <p>This message is ready to send without its album or search context.</p>
              <button type="button" onclick={() => (pendingLegacy = '')}>Keep draft</button><button
                type="button"
                onclick={() => void sendLegacyWithoutContext()}>Send without context</button
              >
            </div>{/if}
          {#if legacyNotice}<p class="keeper-feedback" role="status">{legacyNotice}</p>{/if}
          <div class="keeper-legacy-messages" aria-live="polite">
            {#each legacyMessages as message (message.id)}<p>
                <strong>{message.role}</strong>
                {message.content}
              </p>{:else}<p class="keeper-muted">No messages yet.</p>{/each}
          </div>
          <form
            class="keeper-legacy-compose"
            onsubmit={(event) => {
              event.preventDefault();
              void submitLegacy();
            }}
          >
            <label for="keeper-message">Message Keeper</label><textarea
              id="keeper-message"
              bind:value={legacyDraft}
              disabled={busy}
              oninput={(event) => familyKeeperStore.setDraft(event.currentTarget.value)}></textarea><button
              type="submit"
              disabled={busy || !legacyDraft.trim()}>Send</button
            >
          </form>
          {#if legacyRun}<section class="keeper-legacy-status" aria-label="Keeper task status">
              <strong>Current work: {legacyRun.status}</strong>{#if legacyRun.blocked_reason === 'quota'}<p>
                  Keeper is waiting for today’s review limit and will try again.
                </p>{/if}{#if legacyRun.error}<p role="alert">Keeper could not finish this request.</p>{/if}
              <p>
                {#each legacyEvents as event (event.seq)}{event.type === 'run.checkpoint'
                    ? 'Keeper saved its progress.'
                    : ''}{/each}
              </p>
              <div>
                {#if ['queued', 'running', 'waiting'].includes(legacyRun.status)}<button
                    type="button"
                    onclick={() => void legacyTaskAction('stop')}>Stop</button
                  >{/if}{#if ['stopped', 'failed', 'waiting'].includes(legacyRun.status)}<button
                    type="button"
                    onclick={() => void legacyTaskAction('resume')}>Resume</button
                  >{/if}
              </div>
            </section>{/if}
          {#if legacySchedule}<div class="keeper-legacy-schedule" role="region" aria-label="Keeper schedule">
              <label
                >Enable<input
                  type="checkbox"
                  checked={legacySchedule.enabled}
                  onchange={(event) =>
                    void updateLegacySchedule(event.currentTarget.checked, legacySchedule?.hour ?? 3)}
                /></label
              ><label
                >Start hour (server local time)<input
                  type="number"
                  min="0"
                  max="23"
                  value={legacySchedule.hour}
                  onchange={(event) =>
                    void updateLegacySchedule(legacySchedule?.enabled ?? false, Number(event.currentTarget.value))}
                /></label
              >
            </div>{/if}
        </div>
      </div>
    </section>
  {:else}
    <div class="keeper-toolbar">
      <nav class="keeper-tabs" aria-label="Keeper sections">
        {#each tabs as item (item)}<button
            type="button"
            class:keeper-tab--active={tab === item}
            aria-current={tab === item ? 'page' : undefined}
            onclick={() => setTab(item)}
            >{item}{item === 'Review' && hasLoadedOnce && reviewCount > 0 ? ` (${reviewCount})` : ''}</button
          >{/each}
      </nav>
      <button type="button" class="keeper-button keeper-button--quiet" onclick={() => void load()} disabled={loading}
        >Refresh</button
      >
    </div>

    {#if tab === 'Overview'}
      <section class="keeper-section" aria-labelledby="keeper-overview-heading">
        <h2 id="keeper-overview-heading" class="keeper-visually-hidden">Overview</h2>

        <section
          class="keeper-next"
          data-next={nextAction.key}
          aria-labelledby="keeper-next-heading"
          data-testid="keeper-next-action"
        >
          <div>
            <h3 id="keeper-next-heading">{nextAction.heading}</h3>
            {#if nextAction.key === 'loading'}
              <p class="keeper-skeleton-line" aria-hidden="true"></p>
              <p class="keeper-skeleton-line keeper-skeleton-line--short" aria-hidden="true"></p>
            {:else}
              <p>{nextAction.body}</p>
            {/if}
          </div>
          {#if nextAction.key !== 'loading'}
            <button
              type="button"
              class="keeper-button"
              onclick={() => nextAction.run?.()}
              data-testid="keeper-next-primary"
            >
              {nextAction.primaryLabel}
            </button>
          {/if}
        </section>

        <div class="keeper-overview-grid">
          <section class="keeper-panel" aria-labelledby="keeper-preview-heading">
            <div class="keeper-section-heading">
              <h3 id="keeper-preview-heading">Photo suggestions</h3>
              {#if suggestions.length > 3}
                <button type="button" class="keeper-link-button" onclick={() => openReviewList()}>
                  Showing 3 of {suggestions.length}
                </button>
              {/if}
            </div>
            {#if overviewSuggestions.length > 0}
              <div class="keeper-preview-list">
                {#each overviewSuggestions as suggestion (suggestion.id)}
                  <button
                    type="button"
                    class="keeper-preview-row"
                    data-testid="keeper-preview-suggestion"
                    onclick={() => openSuggestion(suggestion.id)}
                  >
                    <span class="keeper-preview-row__photo">
                      {#if failedThumbnails[suggestion.id]}
                        <span class="keeper-photo-fallback">Preview unavailable</span>
                      {:else}
                        <img
                          src={`/api/assets/${suggestion.assetId}/thumbnail?size=thumbnail`}
                          alt=""
                          loading="lazy"
                          onerror={() => (failedThumbnails = { ...failedThumbnails, [suggestion.id]: true })}
                        />
                      {/if}
                    </span>
                    <span class="keeper-preview-row__body">
                      <span class="keeper-preview-row__meta">
                        {kindLabel(suggestion.kind)} change · {formatDate(suggestion.updatedAt)}
                      </span>
                      <span class="keeper-preview-row__value">{suggestionPreviewText(suggestion)}</span>
                    </span>
                    <span class="keeper-link-button keeper-preview-row__action">Review suggestion</span>
                  </button>
                {/each}
              </div>
            {:else if hasLoadedOnce}
              <p class="keeper-muted keeper-panel__empty">No suggestions to review right now.</p>
            {:else}
              <div aria-hidden="true">
                <p class="keeper-skeleton-line"></p>
                <p class="keeper-skeleton-line keeper-skeleton-line--short"></p>
              </div>
            {/if}
          </section>

          <section class="keeper-panel" aria-labelledby="keeper-background-heading">
            <div class="keeper-section-heading">
              <h3 id="keeper-background-heading">Background work</h3>
              <button type="button" class="keeper-link-button" onclick={() => setTab('Tasks')}>View tasks</button>
            </div>
            {#if overviewTasks.length > 0}
              <div class="keeper-task-rows">
                {#each overviewTasks as task (task.id)}{@const percent = progress(task)}
                  <button
                    type="button"
                    class="keeper-task-row__main keeper-task-row--compact"
                    onclick={() => openTaskDetail(task.id)}
                  >
                    <span class="keeper-task-row__title">{labelForOperation(task.operation)}</span>
                    <span class="keeper-task-row__status">
                      {statusLabel(task.status)}{percent === null ? '' : ` · ${percent}%`}
                      {#if task.status === 'waiting' && task.waitReason}
                        · {task.waitReason}{/if}
                    </span>
                    {#if task.status === 'failed' && task.error}
                      <span class="keeper-task-row__counts">{task.error}</span>
                    {/if}
                  </button>
                {/each}
              </div>
            {:else if hasLoadedOnce}
              <p class="keeper-muted keeper-panel__empty">No background work right now.</p>
            {:else}
              <div aria-hidden="true">
                <p class="keeper-skeleton-line"></p>
                <p class="keeper-skeleton-line keeper-skeleton-line--short"></p>
              </div>
            {/if}
          </section>
        </div>

        <section class="keeper-recent" aria-labelledby="keeper-recent-heading">
          <div class="keeper-section-heading">
            <h3 id="keeper-recent-heading">Recent activity</h3>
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
                  onclick={() => openReviewList()}
                  ><span>Photo proposal</span><span>Needs review · {formatDate(item.suggestion.updatedAt)}</span
                  ></button
                >{:else}<a class="keeper-result-row" href={`/photos/${item.assetId}`}
                  ><span>Reviewed photo change</span><span>{item.status} · {formatDate(item.createdAt)}</span></a
                >{/if}{:else}<p class="keeper-muted">No recent results yet.</p>{/each}
          </div>
        </section>
      </section>
    {:else if tab === 'Review'}
      <section class="keeper-section" aria-labelledby="keeper-review-heading">
        <div class="keeper-section-heading">
          <h2 id="keeper-review-heading">Review changes</h2>
          {#if hasLoadedOnce}<span class="keeper-muted"
              >Showing {suggestions.length} suggestion{suggestions.length === 1 ? '' : 's'}</span
            >{/if}
        </div>
        {#if suggestions.length === 0 && hasLoadedOnce}
          <section class="keeper-empty-state" id="keeper-review-empty" tabindex="-1">
            <strong>No changes to review</strong>
            <p>Keeper shows the photo, the current value, the suggested value, and the evidence together.</p>
          </section>
        {/if}
        <div class="keeper-review-list">
          {#each suggestions as suggestion (suggestion.id)}
            {@const currentRows = suggestionValueRows(suggestion.before)}
            {@const suggestedRows = suggestionValueRows(suggestion.after)}
            {@const navigational = suggestion.kind === 'cleanup' || suggestion.kind === 'share'}
            <article
              class="keeper-review-card"
              class:keeper-review-card--targeted={selectedSuggestionId === suggestion.id}
              data-suggestion-id={suggestion.id}
              tabindex="-1"
              aria-label="{kindLabel(suggestion.kind)} change for one photo"
            >
              <div class="keeper-review-card__photo">
                {#if failedThumbnails[suggestion.id]}
                  <span class="keeper-photo-fallback keeper-photo-fallback--large">Preview unavailable</span>
                {:else}
                  <img
                    src={`/api/assets/${suggestion.assetId}/thumbnail?size=thumbnail`}
                    alt=""
                    loading="lazy"
                    onerror={() => (failedThumbnails = { ...failedThumbnails, [suggestion.id]: true })}
                  />
                {/if}
                <a href={`/photos/${suggestion.assetId}`}>Open photo</a>
              </div>
              <div class="keeper-review-card__body">
                <p class="keeper-card__meta">
                  <span>{kindLabel(suggestion.kind)} change</span>
                  <span>{formatDate(suggestion.updatedAt)}</span>
                </p>
                <dl>
                  <div>
                    <dt>Current value</dt>
                    <dd>
                      {#each currentRows as row, index (index)}{index > 0 ? ' · ' : ''}{row.text}{/each}
                    </dd>
                  </div>
                  <div>
                    <dt>Suggested value</dt>
                    <dd>
                      {#each suggestedRows as row, index (index)}{index > 0
                          ? ' · '
                          : ''}{row.text}{/each}{#if suggestion.kind === 'date' || suggestion.kind === 'location'}
                        · estimated where shown{/if}
                    </dd>
                  </div>
                </dl>
                <div class="keeper-evidence">
                  <h4>Why Keeper suggested this</h4>
                  {#if suggestion.evidence.length === 0}
                    <p class="keeper-muted">No supporting evidence provided</p>
                  {:else}
                    <ul>
                      {#each suggestion.evidence.slice(0, 3) as evidence, index (evidence.id ?? index)}<li>
                          {evidence.summary}{#if evidence.confidence}
                            <span class="keeper-evidence__confidence">({evidence.confidence} confidence)</span>{/if}
                        </li>{/each}
                    </ul>
                    {#if suggestion.evidence.length > 3}
                      <details class="keeper-evidence__more">
                        <summary>Show all {suggestion.evidence.length} reasons</summary>
                        <ul>
                          {#each suggestion.evidence.slice(3) as evidence, index (evidence.id ?? index)}<li>
                              {evidence.summary}{#if evidence.confidence}
                                <span class="keeper-evidence__confidence">({evidence.confidence} confidence)</span>{/if}
                            </li>{/each}
                        </ul>
                      </details>
                    {/if}
                  {/if}
                </div>
                <p class="keeper-muted keeper-review-card__locks">
                  Field locks: {suggestion.lockedFields.length > 0 ? suggestion.lockedFields.join(', ') : 'none'}
                </p>
                {#if suggestionErrors[suggestion.id]}
                  <p class="keeper-feedback keeper-feedback--error" role="alert">
                    {suggestionErrors[suggestion.id]}
                    <button
                      type="button"
                      class="keeper-link-button"
                      data-testid="keeper-reload-suggestions"
                      onclick={() => reloadSuggestions()}>Reload suggestions</button
                    >
                  </p>
                {/if}
                <div class="keeper-card__actions">
                  {#if navigational}
                    <a class="keeper-button" href={`/photos/${suggestion.assetId}`}>Review in photo</a>
                    <button
                      type="button"
                      class="keeper-button keeper-button--quiet"
                      onclick={() => void review(suggestion, 'dismiss')}
                      disabled={busy}>Dismiss</button
                    >
                  {:else}
                    <button
                      type="button"
                      class="keeper-button"
                      onclick={() => void review(suggestion, 'accept')}
                      disabled={busy}>Apply change</button
                    ><button
                      type="button"
                      class="keeper-button keeper-button--quiet"
                      onclick={() => void review(suggestion, 'dismiss')}
                      disabled={busy}>Dismiss</button
                    >
                  {/if}
                </div>
                <details class="keeper-technical">
                  <summary>Technical details</summary>
                  <p class="keeper-muted">Photo ID: {suggestion.assetId}</p>
                  <p class="keeper-muted">Asset revision: {suggestion.assetRevision}</p>
                  <p class="keeper-muted">Evidence revision: {suggestion.evidenceRevision}</p>
                  <p class="keeper-muted">Current raw: {JSON.stringify(suggestion.before)}</p>
                  <p class="keeper-muted">Suggested raw: {JSON.stringify(suggestion.after)}</p>
                </details>
              </div>
            </article>
          {/each}
        </div>
      </section>
    {:else if tab === 'Tasks'}
      <section class="keeper-section" aria-labelledby="keeper-tasks-heading">
        <div class="keeper-section-heading">
          <h2 id="keeper-tasks-heading">Tasks</h2>
          <button type="button" class="keeper-button" onclick={() => void openTaskComposer()}>New task</button>
        </div>

        {#if taskComposerOpen}
          <section class="keeper-composer" aria-labelledby="keeper-composer-heading" data-testid="keeper-task-composer">
            <h3 id="keeper-composer-heading" tabindex="-1">Start new work</h3>
            <div class="keeper-form-grid">
              <label
                >Operation
                <select bind:value={taskForm.operation} aria-describedby="keeper-operation-help">
                  {#each operations as item (item.value)}<option value={item.value}>{item.label}</option>{/each}
                </select>
              </label>
              <p class="keeper-form-description" id="keeper-operation-help">{operation?.description}</p>
            </div>
            <fieldset class="keeper-fieldset">
              <legend>Choose photos</legend>
              <div class="keeper-form-grid">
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
                {#if taskForm.scope === 'date_range'}
                  <label>From<input type="date" bind:value={taskForm.from} /></label>
                  <label>To<input type="date" bind:value={taskForm.to} /></label>
                {/if}
                {#if taskForm.scope === 'current_selection'}<p class="keeper-form-note">
                    The current photo selection is captured when you start. Open Keeper from a selection to use it.
                  </p>{/if}
                {#if taskForm.scope === 'entire_library'}<p class="keeper-form-note">
                    This task will process your entire library. It stays reversible: changes are proposals until
                    reviewed.
                  </p>{/if}
                <details class="keeper-form-wide keeper-advanced">
                  <summary>Advanced identifiers</summary>
                  {#if taskForm.scope === 'album'}
                    <label>Album ID<input bind:value={taskForm.albumId} placeholder="Album ID" /></label>
                  {/if}
                  {#if taskForm.scope === 'selection' || taskForm.scope === 'current_selection'}
                    <label class="keeper-form-wide"
                      >Photo IDs<input
                        bind:value={taskForm.assetIds}
                        placeholder="Paste photo IDs separated by spaces"
                      /></label
                    >
                  {/if}
                  {#if taskForm.scope !== 'album' && taskForm.scope !== 'selection' && taskForm.scope !== 'current_selection'}
                    <p class="keeper-form-note">
                      Album and photo ID fields appear when the scope is an album, selection, or current selection.
                    </p>
                  {/if}
                </details>
              </div>
            </fieldset>
            <fieldset class="keeper-fieldset">
              <legend>Start time</legend>
              <div class="keeper-form-grid">
                <label
                  >When
                  <select bind:value={taskForm.timing}
                    ><option value="now">Now</option><option value="once_later">Once later</option><option
                      value="repeat_schedule">Use configured repeat schedule</option
                    ></select
                  >
                </label>
                {#if taskForm.timing !== 'now'}<label
                    >Start at<input type="datetime-local" bind:value={taskForm.at} /></label
                  >{/if}
              </div>
            </fieldset>
            <div class="keeper-form-options">
              <label><input type="checkbox" bind:checked={taskForm.dates} /> Dates</label><label
                ><input type="checkbox" bind:checked={taskForm.places} /> Places</label
              ><label><input type="checkbox" bind:checked={taskForm.descriptions} /> Descriptions</label><label
                ><input type="checkbox" bind:checked={taskForm.revisit} /> Revisit processed photos</label
              >
            </div>
            <p class="keeper-form-summary">
              <strong>Before starting</strong><span
                >{labelForOperation(taskForm.operation)} · {taskForm.scope.replaceAll('_', ' ')} · {taskForm.timing ===
                'now'
                  ? 'starts now'
                  : 'scheduled'}</span
              ><small
                >Expected outputs are proposals and private findings. Existing dates, places, descriptions, tags,
                albums, and sharing remain unchanged until review or direct action.</small
              >
            </p>
            {#if taskFormError}
              <p class="keeper-feedback keeper-feedback--error" role="alert" data-testid="keeper-task-form-error">
                {taskFormError}
              </p>
            {/if}
            <div class="keeper-composer__actions">
              <button type="button" class="keeper-button" onclick={() => void startTask()} disabled={busy}>
                {taskForm.timing === 'now' ? 'Start task' : 'Schedule task'}
              </button>
              <button
                type="button"
                class="keeper-button keeper-button--quiet"
                onclick={() => {
                  taskComposerOpen = false;
                  taskFormError = '';
                }}>Cancel</button
              >
            </div>
          </section>
        {/if}

        <div class="keeper-task-filters" role="group" aria-label="Task status">
          <span>
            {#each ['Active', 'Scheduled', 'Completed'] as filter (filter)}<button
                type="button"
                aria-pressed={taskFilter === filter}
                class:keeper-filter--active={taskFilter === filter}
                onclick={() => (taskFilter = filter as TaskFilter)}>{filter}</button
              >{/each}
          </span>
        </div>
        {#if visibleTasks.length === 0}
          <section class="keeper-empty-state">
            <strong>No {taskFilter.toLowerCase()} tasks</strong>
            <p>Choose a structured operation when you are ready.</p>
          </section>
        {/if}
        <div class="keeper-task-list">
          {#each visibleTasks as task (task.id)}{@const percent = progress(task)}
            <article class:keeper-task--selected={selectedTaskId === task.id} class="keeper-task-row">
              <button type="button" class="keeper-task-row__main" onclick={() => void selectTask(task.id)}
                ><span class="keeper-task-row__title">{labelForOperation(task.operation)}</span><span
                  class="keeper-task-row__scope">{scopeLabel(task.scope)} · fixed when started</span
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
        {#if selectedTask}<article class="keeper-task-detail" aria-label="Task detail" tabindex="-1">
            <div class="keeper-section-heading">
              <div>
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
              Scope: {scopeLabel(selectedTask.scope)} · Started {formatDate(selectedTask.createdAt)}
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
              <summary>Technical details</summary>
              <p class="keeper-muted">Task ID: {selectedTask.id}</p>
              <p class="keeper-muted">Raw scope: {JSON.stringify(selectedTask.scope)}</p>
              <p class="keeper-muted">
                Detailed provider and worker diagnostics are available to administrators. This task view keeps
                family-facing status readable.
              </p>
            </details>
          </article>{/if}
      </section>
    {:else}
      <section class="keeper-section" aria-labelledby="keeper-settings-heading">
        <div class="keeper-section-heading">
          <h2 id="keeper-settings-heading">Settings</h2>
        </div>
        <p class="keeper-muted">
          These choices affect incoming uploads and future tasks. Existing photos change only when you start an explicit
          task.
        </p>

        <section class="keeper-settings-group" aria-labelledby="keeper-settings-background">
          <h3 id="keeper-settings-background">Background work</h3>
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
          </div>
        </section>

        <section class="keeper-settings-group" aria-labelledby="keeper-settings-automatic">
          <h3 id="keeper-settings-automatic">Automatic changes</h3>
          <p class="keeper-muted">
            {autoFillFields
              ? 'Automatic filling is enabled for empty fields.'
              : 'Suggested changes wait for your review.'}
          </p>
          <div class="keeper-settings-grid">
            <label
              ><span>Fill empty fields automatically</span><input
                type="checkbox"
                bind:checked={autoFillFields}
                disabled={busy}
                onchange={(event) => {
                  const value = event.currentTarget.checked;
                  void updateSettings(
                    { automatic: value },
                    value
                      ? 'Empty fields will fill automatically; every fill is journaled and undoable.'
                      : 'Every change will wait for review.',
                  );
                }}
              /></label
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
            >
          </div>
        </section>

        <section class="keeper-settings-group" aria-labelledby="keeper-settings-suggestions">
          <h3 id="keeper-settings-suggestions">Suggestions</h3>
          <div class="keeper-settings-grid">
            <label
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
        </section>

        <section class="keeper-settings-note">
          <strong>{incomingActive ? 'Incoming processing is on' : 'Incoming processing is paused'}</strong>
          <p>
            Manual editing, sharing, deletion, native tags, and curated albums always remain direct user actions. Keeper
            sends photo previews to the configured vision provider; your Immich login controls access.
          </p>
        </section>
      </section>
    {/if}
  {/if}
</section>

<style>
  .keeper-workspace {
    display: grid;
    gap: 1rem;
    color: var(--family-ink, inherit);
  }

  .keeper-visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  .keeper-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    border-bottom: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    padding-bottom: 0.25rem;
  }

  .keeper-tabs {
    display: flex;
    gap: 0.25rem;
    overflow: auto;
  }
  .keeper-tabs button {
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    cursor: pointer;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    padding: 0.65rem 0.8rem;
    white-space: nowrap;
    font-size: 0.85rem;
  }
  .keeper-tabs button:hover,
  .keeper-tab--active {
    border-bottom-color: var(--family-sage, var(--immich-primary)) !important;
    color: var(--family-ink, inherit) !important;
  }

  .keeper-feedback {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
    margin: 0;
    border: 1px solid color-mix(in srgb, var(--family-sage, var(--immich-primary)) 30%, transparent);
    border-radius: 0.65rem;
    padding: 0.7rem 0.85rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 10%, transparent);
    font-size: 0.85rem;
  }
  .keeper-feedback--error {
    border-color: color-mix(in srgb, #b42318 35%, transparent);
    background: color-mix(in srgb, #b42318 8%, transparent);
    color: #b42318;
  }

  .keeper-connect {
    display: grid;
    gap: 0.6rem;
    justify-items: start;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1.5rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-connect h2 {
    margin: 0;
    font-size: 1.5rem;
  }
  .keeper-connect p {
    max-width: 38rem;
    margin: 0;
  }

  .keeper-section {
    min-width: 0;
    display: grid;
    gap: 1rem;
  }
  .keeper-section-heading {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 1rem;
  }
  .keeper-section h2 {
    margin: 0;
    font-size: 1.5rem;
    font-weight: 700;
  }
  .keeper-section h3 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 700;
  }

  .keeper-next {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1rem 1.25rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-next h3 {
    margin: 0 0 0.3rem;
    font-size: 1.15rem;
  }
  .keeper-next p {
    margin: 0;
    max-width: 46rem;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.88rem;
  }

  .keeper-skeleton-line {
    margin: 0.4rem 0;
    width: 70%;
    height: 0.8rem;
    border-radius: 99px;
    background: color-mix(in srgb, var(--family-ink-muted, currentColor) 18%, transparent);
    animation: keeper-skeleton-pulse 1.4s ease-in-out infinite;
  }
  .keeper-skeleton-line--short {
    width: 40%;
  }
  @keyframes keeper-skeleton-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.45;
    }
  }

  .keeper-overview-grid {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1rem;
  }
  @media (min-width: 64rem) {
    .keeper-overview-grid {
      grid-template-columns: minmax(0, 2fr) minmax(16rem, 1fr);
    }
  }

  .keeper-panel {
    display: grid;
    align-content: start;
    gap: 0.8rem;
    min-width: 0;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-panel__empty {
    padding: 1rem 0;
  }

  .keeper-preview-list {
    display: grid;
    gap: 0.55rem;
  }
  .keeper-preview-row {
    display: grid;
    grid-template-columns: 3.25rem minmax(0, 1fr) auto;
    align-items: center;
    gap: 0.75rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.65rem;
    padding: 0.5rem;
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-align: start;
  }
  .keeper-preview-row:hover {
    border-color: var(--family-sage, var(--immich-primary));
  }
  .keeper-preview-row__photo {
    display: grid;
    place-items: center;
    width: 3.25rem;
    height: 3.25rem;
    overflow: hidden;
    border-radius: 0.5rem;
    background: var(--family-muted, color-mix(in srgb, currentColor 8%, transparent));
  }
  .keeper-preview-row__photo img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .keeper-preview-row__body {
    display: grid;
    gap: 0.2rem;
    min-width: 0;
  }
  .keeper-preview-row__meta {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 60%, transparent));
    font-size: 0.72rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .keeper-preview-row__value {
    overflow: hidden;
    color: var(--family-ink, inherit);
    font-size: 0.85rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .keeper-preview-row__action {
    white-space: nowrap;
  }

  .keeper-photo-fallback {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    min-height: 3.25rem;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 60%, transparent));
    font-size: 0.7rem;
    text-align: center;
  }
  .keeper-photo-fallback--large {
    aspect-ratio: 1;
    min-height: 7rem;
    font-size: 0.78rem;
  }

  .keeper-task-rows {
    display: grid;
    gap: 0.5rem;
  }
  .keeper-task-row--compact {
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.65rem;
    padding: 0.6rem 0.7rem;
  }

  .keeper-recent {
    display: grid;
    gap: 0.8rem;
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
    font-weight: 600;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .keeper-button--quiet {
    background: transparent;
    border-color: var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    color: inherit;
  }
  .keeper-button--quiet:hover {
    border-color: var(--family-sage, var(--immich-primary));
    background: var(--family-sage-wash, color-mix(in srgb, var(--immich-primary) 10%, transparent));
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

  .keeper-card__actions,
  .keeper-task-row__actions,
  .keeper-heading-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.55rem;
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

  .keeper-review-list {
    display: grid;
    gap: 1rem;
  }
  .keeper-review-card {
    display: grid;
    grid-template-columns: minmax(8rem, 12rem) minmax(0, 1fr);
    gap: 1rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-review-card--targeted {
    border-color: var(--family-sage, var(--immich-primary));
  }
  .keeper-review-card__photo img,
  .keeper-review-card__photo .keeper-photo-fallback--large {
    width: 100%;
    border-radius: 0.55rem;
    object-fit: cover;
    background: var(--family-muted, color-mix(in srgb, currentColor 8%, transparent));
  }
  .keeper-review-card__photo img {
    aspect-ratio: 1;
  }
  .keeper-review-card__photo a {
    display: block;
    margin-top: 0.35rem;
    color: var(--family-sage-strong, var(--immich-primary));
    font-size: 0.78rem;
    text-align: center;
  }
  .keeper-review-card__body {
    min-width: 0;
    display: grid;
    gap: 0.7rem;
    align-content: start;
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
  .keeper-review-card__body dl {
    display: grid;
    gap: 0.4rem;
    margin: 0;
  }
  .keeper-review-card__body dl div {
    display: grid;
    grid-template-columns: 8.5rem minmax(0, 1fr);
    gap: 0.5rem;
    border-radius: 0.45rem;
    padding: 0.5rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 7%, transparent);
    font-size: 0.82rem;
  }
  .keeper-review-card__body dt {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
  }
  .keeper-review-card__body dd {
    margin: 0;
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  .keeper-evidence h4 {
    margin: 0 0 0.3rem;
    font-size: 0.85rem;
  }
  .keeper-evidence ul {
    margin: 0;
    padding-left: 1.1rem;
    font-size: 0.8rem;
  }
  .keeper-evidence ul li {
    margin: 0.15rem 0;
  }
  .keeper-evidence__confidence {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 60%, transparent));
  }
  .keeper-evidence__more summary {
    cursor: pointer;
    color: var(--family-sage-strong, var(--immich-primary));
    font-size: 0.78rem;
  }
  .keeper-review-card__locks {
    font-size: 0.75rem;
  }
  .keeper-technical {
    border-top: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    padding-top: 0.6rem;
    font-size: 0.78rem;
  }
  .keeper-technical summary {
    cursor: pointer;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
  }

  .keeper-composer {
    display: grid;
    gap: 0.9rem;
    border: 1px solid var(--family-sage, var(--immich-primary));
    border-radius: 0.75rem;
    padding: 1rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-composer h3 {
    margin: 0;
    font-size: 1.1rem;
  }
  .keeper-composer__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.55rem;
  }
  .keeper-fieldset {
    display: grid;
    gap: 0.6rem;
    margin: 0;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.65rem;
    padding: 0.75rem;
  }
  .keeper-fieldset legend {
    padding: 0 0.35rem;
    font-size: 0.78rem;
    font-weight: 700;
  }
  .keeper-form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: 0.65rem;
  }
  .keeper-form-grid label {
    display: grid;
    gap: 0.3rem;
    font-size: 0.78rem;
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
  .keeper-advanced summary {
    cursor: pointer;
    color: var(--family-sage-strong, var(--immich-primary));
    font-size: 0.78rem;
  }
  .keeper-advanced[open] {
    display: grid;
    gap: 0.6rem;
  }
  .keeper-form-options {
    display: flex;
    flex-wrap: wrap;
    gap: 0.7rem 1rem;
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
    border-radius: 0.5rem;
    padding: 0.65rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 8%, transparent);
    font-size: 0.8rem;
  }
  .keeper-form-summary small {
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    line-height: 1.4;
  }

  .keeper-task-filters {
    margin: 0;
  }
  .keeper-task-filters span {
    display: inline-flex;
    gap: 0.15rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.6rem;
    padding: 0.15rem;
  }
  .keeper-task-filters button {
    border: 0;
    border-radius: 0.45rem;
    padding: 0.42rem 0.65rem;
    background: transparent;
    cursor: pointer;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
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
    display: grid;
    gap: 0.6rem;
    border: 1px solid var(--family-sage, var(--immich-primary));
    border-radius: 0.75rem;
    padding: 1rem;
    background: var(--family-surface-raised, transparent);
  }
  .keeper-task-detail details {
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

  .keeper-settings-group {
    display: grid;
    gap: 0.6rem;
  }
  .keeper-settings-group h3 {
    margin: 0;
    font-size: 0.95rem;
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
    background: var(--family-surface-raised, transparent);
    font-size: 0.82rem;
  }
  .keeper-settings-note {
    display: grid;
    gap: 0.35rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.75rem;
    padding: 1rem;
    background: color-mix(in srgb, var(--family-sage, var(--immich-primary)) 8%, transparent);
  }
  .keeper-settings-note p {
    margin: 0;
    color: var(--family-ink-muted, color-mix(in srgb, currentColor 65%, transparent));
    font-size: 0.8rem;
  }

  .keeper-legacy-grid {
    display: grid;
    grid-template-columns: 12rem 1fr;
    gap: 1rem;
  }
  .keeper-legacy-grid aside {
    display: grid;
    align-content: start;
    gap: 0.3rem;
  }
  .keeper-legacy-grid aside button {
    border: 0;
    border-radius: 0.4rem;
    padding: 0.55rem;
    background: transparent;
    color: inherit;
    cursor: pointer;
    text-align: start;
  }
  .keeper-legacy-selected {
    background: var(--family-sage-wash, color-mix(in srgb, var(--immich-primary) 12%, transparent)) !important;
  }
  .keeper-legacy-messages {
    display: grid;
    max-height: 16rem;
    gap: 0.45rem;
    margin-bottom: 0.7rem;
    overflow: auto;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.6rem;
    padding: 0.65rem;
    background: var(--family-surface-raised, transparent);
    font-size: 0.8rem;
  }
  .keeper-legacy-messages p {
    margin: 0;
  }
  .keeper-legacy-compose {
    display: grid;
    gap: 0.4rem;
  }
  .keeper-legacy-compose label {
    font-size: 0.75rem;
  }
  .keeper-legacy-compose textarea {
    min-height: 4rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 20%, transparent));
    border-radius: 0.5rem;
    background: transparent;
    padding: 0.55rem;
    color: inherit;
  }
  .keeper-legacy-compose button,
  .keeper-legacy-status button,
  .keeper-feedback button {
    width: max-content;
    border: 1px solid var(--family-sage, var(--immich-primary));
    border-radius: 0.45rem;
    padding: 0.4rem 0.65rem;
    background: var(--family-sage, var(--immich-primary));
    color: #fff;
    cursor: pointer;
    font-size: 0.78rem;
  }
  .keeper-legacy-status,
  .keeper-legacy-schedule {
    display: grid;
    gap: 0.45rem;
    margin-top: 0.8rem;
    border: 1px solid var(--family-border, color-mix(in srgb, currentColor 15%, transparent));
    border-radius: 0.6rem;
    padding: 0.7rem;
    font-size: 0.8rem;
  }
  .keeper-legacy-status p {
    margin: 0;
  }
  .keeper-legacy-schedule label {
    display: flex;
    justify-content: space-between;
    gap: 0.7rem;
  }

  @media (max-width: 1023px) {
    .keeper-preview-row {
      grid-template-columns: 3rem minmax(0, 1fr);
    }
    .keeper-preview-row__action {
      display: none;
    }
  }
  @media (max-width: 767px) {
    .keeper-toolbar {
      flex-direction: column;
      align-items: stretch;
    }
    .keeper-next {
      flex-direction: column;
      align-items: flex-start;
    }
    .keeper-section-heading {
      flex-direction: column;
      align-items: flex-start;
      gap: 0.5rem;
    }
    .keeper-review-card {
      grid-template-columns: 1fr;
    }
    .keeper-review-card__photo {
      display: flex;
      align-items: end;
      gap: 0.7rem;
    }
    .keeper-review-card__photo img,
    .keeper-review-card__photo .keeper-photo-fallback--large {
      width: 6.5rem;
    }
    .keeper-review-card__body dl div {
      grid-template-columns: 1fr;
      gap: 0.15rem;
    }
    .keeper-result-row {
      display: grid;
      gap: 0.25rem;
    }
    .keeper-result-row span:last-child {
      text-align: start;
    }
    .keeper-task-row {
      display: grid;
      gap: 0.5rem;
    }
    .keeper-button,
    .keeper-button--quiet,
    .keeper-tabs button,
    .keeper-task-filters button,
    .keeper-preview-row,
    .keeper-legacy-grid aside button {
      min-height: 2.75rem;
    }
    .keeper-legacy-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
