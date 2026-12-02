import { Context } from 'hono';
import VertexApiConfig from './api';
import GoogleApiConfig from '../google/api';
import { Options } from '../../types/requestBody';

const c = {} as Context;
const gatewayRequestURL = 'http://localhost:8787/v1/realtime';

describe('vertex-ai realtime (Gemini Live)', () => {
  it('uses the data-residency host for the eu multi-region', () => {
    const providerOptions = { vertexRegion: 'eu' } as Options;
    expect(
      VertexApiConfig.getBaseURL({
        providerOptions,
        fn: 'realtime',
        c,
        gatewayRequestURL,
      })
    ).toBe('https://aiplatform.eu.rep.googleapis.com');
  });

  it('uses the data-residency host for the us multi-region', () => {
    const providerOptions = { vertexRegion: 'us' } as Options;
    expect(
      VertexApiConfig.getBaseURL({
        providerOptions,
        fn: 'realtime',
        c,
        gatewayRequestURL,
      })
    ).toBe('https://aiplatform.us.rep.googleapis.com');
  });

  it('leaves non-realtime requests on eu unchanged', () => {
    const providerOptions = { vertexRegion: 'eu' } as Options;
    expect(
      VertexApiConfig.getBaseURL({
        providerOptions,
        fn: 'chatComplete',
        c,
        gatewayRequestURL,
      })
    ).toBe('https://eu-aiplatform.googleapis.com');
  });

  it('keeps the regional host for a single region', () => {
    const providerOptions = { vertexRegion: 'europe-west4' } as Options;
    expect(
      VertexApiConfig.getBaseURL({
        providerOptions,
        fn: 'chatComplete',
        c,
        gatewayRequestURL,
      })
    ).toBe('https://europe-west4-aiplatform.googleapis.com');
  });

  it('returns the Live API path for realtime', () => {
    const providerOptions = { vertexRegion: 'eu' } as Options;
    expect(
      VertexApiConfig.getEndpoint({
        c,
        providerOptions,
        fn: 'realtime',
        gatewayRequestBodyJSON: {},
        gatewayRequestURL,
      })
    ).toBe(
      '/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent'
    );
  });
});

describe('google realtime (Gemini Live)', () => {
  it('returns the Live API path with the key for realtime', () => {
    const providerOptions = { apiKey: 'test-key' } as Options;
    expect(
      GoogleApiConfig.getEndpoint({
        c,
        providerOptions,
        fn: 'realtime',
        gatewayRequestBodyJSON: {},
        gatewayRequestURL,
      })
    ).toBe(
      '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=test-key'
    );
  });

  it('sends an ephemeral token to the constrained Live API endpoint', () => {
    const providerOptions = { apiKey: 'auth_tokens/abc-123' } as Options;
    expect(
      GoogleApiConfig.getEndpoint({
        c,
        providerOptions,
        fn: 'realtime',
        gatewayRequestBodyJSON: {},
        gatewayRequestURL,
      })
    ).toBe(
      '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fabc-123'
    );
  });
});
