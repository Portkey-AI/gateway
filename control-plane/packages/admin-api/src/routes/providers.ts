import { Hono } from 'hono';
import {
  providerCreateSchema,
  providerUpdateSchema,
} from '@gateway/control-schema';
import type { ProviderRepo } from '../repositories/providers';
import type { AdminEnv } from '../auth';

export function providerRoutes(repo: ProviderRepo): Hono<AdminEnv> {
  const app = new Hono<AdminEnv>();

  app.get('/', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    return c.json({ data: await repo.list(workspaceId) });
  });

  app.post('/', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const parsed = providerCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    return c.json({ data: await repo.create(workspaceId, parsed.data) }, 201);
  });

  app.get('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const rec = await repo.get(workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.patch('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const parsed = providerUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json(
        { error: 'invalid_input', issues: parsed.error.issues },
        400
      );
    }
    const rec = await repo.update(workspaceId, c.req.param('id'), parsed.data);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const ok = await repo.remove(workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
