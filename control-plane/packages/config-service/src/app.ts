import { Hono } from 'hono';
import { ArtifactStore, artifactRefId } from '@gateway/control-schema';
import { resolveBootstrap } from './bootstrap';

export interface ConfigServiceDeps {
  pool: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
  store: ArtifactStore;
  token?: string;
}

export function createConfigServiceApp(deps: ConfigServiceDeps): Hono {
  const app = new Hono();
  const token = deps.token ?? process.env.CONFIG_SERVICE_TOKEN;

  const authorized = (c: any) =>
    !token || c.req.header('x-config-service-token') === token;

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/internal/bootstrap', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const result = await resolveBootstrap(
      {
        query: (sql, params) => deps.pool.query(sql, params),
        store: deps.store,
      },
      { apiKey: body.apiKey, configId: body.configId }
    );
    if (result.status !== 200)
      return c.json({ error: result.error }, result.status);
    return c.json({ data: result.data });
  });

  app.post('/internal/releases', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const ids: string[] = body.workspaceIds ?? [];
    const res = await deps.pool.query(
      'SELECT id, release FROM workspaces WHERE id = ANY($1::uuid[])',
      [ids]
    );
    const data: Record<string, number> = {};
    for (const row of res.rows) data[row.id] = Number(row.release);
    return c.json({ data });
  });

  app.get('/internal/manifests/:ws/:release', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const ws = c.req.param('ws');
    const release = Number(c.req.param('release'));
    const manifest = await deps.store.getManifest(ws, release);
    if (!manifest) return c.json({ error: 'manifest_not_found' }, 404);
    return c.json({ data: manifest });
  });

  app.post('/internal/artifacts/batch', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const refs: Array<{ type: string; id: string; version: number }> =
      body.refs ?? [];
    const data: Record<string, any> = {};
    for (const ref of refs) {
      const artifact = await deps.store.getArtifact(
        ref.type as any,
        ref.id,
        ref.version
      );
      if (!artifact) return c.json({ error: 'artifact_not_found' }, 404);
      data[artifactRefId(ref as any)] = artifact;
    }
    return c.json({ data });
  });

  return app;
}
