import { serve } from '@hono/node-server';
import Redis from 'ioredis';
import { createArtifactStore } from '@gateway/control-schema';
import { createPool } from './db';
import { createConfigServiceApp } from './app';

function main() {
  const pool = createPool();
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required');
  const kv = new Redis(redisUrl);
  const store = createArtifactStore(kv as any);
  const app = createConfigServiceApp({ pool, store });
  const port = Number(process.env.PORT || 8791);
  serve({ fetch: app.fetch, port });
  console.log(`config-service listening on :${port}`);
}

main();
