import { Hono } from 'hono';
import { logHandler } from '../../../../src/middlewares/log';

jest.mock('hono/adapter', () => ({ getRuntimeKey: () => 'workerd' }));

describe('live log client delivery', () => {
  const clientId = 'test-client';
  const client = { sendLog: jest.fn() };
  const jobs: Promise<unknown>[] = [];
  const app = new Hono<{
    Variables: {
      addLogClient: (id: string, logClient: typeof client) => void;
      removeLogClient: (id: string) => void;
      requestOptions: { requestParams: { stream: boolean } }[];
    };
  }>();

  app.use(logHandler());
  app.get('/subscribe', (c) => {
    c.get('addLogClient')(clientId, client);
    return c.text('subscribed');
  });
  app.get('/unsubscribe', (c) => {
    c.get('removeLogClient')(clientId);
    return c.text('unsubscribed');
  });
  app.get('/v1/test', (c) => {
    c.set('requestOptions', [{ requestParams: { stream: true } }]);
    return c.json({ ok: true });
  });

  const request = (path: string) =>
    app.request(path, undefined, undefined, {
      waitUntil: (job) => jobs.push(job),
      passThroughOnException: () => {},
      props: {},
    });

  beforeEach(async () => {
    jest.useFakeTimers();
    client.sendLog.mockReset();
    await request('/subscribe');
    await Promise.all(jobs.splice(0));
  });

  afterEach(async () => {
    try {
      await request('/unsubscribe');
      await Promise.all(jobs.splice(0));
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });

  it('clears the timeout after a client receives its log', async () => {
    client.sendLog.mockResolvedValue(undefined);

    await request('/v1/test');
    await Promise.all(jobs.splice(0));

    expect(client.sendLog).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('removes a client that fails to receive a log by the deadline', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    client.sendLog.mockImplementation(() => new Promise(() => {}));

    await request('/v1/test');
    await jest.advanceTimersByTimeAsync(1000);
    await Promise.all(jobs.splice(0));
    await request('/v1/test');
    await Promise.all(jobs.splice(0));

    expect(errorLog).toHaveBeenCalledWith(
      `Failed to send log to client ${clientId}:`,
      'Send timeout'
    );
    expect(client.sendLog).toHaveBeenCalledTimes(1);
  });
});
