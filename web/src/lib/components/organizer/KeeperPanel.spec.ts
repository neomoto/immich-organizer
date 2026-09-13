import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { familyKeeperStore } from '$lib/stores/family-keeper.svelte';
import KeeperPanel from './KeeperPanel.svelte';
import {
  organizer,
  organizerAcceptSuggestion,
  organizerActivityPage,
  organizerCreateTask,
  organizerDismissSuggestion,
  organizerSuggestions,
  OrganizerRequestError,
} from './api';
import type { OrganizerStatus, Suggestion } from './api';

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  organizer: vi.fn(),
  organizerAcceptSuggestion: vi.fn(),
  organizerActivityPage: vi.fn(),
  organizerCreateTask: vi.fn(),
  organizerDismissSuggestion: vi.fn(),
  organizerSuggestions: vi.fn(),
}));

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
    const view = render(KeeperPanel);
    const rows = await view.findAllByTestId('keeper-preview-suggestion');
    expect(rows).toHaveLength(3);
    await fireEvent.click(rows[1]);
    const card = view.container.querySelector('[data-suggestion-id="two"]');
    expect(card).not.toBeNull();
    expect(card).toHaveFocus();
  });

  it('keeps a suggestion on the page when apply fails, with a reload affordance and no silent retry', async () => {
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
    const view = render(KeeperPanel);
    const analyze = await view.findByRole('button', { name: 'Analyze photos' });
    await fireEvent.click(analyze);
    await view.findByTestId('keeper-task-composer');
    await fireEvent.change(view.getByLabelText('Scope'), { target: { value: 'date_range' } });
    await fireEvent.click(view.getByRole('button', { name: 'Start task' }));
    expect(await view.findByTestId('keeper-task-form-error')).toHaveTextContent('Choose both the start date');
    expect(organizerCreateTask).not.toHaveBeenCalled();
    await fireEvent.input(view.getByLabelText('From'), { target: { value: '2026-02-02' } });
    await fireEvent.input(view.getByLabelText('To'), { target: { value: '2026-01-01' } });
    await fireEvent.click(view.getByRole('button', { name: 'Start task' }));
    expect(await view.findByTestId('keeper-task-form-error')).toHaveTextContent('end date is before the start date');
    expect(organizerCreateTask).not.toHaveBeenCalled();
  });

  it('shows the load error instead of an empty workspace when the worker is unreachable', async () => {
    vi.mocked(organizer).mockRejectedValue(new OrganizerRequestError('Not found', 404));
    const view = render(KeeperPanel);
    const alert = await view.findByRole('alert');
    expect(alert).toHaveTextContent('Not found');
    // The structured workspace stays rendered so the error is actionable.
    expect(view.container.querySelector('.keeper-workspace')).not.toBeNull();
  });
});
