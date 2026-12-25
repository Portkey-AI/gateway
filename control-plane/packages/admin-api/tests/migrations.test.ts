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
        ])
      );
    } finally {
      await client.end();
    }
  });
});
