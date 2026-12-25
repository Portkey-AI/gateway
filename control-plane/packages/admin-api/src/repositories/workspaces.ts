import { enqueuePublishJob } from './publishJobs';

export function createWorkspaceRepo(pool: {
  query: (...a: any[]) => Promise<any>;
  connect?: (...a: any[]) => Promise<any>;
}) {
  return {
    async setEnforcements(
      workspaceId: string,
      enforcements: Record<string, any>
    ): Promise<boolean> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const res = await client.query(
          'UPDATE workspaces SET enforcements = $2, updated_at = now() WHERE id = $1 RETURNING id',
          [workspaceId, enforcements]
        );
        if (!res.rows[0]) {
          await client.query('ROLLBACK');
          return false;
        }
        await enqueuePublishJob(client, {
          workspaceId,
          entityType: 'enforcement',
          entityId: workspaceId,
        });
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

export type WorkspaceRepo = ReturnType<typeof createWorkspaceRepo>;
