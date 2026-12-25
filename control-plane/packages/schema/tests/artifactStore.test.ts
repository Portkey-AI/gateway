import {
  createArtifactStore,
  createMemoryKeyValue,
} from '../src/artifactStore';

describe('artifact store', () => {
  it('round-trips versioned artifacts, manifests and release pointer', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putArtifact('cfg', 'c1', 3, { configId: 'c1' });
    expect(await store.getArtifact('cfg', 'c1', 3)).toEqual({ configId: 'c1' });
    expect(await store.getArtifact('cfg', 'c1', 2)).toBeNull();

    await store.putManifest('ws1', 3, {
      workspaceId: 'ws1',
      release: 3,
      configs: { c1: 3 },
      keys: {},
      enforcements: null,
    });
    expect((await store.getManifest('ws1', 3))?.configs).toEqual({ c1: 3 });

    await store.setRelease('ws1', 3);
    expect(await store.getRelease('ws1')).toBe(3);
  });
});
