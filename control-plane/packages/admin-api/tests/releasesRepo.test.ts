import { Pool } from 'pg';
import { createReleaseRepo } from '../src/repositories/releases';
import { enqueuePublishJob } from '../src/repositories/publishJobs';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('release + publish job repositories', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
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

  it('starts release at 0 and enqueues jobs', async () => {
    if (!DB_URL) return;
    const releases = createReleaseRepo(pool);
    expect(await releases.getRelease(wsId)).toBe(0);

    await enqueuePublishJob(pool, {
      workspaceId: wsId,
      entityType: 'config',
      entityId: 'cfg-1',
    });
    const jobs = await pool.query('SELECT * FROM publish_jobs');
    expect(jobs.rows.length).toBe(1);
    expect(jobs.rows[0].entity_type).toBe('config');
  });

  it('setEnforcements updates workspace and enqueues a job', async () => {
    if (!DB_URL) return;
    const workspaces = createWorkspaceRepo(pool);
    await workspaces.setEnforcements(wsId, { cacheTtlMs: 1234 });
    const ws = await pool.query(
      'SELECT enforcements FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(ws.rows[0].enforcements).toEqual({ cacheTtlMs: 1234 });
    const job = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'enforcement'"
    );
    expect(job.rows.length).toBe(1);
  });
});
