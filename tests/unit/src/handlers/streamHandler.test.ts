import { GuardrailResult } from '../../../../src/middlewares/hooks/types';
import {
  handleJSONToStreamResponse,
  handleStreamingMode,
} from '../../../../src/handlers/streamHandler';

describe('handleStreamingMode', () => {
  it('cancels the upstream stream when the client stops reading', async () => {
    const encoder = new TextEncoder();
    let upstreamCancelled = false;
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 100; i++) {
          controller.enqueue(
            encoder.encode(
              `data: {"id":"1","choices":[{"delta":{"content":"chunk ${i}"}}]}\n\n`
            )
          );
        }
      },
      cancel() {
        upstreamCancelled = true;
      },
    });
    const upstreamResponse = new Response(upstream, {
      headers: { 'content-type': 'text/event-stream' },
    });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      const response = handleStreamingMode(
        upstreamResponse,
        'openai',
        undefined,
        'https://api.openai.com/v1/chat/completions',
        true,
        {},
        'chatComplete',
        { beforeRequestHooksResult: [], afterRequestHooksResult: [] }
      );
      const reader = response.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);

      await reader.cancel();

      for (let i = 0; i < 50 && !upstreamCancelled; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(upstreamCancelled).toBe(true);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('handleJSONToStreamResponse', () => {
  const hooksResult = {
    beforeRequestHooksResult: [],
    afterRequestHooksResult: [],
  };
  const arrayTransformer = () => ['data: first\n\n', 'data: second\n\n'];
  function* generatorTransformer() {
    yield* arrayTransformer();
  }

  const convert = (transformer: () => Iterable<string>) =>
    handleJSONToStreamResponse(
      new Response('{}'),
      'openai',
      transformer,
      true,
      'chatComplete',
      hooksResult
    );

  it.each([arrayTransformer, generatorTransformer])(
    'finishes a cached stream from %p',
    async (transformer) => {
      const response = await convert(transformer);
      expect(await response.text()).toBe(arrayTransformer().join(''));
    }
  );

  it.each([arrayTransformer, generatorTransformer])(
    'sends hook results before cached chunks from %p',
    async (transformer) => {
      const hookResults = [{ id: 'hook', verdict: true }] as GuardrailResult[];
      const response = await handleJSONToStreamResponse(
        new Response('{}'),
        'openai',
        transformer,
        false,
        'chatComplete',
        { beforeRequestHooksResult: hookResults, afterRequestHooksResult: [] }
      );
      const hookChunk = `data: ${JSON.stringify({
        hook_results: { before_request_hooks: hookResults },
      })}\n\n`;
      expect(await response.text()).toBe(
        hookChunk + arrayTransformer().join('')
      );
    }
  );

  it.each([arrayTransformer, generatorTransformer])(
    'handles cancellation of a cached stream from %p',
    async (transformer) => {
      const response = await convert(transformer);
      const reader = response.body!.getReader();
      expect((await reader.read()).done).toBe(false);
      await reader.cancel(new Error('Client stopped reading'));
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  );

  it.each([arrayTransformer, generatorTransformer])(
    'handles cancellation before reading from %p',
    async (transformer) => {
      const response = await convert(transformer);
      await response.body!.cancel();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  );

  it('closes an interrupted generator', async () => {
    let cleanedUp = false;
    function* transformer() {
      try {
        yield* arrayTransformer();
      } finally {
        cleanedUp = true;
      }
    }
    const response = await convert(transformer);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cleanedUp).toBe(true);
  });

  it('propagates a producer error to the response reader', async () => {
    const error = new Error('Invalid cached response');
    function* transformer() {
      yield 'data: first\n\n';
      throw error;
    }
    const response = await convert(transformer);
    const reader = response.body!.getReader();
    await reader.read();
    await expect(reader.read()).rejects.toBe(error);
  });
});
