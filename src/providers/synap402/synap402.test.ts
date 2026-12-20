import { SYNAP402, VALID_PROVIDERS } from '../../globals';
import Synap402APIConfig from './api';
import Synap402Config from './index';

// Minimal mirror of transformUsingProviderConfig for flat params; the real one
// lives in services/transformToProviderRequest, which loads every provider.
const transformUsingProviderConfig = (
  config: any,
  params: any,
  options: any
): Record<string, any> => {
  const out: Record<string, any> = {};
  for (const key of Object.keys(config)) {
    const entries = Array.isArray(config[key]) ? config[key] : [config[key]];
    for (const entry of entries) {
      if (key in params) {
        out[entry.param] = entry.transform
          ? entry.transform(params, options)
          : params[key];
      } else if (entry.required && entry.default !== undefined) {
        out[entry.param] =
          typeof entry.default === 'function'
            ? entry.default(params, options)
            : entry.default;
      }
    }
  }
  return out;
};

const providerOptions = {
  provider: SYNAP402,
  apiKey: 'test-key',
} as any;

describe('synap402 provider', () => {
  it('is registered under its provider id', () => {
    expect(SYNAP402).toBe('synap402');
    expect(VALID_PROVIDERS).toContain(SYNAP402);
  });

  it('uses the OpenAI-compatible base URL and bearer auth', () => {
    expect(Synap402APIConfig.getBaseURL({ providerOptions } as any)).toBe(
      'https://synap402.com/v1'
    );
    expect(
      Synap402APIConfig.headers({ providerOptions, fn: 'chatComplete' } as any)
    ).toEqual({ Authorization: 'Bearer test-key' });
  });

  it('maps chat, streaming chat and embeddings to their endpoints', () => {
    const endpoint = (fn: string) =>
      Synap402APIConfig.getEndpoint({ fn, providerOptions } as any);
    expect(endpoint('chatComplete')).toBe('/chat/completions');
    expect(endpoint('stream-chatComplete')).toBe('/chat/completions');
    expect(endpoint('embed')).toBe('/embeddings');
    expect(endpoint('complete')).toBe('');
  });

  it('passes chat params through, including tools, with no default model', () => {
    const tools = [
      {
        type: 'function',
        function: {
          name: 'get_weather',
          parameters: { type: 'object', properties: {} },
        },
      },
    ];
    const body = transformUsingProviderConfig(
      Synap402Config.chatComplete as any,
      {
        model: 'openai/gpt-oss-20b',
        messages: [
          { role: 'developer', content: 'be brief' },
          { role: 'user', content: 'hi' },
        ],
        stream: true,
        tools,
        tool_choice: 'auto',
      } as any,
      providerOptions
    );
    expect(body.model).toBe('openai/gpt-oss-20b');
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual(tools);
    expect(body.tool_choice).toBe('auto');
    expect(body.messages[0].role).toBe('system');

    const noModel = transformUsingProviderConfig(
      Synap402Config.chatComplete as any,
      { messages: [{ role: 'user', content: 'hi' }] } as any,
      providerOptions
    );
    expect(noModel.model).toBeUndefined();
  });

  it('passes embedding params through', () => {
    const body = transformUsingProviderConfig(
      Synap402Config.embed as any,
      { model: 'qwen/qwen3-embedding-0.6b', input: 'hello' } as any,
      providerOptions
    );
    expect(body).toEqual({
      model: 'qwen/qwen3-embedding-0.6b',
      input: 'hello',
    });
  });

  it('tags successful chat responses with the provider and maps errors', () => {
    const transforms = Synap402Config.responseTransforms as any;
    const ok = transforms.chatComplete(
      {
        id: 'chatcmpl-1',
        object: 'chat.completion',
        created: 1,
        model: 'openai/gpt-oss-20b',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'hello' },
            finish_reason: 'stop',
          },
        ],
      },
      200
    );
    expect(ok.provider).toBe(SYNAP402);
    expect(ok.choices[0].message.content).toBe('hello');

    const err = transforms.chatComplete(
      { error: { message: 'insufficient credits', type: 'payment_required' } },
      402
    );
    expect(err.provider).toBe(SYNAP402);
    expect(err.error.message).toContain('insufficient credits');
  });
});
