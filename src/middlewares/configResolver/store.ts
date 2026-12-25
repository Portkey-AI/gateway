import { getConfigCache } from '../../shared/services/cache';

const memory = new Map<string, any>();
const NS = 'sync';

export interface ArtifactStoreLike {
  get<T = any>(key: string): Promise<T | null>;
  set<T = any>(key: string, value: T): Promise<void>;
}

export function createArtifactStore(): ArtifactStoreLike {
  return {
    async get<T = any>(key: string): Promise<T | null> {
      if (memory.has(key)) return memory.get(key) as T;
      try {
        const cache = getConfigCache();
        return (await cache.get<T>(key, NS)) ?? null;
      } catch {
        return null;
      }
    },
    async set<T = any>(key: string, value: T): Promise<void> {
      memory.set(key, value);
      try {
        await getConfigCache().set(key, value, { namespace: NS });
      } catch {
        // shared cache unavailable; memory cache suffices
      }
    },
  };
}

export const defaultArtifactStore = createArtifactStore();
