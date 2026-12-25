import { createTestDb } from './helpers/db';

describe('migrations', () => {
  it('creates core tables', async () => {
    const client = await createTestDb();
    try {
      const res = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'`
      );
      const names = res.rows.map((r) => r.table_name);
      expect(names).toEqual(
        expect.arrayContaining([
          'organizations',
          'workspaces',
          'providers',
          'configs',
          'config_versions',
          'api_keys',
          'release_manifests',
          'publish_jobs',
        ])
      );
      const cols = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'workspaces'"
      );
      expect(cols.rows.map((r) => r.column_name)).toContain('release');
    } finally {
      await client.end();
    }
  });
});
