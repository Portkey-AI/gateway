import { Client } from 'pg';
import { resolve } from 'path';
import { runMigrations } from '@gateway/control-schema/src/db/migrate';

const MIGRATIONS_DIR = resolve(process.cwd(), 'control-plane/migrations');

export async function createTestDb(): Promise<Client> {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('TEST_DATABASE_URL is required for DB tests');
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await runMigrations(client, MIGRATIONS_DIR);
  return client;
}

export async function truncateAll(client: Client): Promise<void> {
  await client.query(
    'TRUNCATE organizations, workspaces, providers, configs, config_versions, api_keys, outbox_events, release_manifests, publish_jobs RESTART IDENTITY CASCADE'
  );
}
