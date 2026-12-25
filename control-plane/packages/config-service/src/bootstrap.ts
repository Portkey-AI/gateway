import { createHash } from 'crypto';
import { ArtifactStore } from '@gateway/control-schema';

export interface BootstrapDeps {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
  store: ArtifactStore;
}

export interface BootstrapInput {
  apiKey?: string;
  configId?: string;
}

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export async function resolveBootstrap(
  deps: BootstrapDeps,
  input: BootstrapInput
): Promise<
  | {
      status: 200;
      data: {
        workspaceId: string;
        release: number;
        manifest: any;
        keyId?: string;
        artifacts: {
          key?: any;
          config?: any;
          enforcements?: any;
        };
      };
    }
  | { status: 401 | 404; error: string }
> {
  let workspaceId: string | undefined;
  let keyRow: any = null;

  if (input.apiKey) {
    const res = await deps.query(
      'SELECT id, workspace_id, default_config_id, status FROM api_keys WHERE key_hash = $1',
      [hashKey(input.apiKey)]
    );
    keyRow = res.rows[0] ?? null;
    if (!keyRow) return { status: 401, error: 'invalid_api_key' };
    if (keyRow.status !== 'active')
      return { status: 401, error: 'invalid_api_key' };
    workspaceId = keyRow.workspace_id;
  }

  if (input.configId) {
    const res = await deps.query(
      'SELECT id, workspace_id, deleted_at FROM configs WHERE id = $1',
      [input.configId]
    );
    const cfg = res.rows[0];
    if (!cfg || cfg.deleted_at)
      return { status: 404, error: 'config_not_found' };
    if (workspaceId && cfg.workspace_id !== workspaceId) {
      return { status: 404, error: 'config_not_found' };
    }
    workspaceId = workspaceId ?? cfg.workspace_id;
  }

  if (!workspaceId) return { status: 401, error: 'invalid_api_key' };

  const relRes = await deps.query(
    'SELECT release FROM workspaces WHERE id = $1',
    [workspaceId]
  );
  if (!relRes.rows[0]) return { status: 404, error: 'workspace_not_found' };
  const release = Number(relRes.rows[0].release);

  const manifest = await deps.store.getManifest(workspaceId, release);
  if (!manifest) return { status: 404, error: 'manifest_not_found' };

  const artifacts: { key?: any; config?: any; enforcements?: any } = {};
  let keyId: string | undefined;

  if (keyRow) {
    keyId = keyRow.id;
    const kv = manifest.keys[keyRow.id];
    if (kv !== undefined) {
      artifacts.key = await deps.store.getArtifact('key', keyRow.id, kv);
    }
  }

  const configId = input.configId ?? keyRow?.default_config_id ?? null;
  if (configId) {
    const cv = manifest.configs[configId];
    if (cv === undefined) return { status: 404, error: 'config_not_found' };
    artifacts.config = await deps.store.getArtifact('cfg', configId, cv);
    if (!artifacts.config) return { status: 404, error: 'artifact_not_found' };
  }

  if (manifest.enforcements !== null && manifest.enforcements !== undefined) {
    artifacts.enforcements = await deps.store.getArtifact(
      'enf',
      workspaceId,
      manifest.enforcements
    );
  }

  return {
    status: 200,
    data: {
      workspaceId,
      release,
      manifest,
      ...(keyId ? { keyId } : {}),
      artifacts,
    },
  };
}
