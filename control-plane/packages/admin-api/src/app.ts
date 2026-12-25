import { Hono } from 'hono';
import { adminAuthMiddleware, type AdminEnv } from './auth';

export interface AdminAppDeps {
  pool: { query: (...args: any[]) => Promise<any> };
}

export function createAdminApp(deps: AdminAppDeps): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('/v1/admin/*', adminAuthMiddleware);

  app.get('/v1/admin/me', (c) => {
    return c.json({ auth: c.get('auth') });
  });

  return app;
}
