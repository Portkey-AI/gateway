import { ITERACOMPUTE, VALID_PROVIDERS } from '../../globals';
import IteraComputeAPIConfig from './api';
import {
  IteraComputeChatCompleteConfig,
  IteraComputeChatCompleteStreamChunkTransform,
} from './chatComplete';

describe('IteraCompute provider', () => {
  it('registers iteracompute in VALID_PROVIDERS and exposes chat defaults', () => {
    expect(ITERACOMPUTE).toBe('iteracompute');
    expect(VALID_PROVIDERS).toContain(ITERACOMPUTE);
    expect(
      (IteraComputeChatCompleteConfig.model as { default?: string }).default
    ).toBe('Auto');
  });

  it('resolves base URL, auth headers, and endpoints for chat and responses', () => {
    expect(
      IteraComputeAPIConfig.getBaseURL({
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'test-key' },
        c: {} as any,
        gatewayRequestURL: 'http://localhost:8787/v1/chat/completions',
      })
    ).toBe('https://api.iteracompute.com/v1');

    expect(
      IteraComputeAPIConfig.headers({
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'ic-secret' },
        c: {} as any,
        fn: 'chatComplete',
        transformedRequestBody: {},
        transformedRequestUrl:
          'https://api.iteracompute.com/v1/chat/completions',
      })
    ).toEqual({ Authorization: 'Bearer ic-secret' });

    expect(
      IteraComputeAPIConfig.getEndpoint({
        c: {} as any,
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'ic-secret' },
        fn: 'chatComplete',
        gatewayRequestBodyJSON: {} as any,
        gatewayRequestURL: 'http://localhost:8787/v1/chat/completions',
      })
    ).toBe('/chat/completions');

    expect(
      IteraComputeAPIConfig.getEndpoint({
        c: {} as any,
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'ic-secret' },
        fn: 'createModelResponse',
        gatewayRequestBodyJSON: {} as any,
        gatewayRequestURL: 'http://localhost:8787/v1/responses',
      })
    ).toBe('/responses');

    expect(
      IteraComputeAPIConfig.getEndpoint({
        c: {} as any,
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'ic-secret' },
        fn: 'getModelResponse',
        gatewayRequestBodyJSON: {} as any,
        gatewayRequestURL: 'http://localhost:8787/v1/responses/resp_123',
      })
    ).toBe('/responses/resp_123');

    expect(
      IteraComputeAPIConfig.getEndpoint({
        c: {} as any,
        providerOptions: { provider: ITERACOMPUTE, apiKey: 'ic-secret' },
        fn: 'embed',
        gatewayRequestBodyJSON: {} as any,
        gatewayRequestURL: 'http://localhost:8787/v1/embeddings',
      })
    ).toBe('');
  });

  it('transforms SSE stream chunks and preserves [DONE] and empty lines', () => {
    const sseLine =
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"Auto","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}';
    const transformedChunk =
      IteraComputeChatCompleteStreamChunkTransform(sseLine);
    expect(transformedChunk.startsWith('data: ')).toBe(true);
    expect(transformedChunk.endsWith('\n\n')).toBe(true);
    expect(JSON.parse(transformedChunk.slice(6).trim()).provider).toBe(
      ITERACOMPUTE
    );
    expect(IteraComputeChatCompleteStreamChunkTransform('data: [DONE]')).toBe(
      'data: [DONE]\n\n'
    );
    expect(IteraComputeChatCompleteStreamChunkTransform('   ')).toBe('');
  });
});
