import { Context } from 'hono';

jest.mock('../../../../src/providers', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('../../../../src/services/transformToProviderRequest', () => ({
  transformToProviderRequest: jest.fn(),
}));

import { constructRequest } from '../../../../src/handlers/handlerUtils';
import { RequestContext } from '../../../../src/handlers/services/requestContext';
import { ProviderContext } from '../../../../src/handlers/services/providerContext';
import { retryRequest } from '../../../../src/handlers/retryHandler';
import { endpointStrings } from '../../../../src/providers/types';

describe('client abort propagation', () => {
  it('passes the client request signal to the upstream fetch options', async () => {
    const controller = new AbortController();
    const request = new Request('http://localhost/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
    });
    const context = {
      req: { raw: request, url: request.url },
      get: jest.fn(),
      set: jest.fn(),
    } as unknown as Context;
    const requestContext = new RequestContext(
      context,
      { provider: 'openai' },
      'chatComplete' as endpointStrings,
      {},
      { messages: [] },
      'POST',
      0
    );
    const providerContext = {
      getHeaders: jest.fn().mockResolvedValue({}),
    } as unknown as ProviderContext;

    const fetchOptions = await constructRequest(
      providerContext,
      requestContext
    );

    expect(fetchOptions.signal).toBe(request.signal);
  });

  it('aborts an in-flight upstream fetch and does not retry when the client disconnects', async () => {
    const controller = new AbortController();
    let fetchCalls = 0;
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation((_input, init) => {
        fetchCalls++;
        const signal = (init as RequestInit | undefined)?.signal;
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            const error = new Error('The operation was aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener('abort', abort);
        });
      });
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      const pending = retryRequest(
        'http://upstream.test/v1/chat/completions',
        { method: 'POST', signal: controller.signal },
        2,
        [500, 502],
        200
      );
      controller.abort();
      const result = await pending;

      expect(fetchCalls).toBe(1);
      expect(result.response.status).not.toBe(408);
    } finally {
      fetchSpy.mockRestore();
      consoleError.mockRestore();
    }
  });
});
