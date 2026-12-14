import { organizer } from '#lib/components/organizer/api.ts';
import { factory } from '#test/unit/factories.ts';
import { MemoryType } from '@immich/sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import FamilyHighlights from './FamilyHighlights.svelte';

const { memoryRefresh, memories } = vi.hoisted(() => ({ memoryRefresh: vi.fn(), memories: [] as unknown[] }));

vi.mock('#lib/managers/memory-manager.svelte.ts', () => ({
  memoryManager: {
    memories,
    refresh: memoryRefresh,
  },
}));

vi.mock('#lib/components/organizer/api.ts', async (original) => ({
  ...(await original<typeof import('#lib/components/organizer/api.ts')>()),
  organizer: vi.fn(),
}));

describe('FamilyHighlights', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoryRefresh.mockResolvedValue(undefined);
    memories.length = 0;
  });

  it('keeps an empty library truthful when optional sources have no data', async () => {
    vi.mocked(organizer).mockResolvedValue({ connected: false } as never);
    const view = await render(FamilyHighlights, { memoriesEnabled: false });

    await expect.element(view.getByText('No saved memories or event highlights are ready yet.')).toBeInTheDocument();
    await expect
      .element(view.getByText('Event highlights are unavailable while Organize is disconnected.'))
      .toBeInTheDocument();
    expect(memoryRefresh).not.toHaveBeenCalled();
  });

  it('renders cached event highlights while native memories are still loading', async () => {
    memoryRefresh.mockReturnValue(new Promise(() => {}));
    vi.mocked(organizer)
      .mockResolvedValueOnce({ connected: true } as never)
      .mockResolvedValueOnce([
        {
          id: 'event-one',
          title: 'Birthday party',
          data: { date: { start: '2024-06-02', end: '2024-06-02' }, location: null },
        },
      ] as never);
    const view = await render(FamilyHighlights, { memoriesEnabled: true });

    await expect.element(view.getByText('Birthday party')).toBeInTheDocument();
    await expect.element(view.getByText('2024-06-02')).toBeInTheDocument();
  });

  it('uses native memory assets for the compact memory link', async () => {
    const asset = factory.asset({ id: 'native-memory-asset', originalFileName: 'birthday.jpg' });
    memories.push({
      id: 'memory-one',
      assets: [asset],
      createdAt: '2026-09-06T00:00:00.000Z',
      data: { year: 2024 },
      isSaved: false,
      memoryAt: '2026-09-06T00:00:00.000Z',
      ownerId: 'owner-one',
      type: MemoryType.OnThisDay,
    });
    vi.mocked(organizer).mockResolvedValue({ connected: false } as never);
    const view = await render(FamilyHighlights, { memoriesEnabled: true });

    await expect.element(view.getByTestId('family-highlights')).toBeInTheDocument();
    await expect.poll(() => view.container.querySelector('[data-highlight-kind="memory"]')).not.toBeNull();
    const card = view.container.querySelector('[data-highlight-kind="memory"]');
    expect(card).toHaveAttribute('href', '/memories/memory-one?assetId=native-memory-asset');
    expect(card?.querySelector('img')).toHaveAttribute('src', expect.stringContaining('native-memory-asset'));
  });
});
