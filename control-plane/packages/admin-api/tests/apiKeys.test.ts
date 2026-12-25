import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { hashApiKey } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('api keys CRUD', () => {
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

  it('creates a key returning plaintext once and stores only hash', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/api-keys', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'default' }),
    });
    expect(res.status).toBe(201);
    const body = ((await res.json()) as any).data;
    expect(body.key).toMatch(/^pk_/);

    const row = await pool.query(
      'SELECT key_hash FROM api_keys WHERE id = $1',
      [body.id]
    );
    expect(row.rows[0].key_hash).toBe(hashApiKey(body.key));
  });
});
