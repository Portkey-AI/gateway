import { BEDROCK, DEEPSEEK } from '../globals';
import { handleStreamingMode } from './streamHandler';

function relay(upstream: ReadableStream<Uint8Array>, provider: string) {
  return handleStreamingMode(
    new Response(upstream),
    provider,
    undefined,
    '/chat/completions',
    true,
    { stream: true },
    'chatComplete',
    { beforeRequestHooksResult: [], afterRequestHooksResult: [] }
  );
}

describe('streaming response cancellation', () => {
  it.each([DEEPSEEK, BEDROCK])(
    'cancels a pending %s read when the client stops',
    async (provider) => {
      const cancel = jest.fn();
      const upstream = new ReadableStream<Uint8Array>({ cancel });
      const response = relay(upstream, provider);
      const reason = new Error('client stopped');

      await response.body!.cancel(reason);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith(reason);
      expect(upstream.locked).toBe(false);
    }
  );

  it('forwards the complete response without cancelling a finished provider', async () => {
    const cancel = jest.fn();
    const data = 'data: [DONE]\n\n';
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(data));
        controller.close();
      },
      cancel,
    });

    expect(await relay(upstream, DEEPSEEK).text()).toBe(data);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cancel).not.toHaveBeenCalled();
    expect(upstream.locked).toBe(false);
  });
});
