import {
  providerCreateSchema,
  configUpdateSchema,
  apiKeyCreateSchema,
} from '../src/schemas';

describe('admin schemas', () => {
  it('accepts a valid provider', () => {
    const r = providerCreateSchema.safeParse({
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-x' },
    });
    expect(r.success).toBe(true);
  });

  it('rejects a provider without slug', () => {
    expect(
      providerCreateSchema.safeParse({ provider_type: 'openai' }).success
    ).toBe(false);
  });

  it('accepts a partial config update', () => {
    expect(configUpdateSchema.safeParse({ name: 'x' }).success).toBe(true);
  });

  it('requires api key name', () => {
    expect(apiKeyCreateSchema.safeParse({}).success).toBe(false);
  });
});
