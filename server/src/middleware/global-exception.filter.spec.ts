import { BadRequestException, HttpException } from '@nestjs/common';
import { GlobalExceptionFilter } from 'src/middleware/global-exception.filter.js';
import { ORGANIZER_FORWARD_ERROR } from 'src/services/organizer-contract.js';
import { describe, expect, it } from 'vitest';

describe(GlobalExceptionFilter.name, () => {
  const filter = new GlobalExceptionFilter(
    { setContext: () => {} } as never,
    { getId: () => 'synthetic-correlation-id' } as never,
  );

  it('keeps the existing compact shape for ordinary Nest errors', () => {
    expect(
      (filter as never as { fromError: (error: Error) => unknown }).fromError(new BadRequestException('bad input')),
    ).toEqual({
      status: 400,
      body: { message: 'bad input' },
    });
  });

  it('preserves structured Organizer machine codes and messages', () => {
    const error = new HttpException(
      {
        code: 'invalid_cursor',
        error: 'Search cursor does not match this query',
      },
      400,
    );
    Object.defineProperty(error, ORGANIZER_FORWARD_ERROR, { value: true });
    expect((filter as never as { fromError: (error: Error) => unknown }).fromError(error)).toEqual({
      status: 400,
      body: { code: 'invalid_cursor', error: 'Search cursor does not match this query' },
    });
  });

  it('does not preserve a code and error pair from an unrelated native exception', () => {
    expect(
      (filter as never as { fromError: (error: Error) => unknown }).fromError(
        new HttpException(
          {
            code: 'native_code',
            error: 'Native detail',
          },
          400,
        ),
      ),
    ).toEqual({ status: 400, body: { code: 'native_code' } });
  });
});
