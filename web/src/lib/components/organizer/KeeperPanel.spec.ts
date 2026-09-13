import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
import KeeperPanel from './KeeperPanel.svelte';
import {
  keeperCreateSession,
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
  organizer,
  organizerAcceptSuggestion,
  organizerActivityPage,
  organizerCreateTask,
  organizerDismissSuggestion,
  organizerSuggestions,
  OrganizerRequestError,
} from './api';
import type { KeeperRun, OrganizerStatus, Suggestion } from './api';

// happy-dom's selector engine does not implement `:checked` for <option>
// elements. Svelte 5's select binding reads the chosen option through
// querySelector(':checked'), so without this shim every select in the spec
// resolves to its first option. Emulate the browser behavior for this file.
beforeAll(() => {
  const original = HTMLSelectElement.prototype.querySelector;
  HTMLSelectElement.prototype.querySelector = function patchedQuerySelector(
    this: HTMLSelectElement,
    selectors: string,
  ) {
    if (selectors === ':checked' || selectors === '[selected]') {
      const options = Array.from(this.options ?? []);
      const selected =
        options.find((option) => option.selected) ??
        options.find((option) => option.hasAttribute('selected')) ??
        (this.selectedIndex >= 0 ? options[this.selectedIndex] : undefined);
      return selected ?? null;
    }
    return original.call(this, selectors) as Element | null;
  };
});

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  keeperCreateSession: vi.fn(),
  keeperEnqueueContextualMessage: vi.fn(),
  keeperEnqueueLegacyMessage: vi.fn(),
  keeperEnqueueMessage: vi.fn(),
  keeperEvents: vi.fn(),
  keeperMessages: vi.fn(),
  keeperResume: vi.fn(),
  keeperRun: vi.fn(),
  keeperSchedule: vi.fn(),
  keeperSessions: vi.fn(),
  keeperSessionRuns: vi.fn(),
  keeperSetSchedule: vi.fn(),
  keeperStop: vi.fn(),
  organizer: vi.fn(),
  organizerAcceptSuggestion: vi.fn(),
  organizerActivityPage: vi.fn(),
  organizerCreateTask: vi.fn(),
  organizerDismissSuggestion: vi.fn(),
  organizerSuggestions: vi.fn(),
}));

const session = {
  id: 'session-one',
  title: 'Archive keeper',
  summary: '',
  summary_seq: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const run: KeeperRun = {
  id: 'run-one',
  session: session.id,
  source: 'chat',
  status: 'waiting',
  prompt: 'Review my archive',
  asset_ids: [],
  stop_requested: false,
  slice_turns: 1,
  slice_tool_calls: 1,
  slice_mutations: 0,
  total_turns: 1,
  total_tool_calls: 1,
  total_mutations: 0,
  checkpoint: { messageSeq: 4 },
  blocked_reason: 'quota',
  error: null,
  created_at: '2026-01-01T00:00:00.000Z',
};

function setup() {
  familyKeeperStore.updateContext({
    currentAssetId: undefined,
    selectedAssetIds: [],
    album: undefined,
    search: undefined,
  });
  familyKeeperStore.setActiveSession('');
  familyKeeperStore.setDraft('');
  vi.mocked(keeperSessions).mockResolvedValue({ sessions: [session], nextCursor: null });
  vi.mocked(keeperSchedule).mockResolvedValue({ enabled: false, hour: 3, time_zone: 'UTC' });
  vi.mocked(keeperMessages).mockResolvedValue({ messages: [], nextCursor: null });
  vi.mocked(keeperSessionRuns).mockResolvedValue({ runs: [run], nextCursor: null });
  vi.mocked(keeperEvents).mockResolvedValue({
    events: [{ seq: 1, run: run.id, type: 'run.checkpoint', data: {}, created_at: '2026-01-01T00:00:00.000Z' }],
    nextCursor: null,
  });
  vi.mocked(keeperRun).mockResolvedValue(run);
  vi.mocked(keeperCreateSession).mockResolvedValue({ ...session, id: 'session-two', title: 'New keeper' });
  vi.mocked(keeperEnqueueMessage).mockResolvedValue({
    run,
    message: {
      seq: 2,
      id: 'message-one',
      session: session.id,
      run: run.id,
      role: 'user',
      content: 'Hello',
      created_at: '2026-01-01T00:00:00.000Z',
    },
  });
  vi.mocked(keeperEnqueueContextualMessage).mockResolvedValue({
    run,
    message: {
      seq: 2,
      id: 'message-one',
      session: session.id,
      run: run.id,
      role: 'user',
      content: 'Hello',
      created_at: '2026-01-01T00:00:00.000Z',
    },
  });
  vi.mocked(keeperEnqueueLegacyMessage).mockResolvedValue({
    run,
    message: {
      seq: 2,
      id: 'message-one',
      session: session.id,
      run: run.id,
      role: 'user',
      content: 'Hello',
      created_at: '2026-01-01T00:00:00.000Z',
    },
  });
  vi.mocked(keeperStop).mockResolvedValue({ ...run, status: 'stopped' });
  vi.mocked(keeperResume).mockResolvedValue({ ...run, status: 'queued', blocked_reason: null });
  vi.mocked(keeperSetSchedule).mockResolvedValue({ enabled: true, hour: 3, time_zone: 'UTC' });
  // Default to the legacy path (older worker, 404 on family routes) so the
  // legacy tests keep exercising the durable-session surface. Structured
  // tests override these per test.
  vi.mocked(organizer).mockRejectedValue(new OrganizerRequestError('Not found', 404));
  vi.mocked(organizerSuggestions).mockResolvedValue({ suggestions: [], nextCursor: null });
  vi.mocked(organizerActivityPage).mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(organizerAcceptSuggestion).mockResolvedValue({} as never);
  vi.mocked(organizerDismissSuggestion).mockResolvedValue({} as never);
}

const status: OrganizerStatus = {
  connected: true,
  settings: {},
  counts: [],
  usage: [],
  runs: [],
  provider: { model: '', configured: true },
};

function makeSuggestion(overrides: Partial<Suggestion> & { id: string }): Suggestion {
  return {
    assetId: `asset-${overrides.id}`,
    kind: 'description',
    status: 'pending',
    assetRevision: '10',
    evidenceRevision: '3',
    before: { description: null },
    after: { description: 'A sunny picnic by the lake' },
    lockedFields: [],
    evidence: [{ id: 'ev-1', kind: 'visual', summary: 'Basket and blanket on grass', confidence: 'high' }],
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

/** Overrides the default legacy-path mocks so the structured workspace loads. */
function useStructuredWorkspace() {
  vi.mocked(organizer).mockResolvedValue(status);
}

describe('KeeperPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setup();
  });

  it('shows persistent sessions and queues a message with plain continuation text', async () => {
    const view = render(KeeperPanel);
    await view.findByRole('button', { name: 'Archive keeper' });
    const input = view.getByLabelText('Message Keeper');
    await fireEvent.input(input, { target: { value: 'Hello Keeper' } });
    await fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(keeperEnqueueMessage).toHaveBeenCalledWith(session.id, 'Hello Keeper', expect.anything()),
    );
    expect(await view.findByText(/keep working if you close this panel/)).toBeInTheDocument();
    expect(view.queryByText(/worker|checkpoint|bounded slice/i)).not.toBeInTheDocument();
  });

  it('shows quota/checkpoint state and supports stop then resume', async () => {
    const view = render(KeeperPanel);
    expect(await view.findByText(/waiting for today’s review limit/)).toBeInTheDocument();
    expect(view.getByText(/Keeper saved its progress/)).toBeInTheDocument();
    await fireEvent.click(view.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(keeperStop).toHaveBeenCalledWith(run.id));
    await fireEvent.click(view.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(keeperResume).toHaveBeenCalledWith(run.id));
  });

  it('exposes the server-local three o’clock schedule control', async () => {
    const view = render(KeeperPanel);
    const schedule = await view.findByRole('region', { name: 'Keeper schedule' });
    expect(schedule).toHaveTextContent('Start hour (server local time)');
    expect(schedule.querySelector('input[type="number"]')).toHaveValue(3);
    await fireEvent.click(view.getByRole('checkbox', { name: 'Enable' }));
    await waitFor(() => expect(keeperSetSchedule).toHaveBeenCalledWith({ enabled: true, hour: 3, timeZone: 'UTC' }));
  });

  it('sends the current library context when the server accepts family messages', async () => {
    familyKeeperStore.updateContext({
      currentAssetId: 'asset-current',
      selectedAssetIds: ['asset-selected'],
      album: { id: 'album-one', title: 'Birthday' },
      search: { query: 'birthday' },
    });
    const view = render(KeeperPanel);
    await view.findByRole('button', { name: 'Archive keeper' });
    await fireEvent.input(view.getByLabelText('Message Keeper'), { target: { value: 'Group these photos' } });
    await fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(keeperEnqueueContextualMessage).toHaveBeenCalledWith(
        session.id,
        {
          content: 'Group these photos',
          assetIds: ['asset-selected', 'asset-current'],
          context: familyKeeperStore.context,
        },
        expect.anything(),
      ),
    );
    expect(familyKeeperStore.contextDelivery).toBe('accepted');
  });

  it('requires an explicit unscoped send when legacy servers cannot carry album/search context', async () => {
    familyKeeperStore.updateContext({ album: { id: 'album-one', title: 'Birthday' }, search: { query: 'birthday' } });
    vi.mocked(keeperEnqueueContextualMessage).mockRejectedValueOnce(
      new OrganizerRequestError('Invalid keeper message', 400),
    );
    const view = render(KeeperPanel);
    await view.findByRole('button', { name: 'Archive keeper' });
    await fireEvent.input(view.getByLabelText('Message Keeper'), { target: { value: 'Organize these' } });
    await fireEvent.click(view.getByRole('button', { name: 'Send' }));
    expect(await view.findByTestId('keeper-legacy-context-choice')).toBeInTheDocument();
    expect(keeperEnqueueLegacyMessage).not.toHaveBeenCalled();
    await fireEvent.click(view.getByRole('button', { name: 'Send without context' }));
    await waitFor(() =>
      expect(keeperEnqueueLegacyMessage).toHaveBeenCalledWith(
        session.id,
        { content: 'Organize these' },
        expect.anything(),
      ),
    );
    expect(view.getByText(/Sent without album or search context/)).toBeInTheDocument();
  });

  it('does not retry legacy chat after a network or provider failure', async () => {
    familyKeeperStore.updateContext({ currentAssetId: 'asset-current' });
    vi.mocked(keeperEnqueueContextualMessage).mockRejectedValueOnce(new Error('network unavailable'));
    const view = render(KeeperPanel);
    await view.findByRole('button', { name: 'Archive keeper' });
    await fireEvent.input(view.getByLabelText('Message Keeper'), { target: { value: 'Inspect this photo' } });
    await fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(view.getByRole('alert')).toHaveTextContent('network unavailable'));
    expect(keeperEnqueueLegacyMessage).not.toHaveBeenCalled();
  });

  it('opens the exact suggestion a preview row points to', async () => {
    useStructuredWorkspace();
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [makeSuggestion({ id: 'one' }), makeSuggestion({ id: 'two' }), makeSuggestion({ id: 'three' })],
      nextCursor: null,
    });
    const view = render(KeeperPanel);
    const rows = await view.findAllByTestId('keeper-preview-suggestion');
    expect(rows).toHaveLength(3);
    await fireEvent.click(rows[1]);
    const card = view.container.querySelector('[data-suggestion-id="two"]');
    expect(card).not.toBeNull();
    expect(card).toHaveFocus();
  });

  it('keeps a suggestion on the page when apply fails, with a reload affordance and no silent retry', async () => {
    useStructuredWorkspace();
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [makeSuggestion({ id: 'one' })],
      nextCursor: null,
    });
    vi.mocked(organizerAcceptSuggestion).mockRejectedValueOnce(
      new OrganizerRequestError('Suggestion is no longer current (stale_revision)', 409),
    );
    const view = render(KeeperPanel);
    await view.findAllByTestId('keeper-preview-suggestion');
    await fireEvent.click(view.getByRole('button', { name: 'Review suggestions' }));
    await fireEvent.click(await view.findByRole('button', { name: 'Apply change' }));
    expect(await view.findByTestId('keeper-reload-suggestions')).toBeInTheDocument();
    expect(view.container.querySelector('[data-suggestion-id="one"]')).not.toBeNull();
    expect(organizerAcceptSuggestion).toHaveBeenCalledTimes(1);
    expect(organizerDismissSuggestion).not.toHaveBeenCalled();
    // No automatic retry happened while the failure is shown.
    await waitFor(() => expect(organizerAcceptSuggestion).toHaveBeenCalledTimes(1));
  });

  it('does not submit a task before the scope is complete or the dates are ordered', async () => {
    useStructuredWorkspace();
    const view = render(KeeperPanel);
    const analyze = await view.findByRole('button', { name: 'Analyze photos' });
    await fireEvent.click(analyze);
    await view.findByTestId('keeper-task-composer');
    await fireEvent.change(view.getByLabelText('Scope'), { target: { value: 'date_range' } });
    await fireEvent.click(view.getByRole('button', { name: 'Start task' }));
    expect(await view.findByTestId('keeper-task-form-error')).toHaveTextContent('Choose both the start date');
    await fireEvent.input(view.getByLabelText('From'), { target: { value: '2026-02-02' } });
    await fireEvent.input(view.getByLabelText('To'), { target: { value: '2026-01-01' } });
    await fireEvent.click(view.getByRole('button', { name: 'Start task' }));
    expect(await view.findByTestId('keeper-task-form-error')).toHaveTextContent('end date is before the start date');
    expect(organizerCreateTask).not.toHaveBeenCalled();
  });
});
