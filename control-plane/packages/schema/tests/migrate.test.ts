import { Client } from 'pg';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runMigrations } from '../src/db/migrate';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('runMigrations', () => {
  it('applies each migration once', async () => {
    if (!DB_URL) {
      console.warn('TEST_DATABASE_URL not set; skipping migrate test');
      return;
    }
    const client = new Client({ connectionString: DB_URL });
    await client.connect();
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    writeFileSync(
      join(dir, '0001_test.sql'),
      'CREATE TABLE IF NOT EXISTS mig_test_a (id INT);'
    );
    writeFileSync(
      join(dir, '0002_test.sql'),
      'CREATE TABLE IF NOT EXISTS mig_test_b (id INT);'
    );
    try {
      await client.query('DROP TABLE IF EXISTS mig_test_a');
      await client.query('DROP TABLE IF EXISTS mig_test_b');
      await client.query(
        "DELETE FROM schema_migrations WHERE name IN ('0001_test.sql','0002_test.sql')"
      );
      const first = await runMigrations(client, dir);
      expect(first).toEqual(['0001_test.sql', '0002_test.sql']);
      const second = await runMigrations(client, dir);
      expect(second).toEqual([]);
    } finally {
      await client.query('DROP TABLE IF EXISTS mig_test_a');
      await client.query('DROP TABLE IF EXISTS mig_test_b');
      await client.query(
        "DELETE FROM schema_migrations WHERE name IN ('0001_test.sql','0002_test.sql')"
      );
      await client.end();
    }
  });
});
