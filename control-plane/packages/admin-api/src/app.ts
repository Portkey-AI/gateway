import { Hono } from 'hono';
import { adminAuthMiddleware, type AdminEnv } from './auth';
import { createProviderRepo } from './repositories/providers';
import { providerRoutes } from './routes/providers';

export interface AdminAppDeps {
  pool: { query: (...args: any[]) => Promise<any> };
}

export function createAdminApp(deps: AdminAppDeps): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();
  const providers = createProviderRepo(deps.pool);

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('/v1/admin/*', adminAuthMiddleware);

  app.get('/v1/admin/me', (c) => c.json({ auth: c.get('auth') }));
  app.route('/v1/admin/providers', providerRoutes(providers));

  return app;
}
