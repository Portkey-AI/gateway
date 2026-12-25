import { resolveProviderSlugs } from '../src/envelope';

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
});
