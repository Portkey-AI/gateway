import { Hono } from 'hono';
import { configResolver } from '../../../../../src/middlewares/configResolver';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  fetchEnvelope: jest.fn(),
}));
import { fetchEnvelope } from '../../../../../src/middlewares/configResolver/client';

const mockedFetch = fetchEnvelope as jest.MockedFunction<typeof fetchEnvelope>;

async function makeApp() {
  const app = new Hono();
  app.use('/v1/*', configResolver);
  app.post('/v1/test', (c) => {
    return c.json({
      resolved: (c as any).get('resolvedConfig') ?? null,
    });
  });
  return app;
}

describe('configResolver', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://config-service.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
  });

  it('passes through inline config unchanged', async () => {
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: {
        'x-portkey-config': JSON.stringify({ provider: 'openai' }),
      },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toBeNull();
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it('resolves config id via config service', async () => {
    mockedFetch.mockResolvedValueOnce({
      status: 200,
      envelope: { config: { provider: 'openai', apiKey: 'sk' }, etag: 'cfg:1' },
    });
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': 'pc-main' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk',
    });
  });

  it('maps 401 from config service to 401', async () => {
    mockedFetch.mockResolvedValueOnce({
      status: 401,
      error: 'invalid_api_key',
    });
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_bad' },
    });
    expect(res.status).toBe(401);
  });
});
