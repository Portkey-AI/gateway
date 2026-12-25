import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('providers CRUD', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let orgId: string;
  let workspaceId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    orgId = org.rows[0].id;
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
      [orgId]
    );
    workspaceId = ws.rows[0].id;
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId,
      workspaceId,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  it('creates and reads a provider with encrypted credentials', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/providers', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: '@openai-prod',
        provider_type: 'openai',
        credentials: { api_key: 'sk-secret' },
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.data.slug).toBe('@openai-prod');

    const raw = await pool.query(
      'SELECT credentials_ciphertext FROM providers WHERE id = $1',
      [body.data.id]
    );
    expect(raw.rows[0].credentials_ciphertext).not.toContain('sk-secret');

    const got = await app.request(`/v1/admin/providers/${body.data.id}`, {
      headers: auth(),
    });
    const gotBody = (await got.json()) as any;
    expect(gotBody.data.credentials).toEqual({ api_key: 'sk-secret' });
  });
});
