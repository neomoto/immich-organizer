import { MemoryType } from '@immich/sdk';
import { render } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { organizer } from '$lib/components/organizer/api';
import { assetFactory } from '@test-data/factories/asset-factory';
import FamilyHighlights from './FamilyHighlights.svelte';

const { memoryRefresh, memories } = vi.hoisted(() => ({ memoryRefresh: vi.fn(), memories: [] as unknown[] }));

vi.mock('$lib/managers/memory-manager.svelte', () => ({
  memoryManager: {
    memories,
    refresh: memoryRefresh,
  },
}));

vi.mock('$lib/components/organizer/api', async (original) => ({
  ...(await original<typeof import('$lib/components/organizer/api')>()),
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
    const view = render(FamilyHighlights, { memoriesEnabled: false });

    expect(await view.findByText('No saved memories or event highlights are ready yet.')).toBeInTheDocument();
    expect(view.getByText('Event highlights are unavailable while Organize is disconnected.')).toBeInTheDocument();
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
    const view = render(FamilyHighlights, { memoriesEnabled: true });

    expect(await view.findByText('Birthday party')).toBeInTheDocument();
    expect(view.getByText('2024-06-02')).toBeInTheDocument();
  });

  it('uses native memory assets for the compact memory link', async () => {
    const asset = assetFactory.build({ id: 'native-memory-asset', originalFileName: 'birthday.jpg' });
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
    const view = render(FamilyHighlights, { memoriesEnabled: true });

    const card = await view
      .findByTestId('family-highlights')
      .then((root) => root.querySelector('[data-highlight-kind="memory"]'));
    expect(card).toHaveAttribute('href', '/memories/memory-one?assetId=native-memory-asset');
    expect(card?.querySelector('img')).toHaveAttribute('src', expect.stringContaining('native-memory-asset'));
  });
});
