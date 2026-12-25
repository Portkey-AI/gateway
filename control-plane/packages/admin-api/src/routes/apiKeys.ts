import { Hono } from 'hono';
import {
  apiKeyCreateSchema,
  apiKeyUpdateSchema,
} from '@gateway/control-schema';
import type { ApiKeyRepo } from '../repositories/apiKeys';
import type { AdminEnv } from '../auth';

export function apiKeyRoutes(repo: ApiKeyRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = apiKeyCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const { record, plaintextKey } = await repo.create(
      c.get('auth').workspaceId,
      parsed.data
    );
    return c.json({ data: { ...record, key: plaintextKey } }, 201);
  });

  app.get('/:id', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.patch('/:id', async (c) => {
    const parsed = apiKeyUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data
    );
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.post('/:id/rotate', async (c) => {
    const out = await repo.rotate(c.get('auth').workspaceId, c.req.param('id'));
    if (!out) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { ...out.record, key: out.plaintextKey } });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.get('auth').workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
