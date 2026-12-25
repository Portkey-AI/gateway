import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createConfigServiceApp } from '../src/app';
import { createProviderRepo } from '../../admin-api/src/repositories/providers';
import { createConfigRepo } from '../../admin-api/src/repositories/configs';
import { createApiKeyRepo } from '../../admin-api/src/repositories/apiKeys';
import { publishPendingOnce } from '../../admin-api/src/publisher';
import { createTestDb, truncateAll } from '../../admin-api/tests/helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('config sync end-to-end', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('publishes, bootstraps, and reflects provider credential change via releases', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const providers = createProviderRepo(pool);
    const configs = createConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);

    const provider = await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await configs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    const { plaintextKey } = await apiKeys.create(wsId, {
      name: 'default',
      default_config_id: config.id,
    });
    await publishPendingOnce({ pool, store });

    const app = createConfigServiceApp({ pool, store, token: 'secret' });
    const authHeaders = {
      'content-type': 'application/json',
      'x-config-service-token': 'secret',
    };

    const boot = await app.request('/internal/bootstrap', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ apiKey: plaintextKey }),
    });
    expect(boot.status).toBe(200);
    const bootData = ((await boot.json()) as any).data;
    expect(bootData.release).toBe(1);
    expect(bootData.artifacts.config.config.apiKey).toBe('sk-1');

    // Provider credential rotation -> new release + new config artifact.
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store });

    const rel = await app.request('/internal/releases', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ workspaceIds: [wsId] }),
    });
    const relData = ((await rel.json()) as any).data;
    expect(relData[wsId]).toBe(2);

    const manifestRes = await app.request(`/internal/manifests/${wsId}/2`, {
      headers: authHeaders,
    });
    const manifest = ((await manifestRes.json()) as any).data;
    expect(manifest.configs[config.id]).toBe(2);

    const batch = await app.request('/internal/artifacts/batch', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        workspaceId: wsId,
        refs: [{ type: 'cfg', id: config.id, version: 2 }],
      }),
    });
    const batchData = ((await batch.json()) as any).data;
    expect(batchData[`cfg:${config.id}:2`].config.apiKey).toBe('sk-2');
  });
});
