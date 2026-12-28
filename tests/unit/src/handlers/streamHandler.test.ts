import { handleStreamingMode } from '../../../../src/handlers/streamHandler';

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
