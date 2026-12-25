import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('outbox on config update', () => {
  it('writes an outbox event transactionally', async () => {
    if (!DB_URL) return;
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    const pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    await client.end();
    const app = createAdminApp({ pool });
    const token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };
    const created = (
      (await (
        await app.request('/v1/admin/configs', {
          method: 'POST',
          headers,
          body: JSON.stringify({ slug: 'pc-o', config: { provider: '@p' } }),
        })
      ).json()) as any
    ).data;
    await app.request(`/v1/admin/configs/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        config: { provider: '@p', cache: { mode: 'simple' } },
      }),
    });
    const events = await pool.query(
      "SELECT type, payload FROM outbox_events WHERE type = 'config.updated' ORDER BY id"
    );
    expect(events.rows.length).toBe(2);
    expect(events.rows[events.rows.length - 1].payload.versionNo).toBe(2);
    await pool.end();
  });
});
