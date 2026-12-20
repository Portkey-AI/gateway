import providersCatalog from '../../data/providers.json';
import { SAFESLICE, VALID_PROVIDERS } from '../../globals';
import SafeSliceConfig from './index';
import SafeSliceAPIConfig from './api';

describe('SafeSlice provider', () => {
  it('registers safeslice in VALID_PROVIDERS and provider catalog', () => {
    expect(SAFESLICE).toBe('safeslice');
    expect(VALID_PROVIDERS).toContain(SAFESLICE);
    expect(SafeSliceConfig.api).toBe(SafeSliceAPIConfig);

    const entry = providersCatalog.data.find((p) => p.id === SAFESLICE);
    expect(entry).toBeDefined();
    expect(entry?.base_url).toBe('https://api.vitalfew.dev/v1');
  });

  it('returns the hosted SafeSlice base URL', () => {
    const baseUrl = SafeSliceAPIConfig.getBaseURL({
      providerOptions: { provider: SAFESLICE },
      fn: 'rerank',
      gatewayRequestURL: 'https://gateway.example.com/v1/rerank',
      c: {} as any,
    });
    expect(baseUrl).toBe('https://api.vitalfew.dev/v1');
  });

  it('sets Bearer auth header when apiKey is present and trims whitespace', () => {
    const headers = SafeSliceAPIConfig.headers({
      providerOptions: { provider: SAFESLICE, apiKey: '  safeslice-key  ' },
      fn: 'rerank',
      transformedRequestBody: {},
      transformedRequestUrl: 'https://api.vitalfew.dev/v1/rerank',
      c: {} as any,
    });
    expect(headers).toEqual({ Authorization: 'Bearer safeslice-key' });
  });

  it('returns empty headers when apiKey is missing or blank', () => {
    const blankHeaders = SafeSliceAPIConfig.headers({
      providerOptions: { provider: SAFESLICE, apiKey: '   ' },
      fn: 'rerank',
      transformedRequestBody: {},
      transformedRequestUrl: 'https://api.vitalfew.dev/v1/rerank',
      c: {} as any,
    });
    expect(blankHeaders).toEqual({});

    const missingHeaders = SafeSliceAPIConfig.headers({
      providerOptions: { provider: SAFESLICE },
      fn: 'rerank',
      transformedRequestBody: {},
      transformedRequestUrl: 'https://api.vitalfew.dev/v1/rerank',
      c: {} as any,
    });
    expect(missingHeaders).toEqual({});
  });

  it('maps rerank endpoint and leaves unsupported endpoints empty', () => {
    expect(
      SafeSliceAPIConfig.getEndpoint({
        fn: 'rerank',
        providerOptions: { provider: SAFESLICE },
        gatewayRequestBodyJSON: {},
        gatewayRequestURL: 'https://gateway.example.com/v1/rerank',
        c: {} as any,
      })
    ).toBe('/rerank');

    expect(
      SafeSliceAPIConfig.getEndpoint({
        fn: 'chatComplete',
        providerOptions: { provider: SAFESLICE },
        gatewayRequestBodyJSON: {},
        gatewayRequestURL: 'https://gateway.example.com/v1/chat/completions',
        c: {} as any,
      })
    ).toBe('');
  });

  it('normalizes proxy endpoints without duplicating /v1', () => {
    expect(
      SafeSliceAPIConfig.getProxyEndpoint!({
        providerOptions: { provider: SAFESLICE },
        reqPath: '/rerank',
        reqQuery: '',
      })
    ).toBe('/rerank');

    expect(
      SafeSliceAPIConfig.getProxyEndpoint!({
        providerOptions: { provider: SAFESLICE },
        reqPath: '/v1/rerank',
        reqQuery: '?debug=1',
      })
    ).toBe('/rerank?debug=1');

    expect(
      SafeSliceAPIConfig.getProxyEndpoint!({
        providerOptions: { provider: SAFESLICE },
        reqPath: '/models',
        reqQuery: '',
      })
    ).toBe('/models');
  });
});
