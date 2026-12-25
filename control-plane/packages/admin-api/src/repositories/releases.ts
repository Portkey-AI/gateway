export function createReleaseRepo(pool: {
  query: (...a: any[]) => Promise<any>;
}) {
  return {
    async getRelease(workspaceId: string): Promise<number | null> {
      const res = await pool.query(
        'SELECT release FROM workspaces WHERE id = $1',
        [workspaceId]
      );
      return res.rows[0] ? Number(res.rows[0].release) : null;
    },

    async getLatestManifest(workspaceId: string): Promise<any | null> {
      const res = await pool.query(
        'SELECT manifest FROM release_manifests WHERE workspace_id = $1 ORDER BY release DESC LIMIT 1',
        [workspaceId]
      );
      return res.rows[0]?.manifest ?? null;
    },

    async getManifest(
      workspaceId: string,
      release: number
    ): Promise<any | null> {
      const res = await pool.query(
        'SELECT manifest FROM release_manifests WHERE workspace_id = $1 AND release = $2',
        [workspaceId, release]
      );
      return res.rows[0]?.manifest ?? null;
    },

    async insertManifest(
      client: { query: (...a: any[]) => Promise<any> },
      workspaceId: string,
      release: number,
      manifest: any
    ): Promise<void> {
      await client.query(
        'INSERT INTO release_manifests (workspace_id, release, manifest) VALUES ($1,$2,$3)',
        [workspaceId, release, manifest]
      );
    },
  };
}

export type ReleaseRepo = ReturnType<typeof createReleaseRepo>;
