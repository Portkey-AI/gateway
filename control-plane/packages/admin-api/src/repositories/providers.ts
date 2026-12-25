import { encryptJson, decryptJson } from '@gateway/control-schema';
import { enqueuePublishJob } from './publishJobs';

export interface ProviderRecord {
  id: string;
  workspace_id: string;
  slug: string;
  provider_type: string;
  credentials: Record<string, any>;
  model_access: Record<string, any>;
  status: string;
}

function toRecord(row: any): ProviderRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    provider_type: row.provider_type,
    credentials: decryptJson(row.credentials_ciphertext),
    model_access: row.model_access,
    status: row.status,
  };
}

export function createProviderRepo(pool: {
  query: (...a: any[]) => Promise<any>;
}) {
  return {
    async create(workspaceId: string, input: any): Promise<ProviderRecord> {
      const res = await pool.query(
        `INSERT INTO providers
           (workspace_id, slug, provider_type, credentials_ciphertext, model_access, status)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [
          workspaceId,
          input.slug,
          input.provider_type,
          encryptJson(input.credentials ?? {}),
          input.model_access ?? {},
          input.status ?? 'active',
        ]
      );
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'provider',
        entityId: res.rows[0].id,
      });
      return toRecord(res.rows[0]);
    },

    async list(workspaceId: string): Promise<ProviderRecord[]> {
      const res = await pool.query(
        'SELECT * FROM providers WHERE workspace_id = $1 ORDER BY created_at',
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(workspaceId: string, id: string): Promise<ProviderRecord | null> {
      const res = await pool.query(
        'SELECT * FROM providers WHERE workspace_id = $1 AND id = $2',
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async findBySlug(
      workspaceId: string,
      slug: string
    ): Promise<ProviderRecord | null> {
      const res = await pool.query(
        'SELECT * FROM providers WHERE workspace_id = $1 AND slug = $2',
        [workspaceId, slug]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async update(
      workspaceId: string,
      id: string,
      input: any
    ): Promise<ProviderRecord | null> {
      const existing = await this.get(workspaceId, id);
      if (!existing) return null;
      const merged = {
        slug: input.slug ?? existing.slug,
        provider_type: input.provider_type ?? existing.provider_type,
        credentials: input.credentials ?? existing.credentials,
        model_access: input.model_access ?? existing.model_access,
        status: input.status ?? existing.status,
      };
      const res = await pool.query(
        `UPDATE providers SET
           slug = $3, provider_type = $4, credentials_ciphertext = $5,
           model_access = $6, status = $7, updated_at = now()
         WHERE workspace_id = $1 AND id = $2
         RETURNING *`,
        [
          workspaceId,
          id,
          merged.slug,
          merged.provider_type,
          encryptJson(merged.credentials),
          merged.model_access,
          merged.status,
        ]
      );
      await enqueuePublishJob(pool, {
        workspaceId,
        entityType: 'provider',
        entityId: id,
      });
      return toRecord(res.rows[0]);
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM providers WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id]
      );
      if (res.rowCount > 0) {
        await enqueuePublishJob(pool, {
          workspaceId,
          entityType: 'provider',
          entityId: id,
        });
      }
      return res.rowCount > 0;
    },
  };
}

export type ProviderRepo = ReturnType<typeof createProviderRepo>;
