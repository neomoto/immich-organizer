import { familyKeeperStore } from '#lib/stores/family-keeper.svelte.ts';
import { render } from 'vitest-browser-svelte';
import KeeperPanel from './KeeperPanel.svelte';
import {
  OrganizerRequestError,
  organizer,
  organizerAcceptSuggestion,
  organizerActivityPage,
  organizerCreateTask,
  organizerDismissSuggestion,
  organizerSuggestions,
  type OrganizerStatus,
  type Suggestion,
} from './api';

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  organizer: vi.fn(),
  organizerAcceptSuggestion: vi.fn(),
  organizerActivityPage: vi.fn(),
  organizerCreateTask: vi.fn(),
  organizerDismissSuggestion: vi.fn(),
  organizerSuggestions: vi.fn(),
}));

const status: OrganizerStatus = {
  connected: true,
  settings: {},
  counts: [],
  usage: [],
  runs: [],
  provider: { model: '', configured: true },
};

function setup() {
  familyKeeperStore.updateContext({
    currentAssetId: undefined,
    selectedAssetIds: [],
    album: undefined,
    search: undefined,
  });
  vi.mocked(organizer).mockResolvedValue(status);
  vi.mocked(organizerSuggestions).mockResolvedValue({ suggestions: [], nextCursor: null });
  vi.mocked(organizerActivityPage).mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(organizerAcceptSuggestion).mockResolvedValue({} as never);
  vi.mocked(organizerDismissSuggestion).mockResolvedValue({} as never);
}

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

describe('KeeperPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setup();
  });

  it('opens the exact suggestion a preview row points to', async () => {
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [makeSuggestion({ id: 'one' }), makeSuggestion({ id: 'two' }), makeSuggestion({ id: 'three' })],
      nextCursor: null,
    });
    const view = await render(KeeperPanel);
    await expect.poll(() => view.getByTestId('keeper-preview-suggestion').all().length).toBe(3);
    await view.getByTestId('keeper-preview-suggestion').nth(1).click();
    await expect.poll(() => view.container.querySelector('[data-suggestion-id="two"]')).not.toBeNull();
    await expect.poll(() => document.activeElement).toBe(view.container.querySelector('[data-suggestion-id="two"]'));
  });

  it('keeps a suggestion on the page when apply fails, with a reload affordance and no silent retry', async () => {
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [makeSuggestion({ id: 'one' })],
      nextCursor: null,
    });
    vi.mocked(organizerAcceptSuggestion).mockRejectedValueOnce(
      new OrganizerRequestError('Suggestion is no longer current (stale_revision)', 409),
    );
    const view = await render(KeeperPanel);
    await expect.poll(() => view.getByTestId('keeper-preview-suggestion').all().length).toBe(1);
    await view.getByRole('button', { name: 'Review suggestions' }).click();
    await expect.element(view.getByRole('button', { name: 'Apply change' })).toBeInTheDocument();
    await view.getByRole('button', { name: 'Apply change' }).click();
    await expect.element(view.getByTestId('keeper-reload-suggestions')).toBeInTheDocument();
    expect(view.container.querySelector('[data-suggestion-id="one"]')).not.toBeNull();
    expect(organizerAcceptSuggestion).toHaveBeenCalledTimes(1);
    expect(organizerDismissSuggestion).not.toHaveBeenCalled();
    // No automatic retry happened while the failure is shown.
    await expect.poll(() => vi.mocked(organizerAcceptSuggestion).mock.calls.length).toBe(1);
  });

  it('does not submit a task before the scope is complete or the dates are ordered', async () => {
    const view = await render(KeeperPanel);
    await expect.element(view.getByRole('button', { name: 'Analyze photos' })).toBeInTheDocument();
    await view.getByRole('button', { name: 'Analyze photos' }).click();
    await expect.element(view.getByTestId('keeper-task-composer')).toBeInTheDocument();
    await view.getByLabelText(/^Scope/).selectOptions('date_range');
    await view.getByRole('button', { name: 'Start task' }).click();
    await expect
      .element(view.getByTestId('keeper-task-form-error'))
      .toHaveTextContent('Choose both the start date and the end date.');
    expect(organizerCreateTask).not.toHaveBeenCalled();
    await view.getByLabelText('From').fill('2026-02-02');
    await view.getByLabelText('To').fill('2026-01-01');
    await view.getByRole('button', { name: 'Start task' }).click();
    await expect
      .element(view.getByTestId('keeper-task-form-error'))
      .toHaveTextContent('The end date is before the start date.');
    expect(organizerCreateTask).not.toHaveBeenCalled();
  });

  it('shows the load error instead of an empty workspace when the worker is unreachable', async () => {
    vi.mocked(organizer).mockRejectedValue(new OrganizerRequestError('Not found', 404));
    const view = await render(KeeperPanel);
    await expect.element(view.getByRole('alert')).toHaveTextContent('Not found');
    // The structured workspace stays rendered so the error is actionable.
    expect(view.container.querySelector('.keeper-workspace')).not.toBeNull();
  });

  it('shows live processing stats and recently processed photo results from status', async () => {
    vi.mocked(organizer).mockResolvedValue({
      ...status,
      counts: [
        { status: 'running', count: 2 },
        { status: 'analyzed', count: 127 },
        { status: 'pending', count: 25_917 },
      ],
      usage: [{ day: '2026-12-13', calls: 42 }],
      models: [{ model: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M', count: 9 }],
      recent: [
        {
          assetId: 'asset-qwen-1',
          status: 'analyzed',
          model: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M',
          caption: 'California sea lions resting on wooden docks at Pier 39',
          locationName: 'Pier 39, San Francisco',
          latitude: 37.81,
          longitude: -122.411,
          dateStart: '2026-06-08',
          datePrecision: 'day',
          tagCount: 16,
          ocrCount: 2,
          objectCount: 5,
          updatedAt: '2026-12-14T04:45:00.000Z',
        },
      ],
      provider: {
        mode: 'direct',
        model: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M',
        configured: true,
        vision: {
          model: 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M',
          endpoint: 'http://192.168.1.191:8000/v1',
          transport: 'http',
          configured: true,
          failure: null,
        },
      },
    });
    const view = await render(KeeperPanel);
    const stats = view.getByTestId('keeper-live-stats');
    const recent = view.getByTestId('keeper-recent-analyses');
    await expect.element(stats).toBeInTheDocument();
    await expect.element(recent).toBeInTheDocument();
    expect(stats.element().textContent).toContain('unsloth/Qwen4-35B-A3B-GGUF');
    expect(stats.element().textContent).toContain('127');
    expect(recent.element().textContent).toContain('California sea lions resting');
    expect(recent.element().textContent).toContain('Pier 39, San Francisco');
    expect(recent.element().textContent).toContain('16 tags');
  });

  it('does not overlap polling ticks while initial load is in flight and exits Loading Keeper', async () => {
    vi.useFakeTimers();
    try {
      let resolveSuggestions!: (value: { suggestions: Suggestion[]; nextCursor: null }) => void;
      vi.mocked(organizerSuggestions).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSuggestions = resolve;
          }),
      );
      const view = await render(KeeperPanel);
      await expect.element(view.getByText('Loading Keeper…')).toBeInTheDocument();
      expect(organizer).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(9000);
      expect(organizer).toHaveBeenCalledTimes(1);

      resolveSuggestions({ suggestions: [], nextCursor: null });
      await vi.advanceTimersByTimeAsync(0);
      await expect.poll(() => view.container.textContent?.includes('Loading Keeper…')).toBe(false);
      await expect.element(view.getByText('No suggestions to review')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('removes an already_resolved card cleanly on single Apply change without showing an error alert', async () => {
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [makeSuggestion({ id: 'already-done' })],
      nextCursor: null,
    });
    vi.mocked(organizerAcceptSuggestion).mockRejectedValueOnce(
      new OrganizerRequestError('This change was already applied or resolved.', 409, 'already_resolved'),
    );
    const view = await render(KeeperPanel);
    await expect.poll(() => view.getByTestId('keeper-preview-suggestion').all().length).toBe(1);
    await view.getByRole('button', { name: 'Review suggestions' }).click();
    await expect.element(view.getByRole('button', { name: 'Apply change' })).toBeInTheDocument();
    await view.getByRole('button', { name: 'Apply change' }).click();
    await expect.poll(() => view.container.querySelector('[data-suggestion-id="already-done"]')).toBeNull();
    await expect
      .element(view.getByRole('status'))
      .toHaveTextContent('This change was already applied or resolved and was removed from the review list.');
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('bulk applies non-destructive suggestions, skips cleanup, and reports resolved vs conflicted cards', async () => {
    vi.mocked(organizerSuggestions).mockResolvedValue({
      suggestions: [
        makeSuggestion({ id: 'ok-desc', kind: 'description' }),
        makeSuggestion({ id: 'ok-tag', kind: 'tag', before: { tags: [] }, after: { tags: ['AI/sunset', 'AI/beach'] } }),
        makeSuggestion({ id: 'gone-409', kind: 'description' }),
        makeSuggestion({ id: 'edited-409', kind: 'description' }),
        makeSuggestion({ id: 'dup-cleanup', kind: 'cleanup' }),
      ],
      nextCursor: null,
    });
    vi.mocked(organizerAcceptSuggestion)
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(
        new OrganizerRequestError('This change was already applied or resolved.', 409, 'already_resolved'),
      )
      .mockRejectedValueOnce(
        new OrganizerRequestError('This photo was edited in Immich since analysis ran.', 409, 'value_changed'),
      );

    const view = await render(KeeperPanel);
    await expect.element(view.getByRole('button', { name: 'Review suggestions' })).toBeInTheDocument();
    await view.getByRole('button', { name: 'Review suggestions' }).click();

    await expect.element(view.getByTestId('keeper-bulk-apply')).toHaveTextContent('Apply all (4)');
    expect(view.container.textContent).toContain('AI/sunset, AI/beach');
    expect(view.container.textContent).not.toContain('Not provided');

    await view.getByTestId('keeper-bulk-apply').click();

    await expect
      .element(view.getByRole('status'))
      .toHaveTextContent('Applied 2 changes, 1 already resolved, 1 needs attention.');
    expect(organizerAcceptSuggestion).toHaveBeenCalledTimes(4);
    expect(view.container.querySelector('[data-suggestion-id="ok-desc"]')).toBeNull();
    expect(view.container.querySelector('[data-suggestion-id="ok-tag"]')).toBeNull();
    expect(view.container.querySelector('[data-suggestion-id="gone-409"]')).toBeNull();
    expect(view.container.querySelector('[data-suggestion-id="edited-409"]')).not.toBeNull();
    expect(view.container.querySelector('[data-suggestion-id="dup-cleanup"]')).not.toBeNull();
    const editedAlert = view.container
      .querySelector('[data-suggestion-id="edited-409"]')
      ?.querySelector('[role="alert"]');
    expect(editedAlert?.textContent).toContain('This photo was edited in Immich since analysis ran.');
  });
});
