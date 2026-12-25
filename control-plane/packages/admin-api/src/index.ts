import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { INVALIDATION_CHANNEL } from '@gateway/control-schema';
import { createAdminApp } from './app';
import { dispatchOutboxOnce } from './outboxDispatcher';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const app = createAdminApp({ pool });
  const port = Number(process.env.PORT || 8790);

  const redisUrl = process.env.REDIS_URL;
  const publisher = redisUrl ? new Redis(redisUrl) : null;

  if (publisher) {
    setInterval(async () => {
      try {
        await dispatchOutboxOnce(pool, async (msg) => {
          await publisher.publish(INVALIDATION_CHANNEL, JSON.stringify(msg));
        });
      } catch (err) {
        console.error('outbox dispatch error', err);
      }
    }, 1000);
  }

  serve({ fetch: app.fetch, port });
  console.log(`admin-api listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
