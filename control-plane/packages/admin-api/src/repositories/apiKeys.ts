import { randomBytes, createHash } from 'crypto';
import { enqueuePublishJob } from './publishJobs';

export interface ApiKeyRecord {
  id: string;
  workspace_id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  default_config_id: string | null;
  status: string;
  expires_at: string | null;
}

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

function generateKey(): string {
  return `pk_${randomBytes(24).toString('base64url')}`;
}

function toRecord(row: any): ApiKeyRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: row.scopes ?? [],
    default_config_id: row.default_config_id,
    status: row.status,
    expires_at: row.expires_at,
  };
}

export function createApiKeyRepo(pool: {
  query: (...a: any[]) => Promise<any>;
}) {
  return {
    async create(workspaceId: string, input: any) {
      const key = generateKey();
      const res = await pool.query(
        `INSERT INTO api_keys
           (workspace_id, name, key_hash, key_prefix, scopes, default_config_id, expires_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING *`,
        [
          workspaceId,
          input.name,
          hashApiKey(key),
          key.slice(0, 8),
          JSON.stringify(input.scopes ?? []),
          input.default_config_id ?? null,
          input.expires_at ?? null,
        ]
      );
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'apikey',
        entityId: res.rows[0].id,
      });
      return { record: toRecord(res.rows[0]), plaintextKey: key };
    },

    async list(workspaceId: string): Promise<ApiKeyRecord[]> {
      const res = await pool.query(
        'SELECT * FROM api_keys WHERE workspace_id = $1 ORDER BY created_at',
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(workspaceId: string, id: string): Promise<ApiKeyRecord | null> {
      const res = await pool.query(
        'SELECT * FROM api_keys WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async findByHash(hash: string): Promise<ApiKeyRecord | null> {
      const res = await pool.query(
        'SELECT * FROM api_keys WHERE key_hash = $1',
        [hash]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async update(workspaceId: string, id: string, input: any) {
      const res = await pool.query(
        `UPDATE api_keys SET
           name = COALESCE($3, name),
           scopes = COALESCE($4::jsonb, scopes),
           default_config_id = CASE WHEN $5 THEN $6::uuid ELSE default_config_id END,
           status = COALESCE($7, status),
           expires_at = CASE WHEN $8 THEN $9::timestamptz ELSE expires_at END,
           updated_at = now()
         WHERE workspace_id = $1 AND id = $2
         RETURNING *`,
        [
          workspaceId,
          id,
          input.name ?? null,
          input.scopes ? JSON.stringify(input.scopes) : null,
          input.default_config_id !== undefined,
          input.default_config_id ?? null,
          input.status ?? null,
          input.expires_at !== undefined,
          input.expires_at ?? null,
        ]
      );
      if (res.rows[0]) {
        await enqueuePublishJob(pool, {
          workspaceId,
          entityType: 'apikey',
          entityId: id,
        });
        return toRecord(res.rows[0]);
      }
      return null;
    },

    async rotate(workspaceId: string, id: string) {
      const key = generateKey();
      const res = await pool.query(
        `UPDATE api_keys SET key_hash = $3, key_prefix = $4, updated_at = now()
         WHERE workspace_id = $1 AND id = $2 RETURNING *`,
        [workspaceId, id, hashApiKey(key), key.slice(0, 8)]
      );
      if (!res.rows[0]) return null;
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'apikey',
        entityId: id,
      });
      return { record: toRecord(res.rows[0]), plaintextKey: key };
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM api_keys WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id]
      );
      if (res.rowCount > 0) {
        await enqueuePublishJob(pool, {
          workspaceId,
          entityType: 'apikey',
          entityId: id,
        });
      }
      return res.rowCount > 0;
    },
  };
}

export type ApiKeyRepo = ReturnType<typeof createApiKeyRepo>;
