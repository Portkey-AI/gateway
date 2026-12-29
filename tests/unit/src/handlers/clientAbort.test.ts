import { Context, Hono } from 'hono';
import { serve } from '@hono/node-server';
import { Server, createServer } from 'node:http';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';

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

describe('Node server client abort', () => {
  it('cancels the upstream request after a completed POST body is read', async () => {
    const controller = new AbortController();
    let upstreamCalls = 0;
    let respondNormally = false;
    let resolveReceived!: () => void;
    let resolveClosed!: () => void;
    const received = new Promise<void>((resolve) => {
      resolveReceived = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const upstream = createServer((req, res) => {
      upstreamCalls++;
      res.on('close', resolveClosed);
      req.resume();
      req.on('end', () => {
        if (respondNormally) {
          res.end('ok');
        } else {
          resolveReceived();
        }
      });
    });
    const app = new Hono();
    let requestSignal: AbortSignal | undefined;
    let pending: Promise<unknown> | undefined;
    let gateway: Server | undefined;
    let client: Promise<Response | undefined> | undefined;
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const waitFor = async (promise: Promise<unknown>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Timed out waiting for cancellation')),
              5000
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const upstreamURL = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      app.post('/', async (c) => {
        const body = await c.req.text();
        requestSignal = c.req.raw.signal;
        const result = retryRequest(
          upstreamURL,
          {
            method: 'POST',
            body,
            signal: requestSignal,
          },
          2,
          [500],
          15000
        );
        pending = result;
        return (await result).response;
      });
      gateway = serve({
        fetch: app.fetch,
        hostname: '127.0.0.1',
        port: 0,
      }) as Server;
      await once(gateway, 'listening');
      const gatewayURL = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
      client = fetch(gatewayURL, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
        signal: controller.signal,
      }).catch(() => undefined);

      await waitFor(received);
      expect(requestSignal?.aborted).toBe(false);
      controller.abort();
      await waitFor(closed);
      await waitFor(pending!);
      expect(requestSignal?.aborted).toBe(true);
      expect(upstreamCalls).toBe(1);

      respondNormally = true;
      const response = await fetch(gatewayURL, {
        method: 'POST',
        body: JSON.stringify({ messages: [] }),
        signal: AbortSignal.timeout(5000),
      });
      expect(await response.text()).toBe('ok');
      expect(requestSignal?.aborted).toBe(false);
      expect(upstreamCalls).toBe(2);
    } finally {
      controller.abort();
      gateway?.closeAllConnections();
      upstream.closeAllConnections();
      await Promise.all([
        client,
        pending,
        gateway &&
          new Promise<void>((resolve) => gateway!.close(() => resolve())),
        new Promise<void>((resolve) => upstream.close(() => resolve())),
      ]);
      consoleError.mockRestore();
    }
  });
});
