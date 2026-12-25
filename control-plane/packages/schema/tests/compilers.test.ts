import {
  compileConfigArtifact,
  compileKeyArtifact,
  compileEnforcementsArtifact,
  collectProviderSlugs,
} from '../src/compilers';

describe('compilers', () => {
  it('compiles a config resolving provider slugs and camelCasing', async () => {
    const artifact = await compileConfigArtifact({
      workspaceId: 'ws-1',
      configId: 'cfg-1',
      artifactVersion: 4,
      config: {
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@openai-prod', override_params: { max_tokens: 5 } },
        ],
      },
      providerLookup: async () => ({
        providerType: 'openai',
        credentials: { api_key: 'sk-1' },
      }),
    });
    expect(artifact.artifactVersion).toBe(4);
    expect(artifact.config.targets[0].provider).toBe('openai');
    expect(artifact.config.targets[0].apiKey).toBe('sk-1');
    expect(artifact.config.targets[0].overrideParams.max_tokens).toBe(5);
  });

  it('collects provider slugs recursively', () => {
    expect(
      collectProviderSlugs({
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@a' },
          { targets: [{ provider: '@b' }, { provider: 'openai' }] },
        ],
      })
    ).toEqual(['a', 'b']);
  });

  it('compiles key and enforcements artifacts', () => {
    const key = compileKeyArtifact({
      workspaceId: 'ws-1',
      keyId: 'k1',
      artifactVersion: 2,
      status: 'active',
      scopes: ['read'],
      defaultConfigId: 'cfg-1',
    });
    expect(key).toMatchObject({
      keyId: 'k1',
      artifactVersion: 2,
      defaultConfigId: 'cfg-1',
      policies: { rateLimits: [], usageLimits: [] },
    });
    const enf = compileEnforcementsArtifact({
      workspaceId: 'ws-1',
      artifactVersion: 2,
      enforcements: { cacheTtlMs: 5000 },
    });
    expect(enf.enforcements).toEqual({ cacheTtlMs: 5000 });
  });
});
