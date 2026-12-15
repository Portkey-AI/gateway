import { getFromCache, memoryCache } from './index';

const URL = 'https://example.test/v1/chat/completions';

const runMiddleware = async (stream: boolean | undefined, tag: string) => {
  const body = { model: 'gpt-4o', tag, stream };
  const requestOptions = [
    {
      requestParams: { stream },
      cacheMode: 'simple',
      cacheMaxAge: null,
      transformedRequest: { body },
      providerOptions: { rubeusURL: URL },
      response: new Response(JSON.stringify({ id: 'resp', tag })),
    },
  ];
  const ctx: any = {
    set: jest.fn(),
    get: (key: string) => (key === 'requestOptions' ? requestOptions : null),
  };
  await memoryCache()(ctx, async () => {});
  const [, status] = await getFromCache(
    null,
    {},
    body,
    URL,
    '',
    'simple',
    null
  );
  return status;
};

describe('memoryCache simple mode', () => {
  it('caches when stream is undefined', async () => {
    expect(await runMiddleware(undefined, 'undefined')).toBe('HIT');
  });

  it('caches when stream is explicitly false', async () => {
    expect(await runMiddleware(false, 'false')).toBe('HIT');
  });

  it('does not cache when stream is true', async () => {
    expect(await runMiddleware(true, 'true')).toBe('MISS');
  });
});
