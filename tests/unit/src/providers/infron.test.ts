import type { Context } from 'hono';
import { INFRON, VALID_PROVIDERS } from '../../../../src/globals';
import api from '../../../../src/providers/infron/api';
import models from '../../../../src/data/models.json';
import providers from '../../../../src/data/providers.json';

describe('Infron', () => {
  const request = {
    c: {} as Context,
    providerOptions: { provider: INFRON, apiKey: 'local-test' },
    gatewayRequestURL: 'http://localhost/v1/chat/completions',
    gatewayRequestBodyJSON: { model: 'openai/gpt-4o-mini' },
  };

  it('uses the chat endpoint and a single bearer token', async () => {
    const fn = 'chatComplete';
    const url =
      (await api.getBaseURL(request)) + api.getEndpoint({ ...request, fn });
    expect(url).toBe('https://llm.onerouter.pro/v1/chat/completions');
    expect(
      await api.headers({
        ...request,
        fn,
        transformedRequestBody: request.gatewayRequestBodyJSON,
        transformedRequestUrl: url,
      })
    ).toEqual({ Authorization: 'Bearer local-test' });
  });

  it('does not map other operations to chat completions', () => {
    expect(api.getEndpoint({ ...request, fn: 'embed' })).toBe('');
  });

  it('lists the same provider and preserves the vendor in model IDs', () => {
    expect(VALID_PROVIDERS).toContain(INFRON);
    expect(providers.data.find((p) => p.id === INFRON)?.base_url).toBe(
      'https://llm.onerouter.pro/v1'
    );
    const ids = models.data
      .filter((model) => model.provider.id === INFRON)
      .map((model) => model.id);
    expect(ids).toEqual(
      expect.arrayContaining(['openai/gpt-4o-mini', 'qwen/qwen3.6-plus'])
    );
  });
});
