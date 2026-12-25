import { buildEnvelope, resolveProviderSlugs } from '../src/envelope';

describe('envelope builder', () => {
  it('resolves provider slugs recursively and camelCases', async () => {
    const lookup = async (slug: string) =>
      slug === 'openai-prod'
        ? { providerType: 'openai', credentials: { api_key: 'sk-1' } }
        : null;

    const resolved = await resolveProviderSlugs(
      {
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@openai-prod', override_params: { max_tokens: 5 } },
          { provider: '@missing' },
        ],
      },
      lookup
    );

    expect(resolved.targets[0].provider).toBe('openai');
    expect(resolved.targets[0].api_key).toBe('sk-1');
    expect(resolved.targets[1].provider).toBe('@missing');
    expect(resolved.targets[0].override_params).toEqual({ max_tokens: 5 });
  });

  it('builds an envelope with etag from id+version', async () => {
    const env = await buildEnvelope({
      workspaceId: 'ws-1',
      configId: 'cfg-1',
      configVersion: 3,
      config: { provider: '@openai-prod' },
      providerLookup: async () => ({
        providerType: 'openai',
        credentials: { api_key: 'sk-1' },
      }),
    });
    expect(env.etag).toBe('cfg-1:3');
    expect(env.config.provider).toBe('openai');
    expect(env.config.apiKey).toBe('sk-1');
    expect(env.policies).toEqual({ rateLimits: [], usageLimits: [] });
  });
});
