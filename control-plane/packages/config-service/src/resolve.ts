import { createHash } from 'crypto';
import { buildEnvelope, decryptJson } from '@gateway/control-schema';

export interface ResolveDeps {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
}

export interface ResolveInput {
  apiKey?: string;
  configId?: string;
}

export type ResolveResult =
  | { status: 200; envelope: Awaited<ReturnType<typeof buildEnvelope>> }
  | { status: 401 | 404; error: string };

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export async function resolveRequest(
  deps: ResolveDeps,
  input: ResolveInput
): Promise<ResolveResult> {
  let apiKeyRow: any = null;
  let workspaceId: string | undefined;

  if (input.apiKey) {
    const res = await deps.query('SELECT * FROM api_keys WHERE key_hash = $1', [
      hashKey(input.apiKey),
    ]);
    apiKeyRow = res.rows[0] ?? null;
    if (
      !apiKeyRow ||
      apiKeyRow.status !== 'active' ||
      (apiKeyRow.expires_at && new Date(apiKeyRow.expires_at) < new Date())
    ) {
      return { status: 401, error: 'invalid_api_key' };
    }
    workspaceId = apiKeyRow.workspace_id;
  }

  const configId = input.configId ?? apiKeyRow?.default_config_id ?? null;
  if (!configId) {
    return { status: 404, error: 'no_config' };
  }

  const cfgRes = await deps.query(
    `SELECT c.id, c.workspace_id, c.deleted_at, cv.version_no, cv.config
     FROM configs c
     JOIN config_versions cv ON cv.id = c.current_version_id
     WHERE c.id = $1`,
    [configId]
  );
  const cfgRow = cfgRes.rows[0];
  if (!cfgRow || cfgRow.deleted_at) {
    return { status: 404, error: 'config_not_found' };
  }
  if (workspaceId && cfgRow.workspace_id !== workspaceId) {
    return { status: 404, error: 'config_not_found' };
  }
  const resolvedWorkspaceId: string =
    workspaceId ?? (cfgRow.workspace_id as string);

  const wsRes = await deps.query(
    'SELECT enforcements FROM workspaces WHERE id = $1',
    [resolvedWorkspaceId]
  );
  const enforcements = wsRes.rows[0]?.enforcements ?? {};

  const envelope = await buildEnvelope({
    workspaceId: resolvedWorkspaceId,
    configId: cfgRow.id,
    configVersion: cfgRow.version_no,
    config: cfgRow.config,
    enforcements,
    apiKey: apiKeyRow
      ? {
          id: apiKeyRow.id,
          workspaceId: apiKeyRow.workspace_id,
          scopes: apiKeyRow.scopes ?? [],
        }
      : undefined,
    providerLookup: async (slug) => {
      const pRes = await deps.query(
        "SELECT provider_type, credentials_ciphertext FROM providers WHERE workspace_id = $1 AND slug = $2 AND status = 'active'",
        [resolvedWorkspaceId, slug]
      );
      const p = pRes.rows[0];
      if (!p) return null;
      return {
        providerType: p.provider_type,
        credentials: decryptJson(p.credentials_ciphertext),
      };
    },
  });

  return { status: 200, envelope };
}
