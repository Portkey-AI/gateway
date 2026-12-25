import { Client } from 'pg';
import { resolve } from 'path';
import { runMigrations } from './migrate';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const dir =
    process.env.MIGRATIONS_DIR ??
    resolve(process.cwd(), 'control-plane/migrations');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const ran = await runMigrations(client, dir);
    console.log(`Applied migrations: ${ran.join(', ') || '(none)'}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
