import { retryRequest } from './retryHandler';

const now = new Date('2026-01-01T00:00:00Z');

function startRetry(headers: HeadersInit) {
  const request = jest
    .fn<Promise<Response>, []>()
    .mockResolvedValueOnce(
      new Response('Rate limited', { status: 429, headers })
    )
    .mockResolvedValueOnce(new Response('OK'));
  const result = retryRequest(
    'https://example.invalid',
    {},
    1,
    [429],
    null,
    request,
    true
  );
  return { request, result };
}

describe('retryRequest with provider retry headers', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test.each([
    ['delta-seconds', '120'],
    ['HTTP-date', new Date(now.getTime() + 120_000).toUTCString()],
  ])('skips a retry when %s exceeds the budget', async (_format, value) => {
    const { request, result } = startRetry({ 'Retry-After': value });

    await jest.runAllTimersAsync();

    const { response, skip } = await result;
    expect(skip).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(429);
  });

  test.each([
    [
      'an HTTP-date',
      { 'Retry-After': new Date(now.getTime() + 5_000).toUTCString() },
      5_000,
    ],
    ['a millisecond header', { 'Retry-After-Ms': '250' }, 250],
    [
      'an invalid header using default backoff',
      { 'Retry-After': 'invalid' },
      1_000,
    ],
  ] satisfies [string, HeadersInit, number][])(
    'waits for %s before retrying',
    async (_format, headers, delay) => {
      const { request, result } = startRetry(headers);

      await jest.advanceTimersByTimeAsync(delay - 1);
      expect(request).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(2);

      const { response, skip } = await result;
      expect(request).toHaveBeenCalledTimes(2);
      expect(skip).toBe(false);
      expect(response.status).toBe(200);
    }
  );
});
