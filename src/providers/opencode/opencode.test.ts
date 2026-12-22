jest.mock('../../utils/env', () => ({
  Environment: () => ({}),
}));

import { Context, Hono } from 'hono';
import { OPENCODE, VALID_PROVIDERS } from '../../globals';
import { constructRequest } from '../../handlers/handlerUtils';
import { responseHandler } from '../../handlers/responseHandlers';
import { ProviderContext } from '../../handlers/services/providerContext';
import { RequestContext } from '../../handlers/services/requestContext';
import { handleStreamingMode } from '../../handlers/streamHandler';
import { Params } from '../../types/requestBody';
import { endpointStrings, ParameterConfig } from '../types';
import OpencodeAPIConfig from './api';
import { OpencodeChatCompleteStreamChunkTransform } from './chatComplete';
import OpencodeConfig from './index';

const API_KEY = 'test-api-key';
const BASE_URL = 'https://opencode.ai/inference/openai/v1';
const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
const EMPTY_HOOKS_RESULT = {
  beforeRequestHooksResult: [],
  afterRequestHooksResult: [],
};

const createContext = async (headers: Record<string, string> = {}) => {
  const app = new Hono();
  let context: Context | null = null;
  app.get('/', (c) => {
    context = c;
    return c.text('ok');
  });
  await app.request('/', { headers });
  if (!context) {
    throw new Error('Failed to create Hono context');
  }
  return context;
};

const getEndpoint = (
  fn: endpointStrings,
  gatewayRequestURL = 'http://localhost/v1/responses'
) =>
  OpencodeAPIConfig.getEndpoint({
    c: {} as Context,
    providerOptions: { provider: OPENCODE },
    fn,
    gatewayRequestBodyJSON: {},
    gatewayRequestBody: {},
    gatewayRequestURL,
  });

const getFullUrl = (fn: endpointStrings, gatewayRequestURL?: string) =>
  `${OpencodeAPIConfig.getBaseURL({
    providerOptions: { provider: OPENCODE },
    c: {} as Context,
    gatewayRequestURL: gatewayRequestURL ?? 'http://localhost/v1/responses',
  })}${getEndpoint(fn, gatewayRequestURL)}`;

const headersFor = async (
  fn: endpointStrings,
  headers: Record<string, string> = {}
) => {
  const c = await createContext(headers);
  return await OpencodeAPIConfig.headers({
    c,
    providerOptions: { provider: OPENCODE, apiKey: API_KEY },
    fn,
    transformedRequestBody: {},
    transformedRequestUrl: `${BASE_URL}${getEndpoint(fn)}`,
    gatewayRequestBody: {},
  });
};

describe('opencode provider', () => {
  it('is included in the valid providers list', () => {
    expect(VALID_PROVIDERS).toContain(OPENCODE);
  });

  describe('api config', () => {
    it('uses the OpenCode OpenAI-compatible base URL', () => {
      expect(getFullUrl('chatComplete')).toBe(
        'https://opencode.ai/inference/openai/v1/chat/completions'
      );
    });

    it.each([
      ['chatComplete', '/chat/completions'],
      ['embed', '/embeddings'],
      ['createModelResponse', '/responses'],
      ['createTranscription', '/audio/transcriptions'],
      ['createSpeech', '/audio/speech'],
    ] as const)('builds the %s endpoint', (fn, endpoint) => {
      expect(getEndpoint(fn)).toBe(endpoint);
    });

    it('sets bearer auth and omits the session header when absent', async () => {
      const headers = await headersFor('chatComplete');
      expect(headers).toEqual({ Authorization: `Bearer ${API_KEY}` });
    });

    it('forwards x-opencode-session when present', async () => {
      const headers = await headersFor('chatComplete', {
        'x-opencode-session': 'ses_abc123',
      });
      expect(headers).toEqual({
        Authorization: `Bearer ${API_KEY}`,
        'x-opencode-session': 'ses_abc123',
      });
    });

    it('uses multipart content type for transcription uploads', async () => {
      const headers = await headersFor('createTranscription');
      expect(headers).toEqual({
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'multipart/form-data',
      });
    });
  });

  describe('request pipeline', () => {
    it('builds full URLs for Go custom host for chat, embeddings, and Responses creation', async () => {
      const cases: [endpointStrings, string][] = [
        ['chatComplete', `${GO_BASE_URL}/chat/completions`],
        ['embed', `${GO_BASE_URL}/embeddings`],
        ['createModelResponse', `${GO_BASE_URL}/responses`],
      ];

      for (const [fn, expectedUrl] of cases) {
        const c = await createContext();
        const requestContext = new RequestContext(
          c,
          { provider: OPENCODE, apiKey: API_KEY, customHost: GO_BASE_URL },
          fn,
          {},
          { model: 'gpt-5', input: 'Hello' } as Params,
          'POST',
          0
        );
        const providerContext = new ProviderContext(OPENCODE);
        expect(await providerContext.getFullURL(requestContext)).toBe(
          expectedUrl
        );
      }
    });

    it('forwards mixed-case X-OpenCode-Session through ProviderContext.getHeaders', async () => {
      const c = await createContext({
        'X-OpenCode-Session': 'ses_mixed_case',
      });
      const requestContext = new RequestContext(
        c,
        { provider: OPENCODE, apiKey: API_KEY },
        'chatComplete',
        {},
        { model: 'gpt-5', messages: [] } as Params,
        'POST',
        0
      );
      const providerContext = new ProviderContext(OPENCODE);

      expect(await providerContext.getHeaders(requestContext)).toEqual({
        Authorization: `Bearer ${API_KEY}`,
        'x-opencode-session': 'ses_mixed_case',
      });
    });

    it('preserves multipart boundary and file contents on transcription requests', async () => {
      const fileContents = new Uint8Array([0, 1, 2, 3, 255, 254, 100]);
      const formData = new FormData();
      formData.append(
        'file',
        new Blob([fileContents], { type: 'audio/wav' }),
        'recording.wav'
      );
      formData.append('model', 'whisper-1');

      const c = await createContext();
      const requestContext = new RequestContext(
        c,
        { provider: OPENCODE, apiKey: API_KEY },
        'createTranscription',
        {
          'content-type': 'multipart/form-data; boundary=incoming-boundary',
        },
        formData,
        'POST',
        0
      );
      requestContext.transformToProviderRequestAndSave();
      const providerContext = new ProviderContext(OPENCODE);
      const fetchOptions = await constructRequest(
        providerContext,
        requestContext
      );

      expect(fetchOptions.headers).not.toHaveProperty('content-type');

      const request = new Request(
        `${BASE_URL}/audio/transcriptions`,
        fetchOptions
      );
      const contentType = request.headers.get('content-type') ?? '';
      expect(contentType).toMatch(/^multipart\/form-data; boundary=/);

      const sentBody = await request.formData();
      const sentFile = sentBody.get('file') as unknown as File;
      expect(sentFile.name).toBe('recording.wav');
      expect(sentFile.type).toBe('audio/wav');
      expect(new Uint8Array(await sentFile.arrayBuffer())).toEqual(
        fileContents
      );
      expect(sentBody.get('model')).toBe('whisper-1');
    });

    it('maps developer messages to system for chat completions', () => {
      const params: Params = {
        messages: [
          { role: 'developer', content: 'Be concise' },
          { role: 'user', content: 'Hello' },
        ],
      };
      const messagesConfig = OpencodeConfig.chatComplete
        .messages as ParameterConfig;

      expect(
        messagesConfig.transform?.(params, { provider: OPENCODE })
      ).toEqual([
        { role: 'system', content: 'Be concise' },
        { role: 'user', content: 'Hello' },
      ]);
    });

    it('preserves speech instructions and keeps speech binary-audio only', async () => {
      const c = await createContext();
      const params = {
        model: 'gpt-4o-mini-tts',
        input: 'Hello',
        voice: 'alloy',
        instructions: 'Speak warmly',
        response_format: 'mp3',
        speed: 1.1,
        stream_format: 'sse',
      } as unknown as Params;
      const requestContext = new RequestContext(
        c,
        { provider: OPENCODE, apiKey: API_KEY },
        'createSpeech',
        {},
        params,
        'POST',
        0
      );
      requestContext.transformToProviderRequestAndSave();

      expect(requestContext.transformedRequestBody).toEqual({
        model: 'gpt-4o-mini-tts',
        input: 'Hello',
        voice: 'alloy',
        instructions: 'Speak warmly',
        response_format: 'mp3',
        speed: 1.1,
      });
      expect(requestContext.transformedRequestBody).not.toHaveProperty(
        'stream_format'
      );
    });

    it('returns binary speech responses intact', async () => {
      const c = await createContext();
      const audio = new Uint8Array([73, 68, 51, 4, 0, 255]);
      const upstream = new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
      const { response } = await responseHandler(
        c,
        upstream,
        false,
        { provider: OPENCODE, apiKey: API_KEY },
        'createSpeech',
        `${BASE_URL}/audio/speech`,
        false,
        {
          model: 'gpt-4o-mini-tts',
          input: 'Hello',
          voice: 'alloy',
          instructions: 'Speak warmly',
        } as Params,
        true,
        'http://localhost/v1/audio/speech',
        false,
        'test-span'
      );

      expect(response.headers.get('content-type')).toBe('audio/mpeg');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
    });
  });

  describe('streaming', () => {
    it('ignores SSE keep-alive comments and blank chunks in the chat stream transform', () => {
      expect(OpencodeChatCompleteStreamChunkTransform(': keep-alive')).toBe('');
      expect(OpencodeChatCompleteStreamChunkTransform('   ')).toBe('');
      expect(OpencodeChatCompleteStreamChunkTransform('\n\n')).toBe('');
      expect(
        OpencodeChatCompleteStreamChunkTransform(': keep-alive\ndata: [DONE]')
      ).toBe('data: [DONE]\n\n');
    });

    it('delivers chat tokens after an SSE keep-alive through handleStreamingMode', async () => {
      const chunk = {
        id: 'chatcmpl-1',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'gpt-5',
        choices: [
          {
            index: 0,
            delta: { content: 'Hello after keep-alive' },
            finish_reason: null,
          },
        ],
      };
      const ssePayload = `: keep-alive\n\ndata: ${JSON.stringify(
        chunk
      )}\n\ndata: [DONE]\n\n`;
      const upstream = new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });

      const response = handleStreamingMode(
        upstream,
        OPENCODE,
        OpencodeConfig.responseTransforms['stream-chatComplete'],
        `${BASE_URL}/chat/completions`,
        true,
        { model: 'gpt-5', stream: true },
        'chatComplete',
        EMPTY_HOOKS_RESULT
      );

      const dataChunks = (await response.text())
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6));

      expect(dataChunks).toHaveLength(2);
      expect(JSON.parse(dataChunks[0])).toEqual({
        ...chunk,
        provider: OPENCODE,
      });
      expect(dataChunks[1]).toBe('[DONE]');
    });

    it('passes Responses API streams through unchanged', async () => {
      const ssePayload = [
        'event: response.created',
        `data: ${JSON.stringify({
          type: 'response.created',
          response: { id: 'resp_1', model: 'gpt-5' },
        })}`,
        '',
        'event: response.output_text.delta',
        `data: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: 'Hello',
        })}`,
        '',
        'event: response.completed',
        `data: ${JSON.stringify({
          type: 'response.completed',
          response: { id: 'resp_1', status: 'completed' },
        })}`,
        '',
        '',
      ].join('\n');
      const upstream = new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });

      const response = handleStreamingMode(
        upstream,
        OPENCODE,
        undefined,
        `${BASE_URL}/responses`,
        true,
        { model: 'gpt-5', input: 'Hello', stream: true } as unknown as Params,
        'createModelResponse',
        EMPTY_HOOKS_RESULT
      );

      expect(await response.text()).toBe(ssePayload);
    });
  });

  describe('provider config', () => {
    it('configures embeddings, speech, transcription, and responses', () => {
      expect(Object.keys(OpencodeConfig.chatComplete)).toEqual(
        expect.arrayContaining([
          'model',
          'messages',
          'max_tokens',
          'temperature',
          'stream',
          'tools',
          'response_format',
        ])
      );
      expect(Object.keys(OpencodeConfig.embed)).toEqual(
        expect.arrayContaining([
          'model',
          'input',
          'encoding_format',
          'dimensions',
          'user',
        ])
      );
      expect(OpencodeConfig.createModelResponse).toMatchObject({
        model: { param: 'model', required: true },
        input: { param: 'input', required: true },
        stream: { param: 'stream' },
      });
      expect(OpencodeConfig.createSpeech).toMatchObject({
        model: { param: 'model', required: true },
        input: { param: 'input', required: true },
        voice: { param: 'voice', required: true },
        instructions: { param: 'instructions', required: false },
      });
      expect(OpencodeConfig.createSpeech).not.toHaveProperty('stream_format');
      expect(OpencodeConfig.createTranscription).toEqual({});
    });
  });

  describe('response transforms', () => {
    const responseTransforms = OpencodeConfig.responseTransforms;

    it('adds the provider to chat completion responses', () => {
      const response = {
        id: 'chatcmpl-1',
        object: 'chat.completion',
        created: 1,
        model: 'gpt-5',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hello' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 1,
          completion_tokens: 1,
          total_tokens: 2,
        },
      };

      expect(
        responseTransforms.chatComplete(
          response,
          200,
          new Headers(),
          true,
          '',
          {}
        )
      ).toEqual({ ...response, provider: OPENCODE });
    });

    it('transforms chat completion error responses', () => {
      expect(
        responseTransforms.chatComplete(
          {
            error: {
              message: 'Invalid API key',
              type: 'invalid_request_error',
              param: null,
              code: 'invalid_api_key',
            },
          },
          401,
          new Headers(),
          true,
          '',
          {}
        )
      ).toEqual({
        error: {
          message: 'opencode error: Invalid API key',
          type: 'invalid_request_error',
          param: null,
          code: 'invalid_api_key',
        },
        provider: OPENCODE,
      });
    });

    it('adds the provider to chat completion stream chunks', () => {
      const chunk = {
        id: 'chatcmpl-1',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'gpt-5',
        choices: [
          {
            index: 0,
            delta: { content: 'Hello' },
            finish_reason: null,
          },
        ],
      };

      expect(
        OpencodeChatCompleteStreamChunkTransform(
          `data: ${JSON.stringify(chunk)}`
        )
      ).toBe(`data: ${JSON.stringify({ ...chunk, provider: OPENCODE })}\n\n`);
      expect(OpencodeChatCompleteStreamChunkTransform('data: [DONE]')).toBe(
        'data: [DONE]\n\n'
      );
      expect(OpencodeChatCompleteStreamChunkTransform('')).toBe('');
    });

    it('adds the provider to embedding responses', () => {
      const response = {
        object: 'list',
        data: [
          {
            object: 'embedding',
            embedding: [0.1, 0.2],
            index: 0,
          },
        ],
        model: 'text-embedding-3-small',
        usage: { prompt_tokens: 1, total_tokens: 1 },
      };

      expect(responseTransforms.embed(response, 200)).toEqual({
        ...response,
        provider: OPENCODE,
      });
    });

    it('adds the provider to model responses', () => {
      const response = {
        id: 'resp_1',
        object: 'response',
        created_at: 1,
        status: 'completed',
        model: 'gpt-5',
      };

      expect(responseTransforms.createModelResponse(response, 200)).toEqual({
        ...response,
        provider: OPENCODE,
      });
    });

    it('handles transcription successes and errors', () => {
      const successResponse = new Response(JSON.stringify({ text: 'Hello' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      expect(responseTransforms.createTranscription(successResponse, 200)).toBe(
        successResponse
      );

      expect(
        responseTransforms.createTranscription(
          {
            error: {
              message: 'Audio file is too large',
              type: 'invalid_request_error',
              param: null,
              code: 'file_too_large',
            },
          },
          400
        )
      ).toEqual({
        error: {
          message: 'opencode error: Audio file is too large',
          type: 'invalid_request_error',
          param: null,
          code: 'file_too_large',
        },
        provider: OPENCODE,
      });
    });

    it('transforms speech error responses', () => {
      expect(
        responseTransforms.createSpeech(
          {
            error: {
              message: 'Unsupported voice',
              type: 'invalid_request_error',
              param: 'voice',
              code: null,
            },
          },
          400
        )
      ).toEqual({
        error: {
          message: 'opencode error: Unsupported voice',
          type: 'invalid_request_error',
          param: 'voice',
          code: null,
        },
        provider: OPENCODE,
      });
    });
  });
});
