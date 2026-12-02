import { Context } from 'hono';
import { getURLForOutgoingConnection } from './websocketUtils';
import { ProviderAPIConfig } from '../providers/types';
import VertexApiConfig from '../providers/google-vertex-ai/api';
import GoogleApiConfig from '../providers/google/api';
import { Options } from '../types/requestBody';

// Both realtime handlers (Node and Workers) build the upstream URL with this function.
const c = {} as Context;
const gatewayRequestURL = 'http://localhost:8787/v1/realtime';
const vertexLivePath =
  '/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent';

const url = (api: ProviderAPIConfig, options: Options) =>
  getURLForOutgoingConnection(api, options, gatewayRequestURL, c);

describe('getURLForOutgoingConnection (realtime)', () => {
  it('sends vertex-ai realtime on eu to the data-residency host', () => {
    const options = { vertexRegion: 'eu' } as Options;
    expect(url(VertexApiConfig, options)).toBe(
      `https://aiplatform.eu.rep.googleapis.com${vertexLivePath}`
    );
  });

  it('sends vertex-ai realtime on us to the data-residency host', () => {
    const options = { vertexRegion: 'us' } as Options;
    expect(url(VertexApiConfig, options)).toBe(
      `https://aiplatform.us.rep.googleapis.com${vertexLivePath}`
    );
  });

  it('keeps the regional host for a single region', () => {
    const options = { vertexRegion: 'europe-west4' } as Options;
    expect(url(VertexApiConfig, options)).toBe(
      `https://europe-west4-aiplatform.googleapis.com${vertexLivePath}`
    );
  });

  it('builds the Gemini Live API URL for google', () => {
    const options = { apiKey: 'test-key' } as Options;
    expect(url(GoogleApiConfig, options)).toBe(
      'https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=test-key'
    );
  });
});
