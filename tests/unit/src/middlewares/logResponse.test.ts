import { Hono } from 'hono';
import { logHandler } from '../../../../src/middlewares/log';

jest.mock('hono/adapter', () => ({ getRuntimeKey: () => 'workerd' }));

it('records the JSON response for a request without transformed parameters', async () => {
  const sendLog = jest.fn().mockResolvedValue(undefined);
  const app = new Hono<{
    Variables: {
      addLogClient: (id: string, client: { sendLog: typeof sendLog }) => void;
      removeLogClient: (id: string) => void;
      requestOptions: Record<string, unknown>[];
    };
  }>();
  app.use(logHandler());
  app.get('/v1/models', (c) => {
    c.get('addLogClient')('test-client', { sendLog });
    c.set('requestOptions', [{}]);
    return c.json({ data: [] });
  });
  app.get('/unsubscribe', (c) => {
    c.get('removeLogClient')('test-client');
    return c.text('unsubscribed');
  });
  const jobs: Promise<unknown>[] = [];
  const executionContext = {
    waitUntil: (job: Promise<unknown>) => jobs.push(job),
    passThroughOnException: () => {},
    props: {},
  };

  try {
    await app.request('/v1/models', undefined, undefined, executionContext);
    await Promise.all(jobs);

    expect(sendLog).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sendLog.mock.calls[0][0].data).requestOptions).toEqual([
      { response: { data: [] } },
    ]);
  } finally {
    await app.request('/unsubscribe', undefined, undefined, executionContext);
  }
});
