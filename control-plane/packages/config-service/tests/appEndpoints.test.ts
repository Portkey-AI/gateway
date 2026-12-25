import { createConfigServiceApp } from '../src/app';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';

describe('config service endpoints', () => {
  const token = 'secret';
  const headers = {
    'content-type': 'application/json',
    'x-config-service-token': token,
  };

  it('enforces token auth', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });
    const res = await app.request('/internal/releases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  it('returns releases map', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const pool = {
      query: async () => ({ rows: [{ id: 'ws-1', release: '4' }] }),
    };
    const app = createConfigServiceApp({ pool, store, token });
    const res = await app.request('/internal/releases', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceIds: ['ws-1'] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toEqual({ 'ws-1': 4 });
  });

  it('serves manifests and artifacts batch, 404 when missing', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest('ws-1', 2, {
      workspaceId: 'ws-1',
      release: 2,
      configs: {},
      keys: {},
      enforcements: null,
    });
    await store.putArtifact('cfg', 'cfg-1', 2, {
      configId: 'cfg-1',
      config: {},
    });
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });

    const manifest = await app.request('/internal/manifests/ws-1/2', {
      headers,
    });
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as any).data.release).toBe(2);

    const missing = await app.request('/internal/manifests/ws-1/9', {
      headers,
    });
    expect(missing.status).toBe(404);

    const batch = await app.request('/internal/artifacts/batch', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: 'ws-1',
        refs: [{ type: 'cfg', id: 'cfg-1', version: 2 }],
      }),
    });
    expect(batch.status).toBe(200);
    expect(((await batch.json()) as any).data['cfg:cfg-1:2']).toEqual({
      configId: 'cfg-1',
      config: {},
    });
  });
});
