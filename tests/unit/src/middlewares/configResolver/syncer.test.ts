import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createArtifactStore } from '../../../../../src/middlewares/configResolver/store';

function makeClient(overrides: any = {}) {
  return {
    bootstrap: jest.fn(),
    fetchReleases: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
    ...overrides,
  } as any;
}

const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

describe('WorkspaceSyncer', () => {
  it('polls only when interval elapsed and swaps on release change', async () => {
    let now = 1000;
    const client = makeClient();
    const store = createArtifactStore();
    const syncer = new WorkspaceSyncer({
      client,
      store,
      pollIntervalMs: 1000,
      now: () => now,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      release: 1,
      manifest: {
        workspaceId: 'ws-1',
        release: 1,
        configs: { 'cfg-1': 1 },
        keys: {},
        enforcements: null,
      },
      artifacts: {
        config: { configId: 'cfg-1', config: { provider: 'openai' } },
      },
    });

    // Within interval: no poll.
    now = 1500;
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchReleases).not.toHaveBeenCalled();

    // After interval: release unchanged -> just updates timestamp.
    now = 2500;
    client.fetchReleases.mockResolvedValueOnce({ 'ws-1': 1 });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchReleases).toHaveBeenCalledWith(ctx, ['ws-1']);

    // Next interval: release 2 -> manifest fetched, diff pulls only cfg-1@2.
    now = 4000;
    client.fetchReleases.mockResolvedValueOnce({ 'ws-1': 2 });
    client.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-1',
      release: 2,
      configs: { 'cfg-1': 2 },
      keys: {},
      enforcements: null,
    });
    client.fetchArtifactsBatch.mockResolvedValueOnce({
      'cfg:cfg-1:2': {
        configId: 'cfg-1',
        config: { provider: 'openai', apiKey: 'new' },
      },
    });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchArtifactsBatch).toHaveBeenCalledWith(ctx, 'ws-1', [
      { type: 'cfg', id: 'cfg-1', version: 2 },
    ]);
    const snap = syncer.getSnapshot('ws-1');
    expect(snap?.release).toBe(2);
  });

  it('keeps old snapshot when fetch fails', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createArtifactStore(),
      pollIntervalMs: 100,
      now: () => now,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      release: 1,
      manifest: {
        workspaceId: 'ws-1',
        release: 1,
        configs: {},
        keys: {},
        enforcements: null,
      },
      artifacts: {},
    });
    now = 500;
    client.fetchReleases.mockRejectedValueOnce(new Error('down'));
    await syncer.ensureFresh('ws-1', ctx);
    expect(syncer.getSnapshot('ws-1')?.release).toBe(1);
  });
});
