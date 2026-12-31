import GiggyConfig from './index';
import { GIGGY } from '../../globals';
import { Options } from '../../types/requestBody';

describe('Giggy Provider', () => {
  const providerOptions: Options = {
    provider: GIGGY,
    apiKey: 'test-giggy-key',
  };

  it('returns the verified Giggy API base URL', () => {
    expect(GiggyConfig.api.getBaseURL({ providerOptions })).toBe(
      'https://api.giggy.ai/v1'
    );
  });

  it('maps speech and transcription endpoints', () => {
    expect(
      GiggyConfig.api.getEndpoint({
        providerOptions,
        fn: 'createSpeech',
        gatewayRequestURL: '/v1/audio/speech',
        gatewayRequestBodyJSON: {},
      })
    ).toBe('/audio/speech');

    expect(
      GiggyConfig.api.getEndpoint({
        providerOptions,
        fn: 'createTranscription',
        gatewayRequestURL: '/v1/audio/transcriptions',
        gatewayRequestBodyJSON: {},
      })
    ).toBe('/audio/transcriptions');
  });

  it('uses Bearer auth for speech and xi-api-key for transcriptions', () => {
    const speechHeaders = GiggyConfig.api.headers({
      providerOptions,
      fn: 'createSpeech',
      transformedRequestBody: {},
      transformedRequestUrl: 'https://api.giggy.ai/v1/audio/speech',
    });
    expect(speechHeaders).toEqual({
      Authorization: 'Bearer test-giggy-key',
    });

    const transcriptionHeaders = GiggyConfig.api.headers({
      providerOptions,
      fn: 'createTranscription',
      transformedRequestBody: {},
      transformedRequestUrl: 'https://api.giggy.ai/v1/audio/transcriptions',
    });
    expect(transcriptionHeaders).toEqual({
      'xi-api-key': 'test-giggy-key',
      'Content-Type': 'multipart/form-data',
    });
  });

  it('defaults TTS model to giggyspeech without an OpenAI voice default', () => {
    expect(GiggyConfig.createSpeech).toBeDefined();
    expect(GiggyConfig.createSpeech?.model).toEqual({
      param: 'model',
      required: true,
      default: 'giggyspeech',
    });
    expect(GiggyConfig.createSpeech?.voice).toEqual({
      param: 'voice',
      required: true,
    });
  });

  it('transforms error responses with giggy provider name', () => {
    const transform = GiggyConfig.responseTransforms?.createSpeech as Function;
    const result = transform(
      {
        error: {
          message: 'Invalid API key',
          type: 'auth_error',
          param: null,
          code: '401',
        },
      },
      401
    );
    expect(result.provider).toBe(GIGGY);
    expect(result.error.message).toContain('Invalid API key');
  });
});
