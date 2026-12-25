# Version-Based Config Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the TTL pull-through + Redis pub/sub config sync with a version-based sync: per-workspace release, immutable manifest + per-entity artifacts in Redis (no TTL), data plane polls release pointers every 30–60s and pulls only changed artifacts.

**Architecture:** Control-plane mutations enqueue `publish_jobs`; a per-workspace publisher compiles affected artifacts (compiled config, key record, enforcements), writes them to Redis keyed by release, writes an immutable manifest, then advances `workspaces.release` last. The Config Service exposes version-aware read endpoints (`bootstrap`, `releases`, `manifests`, `artifacts/batch`). The data plane polls workspace releases, diffs manifests, pulls changed artifacts, and swaps snapshots atomically.

**Tech Stack:** TypeScript, Hono, zod, `pg`, `ioredis`, `tsx`, `jest` + `ts-jest`.

**Spec:** `docs/superpowers/specs/2026-12-24-config-sync-design.md`

## Global Constraints

- Node runtime only for control-plane services (`control-plane/`); the data plane keeps working on Cloudflare Workers.
- Inline `x-portkey-config` (JSON object) behavior stays 100% backwards compatible and needs no control plane.
- Artifacts in Redis are immutable and versioned; **no time-based expiry**. Retention is by release reference.
- Redis stores decrypted provider credentials (trusted/private Redis, TLS + AUTH); never log credential-bearing artifacts.
- Pattern: compile → write artifacts → write manifest → advance release pointer (pointer advance is last).
- Per-workspace monotonic `release`; per-entity `artifactVersion` = release that last compiled it.
- Default poll interval `CONFIG_SYNC_POLL_MS` = 45000 (range 30000–60000).
- Data plane must serve last-known-good snapshot if control plane is unreachable; partial fetch never swaps.
- Match repo conventions (Prettier, jest at repo root, `moduleNameMapper` for `@gateway/control-schema`).

---

## File Structure

```
control-plane/
  migrations/
    0003_config_sync.sql           # workspaces.release, release_manifests, publish_jobs
    0004_drop_outbox.sql           # (Task 9) drop outbox_events
  packages/
    schema/src/
      artifacts.ts                 # artifact + manifest types, Redis key helpers
      compilers.ts                 # compile* artifacts, slug collection, resolveProviderSlugs
      artifactStore.ts             # ArtifactStore + createArtifactStore + createMemoryKeyValue
      config.ts                    # (trim ConfigEnvelope in Task 9)
      index.ts                     # re-exports
    admin-api/src/
      repositories/publishJobs.ts  # enqueuePublishJob
      repositories/releases.ts     # createReleaseRepo
      repositories/workspaces.ts   # setEnforcements (enqueues enforcement job)
      repositories/{configs,providers,apiKeys}.ts  # enqueue publish jobs (replace outbox)
      publisher.ts                 # publishWorkspace / publishPendingOnce (cascade + atomic release)
      app.ts / index.ts            # wire publisher; Redis store + worker loop
    config-service/src/
      bootstrap.ts                 # resolveBootstrap(deps, input)
      app.ts                       # bootstrap / releases / manifests / artifacts batch endpoints
      index.ts                     # Redis-backed store + server
      (Task 9) remove resolve.ts, invalidation.ts
src/middlewares/configResolver/
  keys.ts                          # local Redis key helpers (no control-schema import at runtime)
  store.ts                         # versioned memory + CacheService store, no TTL, prune
  client.ts                        # HTTP sync client interface + fetch impl
  syncer.ts                        # WorkspaceSyncer: snapshots, manifests, diff, atomic swap
  index.ts                         # createConfigResolver factory + default configResolver
  poller.ts                        # Node background poller
  (Task 9) remove cache.ts, invalidation.ts
tests/unit/src/middlewares/configResolver/
  resolver.test.ts                 # bootstrapping, inline, revocation, offline
  syncer.test.ts                   # poll throttle, manifest diff, atomic swap
```

---

### Task 1: Migration + artifact/manifest types + key helpers

**Files:**

- Create: `control-plane/migrations/0003_config_sync.sql`
- Create: `control-plane/packages/schema/src/artifacts.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Modify: `control-plane/packages/admin-api/tests/helpers/db.ts`
- Test: `control-plane/packages/schema/tests/artifacts.test.ts`
- Test: `control-plane/packages/admin-api/tests/migrations.test.ts`

**Interfaces:**

- Produces: `ArtifactType`, `ConfigArtifact`, `KeyArtifact`, `EnforcementsArtifact`, `WorkspaceManifest`, `ArtifactRef`, `artifactRedisKey(type,id,version)`, `manifestRedisKey(ws,release)`, `releaseRedisKey(ws)`, `artifactRefId(type,id,version)`.

- [ ] **Step 1: Create `0003_config_sync.sql`**

```sql
ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS release BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS release_manifests (
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  release BIGINT NOT NULL,
  manifest JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, release)
);

CREATE TABLE IF NOT EXISTS publish_jobs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS publish_jobs_pending_idx
  ON publish_jobs (workspace_id, id) WHERE status = 'pending';
```

- [ ] **Step 2: Create `control-plane/packages/schema/src/artifacts.ts`**

```ts
export type ArtifactType = 'cfg' | 'key' | 'enf';

export interface ArtifactRef {
  type: ArtifactType;
  id: string;
  version: number;
}

export interface ConfigArtifact {
  schemaVersion: 1;
  workspaceId: string;
  configId: string;
  artifactVersion: number;
  config: Record<string, any>;
}

export interface KeyArtifact {
  schemaVersion: 1;
  workspaceId: string;
  keyId: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes: string[];
  defaultConfigId: string | null;
  expiresAt: string | null;
  policies: { rateLimits: any[]; usageLimits: any[] };
}

export interface EnforcementsArtifact {
  schemaVersion: 1;
  workspaceId: string;
  artifactVersion: number;
  enforcements: Record<string, any>;
}

export interface WorkspaceManifest {
  workspaceId: string;
  release: number;
  configs: Record<string, number>;
  keys: Record<string, number>;
  enforcements: number | null;
}

export function artifactRedisKey(
  type: ArtifactType,
  id: string,
  version: number
): string {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestRedisKey(workspaceId: string, release: number): string {
  return `manifest:${workspaceId}:${release}`;
}

export function releaseRedisKey(workspaceId: string): string {
  return `release:${workspaceId}`;
}

export function artifactRefId(ref: ArtifactRef): string {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
```

- [ ] **Step 3: Update `control-plane/packages/schema/src/index.ts`**

```ts
export * from './config';
export * from './schemas';
export * from './crypto';
export * from './envelope';
export * from './artifacts';
```

- [ ] **Step 4: Update `truncateAll` in `admin-api/tests/helpers/db.ts`**

```ts
export async function truncateAll(client: Client): Promise<void> {
  await client.query(
    'TRUNCATE organizations, workspaces, providers, configs, config_versions, api_keys, outbox_events, release_manifests, publish_jobs RESTART IDENTITY CASCADE'
  );
}
```

- [ ] **Step 5: Write failing tests**

`control-plane/packages/schema/tests/artifacts.test.ts`:

```ts
import {
  artifactRedisKey,
  manifestRedisKey,
  releaseRedisKey,
  artifactRefId,
} from '../src/artifacts';

describe('artifact keys', () => {
  it('builds redis keys', () => {
    expect(artifactRedisKey('cfg', 'c1', 3)).toBe('artifact:cfg:c1@3');
    expect(artifactRedisKey('key', 'k1', 2)).toBe('artifact:key:k1@2');
    expect(artifactRedisKey('enf', 'ws1', 5)).toBe('artifact:enf:ws1@5');
    expect(manifestRedisKey('ws1', 5)).toBe('manifest:ws1:5');
    expect(releaseRedisKey('ws1')).toBe('release:ws1');
    expect(artifactRefId({ type: 'cfg', id: 'c1', version: 3 })).toBe(
      'cfg:c1:3'
    );
  });
});
```

Add to `migrations.test.ts` expected tables: `['release_manifests', 'publish_jobs']`, and assert `workspaces` has `release` column:

```ts
const cols = await client.query(
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'workspaces'"
);
expect(cols.rows.map((r) => r.column_name)).toContain('release');
```

- [ ] **Step 6: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/schema/tests/artifacts.test.ts control-plane/packages/admin-api/tests/migrations.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add control-plane
git commit -m "feat(control-plane): add config sync migration and artifact types"
```

---

### Task 2: Compilers (config/key/enforcements) + slug helpers

**Files:**

- Create: `control-plane/packages/schema/src/compilers.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Test: `control-plane/packages/schema/tests/compilers.test.ts`

**Interfaces:**

- Produces:

  - `compileConfigArtifact({ workspaceId, configId, artifactVersion, config, providerLookup })`
  - `compileKeyArtifact({ workspaceId, keyId, artifactVersion, status, scopes?, defaultConfigId?, expiresAt?, policies? })`
  - `compileEnforcementsArtifact({ workspaceId, artifactVersion, enforcements? })`
  - `collectProviderSlugs(config): string[]`
  - (reuses `resolveProviderSlugs` / `ProviderLookup` already exported from `envelope.ts`)

- [ ] **Step 1: Create `control-plane/packages/schema/src/compilers.ts`**

```ts
import { ConfigArtifact, EnforcementsArtifact, KeyArtifact } from './artifacts';
import { convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from './config';
import { resolveProviderSlugs, type ProviderLookup } from './envelope';

export function collectProviderSlugs(config: Record<string, any>): string[] {
  const out: string[] = [];
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.provider === 'string' && node.provider.startsWith('@')) {
      out.push(node.provider.slice(1));
    }
    if (Array.isArray(node.targets)) {
      node.targets.forEach(visit);
    }
  };
  visit(config);
  return out;
}

export async function compileConfigArtifact(input: {
  workspaceId: string;
  configId: string;
  artifactVersion: number;
  config: Record<string, any>;
  providerLookup: ProviderLookup;
}): Promise<ConfigArtifact> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    configId: input.configId,
    artifactVersion: input.artifactVersion,
    config: convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE),
  };
}

export function compileKeyArtifact(input: {
  workspaceId: string;
  keyId: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes?: string[];
  defaultConfigId?: string | null;
  expiresAt?: string | null;
  policies?: { rateLimits: any[]; usageLimits: any[] };
}): KeyArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    keyId: input.keyId,
    artifactVersion: input.artifactVersion,
    status: input.status,
    scopes: input.scopes ?? [],
    defaultConfigId: input.defaultConfigId ?? null,
    expiresAt: input.expiresAt ?? null,
    policies: input.policies ?? { rateLimits: [], usageLimits: [] },
  };
}

export function compileEnforcementsArtifact(input: {
  workspaceId: string;
  artifactVersion: number;
  enforcements?: Record<string, any>;
}): EnforcementsArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    artifactVersion: input.artifactVersion,
    enforcements: input.enforcements ?? {},
  };
}
```

- [ ] **Step 2: Update `schema/src/index.ts`**

```ts
export * from './config';
export * from './schemas';
export * from './crypto';
export * from './envelope';
export * from './artifacts';
export * from './compilers';
```

- [ ] **Step 3: Write failing test `control-plane/packages/schema/tests/compilers.test.ts`**

```ts
import {
  compileConfigArtifact,
  compileKeyArtifact,
  compileEnforcementsArtifact,
  collectProviderSlugs,
} from '../src/compilers';

describe('compilers', () => {
  it('compiles a config resolving provider slugs and camelCasing', async () => {
    const artifact = await compileConfigArtifact({
      workspaceId: 'ws-1',
      configId: 'cfg-1',
      artifactVersion: 4,
      config: {
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@openai-prod', override_params: { max_tokens: 5 } },
        ],
      },
      providerLookup: async () => ({
        providerType: 'openai',
        credentials: { api_key: 'sk-1' },
      }),
    });
    expect(artifact.artifactVersion).toBe(4);
    expect(artifact.config.targets[0].provider).toBe('openai');
    expect(artifact.config.targets[0].apiKey).toBe('sk-1');
    expect(artifact.config.targets[0].overrideParams.max_tokens).toBe(5);
  });

  it('collects provider slugs recursively', () => {
    expect(
      collectProviderSlugs({
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@a' },
          { targets: [{ provider: '@b' }, { provider: 'openai' }] },
        ],
      })
    ).toEqual(['a', 'b']);
  });

  it('compiles key and enforcements artifacts', () => {
    const key = compileKeyArtifact({
      workspaceId: 'ws-1',
      keyId: 'k1',
      artifactVersion: 2,
      status: 'active',
      scopes: ['read'],
      defaultConfigId: 'cfg-1',
    });
    expect(key).toMatchObject({
      keyId: 'k1',
      artifactVersion: 2,
      defaultConfigId: 'cfg-1',
      policies: { rateLimits: [], usageLimits: [] },
    });
    const enf = compileEnforcementsArtifact({
      workspaceId: 'ws-1',
      artifactVersion: 2,
      enforcements: { cacheTtlMs: 5000 },
    });
    expect(enf.enforcements).toEqual({ cacheTtlMs: 5000 });
  });
});
```

- [ ] **Step 4: Run tests**

Run: `npx jest control-plane/packages/schema/tests/compilers.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/schema
git commit -m "feat(control-plane): add artifact compilers"
```

---

### Task 3: Release + publish-job repositories and repo query helpers

**Files:**

- Create: `control-plane/packages/admin-api/src/repositories/publishJobs.ts`
- Create: `control-plane/packages/admin-api/src/repositories/releases.ts`
- Create: `control-plane/packages/admin-api/src/repositories/workspaces.ts`
- Modify: `control-plane/packages/admin-api/src/repositories/configs.ts` (add `listCurrentByWorkspace`)
- Test: `control-plane/packages/admin-api/tests/releasesRepo.test.ts`

**Interfaces:**

- Produces:

  - `enqueuePublishJob(client, { workspaceId, entityType, entityId })`
  - `createReleaseRepo(pool)` → `{ getRelease(ws), getLatestManifest(ws), insertManifest(client, ws, release, manifest), getManifest(ws, release) }`
  - `createWorkspaceRepo(pool)` → `{ setEnforcements(ws, enforcements): Promise<void> }` (transactional: updates enforcements + enqueues `enforcement` job)
  - `configRepo.listCurrentByWorkspace(ws)` → `Array<{ id, workspace_id, config, config_version_no }>`

- [ ] **Step 1: Create `publishJobs.ts`**

```ts
export interface PublishJobInput {
  workspaceId: string;
  entityType: 'config' | 'provider' | 'apikey' | 'enforcement';
  entityId: string;
}

export async function enqueuePublishJob(
  client: { query: (...a: any[]) => Promise<any> },
  job: PublishJobInput
): Promise<void> {
  await client.query(
    'INSERT INTO publish_jobs (workspace_id, entity_type, entity_id) VALUES ($1,$2,$3)',
    [job.workspaceId, job.entityType, job.entityId]
  );
}
```

- [ ] **Step 2: Create `releases.ts`**

```ts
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
```

- [ ] **Step 3: Create `workspaces.ts`**

```ts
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
```

- [ ] **Step 4: Add `listCurrentByWorkspace` to `configs.ts`**

Inside the returned object of `createConfigRepo`:

```ts
    async listCurrentByWorkspace(workspaceId: string): Promise<
      Array<{
        id: string;
        workspace_id: string;
        config: Record<string, any>;
        config_version_no: number;
      }>
    > {
      const res = await pool.query(
        `SELECT c.id, c.workspace_id, cv.config, cv.version_no AS config_version_no
         FROM configs c
         JOIN config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.deleted_at IS NULL`,
        [workspaceId]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        workspace_id: r.workspace_id,
        config: r.config,
        config_version_no: Number(r.config_version_no),
      }));
    },
```

- [ ] **Step 5: Write failing test `releasesRepo.test.ts`**

```ts
import { Pool } from 'pg';
import { createReleaseRepo } from '../src/repositories/releases';
import { enqueuePublishJob } from '../src/repositories/publishJobs';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('release + publish job repositories', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('starts release at 0 and enqueues jobs', async () => {
    if (!DB_URL) return;
    const releases = createReleaseRepo(pool);
    expect(await releases.getRelease(wsId)).toBe(0);

    await enqueuePublishJob(pool, {
      workspaceId: wsId,
      entityType: 'config',
      entityId: 'cfg-1',
    });
    const jobs = await pool.query('SELECT * FROM publish_jobs');
    expect(jobs.rows.length).toBe(1);
    expect(jobs.rows[0].entity_type).toBe('config');
  });

  it('setEnforcements updates workspace and enqueues a job', async () => {
    if (!DB_URL) return;
    const workspaces = createWorkspaceRepo(pool);
    await workspaces.setEnforcements(wsId, { cacheTtlMs: 1234 });
    const ws = await pool.query(
      'SELECT enforcements FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(ws.rows[0].enforcements).toEqual({ cacheTtlMs: 1234 });
    const job = await pool.query(
      "SELECT * FROM publish_jobs WHERE entity_type = 'enforcement'"
    );
    expect(job.rows.length).toBe(1);
  });
});
```

- [ ] **Step 6: Run tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/releasesRepo.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add release and publish job repositories"
```

---

### Task 4: Versioned artifact store (Redis + in-memory test helper)

**Files:**

- Create: `control-plane/packages/schema/src/artifactStore.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Test: `control-plane/packages/schema/tests/artifactStore.test.ts`

**Interfaces:**

- Produces:

  - `KeyValueClient` (`get`, `set`, `del`, `keys`)
  - `ArtifactStore` interface (`putArtifact`, `getArtifact`, `putManifest`, `getManifest`, `setRelease`, `getRelease`, `delete`)
  - `createArtifactStore(kv): ArtifactStore`
  - `createMemoryKeyValue(): KeyValueClient`

- [ ] **Step 1: Create `artifactStore.ts`**

```ts
import {
  ArtifactType,
  WorkspaceManifest,
  artifactRedisKey,
  manifestRedisKey,
  releaseRedisKey,
} from './artifacts';

export interface KeyValueClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  keys(pattern: string): Promise<string[]>;
}

export interface ArtifactStore {
  putArtifact(
    type: ArtifactType,
    id: string,
    version: number,
    artifact: any
  ): Promise<void>;
  getArtifact<T = any>(
    type: ArtifactType,
    id: string,
    version: number
  ): Promise<T | null>;
  putManifest(
    workspaceId: string,
    release: number,
    manifest: WorkspaceManifest
  ): Promise<void>;
  getManifest(
    workspaceId: string,
    release: number
  ): Promise<WorkspaceManifest | null>;
  setRelease(workspaceId: string, release: number): Promise<void>;
  getRelease(workspaceId: string): Promise<number | null>;
  delete(...keys: string[]): Promise<void>;
}

export function createArtifactStore(kv: KeyValueClient): ArtifactStore {
  return {
    async putArtifact(type, id, version, artifact) {
      await kv.set(
        artifactRedisKey(type, id, version),
        JSON.stringify(artifact)
      );
    },
    async getArtifact(type, id, version) {
      const raw = await kv.get(artifactRedisKey(type, id, version));
      return raw ? JSON.parse(raw) : null;
    },
    async putManifest(workspaceId, release, manifest) {
      await kv.set(
        manifestRedisKey(workspaceId, release),
        JSON.stringify(manifest)
      );
    },
    async getManifest(workspaceId, release) {
      const raw = await kv.get(manifestRedisKey(workspaceId, release));
      return raw ? JSON.parse(raw) : null;
    },
    async setRelease(workspaceId, release) {
      await kv.set(releaseRedisKey(workspaceId), String(release));
    },
    async getRelease(workspaceId) {
      const raw = await kv.get(releaseRedisKey(workspaceId));
      return raw === null ? null : Number(raw);
    },
    async delete(...keys) {
      if (keys.length) await kv.del(...keys);
    },
  };
}

export function createMemoryKeyValue(): KeyValueClient {
  const map = new Map<string, string>();
  return {
    async get(key) {
      return map.has(key) ? (map.get(key) as string) : null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async del(...keys) {
      let count = 0;
      for (const k of keys) if (map.delete(k)) count += 1;
      return count;
    },
    async keys(pattern) {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      return Array.from(map.keys()).filter((k) => k.startsWith(prefix));
    },
  };
}
```

- [ ] **Step 2: Update `schema/src/index.ts`** (add `export * from './artifactStore';`).

- [ ] **Step 3: Write failing test `artifactStore.test.ts`**

```ts
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '../src/artifactStore';

describe('artifact store', () => {
  it('round-trips versioned artifacts, manifests and release pointer', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putArtifact('cfg', 'c1', 3, { configId: 'c1' });
    expect(await store.getArtifact('cfg', 'c1', 3)).toEqual({ configId: 'c1' });
    expect(await store.getArtifact('cfg', 'c1', 2)).toBeNull();

    await store.putManifest('ws1', 3, {
      workspaceId: 'ws1',
      release: 3,
      configs: { c1: 3 },
      keys: {},
      enforcements: null,
    });
    expect((await store.getManifest('ws1', 3))?.configs).toEqual({ c1: 3 });

    await store.setRelease('ws1', 3);
    expect(await store.getRelease('ws1')).toBe(3);
  });
});
```

- [ ] **Step 4: Run test**

Run: `npx jest control-plane/packages/schema/tests/artifactStore.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/schema
git commit -m "feat(control-plane): add versioned artifact store"
```

---

### Task 5: Publish worker (cascade + atomic release advance) + mutation enqueue

**Files:**

- Create: `control-plane/packages/admin-api/src/publisher.ts`
- Modify: `control-plane/packages/admin-api/src/repositories/configs.ts` (replace outbox with enqueue)
- Modify: `control-plane/packages/admin-api/src/repositories/providers.ts` (replace outbox; enqueue on create/update/remove)
- Modify: `control-plane/packages/admin-api/src/repositories/apiKeys.ts` (replace outbox; enqueue on create/update/rotate/remove)
- Modify: `control-plane/packages/admin-api/src/app.ts` (optional: expose workspace repo? not required for routes)
- Modify: `control-plane/packages/admin-api/src/index.ts` (run publisher loop with Redis store)
- Modify: `control-plane/packages/admin-api/package.json` (add `ioredis` dependency)
- Delete: `control-plane/packages/admin-api/src/outboxDispatcher.ts`, `repositories/outbox.ts`, `tests/outbox.test.ts`, `tests/dispatcher.test.ts`
- Test: `control-plane/packages/admin-api/tests/publisher.test.ts`

**Interfaces:**

- Produces:
  - `publishWorkspace(deps: { pool; store: ArtifactStore }, workspaceId: string): Promise<{ release: number; manifest: WorkspaceManifest } | null>`
  - `publishPendingOnce(deps: { pool; store: ArtifactStore }): Promise<number>` (returns count of workspaces published)
- Consumes: `enqueuePublishJob`, `ArtifactStore`, compilers, `decryptJson`, `ConfigRecord` queries, `ProviderRepo`, `ApiKeyRepo`.

- [ ] **Step 1: Delete obsolete outbox sync files and replace `insertOutbox` with `enqueuePublishJob` in repositories**

Add `"ioredis": "^5.8.0"` to `control-plane/packages/admin-api/package.json` dependencies (used by the Redis-backed publisher store), then run `npm install`.

Delete the old pub/sub sync path (now replaced by the publisher):

```bash
git rm control-plane/packages/admin-api/src/outboxDispatcher.ts \
  control-plane/packages/admin-api/src/repositories/outbox.ts \
  control-plane/packages/admin-api/tests/outbox.test.ts \
  control-plane/packages/admin-api/tests/dispatcher.test.ts
```

In `configs.ts`:

- import `enqueuePublishJob` from `./publishJobs` (remove `./outbox` import).
- In `create`: replace `await insertOutbox(client, 'config.updated', { workspaceId, configId, versionNo: 1 });` with:
  ```ts
  await enqueuePublishJob(client, {
    workspaceId,
    entityType: 'config',
    entityId: configId,
  });
  ```
- In `update`: replace the `if (input.config !== undefined) { await insertOutbox(...) }` block with:
  ```ts
  if (input.config !== undefined) {
    await enqueuePublishJob(client, {
      workspaceId,
      entityType: 'config',
      entityId: id,
    });
  }
  ```

In `providers.ts`:

- import `enqueuePublishJob` (remove `insertOutbox`).
- `create`: after insert, `await enqueuePublishJob(pool, { workspaceId, entityType: 'provider', entityId: res.rows[0].id });` (before `return toRecord(res.rows[0]);`).
- `update`: replace `insertOutbox(pool,'provider.updated',...)` with `enqueuePublishJob(pool, { workspaceId, entityType: 'provider', entityId: id })`.
- `remove`: if `res.rowCount > 0` enqueue provider job with `entityId: id`.

In `apiKeys.ts`:

- import `enqueuePublishJob` (remove `insertOutbox`).
- `create`: after insert, enqueue `{ workspaceId, entityType: 'apikey', entityId: res.rows[0].id }`.
- `update` (when row updated), `rotate` (on success), `remove` (when deleted): replace outbox with `enqueuePublishJob(pool, { workspaceId, entityType: 'apikey', entityId: id })`.

- [ ] **Step 2: Create `publisher.ts`**

```ts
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
        [workspaceId, slug]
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

    // Preload current configs for config/provider jobs.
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
          // Provider deleted or unknown: conservatively recompile everything.
          await recompileAllConfigs();
        } else {
          for (const cfg of allConfigs) {
            if (
              !compiledConfigIds.has(cfg.id) &&
              collectProviderSlugs(cfg.config).includes(slug)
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
```

Update `control-plane/packages/admin-api/src/index.ts` to run the publisher with the Redis artifact store:

```ts
import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { createArtifactStore } from '@gateway/control-schema';
import { createAdminApp } from './app';
import { publishPendingOnce } from './publisher';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required');
  const kv = new Redis(redisUrl);
  const store = createArtifactStore(kv as any);

  const app = createAdminApp({ pool });
  const port = Number(process.env.PORT || 8790);

  setInterval(async () => {
    try {
      await publishPendingOnce({ pool, store });
    } catch (err) {
      console.error('publish error', err);
    }
  }, 1000);

  serve({ fetch: app.fetch, port });
  console.log(`admin-api listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

- [ ] **Step 3: Write failing test `publisher.test.ts`**

```ts
import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { publishPendingOnce } from '../src/publisher';
import { createProviderRepo } from '../src/repositories/providers';
import { createConfigRepo } from '../src/repositories/configs';
import { createApiKeyRepo } from '../src/repositories/apiKeys';
import { createWorkspaceRepo } from '../src/repositories/workspaces';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('publisher', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('compiles config + key artifacts and cascades provider changes', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const providers = createProviderRepo(pool);
    const configs = createConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);

    const provider = await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await configs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    const key = await apiKeys.create(wsId, {
      name: 'default',
      default_config_id: config.id,
    });

    await publishPendingOnce({ pool, store });
    const rel1 = await pool.query(
      'SELECT release FROM workspaces WHERE id = $1',
      [wsId]
    );
    expect(Number(rel1.rows[0].release)).toBe(1);

    const manifest1 = await store.getManifest(wsId, 1);
    expect(manifest1?.configs[config.id]).toBe(1);
    expect(manifest1?.keys[key.record.id]).toBe(1);

    const cfgArtifact = await store.getArtifact('cfg', config.id, 1);
    expect(cfgArtifact.config.provider).toBe('openai');
    expect(cfgArtifact.config.apiKey).toBe('sk-1');

    // Provider credential change cascades to config artifact.
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store });
    const manifest2 = await store.getManifest(wsId, 2);
    expect(manifest2?.configs[config.id]).toBe(2);
    const cfgArtifact2 = await store.getArtifact('cfg', config.id, 2);
    expect(cfgArtifact2.config.apiKey).toBe('sk-2');

    // Revoking key produces a new key artifact version with status revoked.
    await apiKeys.update(wsId, key.record.id, { status: 'revoked' });
    await publishPendingOnce({ pool, store });
    const manifest3 = await store.getManifest(wsId, 3);
    expect(manifest3?.keys[key.record.id]).toBe(3);
    const keyArtifact = await store.getArtifact('key', key.record.id, 3);
    expect(keyArtifact.status).toBe('revoked');
  });

  it('setEnforcements publishes enforcements artifact', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const workspaces = createWorkspaceRepo(pool);
    await workspaces.setEnforcements(wsId, { cacheTtlMs: 5000 });
    await publishPendingOnce({ pool, store });
    const rel = Number(
      (await pool.query('SELECT release FROM workspaces WHERE id = $1', [wsId]))
        .rows[0].release
    );
    const manifest = await store.getManifest(wsId, rel);
    expect(manifest?.enforcements).toBe(rel);
    const enf = await store.getArtifact('enf', wsId, rel);
    expect(enf.enforcements).toEqual({ cacheTtlMs: 5000 });
  });
});
```

- [ ] **Step 4: Run test**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/publisher.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 5: Run all admin-api tests**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests --runInBand`
Expected: PASS (outbox/dispatcher tests were removed in Step 1).

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add per-workspace publish pipeline and cascade"
```

---

### Task 6: Config Service artifact endpoints (bootstrap / releases / manifests / artifacts batch)

**Files:**

- Create: `control-plane/packages/config-service/src/bootstrap.ts`
- Create: `control-plane/packages/config-service/src/index.ts` (Redis-backed server)
- Modify: `control-plane/packages/config-service/src/app.ts`
- Delete: `control-plane/packages/config-service/src/resolve.ts`, `src/invalidation.ts`, `tests/resolve.test.ts`, `tests/defaultConfig.test.ts`, `tests/invalidation.test.ts`, `tests/cascade.test.ts`
- Test: `control-plane/packages/config-service/tests/bootstrap.test.ts`
- Test: `control-plane/packages/config-service/tests/appEndpoints.test.ts`

**Interfaces:**

- Produces:
  - `resolveBootstrap(deps: { query }, store: ArtifactStore, input: { apiKey?, configId? })` → `{ status: 200; data } | { status: 401|404; error }`
  - Endpoints on `createConfigServiceApp({ pool, store, token? })`: `/internal/bootstrap`, `/internal/releases`, `/internal/manifests/:ws/:release`, `/internal/artifacts/batch`.
- Consumes: `ArtifactStore`, `artifactRefId`, zod/or plain JSON.

- [ ] **Step 1: Create `bootstrap.ts`**

```ts
import { createHash } from 'crypto';
import { ArtifactStore, artifactRefId } from '@gateway/control-schema';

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

export function artifactBatchKey(type: string, id: string, version: number) {
  return artifactRefId({ type: type as any, id, version });
}
```

- [ ] **Step 2: Remove old resolve/invalidation modules, then update `config-service/src/app.ts`**

```bash
git rm control-plane/packages/config-service/src/resolve.ts \
  control-plane/packages/config-service/src/invalidation.ts \
  control-plane/packages/config-service/tests/resolve.test.ts \
  control-plane/packages/config-service/tests/defaultConfig.test.ts \
  control-plane/packages/config-service/tests/invalidation.test.ts \
  control-plane/packages/config-service/tests/cascade.test.ts
```

```ts
import { Hono } from 'hono';
import { ArtifactStore, artifactRefId } from '@gateway/control-schema';
import { resolveBootstrap } from './bootstrap';

export interface ConfigServiceDeps {
  pool: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
  store: ArtifactStore;
  token?: string;
}

export function createConfigServiceApp(deps: ConfigServiceDeps): Hono {
  const app = new Hono();
  const token = deps.token ?? process.env.CONFIG_SERVICE_TOKEN;

  const authorized = (c: any) =>
    !token || c.req.header('x-config-service-token') === token;

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/internal/bootstrap', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const result = await resolveBootstrap(
      {
        query: (sql, params) => deps.pool.query(sql, params),
        store: deps.store,
      },
      { apiKey: body.apiKey, configId: body.configId }
    );
    if (result.status !== 200)
      return c.json({ error: result.error }, result.status);
    return c.json({ data: result.data });
  });

  app.post('/internal/releases', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const ids: string[] = body.workspaceIds ?? [];
    const res = await deps.pool.query(
      'SELECT id, release FROM workspaces WHERE id = ANY($1::uuid[])',
      [ids]
    );
    const data: Record<string, number> = {};
    for (const row of res.rows) data[row.id] = Number(row.release);
    return c.json({ data });
  });

  app.get('/internal/manifests/:ws/:release', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const ws = c.req.param('ws');
    const release = Number(c.req.param('release'));
    const manifest = await deps.store.getManifest(ws, release);
    if (!manifest) return c.json({ error: 'manifest_not_found' }, 404);
    return c.json({ data: manifest });
  });

  app.post('/internal/artifacts/batch', async (c) => {
    if (!authorized(c)) return c.json({ error: 'unauthorized' }, 401);
    const body = (await c.req.json().catch(() => ({}))) as any;
    const refs: Array<{ type: string; id: string; version: number }> =
      body.refs ?? [];
    const data: Record<string, any> = {};
    for (const ref of refs) {
      const artifact = await deps.store.getArtifact(
        ref.type as any,
        ref.id,
        ref.version
      );
      if (!artifact) return c.json({ error: 'artifact_not_found' }, 404);
      data[artifactRefId(ref as any)] = artifact;
    }
    return c.json({ data });
  });

  return app;
}
```

Note: keep old `/internal/resolve` removed here or in Task 9 — move `resolve.ts` deletion to Task 9 and keep old route temporarily only if needed. Simpler: omit old route now (resolve.ts file can remain unused until Task 9).

- [ ] **Step 3: Create `config-service/src/index.ts`**

```ts
import { serve } from '@hono/node-server';
import Redis from 'ioredis';
import { createArtifactStore } from '@gateway/control-schema';
import { createPool } from './db';
import { createConfigServiceApp } from './app';

function main() {
  const pool = createPool();
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is required');
  const kv = new Redis(redisUrl);
  const store = createArtifactStore(kv as any);
  const app = createConfigServiceApp({ pool, store });
  const port = Number(process.env.PORT || 8791);
  serve({ fetch: app.fetch, port });
  console.log(`config-service listening on :${port}`);
}

main();
```

- [ ] **Step 4: Write failing tests**

`bootstrap.test.ts` (memory store + mocked query):

```ts
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { resolveBootstrap } from '../src/bootstrap';
import { createHash } from 'crypto';

const hash = (k: string) => createHash('sha256').update(k).digest('hex');

describe('resolveBootstrap', () => {
  it('returns key + default config artifacts', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest('ws-1', 2, {
      workspaceId: 'ws-1',
      release: 2,
      configs: { 'cfg-1': 2 },
      keys: { 'key-1': 2 },
      enforcements: null,
    });
    await store.putArtifact('key', 'key-1', 2, {
      keyId: 'key-1',
      status: 'active',
      defaultConfigId: 'cfg-1',
    });
    await store.putArtifact('cfg', 'cfg-1', 2, {
      configId: 'cfg-1',
      config: { provider: 'openai', apiKey: 'sk-1' },
    });

    const query = async (sql: string, params?: any[]) => {
      if (sql.includes('FROM api_keys')) {
        expect(params?.[0]).toBe(hash('pk_test'));
        return {
          rows: [
            {
              id: 'key-1',
              workspace_id: 'ws-1',
              default_config_id: 'cfg-1',
              status: 'active',
            },
          ],
        };
      }
      if (sql.includes('FROM workspaces')) {
        return { rows: [{ release: 2 }] };
      }
      return { rows: [] };
    };

    const out = await resolveBootstrap({ query, store }, { apiKey: 'pk_test' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.data.workspaceId).toBe('ws-1');
      expect(out.data.release).toBe(2);
      expect(out.data.artifacts.config.config.apiKey).toBe('sk-1');
      expect(out.data.artifacts.key.status).toBe('active');
    }
  });

  it('rejects unknown api key', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const out = await resolveBootstrap(
      { query: async () => ({ rows: [] }), store },
      { apiKey: 'pk_bad' }
    );
    expect(out.status).toBe(401);
  });
});
```

`appEndpoints.test.ts`:

```ts
import { createConfigServiceApp } from '../src/app';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';

describe('config service endpoints', () => {
  const token = 'secret';
  const headers = {
    'content-type': 'application/json',
    'x-config-service-token': token,
  };

  it('enforces token auth', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });
    const res = await app.request('/internal/releases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(401);
  });

  it('returns releases map', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    const pool = {
      query: async () => ({ rows: [{ id: 'ws-1', release: '4' }] }),
    };
    const app = createConfigServiceApp({ pool, store, token });
    const res = await app.request('/internal/releases', {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceIds: ['ws-1'] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toEqual({ 'ws-1': 4 });
  });

  it('serves manifests and artifacts batch, 404 when missing', async () => {
    const store = createArtifactStore(createMemoryKeyValue());
    await store.putManifest('ws-1', 2, {
      workspaceId: 'ws-1',
      release: 2,
      configs: {},
      keys: {},
      enforcements: null,
    });
    await store.putArtifact('cfg', 'cfg-1', 2, {
      configId: 'cfg-1',
      config: {},
    });
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      store,
      token,
    });

    const manifest = await app.request('/internal/manifests/ws-1/2', {
      headers,
    });
    expect(manifest.status).toBe(200);
    expect(((await manifest.json()) as any).data.release).toBe(2);

    const missing = await app.request('/internal/manifests/ws-1/9', {
      headers,
    });
    expect(missing.status).toBe(404);

    const batch = await app.request('/internal/artifacts/batch', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: 'ws-1',
        refs: [{ type: 'cfg', id: 'cfg-1', version: 2 }],
      }),
    });
    expect(batch.status).toBe(200);
    expect(((await batch.json()) as any).data['cfg:cfg-1:2']).toEqual({
      configId: 'cfg-1',
      config: {},
    });
  });
});
```

- [ ] **Step 5: Run tests**

Run: `npx jest control-plane/packages/config-service/tests/bootstrap.test.ts control-plane/packages/config-service/tests/appEndpoints.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/config-service
git commit -m "feat(config-service): add versioned bootstrap, release, manifest and artifact endpoints"
```

---

### Task 7: Data-plane artifact store, sync client, syncer, and manifest-based resolver

**Files:**

- Create: `src/middlewares/configResolver/keys.ts`
- Create: `src/middlewares/configResolver/store.ts`
- Create: `src/middlewares/configResolver/client.ts` (replace existing TTL client)
- Create: `src/middlewares/configResolver/syncer.ts`
- Create: `src/middlewares/configResolver/index.ts` (replace TTL resolver)
- Modify: `src/shared/services/cache/index.ts` (local configCache defaultTtl → undefined)
- Test: `tests/unit/src/middlewares/configResolver/syncer.test.ts`
- Test: `tests/unit/src/middlewares/configResolver/resolver.test.ts` (rewrite)

**Interfaces:**

- Produces (local to data plane, no `@gateway/control-schema` import):
  - `ConfigSyncClient` methods: `bootstrap(ctx, input)`, `fetchReleases(ctx, wsIds)`, `fetchManifest(ctx, ws, release)`, `fetchArtifactsBatch(ctx, ws, refs)`
  - `ArtifactStoreLike`: `get(key)`, `set(key, value)`, `pruneWorkspace(ws, keepKeys)`
  - `WorkspaceSyncer` class: `seedFromBootstrap(...)`, `ensureFresh(ws, ctx)`, `pollDue(ctx)`, `getSnapshot(ws)`, `rememberKey(hash, info)`, `getKeyInfo(hash)`
  - `createConfigResolver({ client, store, syncer, now })`
- Consumes: `HEADER_KEYS`, `getConfigCache` (optional), schema key formats.

- [ ] **Step 1: Create `keys.ts`**

```ts
export type ArtifactType = 'cfg' | 'key' | 'enf';

export function artifactKey(type: ArtifactType, id: string, version: number) {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestKey(workspaceId: string, release: number) {
  return `manifest:${workspaceId}:${release}`;
}

export function artifactRefId(ref: {
  type: ArtifactType;
  id: string;
  version: number;
}) {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
```

- [ ] **Step 2: Create `store.ts`**

```ts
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
```

Simpler prune: maintain memory keys only (as above), and document shared cache pruning deferred (spec allows 2-snapshot grace). Keep it simple and testable.

- [ ] **Step 3: Replace `client.ts`**

```ts
export interface SyncContext {
  baseUrl: string;
  token?: string;
}

export interface ArtifactRef {
  type: 'cfg' | 'key' | 'enf';
  id: string;
  version: number;
}

export interface BootstrapResponseData {
  workspaceId: string;
  release: number;
  manifest: {
    workspaceId: string;
    release: number;
    configs: Record<string, number>;
    keys: Record<string, number>;
    enforcements: number | null;
  };
  keyId?: string;
  artifacts: { key?: any; config?: any; enforcements?: any };
}

export interface ConfigSyncClient {
  bootstrap(
    ctx: SyncContext,
    input: { apiKey?: string; configId?: string }
  ): Promise<{ status: number; data?: BootstrapResponseData; error?: string }>;
  fetchReleases(
    ctx: SyncContext,
    workspaceIds: string[]
  ): Promise<Record<string, number>>;
  fetchManifest(
    ctx: SyncContext,
    workspaceId: string,
    release: number
  ): Promise<any | null>;
  fetchArtifactsBatch(
    ctx: SyncContext,
    workspaceId: string,
    refs: ArtifactRef[]
  ): Promise<Record<string, any> | null>;
}

function headers(ctx: SyncContext) {
  return {
    'content-type': 'application/json',
    ...(ctx.token ? { 'x-config-service-token': ctx.token } : {}),
  };
}

export const httpConfigSyncClient: ConfigSyncClient = {
  async bootstrap(ctx, input) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/bootstrap`,
      { method: 'POST', headers: headers(ctx), body: JSON.stringify(input) }
    );
    if (res.ok) {
      const body: any = await res.json();
      return { status: 200, data: body.data };
    }
    return { status: res.status, error: 'bootstrap_failed' };
  },
  async fetchReleases(ctx, workspaceIds) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/releases`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ workspaceIds }),
      }
    );
    if (!res.ok) throw new Error('releases_failed');
    const body: any = await res.json();
    return body.data ?? {};
  },
  async fetchManifest(ctx, workspaceId, release) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/manifests/${workspaceId}/${release}`,
      { headers: headers(ctx) }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    return body.data ?? null;
  },
  async fetchArtifactsBatch(ctx, workspaceId, refs) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/artifacts/batch`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ workspaceId, refs }),
      }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    return body.data ?? null;
  },
};
```

- [ ] **Step 4: Create `syncer.ts`**

```ts
import {
  ArtifactRef,
  ArtifactStoreLike,
  BootstrapResponseData,
  ConfigSyncClient,
  SyncContext,
} from './client';
import { artifactKey, artifactRefId, manifestKey } from './keys';

export interface Snapshot {
  release: number;
  manifest: {
    workspaceId: string;
    release: number;
    configs: Record<string, number>;
    keys: Record<string, number>;
    enforcements: number | null;
  };
  lastCheckedAt: number;
}

export interface SyncerOptions {
  client: ConfigSyncClient;
  store: ArtifactStoreLike;
  pollIntervalMs: number;
  now?: () => number;
}

export class WorkspaceSyncer {
  private snapshots = new Map<string, Snapshot>();
  private keyMap = new Map<string, { workspaceId: string; keyId: string }>();
  private now: () => number;

  constructor(private opts: SyncerOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  rememberKey(hash: string, info: { workspaceId: string; keyId: string }) {
    this.keyMap.set(hash, info);
  }

  getKeyInfo(hash: string) {
    return this.keyMap.get(hash);
  }

  getSnapshot(workspaceId: string) {
    return this.snapshots.get(workspaceId) ?? null;
  }

  async seedFromBootstrap(
    data: BootstrapResponseData,
    keyHash?: string
  ): Promise<void> {
    await this.store.set(
      manifestKey(data.workspaceId, data.release),
      data.manifest
    );
    if (data.artifacts.key) {
      const kv = data.manifest.keys[data.keyId as string];
      if (kv !== undefined && data.keyId) {
        await this.store.set(
          artifactKey('key', data.keyId, kv),
          data.artifacts.key
        );
      }
    }
    if (data.artifacts.config) {
      const cfgId = data.artifacts.config.configId;
      const ver = data.manifest.configs[cfgId];
      if (ver !== undefined) {
        await this.store.set(
          artifactKey('cfg', cfgId, ver),
          data.artifacts.config
        );
      }
    }
    if (data.artifacts.enforcements && data.manifest.enforcements !== null) {
      await this.store.set(
        artifactKey('enf', data.workspaceId, data.manifest.enforcements),
        data.artifacts.enforcements
      );
    }
    this.snapshots.set(data.workspaceId, {
      release: data.release,
      manifest: data.manifest,
      lastCheckedAt: this.now(),
    });
    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
    }
  }

  private collectRefs(manifest: Snapshot['manifest']): ArtifactRef[] {
    const refs: ArtifactRef[] = [];
    for (const [id, version] of Object.entries(manifest.configs)) {
      refs.push({ type: 'cfg', id, version });
    }
    for (const [id, version] of Object.entries(manifest.keys)) {
      refs.push({ type: 'key', id, version });
    }
    if (manifest.enforcements !== null) {
      refs.push({
        type: 'enf',
        id: manifest.workspaceId,
        version: manifest.enforcements,
      });
    }
    return refs;
  }

  private refsNeedingFetch(
    manifest: Snapshot['manifest'],
    previous: Snapshot['manifest'] | null
  ): ArtifactRef[] {
    const prevSet = new Set(
      previous ? this.collectRefs(previous).map(artifactRefId) : []
    );
    return this.collectRefs(manifest).filter(
      (ref) => !prevSet.has(artifactRefId(ref))
    );
  }

  async applyRelease(
    workspaceId: string,
    release: number,
    ctx: SyncContext
  ): Promise<boolean> {
    const manifest = await this.opts.client.fetchManifest(
      ctx,
      workspaceId,
      release
    );
    if (!manifest) return false;
    const previous = this.snapshots.get(workspaceId) ?? null;
    const prevManifest = previous?.manifest ?? null;
    const refs = this.refsNeedingFetch(manifest, prevManifest);
    let fetched: Record<string, any> | null = {};
    if (refs.length > 0) {
      fetched = await this.opts.client.fetchArtifactsBatch(
        ctx,
        workspaceId,
        refs
      );
      if (!fetched) return false;
    }
    // Store all new artifacts before swapping.
    for (const ref of refs) {
      const key = artifactRefId(ref);
      await this.opts.store.set(
        artifactKey(ref.type, ref.id, ref.version),
        fetched![key]
      );
    }
    await this.opts.store.set(manifestKey(workspaceId, release), manifest);
    const now = this.now();
    this.snapshots.set(workspaceId, {
      release,
      manifest,
      lastCheckedAt: now,
    });
    return true;
  }

  async ensureFresh(workspaceId: string, ctx: SyncContext): Promise<void> {
    const snapshot = this.snapshots.get(workspaceId);
    if (!snapshot) return;
    if (this.now() - snapshot.lastCheckedAt < this.opts.pollIntervalMs) return;
    try {
      const releases = await this.opts.client.fetchReleases(ctx, [workspaceId]);
      const remote = releases[workspaceId];
      if (typeof remote === 'number' && remote > snapshot.release) {
        await this.applyRelease(workspaceId, remote, ctx);
      } else {
        snapshot.lastCheckedAt = this.now();
      }
    } catch {
      // keep stale snapshot; retry next tick
      snapshot.lastCheckedAt = this.now();
    }
  }

  async pollDue(ctx: SyncContext): Promise<void> {
    const due = Array.from(this.snapshots.entries())
      .filter(
        ([, snap]) =>
          this.now() - snap.lastCheckedAt >= this.opts.pollIntervalMs
      )
      .map(([ws]) => ws);
    if (!due.length) return;
    try {
      const releases = await this.opts.client.fetchReleases(ctx, due);
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (!snap) continue;
        const remote = releases[ws];
        if (typeof remote === 'number' && remote > snap.release) {
          await this.applyRelease(ws, remote, ctx);
        } else {
          snap.lastCheckedAt = this.now();
        }
      }
    } catch {
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (snap) snap.lastCheckedAt = this.now();
      }
    }
  }
}
```

- [ ] **Step 5: Replace `configResolver/index.ts`**

```ts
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
```

- [ ] **Step 6: Set local configCache defaultTtl to undefined**

In `src/shared/services/cache/index.ts`, in `createCacheBackendsLocal`, change configCache's `defaultTtl: MS['30_DAYS']` to `defaultTtl: undefined` so shared config artifacts have no TTL. (Verify other caches unaffected.)

- [ ] **Step 7: Write failing tests**

`tests/unit/src/middlewares/configResolver/syncer.test.ts`:

```ts
import { WorkspaceSyncer } from '../../../../../src/middlewares/configResolver/syncer';
import { createArtifactStore } from '../../../../../src/middlewares/configResolver/store';

function makeClient(overrides: any = {}) {
  return {
    bootstrap: jest.fn(),
    fetchReleases: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
    ...overrides,
  } as any;
}

const ctx = { baseUrl: 'http://cs.local', token: 'tok' };

describe('WorkspaceSyncer', () => {
  it('polls only when interval elapsed and swaps on release change', async () => {
    let now = 1000;
    const client = makeClient();
    const store = createArtifactStore();
    const syncer = new WorkspaceSyncer({
      client,
      store,
      pollIntervalMs: 1000,
      now: () => now,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      release: 1,
      manifest: {
        workspaceId: 'ws-1',
        release: 1,
        configs: { 'cfg-1': 1 },
        keys: {},
        enforcements: null,
      },
      artifacts: {
        config: { configId: 'cfg-1', config: { provider: 'openai' } },
      },
    });

    // Within interval: no poll.
    now = 1500;
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchReleases).not.toHaveBeenCalled();

    // After interval: release unchanged -> just updates timestamp.
    now = 2500;
    client.fetchReleases.mockResolvedValueOnce({ 'ws-1': 1 });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchReleases).toHaveBeenCalledWith(ctx, ['ws-1']);

    // Next interval: release 2 -> manifest fetched, diff pulls only cfg-1@2.
    now = 4000;
    client.fetchReleases.mockResolvedValueOnce({ 'ws-1': 2 });
    client.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-1',
      release: 2,
      configs: { 'cfg-1': 2 },
      keys: {},
      enforcements: null,
    });
    client.fetchArtifactsBatch.mockResolvedValueOnce({
      'cfg:cfg-1:2': {
        configId: 'cfg-1',
        config: { provider: 'openai', apiKey: 'new' },
      },
    });
    await syncer.ensureFresh('ws-1', ctx);
    expect(client.fetchArtifactsBatch).toHaveBeenCalledWith(ctx, 'ws-1', [
      { type: 'cfg', id: 'cfg-1', version: 2 },
    ]);
    const snap = syncer.getSnapshot('ws-1');
    expect(snap?.release).toBe(2);
  });

  it('keeps old snapshot when fetch fails', async () => {
    let now = 0;
    const client = makeClient();
    const syncer = new WorkspaceSyncer({
      client,
      store: createArtifactStore(),
      pollIntervalMs: 100,
      now: () => now,
    });
    await syncer.seedFromBootstrap({
      workspaceId: 'ws-1',
      release: 1,
      manifest: {
        workspaceId: 'ws-1',
        release: 1,
        configs: {},
        keys: {},
        enforcements: null,
      },
      artifacts: {},
    });
    now = 500;
    client.fetchReleases.mockRejectedValueOnce(new Error('down'));
    await syncer.ensureFresh('ws-1', ctx);
    expect(syncer.getSnapshot('ws-1')?.release).toBe(1);
  });
});
```

`tests/unit/src/middlewares/configResolver/resolver.test.ts` (rewritten with fake client/store):

```ts
import { Hono } from 'hono';
import { createConfigResolver } from '../../../../../src/middlewares/configResolver';
import { httpConfigSyncClient } from '../../../../../src/middlewares/configResolver/client';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  httpConfigSyncClient: {
    bootstrap: jest.fn(),
    fetchReleases: jest.fn(),
    fetchManifest: jest.fn(),
    fetchArtifactsBatch: jest.fn(),
  },
}));

const mockedClient = httpConfigSyncClient as unknown as {
  bootstrap: jest.Mock;
  fetchReleases: jest.Mock;
  fetchManifest: jest.Mock;
  fetchArtifactsBatch: jest.Mock;
};

function makeApp(pollIntervalMs = 60000) {
  const app = new Hono();
  const resolver = createConfigResolver({ pollIntervalMs });
  app.use('/v1/*', resolver);
  app.post('/v1/test', (c) =>
    c.json({ resolved: (c as any).get('resolvedConfig') ?? null })
  );
  return app;
}

describe('configResolver (version-based)', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://cs.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
  });
  beforeEach(() => jest.resetAllMocks());

  it('passes through inline config without calling config service', async () => {
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': JSON.stringify({ provider: 'openai' }) },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toBeNull();
    expect(mockedClient.bootstrap).not.toHaveBeenCalled();
  });

  it('bootstraps on cold miss and serves compiled config', async () => {
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-1',
        release: 1,
        keyId: 'key-1',
        manifest: {
          workspaceId: 'ws-1',
          release: 1,
          configs: { 'cfg-1': 1 },
          keys: { 'key-1': 1 },
          enforcements: null,
        },
        artifacts: {
          key: { keyId: 'key-1', status: 'active', defaultConfigId: 'cfg-1' },
          config: {
            configId: 'cfg-1',
            config: { provider: 'openai', apiKey: 'sk' },
          },
        },
      },
    });
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_test' },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk',
    });
  });

  it('rejects revoked key after release refresh', async () => {
    // separate resolver/app instance so cache state doesn't leak
    mockedClient.bootstrap.mockResolvedValueOnce({
      status: 200,
      data: {
        workspaceId: 'ws-2',
        release: 1,
        keyId: 'key-2',
        manifest: {
          workspaceId: 'ws-2',
          release: 1,
          configs: { 'cfg-2': 1 },
          keys: { 'key-2': 1 },
          enforcements: null,
        },
        artifacts: {
          key: { keyId: 'key-2', status: 'active', defaultConfigId: 'cfg-2' },
          config: { configId: 'cfg-2', config: { provider: 'openai' } },
        },
      },
    });
    const app = makeApp(0); // poll every request
    const first = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(first.status).toBe(200);

    mockedClient.fetchReleases.mockResolvedValueOnce({ 'ws-2': 2 });
    mockedClient.fetchManifest.mockResolvedValueOnce({
      workspaceId: 'ws-2',
      release: 2,
      configs: { 'cfg-2': 1 },
      keys: { 'key-2': 2 },
      enforcements: null,
    });
    mockedClient.fetchArtifactsBatch.mockResolvedValueOnce({
      'key:key-2:2': {
        keyId: 'key-2',
        status: 'revoked',
        defaultConfigId: 'cfg-2',
      },
    });
    const second = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_revoke' },
    });
    expect(second.status).toBe(401);
  });

  it('returns 503 when cold miss and config service unavailable', async () => {
    mockedClient.bootstrap.mockRejectedValueOnce(new Error('down'));
    const app = makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_offline' },
    });
    expect(res.status).toBe(503);
  });
});
```

Note: tests rely on fresh module state; use `jest.resetModules()` or separate workspace ids per test (ws-1, ws-2). Add `jest.isolateModules` if sharing state causes leakage.

- [ ] **Step 8: Wire middleware in `src/index.ts`** — already `app.use('/v1/*', configResolver)`; import now points to new implementation (same import). Verified `getRequestConfig`/requestValidator bypass unchanged.

- [ ] **Step 9: Run tests**

Run: `npx jest tests/unit/src/middlewares/configResolver --runInBand`
Expected: PASS.

- [ ] **Step 10: Commit**

```bash
git add src tests/unit/src/middlewares/configResolver
git commit -m "feat(gateway): version-based config resolver with manifest sync"
```

---

### Task 8: Node background poller + wiring

**Files:**

- Create: `src/middlewares/configResolver/poller.ts`
- Modify: `src/index.ts` (start poller in node runtime when `CONFIG_SERVICE_URL` set)
- Test: `tests/unit/src/middlewares/configResolver/poller.test.ts`

**Interfaces:**

- Produces: `startWorkspacePoller({ syncer, ctx, intervalMs }): () => void` (returns stop function).

- [ ] **Step 1: Create `poller.ts`**

```ts
import { SyncContext } from './client';
import { WorkspaceSyncer } from './syncer';

export function startWorkspacePoller(options: {
  syncer: WorkspaceSyncer;
  ctx: SyncContext;
  intervalMs: number;
}): () => void {
  const timer = setInterval(() => {
    options.syncer.pollDue(options.ctx).catch(() => {});
  }, options.intervalMs);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
  return () => clearInterval(timer);
}
```

- [ ] **Step 2: Wire in `src/index.ts` (node branch)**

After the node Redis cache init block, add:

```ts
if (runtime === 'node' && process.env.CONFIG_SERVICE_URL) {
  import('./middlewares/configResolver/poller').then(
    ({ startWorkspacePoller }) => {
      import('./middlewares/configResolver').then(({ defaultSyncer }) => {
        startWorkspacePoller({
          syncer: defaultSyncer,
          ctx: {
            baseUrl: process.env.CONFIG_SERVICE_URL as string,
            token: process.env.CONFIG_SERVICE_TOKEN,
          },
          intervalMs: Number(process.env.CONFIG_SYNC_POLL_MS || 45000),
        });
      });
    }
  );
}
```

(Use dynamic imports so Workers bundles don't pull poller eagerly; or static import guarded — keep dynamic to be Workers-safe.)

- [ ] **Step 3: Write failing test `poller.test.ts`**

```ts
import { startWorkspacePoller } from '../../../../../src/middlewares/configResolver/poller';

describe('startWorkspacePoller', () => {
  it('calls pollDue on interval and stops cleanly', async () => {
    jest.useFakeTimers();
    const pollDue = jest.fn().mockResolvedValue(undefined);
    const stop = startWorkspacePoller({
      syncer: { pollDue } as any,
      ctx: { baseUrl: 'http://cs.local' },
      intervalMs: 1000,
    });
    jest.advanceTimersByTime(2500);
    expect(pollDue).toHaveBeenCalledTimes(2);
    stop();
    jest.advanceTimersByTime(3000);
    expect(pollDue).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
});
```

- [ ] **Step 4: Run test**

Run: `npx jest tests/unit/src/middlewares/configResolver/poller.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/middlewares/configResolver/poller.ts src/index.ts tests/unit/src/middlewares/configResolver/poller.test.ts
git commit -m "feat(gateway): add node background poller for workspace releases"
```

---

### Task 9: Remove old sync path + drop outbox + clean tests

**Files:**

- Create: `control-plane/migrations/0004_drop_outbox.sql`
- Delete: `src/middlewares/configResolver/cache.ts`, `invalidation.ts`
- Modify: `control-plane/packages/schema/src/envelope.ts` (keep `resolveProviderSlugs`/`ProviderLookup`; remove `BuildEnvelopeInput`, `buildEnvelope`)
- Modify: `control-plane/packages/schema/src/config.ts` (remove `ConfigEnvelope`)
- Modify: `control-plane/packages/schema/tests/envelope.test.ts` (keep only `resolveProviderSlugs` test)
- Modify: `control-plane/packages/admin-api/tests/helpers/db.ts` (remove `outbox_events` from truncate)
- Test: existing suites pass (`control-plane/packages`, `tests/unit`, etc.)

**Interfaces:**

- Consumes: publisher/store/config-service new endpoints.

- [ ] **Step 1: Create `0004_drop_outbox.sql`**

```sql
DROP TABLE IF EXISTS outbox_events;
```

- [ ] **Step 2: Delete obsolete files & fix imports**

Run:

```bash
git rm src/middlewares/configResolver/cache.ts \
  src/middlewares/configResolver/invalidation.ts
```

Trim `schema/src/envelope.ts` to keep only `resolveProviderSlugs` + `ProviderLookup` (used by `compilers.ts`); remove `BuildEnvelopeInput` and `buildEnvelope`. Remove the `ConfigEnvelope` interface from `schema/src/config.ts` (keep `convertKeysToCamelCase`, `CONFIG_KEYS_TO_PRESERVE`). Update `envelope.test.ts` to keep only the `resolveProviderSlugs` test. Keep `export * from './envelope';` in `schema/src/index.ts`.

Update `admin-api/tests/helpers/db.ts` truncate list to:

```
'TRUNCATE organizations, workspaces, providers, configs, config_versions, api_keys, release_manifests, publish_jobs RESTART IDENTITY CASCADE'
```

- [ ] **Step 3: Confirm admin-api wiring uses publisher (no outbox)**

Run: `grep -n "publishPendingOnce\|outbox" control-plane/packages/admin-api/src/index.ts`
Expected: `publishPendingOnce` present, `outbox` absent.

- [ ] **Step 4: Ensure `admin-api/app.ts` still compiles** (no outbox imports).

- [ ] **Step 5: Run full test suites**

Run:

- `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest "control-plane/packages" --runInBand`
- `npx jest tests/unit/src/middlewares/configResolver tests/unit/src/handlers/services --runInBand`
  Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A control-plane src tests
git commit -m "refactor: remove TTL/invalidation sync path in favor of release-based sync"
```

---

### Task 10: End-to-end sync test (publish → config service → data-plane syncer)

**Files:**

- Create: `control-plane/packages/config-service/tests/syncE2E.test.ts`

**Interfaces:**

- Consumes: publisher (`publishPendingOnce`), repos, config-service app, memory artifact store, and the data-plane `WorkspaceSyncer` via cross-import? Keep e2e within control plane: publish → config service endpoints → assert artifacts/release. Data-plane syncer separately tested in Task 7.

- [ ] **Step 1: Write test `syncE2E.test.ts`**

```ts
import { Pool } from 'pg';
import {
  createArtifactStore,
  createMemoryKeyValue,
} from '@gateway/control-schema';
import { createConfigServiceApp } from '../src/app';
import { createProviderRepo } from '../../admin-api/src/repositories/providers';
import { createConfigRepo } from '../../admin-api/src/repositories/configs';
import { createApiKeyRepo } from '../../admin-api/src/repositories/apiKeys';
import { publishPendingOnce } from '../../admin-api/src/publisher';
import { createTestDb, truncateAll } from '../../admin-api/tests/helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('config sync end-to-end', () => {
  let pool: Pool;
  let wsId: string;

  beforeAll(async () => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    wsId = ws.rows[0].id;
    await client.end();
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  it('publishes, bootstraps, and reflects provider credential change via releases', async () => {
    if (!DB_URL) return;
    const store = createArtifactStore(createMemoryKeyValue());
    const providers = createProviderRepo(pool);
    const configs = createConfigRepo(pool);
    const apiKeys = createApiKeyRepo(pool);

    const provider = await providers.create(wsId, {
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-1' },
    });
    const config = await configs.create(wsId, {
      slug: 'pc-main',
      config: { provider: '@openai-prod' },
    });
    const { plaintextKey } = await apiKeys.create(wsId, {
      name: 'default',
      default_config_id: config.id,
    });
    await publishPendingOnce({ pool, store });

    const app = createConfigServiceApp({ pool, store, token: 'secret' });
    const authHeaders = {
      'content-type': 'application/json',
      'x-config-service-token': 'secret',
    };

    const boot = await app.request('/internal/bootstrap', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ apiKey: plaintextKey }),
    });
    expect(boot.status).toBe(200);
    const bootData = ((await boot.json()) as any).data;
    expect(bootData.release).toBe(1);
    expect(bootData.artifacts.config.config.apiKey).toBe('sk-1');

    // Provider credential rotation -> new release + new config artifact.
    await providers.update(wsId, provider.id, {
      credentials: { api_key: 'sk-2' },
    });
    await publishPendingOnce({ pool, store });

    const rel = await app.request('/internal/releases', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ workspaceIds: [wsId] }),
    });
    const relData = ((await rel.json()) as any).data;
    expect(relData[wsId]).toBe(2);

    const manifestRes = await app.request(`/internal/manifests/${wsId}/2`, {
      headers: authHeaders,
    });
    const manifest = ((await manifestRes.json()) as any).data;
    expect(manifest.configs[config.id]).toBe(2);

    const batch = await app.request('/internal/artifacts/batch', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        workspaceId: wsId,
        refs: [{ type: 'cfg', id: config.id, version: 2 }],
      }),
    });
    const batchData = ((await batch.json()) as any).data;
    expect(batchData[`cfg:${config.id}:2`].config.apiKey).toBe('sk-2');
  });
});
```

- [ ] **Step 2: Run test**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/config-service/tests/syncE2E.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add control-plane/packages/config-service/tests/syncE2E.test.ts
git commit -m "test(config-service): add end-to-end publish/sync test"
```

---

## Self-Review

**Spec coverage:**

- Per-workspace release + manifest + artifacts model → Tasks 1, 3, 4.
- Artifact set (compiled config, key, enforcements) → Tasks 1, 2, 5.
- Publish ordering (artifacts → manifest → release last) + per-workspace serialization (`FOR UPDATE`) + cascade → Task 5.
- No TTL in Redis; version-based validity → Task 4 (store has no expiry), Task 7 (local configCache `defaultTtl: undefined`).
- Config Service endpoints (bootstrap/releases/manifests/artifacts batch) → Task 6 (+ E2E Task 10).
- Data plane: poll 30–60s, manifest diff, batch fetch, atomic swap, offline fallback, inline fallback, revocation → Task 7 tests.
- Node background poller vs Workers lazy → Task 8.
- Removal of old outbox/pubsub/TTL sync → Task 9.
- Retention/prune: memory-only prune is partial; shared-cache GC and rollback tooling explicitly deferred (spec allows deferring GC to phase 5). Add follow-up note in Task 9 commit message if needed.

**Placeholder scan:** No TBD/TODO; the only noted "deferred" items are scope cuts consistent with the spec's phasing.

**Type consistency:**

- `WorkspaceManifest` shape identical in schema artifacts, publisher, config-service bootstrap response, and data-plane syncer (`{workspaceId, release, configs, keys, enforcements}`).
- `artifactRefId` uses `${type}:${id}:${version}` in schema and data-plane `keys.ts` (identical).
- `ConfigArtifact.config` is camelCase resolved config; data plane sets `c.set('resolvedConfig', configArtifact.config)` matching `getRequestConfig`.
- `KeyArtifact` fields (`status`, `defaultConfigId`, `expiresAt`) match data-plane checks.
- `publishWorkspace` returns `{ release, manifest }`; `publishPendingOnce` returns count — consistent Task 5/10.
- `createConfigServiceApp({ pool, store, token? })` used identically in Task 6 tests and Task 10.

**Note for executor:** Retain `getRequestConfig`/requestValidator bypass and the existing handler call-site wiring; only the internals of `configResolver` change. Retention/GC of old artifact versions in shared Redis and rollback tooling are deferred (spec phase 5) — do not implement them in this plan.
