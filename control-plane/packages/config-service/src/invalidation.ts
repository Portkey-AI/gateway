import Redis from 'ioredis';
import { INVALIDATION_CHANNEL } from '@gateway/control-schema';

export { INVALIDATION_CHANNEL };

export function subscribeInvalidations(
  redisUrl: string,
  onInvalidate: (payload: {
    workspaceId?: string;
    configId?: string;
  }) => Promise<void> | void
): Redis {
  const sub = new Redis(redisUrl);
  sub.subscribe(INVALIDATION_CHANNEL).catch(() => {});
  sub.on('message', async (_channel, message) => {
    try {
      const payload = JSON.parse(message);
      await onInvalidate(payload);
    } catch {
      // ignore malformed
    }
  });
  return sub;
}
