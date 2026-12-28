import { SPICYAPI, VALID_PROVIDERS } from '../../globals';
import SpicyAPIConfig from './index';
import SpicyAPIAPIConfig from './api';
import { SpicyAPIChatCompleteStreamChunkTransform } from './chatComplete';
import { SpicyAPIImageGenerateResponseTransform } from './imageGenerate';

describe('SpicyAPI provider', () => {
  it('registers spicyapi in VALID_PROVIDERS and exports provider config', () => {
    expect(VALID_PROVIDERS).toContain(SPICYAPI);
    expect(SpicyAPIConfig.api).toBe(SpicyAPIAPIConfig);
    expect(SpicyAPIConfig.chatComplete).toBeDefined();
    expect(SpicyAPIConfig.embed).toBeDefined();
    expect(SpicyAPIConfig.imageGenerate).toBeDefined();
    expect(SpicyAPIConfig.createSpeech).toBeDefined();
    expect(SpicyAPIConfig.createModelResponse).toBeDefined();
  });

  it('builds base URL, auth headers, and supported endpoints', () => {
    expect(
      SpicyAPIAPIConfig.getBaseURL({
        c: {} as any,
        providerOptions: {} as any,
        gatewayRequestURL: '',
      })
    ).toBe('https://api.spicyapi.ai/v1');

    expect(
      SpicyAPIAPIConfig.headers({
        c: {} as any,
        providerOptions: { apiKey: 'sk-spicy-test' } as any,
        fn: 'chatComplete',
        transformedRequestBody: {},
        transformedRequestUrl: '',
      })
    ).toEqual({
      Authorization: 'Bearer sk-spicy-test',
    });

    const endpoint = (fn: any) =>
      SpicyAPIAPIConfig.getEndpoint({
        c: {} as any,
        fn,
        providerOptions: {} as any,
        gatewayRequestBodyJSON: {} as any,
        gatewayRequestURL: '',
      });

    expect(endpoint('chatComplete')).toBe('/chat/completions');
    expect(endpoint('embed')).toBe('/embeddings');
    expect(endpoint('imageGenerate')).toBe('/images/generations');
    expect(endpoint('createSpeech')).toBe('/audio/speech');
    expect(endpoint('createModelResponse')).toBe('/responses');
    expect(endpoint('complete')).toBe('');
  });

  it('transforms streaming chunks, keep-alive comments, and final usage chunks', () => {
    expect(SpicyAPIChatCompleteStreamChunkTransform(': keep-alive')).toBe('');
    expect(SpicyAPIChatCompleteStreamChunkTransform('   ')).toBe('');
    expect(SpicyAPIChatCompleteStreamChunkTransform('data: [DONE]')).toBe(
      'data: [DONE]\n\n'
    );

    const deltaOut = SpicyAPIChatCompleteStreamChunkTransform(
      'data: {"id":"chatcmpl-req_1","object":"chat.completion.chunk","created":1735344000,"model":"deepseek/v4.1-flash/chat","choices":[{"index":0,"delta":{"role":"assistant","content":"hi","reasoning_content":"think"},"finish_reason":null}]}'
    );
    expect(deltaOut.startsWith('data: ')).toBe(true);
    const parsedDelta = JSON.parse(deltaOut.replace(/^data: /, '').trim());
    expect(parsedDelta.provider).toBe(SPICYAPI);
    expect(parsedDelta.choices[0].delta).toEqual({
      role: 'assistant',
      content: 'hi',
      reasoning_content: 'think',
    });

    const usageOut = SpicyAPIChatCompleteStreamChunkTransform(
      'data: {"id":"chatcmpl-req_1","object":"chat.completion.chunk","created":1735344000,"model":"deepseek/v4.1-flash/chat","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}'
    );
    const parsedUsage = JSON.parse(usageOut.replace(/^data: /, '').trim());
    expect(parsedUsage.provider).toBe(SPICYAPI);
    expect(parsedUsage.choices).toEqual([]);
    expect(parsedUsage.usage).toEqual({
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
    });
  });

  it('transforms image generation responses and errors', () => {
    const ok = SpicyAPIImageGenerateResponseTransform(
      {
        created: 1735344000,
        data: [{ url: 'https://cdn.spicyapi.ai/x.png' }],
      } as any,
      200
    );
    expect(ok).toEqual({
      created: 1735344000,
      data: [{ url: 'https://cdn.spicyapi.ai/x.png' }],
      provider: SPICYAPI,
    });

    const err = SpicyAPIImageGenerateResponseTransform(
      {
        error: {
          message: 'Insufficient balance',
          type: 'billing_error',
          param: null,
          code: 'insufficient_balance',
        },
      } as any,
      402
    );
    expect(err).toMatchObject({
      provider: SPICYAPI,
      error: {
        message: expect.stringContaining('Insufficient balance'),
      },
    });
  });
});
