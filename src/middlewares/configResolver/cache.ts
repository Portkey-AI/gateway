import { getConfigCache } from '../../shared/services/cache';

interface LocalEntry {
  value: any;
  expiresAt: number;
}

const local = new Map<string, LocalEntry>();
const NAMESPACE = 'envelope';

function localPrefixClear(prefix: string) {
  for (const key of Array.from(local.keys())) {
    if (key.startsWith(prefix)) local.delete(key);
  }
}

export async function cacheGet<T = any>(key: string): Promise<T | null> {
  const entry = local.get(key);
  if (entry) {
    if (entry.expiresAt > Date.now()) return entry.value as T;
    local.delete(key);
  }
  try {
    const cache = getConfigCache();
    return (await cache.get<T>(key, NAMESPACE)) ?? null;
  } catch {
    return null;
  }
}

export async function cacheSet<T = any>(
  key: string,
  value: T,
  ttlMs: number
): Promise<void> {
  local.set(key, { value, expiresAt: Date.now() + ttlMs });
  try {
    await getConfigCache().set(key, value, {
      ttl: ttlMs,
      namespace: NAMESPACE,
    });
  } catch {
    // shared cache not configured; local cache is enough
  }
}

export async function invalidate(prefix: string): Promise<void> {
  localPrefixClear(prefix);
  try {
    const cache = getConfigCache();
    const keys = await cache.keys(NAMESPACE);
    await Promise.all(
      keys
        .filter((k) => k.startsWith(prefix))
        .map((k) => cache.delete(k, NAMESPACE))
    );
  } catch {
    // shared cache not configured
  }
}
