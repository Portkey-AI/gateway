import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { publishPendingOnce } from '../src/publisher';
import { createProviderRepo } from '../src/repositories/providers';
import { createConfigRepo } from '../src/repositories/configs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('publisher', () => {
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

  it('compiles config + key artifacts and cascades provider changes', async () => {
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
    const key = await apiKeys.create(wsId, {
      name: 'default',
      default_config_id: config.id,
    });

    await publishPendingOnce({ pool, store });
    const rel1 = await pool.query(
      'SELECT release FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(Number(rel1.rows[0].release)).toBe(1);

    const manifest1 = await store.getManifest(wsId, 1);
    expect(manifest1?.configs[config.id]).toBe(1);
    expect(manifest1?.keys[key.record.id]).toBe(1);

    const cfgArtifact = await store.getArtifact('cfg', config.id, 1);
    expect(cfgArtifact.config.provider).toBe('openai');
    expect(cfgArtifact.config.apiKey).toBe('sk-1');

    // Provider credential change cascades to config artifact.
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store });
    const manifest2 = await store.getManifest(wsId, 2);
    expect(manifest2?.configs[config.id]).toBe(2);
    const cfgArtifact2 = await store.getArtifact('cfg', config.id, 2);
    expect(cfgArtifact2.config.apiKey).toBe('sk-2');

    // Revoking key produces a new key artifact version with status revoked.
    await apiKeys.update(wsId, key.record.id, { status: 'revoked' });
    await publishPendingOnce({ pool, store });
    const manifest3 = await store.getManifest(wsId, 3);
    expect(manifest3?.keys[key.record.id]).toBe(3);
    const keyArtifact = await store.getArtifact('key', key.record.id, 3);
    expect(keyArtifact.status).toBe('revoked');
  });

  it('setEnforcements publishes enforcements artifact', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const workspaces = createWorkspaceRepo(pool);
    await workspaces.setEnforcements(wsId, { cacheTtlMs: 5000 });
    await publishPendingOnce({ pool, store });
    const rel = Number(
      (await pool.query('SELECT release FROM workspaces WHERE id = $1', [wsId]))
        .rows[0].release
    );
    const manifest = await store.getManifest(wsId, rel);
    expect(manifest?.enforcements).toBe(rel);
    const enf = await store.getArtifact('enf', wsId, rel);
    expect(enf.enforcements).toEqual({ cacheTtlMs: 5000 });
  });
});
