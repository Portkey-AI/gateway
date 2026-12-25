import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('configs versioning', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
      [org.rows[0].id]
    );
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  });

  it('creates v1 then increments version on config update', async () => {
    if (!DB_URL) return;
    const create = await app.request('/v1/admin/configs', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        slug: 'pc-main',
        config: { provider: '@openai-prod' },
      }),
    });
    expect(create.status).toBe(201);
    const created = ((await create.json()) as any).data;
    expect(created.current_version_no).toBe(1);

    const update = await app.request(`/v1/admin/configs/${created.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({
        config: { provider: '@openai-prod', cache: { mode: 'simple' } },
      }),
    });
    expect(update.status).toBe(200);
    const updated = ((await update.json()) as any).data;
    expect(updated.current_version_no).toBe(2);

    const versions = await app.request(
      `/v1/admin/configs/${created.id}/versions`,
      { headers: headers() }
    );
    const versionsBody = ((await versions.json()) as any).data;
    expect(versionsBody.map((v: any) => v.version_no)).toEqual([2, 1]);
  });
});
