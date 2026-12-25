import { Hono } from 'hono';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
import { httpConfigSyncClient } from '../../../../../src/middlewares/configResolver/client';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  httpConfigSyncClient: {
    bootstrap: jest.fn(),
    fetchReleases: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  bootstrap: jest.Mock;
  fetchReleases: jest.Mock;
  fetchManifest: jest.Mock;
  fetchArtifactsBatch: jest.Mock;
};

function makeApp(pollIntervalMs = 60000) {
  const app = new Hono();
  const resolver = createConfigResolver({ pollIntervalMs });
  app.use('/v1/*', resolver);
  app.post('/v1/test', (c) =>
    c.json({ resolved: (c as any).get('resolvedConfig') ?? null })
  );
  return app;
}

describe('configResolver (version-based)', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
  });
  beforeEach(() => jest.resetAllMocks());

  it('passes through inline config without calling config service', async () => {
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': JSON.stringify({ provider: 'openai' }) },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toBeNull();
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });

  it('bootstraps on cold miss and serves compiled config', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-1',
        release: 1,
        keyId: 'key-1',
        manifest: {
          workspaceId: 'ws-1',
          release: 1,
          configs: { 'cfg-1': 1 },
          keys: { 'key-1': 1 },
          enforcements: null,
        },
        artifacts: {
          key: { keyId: 'key-1', status: 'active', defaultConfigId: 'cfg-1' },
          config: {
            configId: 'cfg-1',
            config: { provider: 'openai', apiKey: 'sk' },
          },
        },
      },
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk',
    });
  });

  it('rejects revoked key after release refresh', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-2',
        release: 1,
        keyId: 'key-2',
        manifest: {
          workspaceId: 'ws-2',
          release: 1,
          configs: { 'cfg-2': 1 },
          keys: { 'key-2': 1 },
          enforcements: null,
        },
        artifacts: {
          key: { keyId: 'key-2', status: 'active', defaultConfigId: 'cfg-2' },
          config: { configId: 'cfg-2', config: { provider: 'openai' } },
        },
      },
    });
    const app = makeApp(0);
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    mockedClient.fetchReleases.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-2',
      release: 2,
      configs: { 'cfg-2': 1 },
      keys: { 'key-2': 2 },
      enforcements: null,
    });
    mockedClient.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:key-2:2': {
        keyId: 'key-2',
        status: 'revoked',
        defaultConfigId: 'cfg-2',
      },
    });
    const second = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(second.status).toBe(401);
  });

  it('returns 503 when cold miss and config service unavailable', async () => {
    mockedClient.bootstrap.mockRejectedValueOnce(new Error('down'));
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_offline' },
    });
    expect(res.status).toBe(503);
  });
});
