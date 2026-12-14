import { render } from 'vitest-browser-svelte';
import AnalysisPanel from './AnalysisPanel.svelte';
import { organizer, type AssetAnalysis } from './api';

vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), organizer: vi.fn() }));

const asset = (id: string): AssetAnalysis => ({
  id,
  status: 'analyzed',
  locks: { date: true },
  facts: { captureDay: '2001-01-02', note: 'Family archive' },
  result: {
    caption: `Caption ${id}`,
    tags: [],
    objects: ['boat'],
    activities: [],
    ocr: ['Привет'],
    evidence: [],
    model: 'glm-test',
    promptVersion: 'test',
    date: { start: '2001-01-01', end: '2001-12-31', precision: 'year', kind: 'depicted', confidence: 'low' },
    location: { name: 'Paris', precision: 'city', kind: 'depicted', confidence: 'low' },
    webSources: [{ url: 'javascript:alert(1)', title: 'Unsafe source' }],
  },
});

describe('AnalysisPanel', () => {
  beforeEach(() => vi.mocked(organizer).mockReset());

  it('labels uncertainty, preserves OCR, and excludes unsafe source links', async () => {
    vi.mocked(organizer).mockResolvedValue(asset('one'));
    const view = await render(AnalysisPanel, { assetId: 'one' });
    await expect.element(view.getByText(/not an exact capture timestamp/)).toBeInTheDocument();
    await expect.element(view.getByText(/Approximate place: Paris/)).toBeInTheDocument();
    await expect.element(view.getByText('Привет')).toBeInTheDocument();
    await expect.element(view.getByRole('link', { name: 'Unsafe source' })).not.toBeInTheDocument();
    await expect.element(view.getByRole('button', { name: 'Unlock date' })).toHaveAttribute('aria-pressed', 'true');
    await expect.element(view.getByLabelText('Known capture day')).toHaveValue('2001-01-02');
  });

  it('ignores stale loads when the selected asset changes', async () => {
    let resolveFirst!: (value: AssetAnalysis) => void;
    vi.mocked(organizer).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    vi.mocked(organizer).mockResolvedValue(asset('two'));
    const view = await render(AnalysisPanel, { assetId: 'one' });
    await expect.poll(() => vi.mocked(organizer).mock.calls.length).toBe(1);
    await view.rerender({ assetId: 'two' });
    await expect.element(view.getByText('Caption two')).toBeInTheDocument();
    resolveFirst(asset('one'));
    await Promise.resolve();
    await expect.element(view.getByText('Caption one')).not.toBeInTheDocument();
  });

  it('surfaces a failed queue and never reports it as queued', async () => {
    vi.mocked(organizer).mockResolvedValueOnce(asset('one')).mockRejectedValueOnce(new Error('Connect Organize first'));
    const view = await render(AnalysisPanel, { assetId: 'one' });
    await expect.element(view.getByText('Caption one')).toBeInTheDocument();
    await view.getByRole('button', { name: 'Analyze again' }).click();
    await expect.element(view.getByRole('alert')).toHaveTextContent('Error: Connect Organize first');
    await expect.element(view.getByText(/Analysis queued/)).not.toBeInTheDocument();
  });

  it('clears a known date explicitly and prevents duplicate fact submissions', async () => {
    vi.mocked(organizer)
      .mockResolvedValueOnce(asset('one'))
      .mockImplementationOnce(() => new Promise(() => {}));
    const view = await render(AnalysisPanel, { assetId: 'one' });
    await expect.element(view.getByText('Caption one')).toBeInTheDocument();
    await view.getByText('Add a date or context you know').click();
    await view.getByLabelText('Known capture day').fill('');
    const save = view.getByRole('button', { name: 'Save evidence and reanalyze' });
    await save.click();
    await expect.element(save).toBeDisabled();
    (save.element() as HTMLButtonElement).click();
    expect(organizer).toHaveBeenCalledTimes(2);
    expect(organizer).toHaveBeenLastCalledWith(
      '/assets/one',
      { facts: { captureDay: null, note: 'Family archive', suspectDate: false, suspectLocation: false } },
      'PUT',
    );
  });
});
