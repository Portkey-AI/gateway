import { invalidate } from './cache';

const CHANNEL = 'config:invalidate';

export async function subscribeDataPlaneInvalidations(
  redisUrl: string
): Promise<void> {
  const { default: Redis } = await import('ioredis');
  const sub = new Redis(redisUrl);
  await sub.subscribe(CHANNEL);
  sub.on('message', async (_channel, message) => {
    try {
      JSON.parse(message);
      await invalidate('resolve:');
    } catch {
      // ignore malformed
    }
  });
}
