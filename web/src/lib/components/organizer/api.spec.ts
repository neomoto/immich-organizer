import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizerRequestError, organizer } from './api';

describe('organizer request errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('unwraps a nested native bridge error message', async () => {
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

    const error = await organizer('/tasks', { example: true }).catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(OrganizerRequestError);
    expect(error).toMatchObject({ status: 400, message: 'Invalid keeper message' });
  });

  it('falls back to a status summary when the body carries no error text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 503 })));

    const error = await organizer('/status').catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(OrganizerRequestError);
    expect(error).toMatchObject({ status: 503, message: 'Organizer worker is not configured.' });
  });
});
