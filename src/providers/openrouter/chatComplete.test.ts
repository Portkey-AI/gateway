import { OpenrouterChatCompleteStreamChunkTransform } from './chatComplete';

const completion = {
  id: 'gen-1',
  object: 'chat.completion.chunk',
  created: 1234567890,
  model: 'openai/gpt-4o',
};

const contentChunk = {
  ...completion,
  choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
};

const finishChunk = {
  ...completion,
  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
};

const asSse = (chunk: object) => `data: ${JSON.stringify(chunk)}\n\n`;
const transformChunk = (chunk: string) =>
  OpenrouterChatCompleteStreamChunkTransform(chunk, 'fallback', {}, true, {});

describe('OpenrouterChatCompleteStreamChunkTransform', () => {
  test('preserves normal streaming content, usage, and [DONE]', () => {
    expect(transformChunk(asSse(contentChunk))).toMatch(/^data: .*\n\n$/);
    expect(JSON.parse(transformChunk(asSse(contentChunk)).slice(6))).toEqual({
      ...contentChunk,
      provider: 'openrouter',
    });
    expect(JSON.parse(transformChunk(asSse(finishChunk)).slice(6))).toEqual({
      ...finishChunk,
      provider: 'openrouter',
    });
    expect(transformChunk('data: [DONE]\n\n')).toBe('data: [DONE]\n\n');
  });

  test('preserves the error payload when the provider sends an error mid-stream', () => {
    const errorChunk = {
      ...completion,
      error: { code: 502, message: 'Provider disconnected unexpectedly' },
      choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
    };
    const upstreamChunks = [
      asSse(contentChunk),
      asSse(errorChunk),
      'data: [DONE]\n\n',
    ];
    const [content, error, done] = upstreamChunks.map(transformChunk);

    expect(JSON.parse(content.slice(6))).toEqual({
      ...contentChunk,
      provider: 'openrouter',
    });
    expect(JSON.parse(error.slice(6))).toEqual({
      ...errorChunk,
      provider: 'openrouter',
    });
    expect(done).toBe('data: [DONE]\n\n');
  });
});
