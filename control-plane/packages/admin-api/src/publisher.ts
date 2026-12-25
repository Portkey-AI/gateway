import {
  ArtifactStore,
  WorkspaceManifest,
  compileConfigArtifact,
  compileEnforcementsArtifact,
  compileKeyArtifact,
  collectProviderSlugs,
  decryptJson,
} from '@gateway/control-schema';

export interface PublisherDeps {
  pool: {
    query: (sql: string, params?: any[]) => Promise<any>;
    connect: () => Promise<any>;
  };
  store: ArtifactStore;
}

function makeProviderLookup(
  client: { query: (sql: string, params?: any[]) => Promise<any> },
  workspaceId: string
) {
  const cache = new Map<string, any>();
  return async (slug: string) => {
    if (!cache.has(slug)) {
      const res = await client.query(
        "SELECT provider_type, credentials_ciphertext FROM providers WHERE workspace_id = $1 AND slug = $2 AND status = 'active'",
        [workspaceId, slug.startsWith('@') ? slug : `@${slug}`]
      );
      const row = res.rows[0];
      cache.set(
        slug,
        row
          ? {
              providerType: row.provider_type,
              credentials: decryptJson(row.credentials_ciphertext),
            }
          : null
      );
    }
    return cache.get(slug);
  };
}

export async function publishWorkspace(
  deps: PublisherDeps,
  workspaceId: string
): Promise<{ release: number; manifest: WorkspaceManifest } | null> {
  const client = await deps.pool.connect();
  try {
    await client.query('BEGIN');
    const wsRes = await client.query(
      'SELECT id, release, enforcements FROM workspaces WHERE id = $1 FOR UPDATE',
      [workspaceId]
    );
    const ws = wsRes.rows[0];
    if (!ws) {
      await client.query('ROLLBACK');
      return null;
    }
    const jobsRes = await client.query(
      "SELECT id, entity_type, entity_id FROM publish_jobs WHERE workspace_id = $1 AND status = 'pending' ORDER BY id FOR UPDATE",
      [workspaceId]
    );
    if (!jobsRes.rows.length) {
      await client.query('ROLLBACK');
      return null;
    }

    const release = Number(ws.release ?? 0) + 1;
    const prevRes = await client.query(
      'SELECT manifest FROM release_manifests WHERE workspace_id = $1 ORDER BY release DESC LIMIT 1',
      [workspaceId]
    );
    const manifest: WorkspaceManifest = prevRes.rows[0]?.manifest ?? {
      workspaceId,
      release: Number(ws.release ?? 0),
      configs: {},
      keys: {},
      enforcements: null,
    };
    manifest.workspaceId = workspaceId;
    manifest.release = release;

    const providerLookup = makeProviderLookup(client, workspaceId);

    const cfgRes = await client.query(
      `SELECT c.id, cv.config FROM configs c
       JOIN config_versions cv ON cv.id = c.current_version_id
       WHERE c.workspace_id = $1 AND c.deleted_at IS NULL`,
      [workspaceId]
    );
    const allConfigs: Array<{ id: string; config: any }> = cfgRes.rows;

    const compileAndStoreConfig = async (cfg: { id: string; config: any }) => {
      const artifact = await compileConfigArtifact({
        workspaceId,
        configId: cfg.id,
        artifactVersion: release,
        config: cfg.config,
        providerLookup,
      });
      await deps.store.putArtifact('cfg', cfg.id, release, artifact);
      manifest.configs[cfg.id] = release;
    };

    const compiledConfigIds = new Set<string>();
    const recompileAllConfigs = async () => {
      for (const cfg of allConfigs) {
        if (compiledConfigIds.has(cfg.id)) continue;
        await compileAndStoreConfig(cfg);
        compiledConfigIds.add(cfg.id);
      }
    };

    for (const job of jobsRes.rows) {
      if (job.entity_type === 'config') {
        const cfg = allConfigs.find((c) => c.id === job.entity_id);
        if (cfg) {
          await compileAndStoreConfig(cfg);
          compiledConfigIds.add(cfg.id);
        }
      } else if (job.entity_type === 'provider') {
        const pRes = await client.query(
          'SELECT slug FROM providers WHERE id = $1 AND workspace_id = $2',
          [job.entity_id, workspaceId]
        );
        const slug = pRes.rows[0]?.slug;
        if (!slug) {
          await recompileAllConfigs();
        } else {
          const normalizedSlug = slug.startsWith('@') ? slug.slice(1) : slug;
          for (const cfg of allConfigs) {
            if (
              !compiledConfigIds.has(cfg.id) &&
              collectProviderSlugs(cfg.config).includes(normalizedSlug)
            ) {
              await compileAndStoreConfig(cfg);
              compiledConfigIds.add(cfg.id);
            }
          }
        }
      } else if (job.entity_type === 'apikey') {
        const kRes = await client.query(
          'SELECT * FROM api_keys WHERE id = $1 AND workspace_id = $2',
          [job.entity_id, workspaceId]
        );
        const keyRow = kRes.rows[0];
        if (!keyRow) {
          delete manifest.keys[job.entity_id];
        } else {
          const artifact = compileKeyArtifact({
            workspaceId,
            keyId: keyRow.id,
            artifactVersion: release,
            status: keyRow.status === 'active' ? 'active' : 'revoked',
            scopes: keyRow.scopes ?? [],
            defaultConfigId: keyRow.default_config_id,
            expiresAt: keyRow.expires_at
              ? new Date(keyRow.expires_at).toISOString()
              : null,
          });
          await deps.store.putArtifact('key', keyRow.id, release, artifact);
          manifest.keys[keyRow.id] = release;
        }
      } else if (job.entity_type === 'enforcement') {
        const eRes = await client.query(
          'SELECT enforcements FROM workspaces WHERE id = $1',
          [workspaceId]
        );
        const artifact = compileEnforcementsArtifact({
          workspaceId,
          artifactVersion: release,
          enforcements: eRes.rows[0]?.enforcements ?? {},
        });
        await deps.store.putArtifact('enf', workspaceId, release, artifact);
        manifest.enforcements = release;
      }
    }

    await deps.store.putManifest(workspaceId, release, manifest);
    await client.query(
      'INSERT INTO release_manifests (workspace_id, release, manifest) VALUES ($1,$2,$3)',
      [workspaceId, release, manifest]
    );
    await client.query(
      'UPDATE workspaces SET release = $2, updated_at = now() WHERE id = $1',
      [workspaceId, release]
    );
    await client.query(
      "UPDATE publish_jobs SET status = 'done', processed_at = now() WHERE id = ANY($1::bigint[])",
      [jobsRes.rows.map((j: any) => j.id)]
    );
    await deps.store.setRelease(workspaceId, release);
    await client.query('COMMIT');
    return { release, manifest };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function publishPendingOnce(deps: PublisherDeps): Promise<number> {
  const res = await deps.pool.query(
    "SELECT DISTINCT workspace_id FROM publish_jobs WHERE status = 'pending' ORDER BY workspace_id"
  );
  let published = 0;
  for (const row of res.rows) {
    const out = await publishWorkspace(deps, row.workspace_id);
    if (out) published += 1;
  }
  return published;
}
