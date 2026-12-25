import { Context } from 'hono';
import { env } from 'hono/adapter';
import { createHash } from 'crypto';
import { HEADER_KEYS } from '../../globals';
import { ConfigSyncClient, SyncContext, httpConfigSyncClient } from './client';
import { ArtifactStoreLike, defaultArtifactStore } from './store';
import { WorkspaceSyncer } from './syncer';
import { artifactKey } from './keys';

function parseInlineConfig(configHeader?: string): boolean {
  if (!configHeader) return false;
  try {
    const parsed = JSON.parse(configHeader);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

function getEnv(c: Context, key: string): string | undefined {
  try {
    const fromAdapter = (env(c) as any)?.[key];
    if (fromAdapter) return fromAdapter;
  } catch {
    // fall through
  }
  return (globalThis as any)?.process?.env?.[key];
}

function globalEnv(key: string): string | undefined {
  return (globalThis as any)?.process?.env?.[key];
}

export interface ResolverOptions {
  client?: ConfigSyncClient;
  store?: ArtifactStoreLike;
  syncer?: WorkspaceSyncer;
  now?: () => number;
  pollIntervalMs?: number;
}

export function createConfigResolver(options: ResolverOptions = {}) {
  const client = options.client ?? httpConfigSyncClient;
  const store = options.store ?? defaultArtifactStore;
  const pollIntervalMs =
    options.pollIntervalMs ?? Number(globalEnv('CONFIG_SYNC_POLL_MS') || 45000);
  const syncer =
    options.syncer ??
    new WorkspaceSyncer({
      client,
      store,
      pollIntervalMs,
      now: options.now,
    });

  const middleware = async (c: Context, next: any) => {
    const headers = Object.fromEntries(c.req.raw.headers);
    const configHeader = headers[HEADER_KEYS.CONFIG];
    const apiKey = headers[HEADER_KEYS.API_KEY];

    if (parseInlineConfig(configHeader)) return next();

    const configId =
      configHeader && !parseInlineConfig(configHeader)
        ? configHeader.trim()
        : undefined;
    if (!configId && !apiKey) return next();

    const baseUrl = getEnv(c, 'CONFIG_SERVICE_URL');
    if (!baseUrl) return next();
    const ctx: SyncContext = {
      baseUrl,
      token: getEnv(c, 'CONFIG_SERVICE_TOKEN'),
    };

    try {
      const keyHash = apiKey
        ? createHash('sha256').update(apiKey).digest('hex')
        : undefined;

      let keyInfo = keyHash ? syncer.getKeyInfo(keyHash) : undefined;
      let workspaceId = keyInfo?.workspaceId;
      if (!workspaceId) {
        const boot = await client.bootstrap(ctx, { apiKey, configId });
        if (boot.status !== 200 || !boot.data) {
          const status = boot.status === 401 ? 401 : 404;
          return c.json(
            {
              status: 'failure',
              error: boot.error ?? 'config_resolution_failed',
            },
            status as any
          );
        }
        await syncer.seedFromBootstrap(boot.data, keyHash);
        workspaceId = boot.data.workspaceId;
        if (boot.data.keyId) {
          keyInfo = { workspaceId, keyId: boot.data.keyId };
        }
      }
      if (!workspaceId) {
        return c.json({ status: 'failure', error: 'workspace_not_found' }, 404);
      }

      await syncer.ensureFresh(workspaceId, ctx);
      const snapshot = syncer.getSnapshot(workspaceId);
      if (!snapshot) {
        return c.json({ status: 'failure', error: 'manifest_not_found' }, 503);
      }

      let keyArtifact: any = null;
      if (keyInfo?.keyId) {
        const kv = snapshot.manifest.keys[keyInfo.keyId];
        if (kv === undefined) {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        keyArtifact = await store.get(artifactKey('key', keyInfo.keyId, kv));
        if (!keyArtifact || keyArtifact.status !== 'active') {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
        if (
          keyArtifact.expiresAt &&
          new Date(keyArtifact.expiresAt) < new Date()
        ) {
          return c.json({ status: 'failure', error: 'invalid_api_key' }, 401);
        }
      }

      const resolvedConfigId = configId ?? keyArtifact?.defaultConfigId;
      if (!resolvedConfigId) {
        return c.json({ status: 'failure', error: 'no_config' }, 404);
      }
      const cv = snapshot.manifest.configs[resolvedConfigId];
      if (cv === undefined) {
        return c.json({ status: 'failure', error: 'config_not_found' }, 404);
      }
      const configArtifact = await store.get(
        artifactKey('cfg', resolvedConfigId, cv)
      );
      if (!configArtifact) {
        return c.json({ status: 'failure', error: 'artifact_not_found' }, 503);
      }
      c.set('resolvedConfig', configArtifact.config);
      c.set('configEnvelope', configArtifact);
      return next();
    } catch {
      return c.json(
        { status: 'failure', error: 'config_resolution_failed' },
        503
      );
    }
  };

  return Object.assign(middleware, { syncer });
}

export const defaultSyncer = new WorkspaceSyncer({
  client: httpConfigSyncClient,
  store: defaultArtifactStore,
  pollIntervalMs: Number(globalEnv('CONFIG_SYNC_POLL_MS') || 45000),
});

export const configResolver = createConfigResolver({ syncer: defaultSyncer });
