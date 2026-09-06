import { afterEach, describe, expect, it, vi } from 'vitest';
import { isKeeperContextCapabilityRejection, organizer, OrganizerRequestError } from './api';

describe('organizer request errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('unwraps a nested native bridge message for legacy Keeper capability detection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json(
          { message: JSON.stringify({ error: 'Invalid keeper message' }) },
          {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      ),
    );

    const error = await organizer('/keeper/sessions/session/messages', {
      content: 'hello',
      context: { search: { query: 'beach' } },
    }).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(OrganizerRequestError);
    expect(error).toMatchObject({ status: 400, message: 'Invalid keeper message' });
    expect(isKeeperContextCapabilityRejection(error)).toBe(true);
  });

  it('does not classify an unrelated 400 as a legacy context capability rejection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ message: 'Invalid keeper assets' }, { status: 400 })),
    );

    const error = await organizer('/keeper/sessions/session/messages', { content: 'hello' }).catch(
      (error_: unknown) => error_,
    );
    expect(error).toBeInstanceOf(OrganizerRequestError);
    expect(isKeeperContextCapabilityRejection(error)).toBe(false);
  });
});
