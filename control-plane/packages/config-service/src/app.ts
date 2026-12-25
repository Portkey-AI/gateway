import { Hono } from 'hono';
import { resolveRequest } from './resolve';

export interface ConfigServiceDeps {
  pool: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
  token?: string;
}

export function createConfigServiceApp(deps: ConfigServiceDeps): Hono {
  const app = new Hono();
  const token = deps.token ?? process.env.CONFIG_SERVICE_TOKEN;

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/internal/resolve', async (c) => {
    if (token && c.req.header('x-config-service-token') !== token) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const body = (await c.req.json().catch(() => ({}))) as any;
    const result = await resolveRequest(
      { query: (sql, params) => deps.pool.query(sql, params) },
      { apiKey: body.apiKey, configId: body.configId }
    );
    if (result.status !== 200) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ data: result.envelope });
  });

  return app;
}
