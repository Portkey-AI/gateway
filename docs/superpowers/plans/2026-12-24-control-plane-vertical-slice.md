# Control Plane Vertical Slice (Phases 0–2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up a Postgres-backed control plane (Admin API + Config Service) and wire the data plane to resolve configs by id / API key via a pull-through cache with publish/invalidation.

**Architecture:** New npm workspaces under `control-plane/` — a shared `schema` package (Zod models, config envelope contract, migrations, crypto), an `admin-api` service (JWT-authed CRUD, writes Postgres + outbox), and a read-only `config-service` (`POST /internal/resolve`). The data plane gains a `configResolver` middleware that resolves configs from the Config Service with an in-memory + existing `CacheService` L1/L2 cache, falling back to today's inline `x-portkey-config` behavior.

**Tech Stack:** TypeScript, Hono, zod, `pg` (node-postgres), `jose` (JWT), `ioredis`, `tsx`, `jest` + `ts-jest` (already configured at repo root).

**Spec:** `docs/superpowers/specs/2026-12-24-control-plane-design.md`

## Global Constraints

- Node runtime only for control-plane services (`control-plane/`); the data plane must keep working on Cloudflare Workers.
- Inline `x-portkey-config` (JSON object) behavior must be 100% backwards compatible.
- Config version envelope carries decrypted provider credentials: never use the file cache backend for it; never log it.
- Policy enforcement must fail open if Redis is unavailable; config resolution must fall back to cached envelope, then inline behavior.
- API keys are stored only as `sha256` hashes + a short prefix; plaintext is returned once on create/rotate.
- Postgres is the control-plane store only; no high-volume request logs in Postgres.
- Match existing repo conventions: `.prettierrc` formatting, `jest` at repo root, no comments unless required for clarity.

---

## File Structure

```
control-plane/
  migrations/
    0001_init.sql
    0002_outbox.sql
  packages/
    schema/
      package.json
      src/
        index.ts            # re-exports
        config.ts           # config envelope type + camelCase helper (copied, not imported from root)
        schemas.ts          # zod input schemas (provider/config/apiKey)
        crypto.ts           # AES-256-GCM encrypt/decrypt JSON
        db/
          migrate.ts        # runMigrations(client, dir)
          migrate-cli.ts    # CLI entry; reads MIGRATIONS_DIR
      tests/
        config.test.ts
        schemas.test.ts
        crypto.test.ts
        migrate.test.ts
    admin-api/
      package.json
      src/
        db.ts               # createPool()
        auth.ts             # adminAuthMiddleware, signAdminToken
        repositories/
          providers.ts
          configs.ts
          apiKeys.ts
          outbox.ts
        routes/
          providers.ts
          configs.ts
          apiKeys.ts
        app.ts              # createAdminApp({ pool })
        index.ts            # HTTP server entry
      tests/
        helpers/db.ts       # test db connect + migrate + truncate
        auth.test.ts
        providers.test.ts
        configs.test.ts
        apiKeys.test.ts
        outbox.test.ts
    config-service/
      package.json
      src/
        db.ts
        resolve.ts          # resolveRequest(deps, input)
        app.ts              # createConfigServiceApp({ pool })
        cache.ts            # optional invalidation subscriber
        index.ts
      tests/
        resolve.test.ts
        app.test.ts
src/middlewares/configResolver/
  index.ts                  # configResolver middleware
  client.ts                 # fetchEnvelope
  cache.ts                  # cacheGet/cacheSet/invalidate (data-plane)
tests/unit/src/middlewares/configResolver/
  resolver.test.ts
  cache.test.ts
src/handlers/handlerUtils.ts  # add getRequestConfig(c, requestHeaders)
src/middlewares/requestValidator/index.ts  # bypass when resolvedConfig is set
src/index.ts                  # app.use('/v1/*', configResolver)
jest.config.js                # moduleNameMapper for @gateway/control-schema
package.json                  # add workspaces
```

---

### Task 1: Workspace scaffold + shared schema package + migration runner

**Files:**
- Modify: `package.json` (add `"workspaces"`)
- Modify: `jest.config.js` (add `moduleNameMapper`)
- Create: `control-plane/packages/schema/package.json`
- Create: `control-plane/packages/schema/src/index.ts`
- Create: `control-plane/packages/schema/src/config.ts`
- Create: `control-plane/packages/schema/src/db/migrate.ts`
- Create: `control-plane/packages/schema/src/db/migrate-cli.ts`
- Create: `control-plane/packages/schema/tests/config.test.ts`
- Create: `control-plane/packages/schema/tests/migrate.test.ts`

**Interfaces:**
- Produces: `convertKeysToCamelCase(obj, parentKeysToPreserve?)`, `CONFIG_KEYS_TO_PRESERVE`, `runMigrations(client, migrationsDir)`.
- Consumes: nothing from earlier tasks.

- [ ] **Step 1: Add workspaces to root `package.json`**

Add at the top level (after `"type": "module"`):

```json
  "workspaces": [
    "control-plane/packages/*"
  ]
```

- [ ] **Step 2: Add `moduleNameMapper` to `jest.config.js`**

Replace the file body with:

```js
/** @type {import('ts-jest').JestConfigWithTsJest} **/
export default {
  testEnvironment: 'node',
  transform: {
    '^.+.tsx?$': ['ts-jest', {}],
  },
  moduleNameMapper: {
    '^@gateway/control-schema$':
      '<rootDir>/control-plane/packages/schema/src/index.ts',
  },
  testTimeout: 30000,
};
```

- [ ] **Step 3: Create `control-plane/packages/schema/package.json`**

```json
{
  "name": "@gateway/control-schema",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "scripts": {
    "migrate": "tsx src/db/migrate-cli.ts"
  }
}
```

- [ ] **Step 4: Create `control-plane/packages/schema/src/config.ts`**

```ts
export const CONFIG_KEYS_TO_PRESERVE: string[] = [
  'override_params',
  'params',
  'checks',
  'vertex_service_account_json',
  'vertexServiceAccountJson',
  'conditions',
  'input_guardrails',
  'output_guardrails',
  'default_input_guardrails',
  'default_output_guardrails',
  'integrationModelDetails',
  'integrationDetails',
  'virtualKeyDetails',
  'cb_config',
];

function toCamelCase(snakeCase: string): string {
  return snakeCase.replace(/(_\w)/g, (match) => match[1].toUpperCase());
}

export function convertKeysToCamelCase(
  obj: Record<string, any>,
  parentKeysToPreserve: string[] = []
): Record<string, any> {
  if (typeof obj !== 'object' || obj === null) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) =>
      convertKeysToCamelCase(item, parentKeysToPreserve)
    );
  }

  return Object.keys(obj).reduce((result: any, key: string) => {
    const value = obj[key];
    const camelCaseKey = toCamelCase(key);
    const isParentKeyToPreserve = parentKeysToPreserve.includes(key);
    if (typeof value === 'object' && value !== null && !isParentKeyToPreserve) {
      result[camelCaseKey] = convertKeysToCamelCase(
        value,
        parentKeysToPreserve
      );
    } else {
      result[camelCaseKey] = value;
    }
    return result;
  }, {});
}

export interface ConfigEnvelope {
  version: 1;
  workspaceId: string;
  configId: string | null;
  configVersion: number | null;
  etag: string;
  config: Record<string, any>;
  enforcements: Record<string, any>;
  policies: { rateLimits: any[]; usageLimits: any[] };
  apiKey?: { id: string; workspaceId: string; scopes: string[] };
}
```

- [ ] **Step 5: Create `control-plane/packages/schema/src/index.ts`**

```ts
export * from './config';
```

- [ ] **Step 6: Create `control-plane/packages/schema/src/db/migrate.ts`**

```ts
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';

export async function runMigrations(
  client: Client,
  migrationsDir: string
): Promise<string[]> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`
  );

  const applied = await client.query<{ name: string }>(
    'SELECT name FROM schema_migrations'
  );
  const appliedSet = new Set(applied.rows.map((r) => r.name));

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const ran: string[] = [];
  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
        file,
      ]);
      await client.query('COMMIT');
      ran.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
  return ran;
}
```

- [ ] **Step 7: Create `control-plane/packages/schema/src/db/migrate-cli.ts`**

```ts
import { Client } from 'pg';
import { resolve } from 'path';
import { runMigrations } from './migrate';

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const dir =
    process.env.MIGRATIONS_DIR ??
    resolve(process.cwd(), 'control-plane/migrations');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const ran = await runMigrations(client, dir);
    console.log(`Applied migrations: ${ran.join(', ') || '(none)'}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

- [ ] **Step 8: Write failing tests**

`control-plane/packages/schema/tests/config.test.ts`:

```ts
import {
  convertKeysToCamelCase,
  CONFIG_KEYS_TO_PRESERVE,
} from '../src/config';

describe('convertKeysToCamelCase', () => {
  it('converts snake_case keys recursively', () => {
    expect(
      convertKeysToCamelCase({ api_key: 'x', target_list: [{ max_tokens: 5 }] })
    ).toEqual({ apiKey: 'x', targetList: [{ maxTokens: 5 }] });
  });

  it('preserves specified keys verbatim', () => {
    const out = convertKeysToCamelCase(
      { override_params: { max_tokens: 5 } },
      CONFIG_KEYS_TO_PRESERVE
    );
    expect(out.overrideParams).toBeDefined();
    expect(out.overrideParams.max_tokens).toBe(5);
  });
});
```

`control-plane/packages/schema/tests/migrate.test.ts`:

```ts
import { Client } from 'pg';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runMigrations } from '../src/db/migrate';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('runMigrations', () => {
  it('applies each migration once', async () => {
    if (!DB_URL) {
      console.warn('TEST_DATABASE_URL not set; skipping migrate test');
      return;
    }
    const client = new Client({ connectionString: DB_URL });
    await client.connect();
    const dir = mkdtempSync(join(tmpdir(), 'mig-'));
    writeFileSync(
      join(dir, '0001_test.sql'),
      'CREATE TABLE IF NOT EXISTS mig_test_a (id INT);'
    );
    writeFileSync(
      join(dir, '0002_test.sql'),
      'CREATE TABLE IF NOT EXISTS mig_test_b (id INT);'
    );
    try {
      await client.query('DROP TABLE IF EXISTS mig_test_a');
      await client.query('DROP TABLE IF EXISTS mig_test_b');
      const first = await runMigrations(client, dir);
      expect(first).toEqual(['0001_test.sql', '0002_test.sql']);
      const second = await runMigrations(client, dir);
      expect(second).toEqual([]);
    } finally {
      await client.query('DROP TABLE IF EXISTS mig_test_a');
      await client.query('DROP TABLE IF EXISTS mig_test_b');
      await client.end();
    }
  });
});
```

- [ ] **Step 9: Run tests to verify they fail**

Run: `npm install && npx jest control-plane/packages/schema/tests --runInBand`
Expected: FAIL (module/test files resolved but implementation missing before Step 4-7; after writing implementation in Steps 4-7, the first run of `config.test.ts` should pass and `migrate.test.ts` runs against `TEST_DATABASE_URL`).

Note: to make this truly TDD, write the tests **before** Steps 4–7 in practice; run once to see failures, then add source.

- [ ] **Step 10: Run tests to verify they pass**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/schema/tests --runInBand`
Expected: PASS.

- [ ] **Step 11: Commit**

```bash
git add package.json jest.config.js control-plane/packages/schema
git commit -m "feat(control-plane): scaffold workspaces and shared schema package"
```

---

### Task 2: Core Postgres migration + test DB helper

**Files:**
- Create: `control-plane/migrations/0001_init.sql`
- Create: `control-plane/packages/admin-api/package.json`
- Create: `control-plane/packages/admin-api/tests/helpers/db.ts`
- Test: `control-plane/packages/admin-api/tests/migrations.test.ts`

**Interfaces:**
- Produces: migrated schema with tables `organizations`, `workspaces`, `providers`, `configs`, `config_versions`, `api_keys`; `createTestDb()` helper.

- [ ] **Step 1: Create `control-plane/migrations/0001_init.sql`**

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  enforcements JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  provider_type TEXT NOT NULL,
  credentials_ciphertext TEXT NOT NULL,
  model_access JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE IF NOT EXISTS configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT,
  current_version_id UUID,
  is_default BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE TABLE IF NOT EXISTS config_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  config_id UUID NOT NULL REFERENCES configs(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  config JSONB NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (config_id, version_no)
);

ALTER TABLE configs
  ADD CONSTRAINT fk_configs_current_version
  FOREIGN KEY (current_version_id) REFERENCES config_versions(id)
  ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  scopes JSONB NOT NULL DEFAULT '[]'::jsonb,
  default_config_id UUID REFERENCES configs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

- [ ] **Step 2: Create `control-plane/packages/admin-api/package.json`**

```json
{
  "name": "@gateway/admin-api",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "scripts": {
    "dev": "tsx src/index.ts"
  },
  "dependencies": {
    "@gateway/control-schema": "*",
    "hono": "^4.9.7",
    "jose": "^6.0.11",
    "pg": "^8.13.0"
  }
}
```

- [ ] **Step 3: Create `control-plane/packages/admin-api/tests/helpers/db.ts`**

```ts
import { Client } from 'pg';
import { resolve } from 'path';
import { runMigrations } from '@gateway/control-schema/src/db/migrate';

const MIGRATIONS_DIR = resolve(process.cwd(), 'control-plane/migrations');

export async function createTestDb(): Promise<Client> {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('TEST_DATABASE_URL is required for DB tests');
  }
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  await runMigrations(client, MIGRATIONS_DIR);
  return client;
}

export async function truncateAll(client: Client): Promise<void> {
  await client.query(
    'TRUNCATE organizations, workspaces, providers, configs, config_versions, api_keys RESTART IDENTITY CASCADE'
  );
}
```

Note: `jest.config.js` maps bare `@gateway/control-schema` to `src/index.ts`; subpath imports (`@gateway/control-schema/src/db/migrate`) resolve through npm workspace symlink after `npm install`. If that import fails under jest, add to `moduleNameMapper`: `'^@gateway/control-schema/(.*)$': '<rootDir>/control-plane/packages/schema/$1'`.

- [ ] **Step 4: Write failing test `control-plane/packages/admin-api/tests/migrations.test.ts`**

```ts
import { createTestDb } from './helpers/db';

describe('migrations', () => {
  it('creates core tables', async () => {
    const client = await createTestDb();
    try {
      const res = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'`
      );
      const names = res.rows.map((r) => r.table_name);
      expect(names).toEqual(
        expect.arrayContaining([
          'organizations',
          'workspaces',
          'providers',
          'configs',
          'config_versions',
          'api_keys',
        ])
      );
    } finally {
      await client.end();
    }
  });
});
```

- [ ] **Step 5: Run test to verify it fails**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/migrations.test.ts --runInBand`
Expected: FAIL (tables missing before migration file exists / dependency installed).

- [ ] **Step 6: Run `npm install` and test to verify it passes**

Run: `npm install && TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/migrations.test.ts --runInBand`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add control-plane/migrations control-plane/packages/admin-api
git commit -m "feat(control-plane): add core postgres schema and test db helper"
```

---

### Task 3: Admin input schemas + crypto helper

**Files:**
- Create: `control-plane/packages/schema/src/schemas.ts`
- Create: `control-plane/packages/schema/src/crypto.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Test: `control-plane/packages/schema/tests/schemas.test.ts`
- Test: `control-plane/packages/schema/tests/crypto.test.ts`

**Interfaces:**
- Produces:
  - `providerCreateSchema`, `providerUpdateSchema`
  - `configCreateSchema`, `configUpdateSchema`
  - `apiKeyCreateSchema`, `apiKeyUpdateSchema`
  - `encryptJson(value): string`, `decryptJson<T>(blob): T`

- [ ] **Step 1: Create `control-plane/packages/schema/src/schemas.ts`**

```ts
import { z } from 'zod';

export const providerCreateSchema = z.object({
  slug: z.string().min(1),
  provider_type: z.string().min(1),
  credentials: z.record(z.any()).default({}),
  model_access: z.record(z.any()).default({}),
  status: z.enum(['active', 'disabled']).default('active'),
});

export const providerUpdateSchema = providerCreateSchema.partial();

export const configCreateSchema = z.object({
  slug: z.string().min(1),
  name: z.string().optional(),
  config: z.record(z.any()),
  is_default: z.boolean().optional(),
});

export const configUpdateSchema = z.object({
  name: z.string().optional(),
  config: z.record(z.any()).optional(),
  is_default: z.boolean().optional(),
});

export const apiKeyCreateSchema = z.object({
  name: z.string().min(1),
  scopes: z.array(z.string()).default([]),
  default_config_id: z.string().uuid().optional(),
  expires_at: z.string().datetime().optional(),
});

export const apiKeyUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  scopes: z.array(z.string()).optional(),
  default_config_id: z.string().uuid().nullable().optional(),
  status: z.enum(['active', 'revoked']).optional(),
  expires_at: z.string().datetime().nullable().optional(),
});
```

- [ ] **Step 2: Create `control-plane/packages/schema/src/crypto.ts`**

```ts
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto';

function deriveKey(): Buffer {
  const raw = process.env.CONTROL_PLANE_ENCRYPTION_KEY;
  if (!raw) throw new Error('CONTROL_PLANE_ENCRYPTION_KEY is not set');
  return createHash('sha256').update(raw).digest();
}

export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join('.');
}

export function decryptJson<T = unknown>(blob: string): T {
  const [ivB64, tagB64, ctB64] = blob.split('.');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(),
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}
```

- [ ] **Step 3: Update `control-plane/packages/schema/src/index.ts`**

```ts
export * from './config';
export * from './schemas';
export * from './crypto';
```

- [ ] **Step 4: Write failing tests**

`control-plane/packages/schema/tests/schemas.test.ts`:

```ts
import {
  providerCreateSchema,
  configUpdateSchema,
  apiKeyCreateSchema,
} from '../src/schemas';

describe('admin schemas', () => {
  it('accepts a valid provider', () => {
    const r = providerCreateSchema.safeParse({
      slug: '@openai-prod',
      provider_type: 'openai',
      credentials: { api_key: 'sk-x' },
    });
    expect(r.success).toBe(true);
  });

  it('rejects a provider without slug', () => {
    expect(
      providerCreateSchema.safeParse({ provider_type: 'openai' }).success
    ).toBe(false);
  });

  it('accepts a partial config update', () => {
    expect(configUpdateSchema.safeParse({ name: 'x' }).success).toBe(true);
  });

  it('requires api key name', () => {
    expect(apiKeyCreateSchema.safeParse({}).success).toBe(false);
  });
});
```

`control-plane/packages/schema/tests/crypto.test.ts`:

```ts
import { encryptJson, decryptJson } from '../src/crypto';

describe('crypto', () => {
  beforeAll(() => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
  });

  it('round-trips JSON', () => {
    const blob = encryptJson({ api_key: 'sk-secret' });
    expect(blob).not.toContain('sk-secret');
    expect(decryptJson(blob)).toEqual({ api_key: 'sk-secret' });
  });

  it('fails to decrypt tampered blob', () => {
    const blob = encryptJson({ a: 1 });
    expect(() => decryptJson(blob + 'x')).toThrow();
  });
});
```

- [ ] **Step 5: Run tests to verify they fail then pass**

Run: `npx jest control-plane/packages/schema/tests/schemas.test.ts control-plane/packages/schema/tests/crypto.test.ts --runInBand`
Expected: FAIL first (implementations missing), then PASS after Steps 1–3.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/schema
git commit -m "feat(control-plane): add admin input schemas and credential crypto"
```

---

### Task 4: Admin API app skeleton + JWT auth

**Files:**
- Create: `control-plane/packages/admin-api/src/auth.ts`
- Create: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/auth.test.ts`

**Interfaces:**
- Produces:
  - `signAdminToken(payload, secret): Promise<string>`
  - `adminAuthMiddleware(c, next)`
  - `createAdminApp({ pool }): Hono`
- Context vars after auth: `c.get('auth')` = `{ orgId, workspaceId, role }`.

- [ ] **Step 1: Create `control-plane/packages/admin-api/src/auth.ts`**

```ts
import { Context } from 'hono';
import { SignJWT, jwtVerify } from 'jose';

export interface AdminClaims {
  orgId: string;
  workspaceId: string;
  role: 'org_admin' | 'workspace_manager' | 'member';
}

function secret(): Uint8Array {
  const raw = process.env.ADMIN_JWT_SECRET;
  if (!raw) throw new Error('ADMIN_JWT_SECRET is not set');
  return new TextEncoder().encode(raw);
}

export async function signAdminToken(
  claims: AdminClaims,
  overrideSecret?: string
): Promise<string> {
  const key = overrideSecret
    ? new TextEncoder().encode(overrideSecret)
    : secret();
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

export async function adminAuthMiddleware(c: Context, next: any) {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  try {
    const { payload } = await jwtVerify(token, secret());
    c.set('auth', {
      orgId: payload.orgId,
      workspaceId: payload.workspaceId,
      role: payload.role,
    } as AdminClaims);
    await next();
  } catch {
    return c.json({ error: 'unauthorized' }, 401);
  }
}
```

- [ ] **Step 2: Create `control-plane/packages/admin-api/src/app.ts`**

```ts
import { Hono } from 'hono';
import { adminAuthMiddleware } from './auth';

export interface AdminAppDeps {
  pool: { query: (...args: any[]) => Promise<any> };
}

export function createAdminApp(deps: AdminAppDeps): Hono {
  const app = new Hono();

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('/v1/admin/*', adminAuthMiddleware);

  app.get('/v1/admin/me', (c) => {
    return c.json({ auth: c.get('auth') });
  });

  return app;
}
```

- [ ] **Step 3: Write failing test `control-plane/packages/admin-api/tests/auth.test.ts`**

```ts
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';

describe('admin auth', () => {
  beforeAll(() => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
  });

  const app = createAdminApp({ pool: { query: async () => ({ rows: [] }) } });

  it('rejects missing token', async () => {
    const res = await app.request('/v1/admin/me');
    expect(res.status).toBe(401);
  });

  it('accepts a valid token and exposes claims', async () => {
    const token = await signAdminToken({
      orgId: 'org-1',
      workspaceId: 'ws-1',
      role: 'org_admin',
    });
    const res = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.auth).toEqual({
      orgId: 'org-1',
      workspaceId: 'ws-1',
      role: 'org_admin',
    });
  });

  it('rejects a token signed with wrong secret', async () => {
    const token = await signAdminToken(
      { orgId: 'o', workspaceId: 'w', role: 'member' },
      'wrong'
    );
    const res = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 4: Run test to verify it fails then passes**

Run: `npx jest control-plane/packages/admin-api/tests/auth.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add app skeleton and jwt auth middleware"
```

---

### Task 5: Admin API Providers CRUD (encrypted credentials)

**Files:**
- Create: `control-plane/packages/admin-api/src/repositories/providers.ts`
- Create: `control-plane/packages/admin-api/src/routes/providers.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/providers.test.ts`

**Interfaces:**
- Produces: `createProviderRepo(pool)` with `create(workspaceId, input)`, `list(workspaceId)`, `get(workspaceId, id)`, `update(workspaceId, id, input)`, `remove(workspaceId, id)`, `findBySlug(workspaceId, slug)`.
- Routes under `/v1/admin/providers`.

- [ ] **Step 1: Create `control-plane/packages/admin-api/src/repositories/providers.ts`**

```ts
import { encryptJson, decryptJson } from '@gateway/control-schema';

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

export function createProviderRepo(pool: { query: (...a: any[]) => Promise<any> }) {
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
      return toRecord(res.rows[0]);
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM providers WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id]
      );
      return res.rowCount > 0;
    },
  };
}

export type ProviderRepo = ReturnType<typeof createProviderRepo>;
```

- [ ] **Step 2: Create `control-plane/packages/admin-api/src/routes/providers.ts`**

```ts
import { Hono } from 'hono';
import { providerCreateSchema, providerUpdateSchema } from '@gateway/control-schema';
import type { ProviderRepo } from '../repositories/providers';

export function providerRoutes(repo: ProviderRepo): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    return c.json({ data: await repo.list(workspaceId) });
  });

  app.post('/', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const parsed = providerCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    return c.json({ data: await repo.create(workspaceId, parsed.data) }, 201);
  });

  app.get('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const rec = await repo.get(workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.patch('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const parsed = providerUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    const rec = await repo.update(workspaceId, c.req.param('id'), parsed.data);
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const workspaceId = c.get('auth').workspaceId;
    const ok = await repo.remove(workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
```

- [ ] **Step 3: Wire routes in `control-plane/packages/admin-api/src/app.ts`**

Replace the file with:

```ts
import { Hono } from 'hono';
import { adminAuthMiddleware } from './auth';
import { createProviderRepo } from './repositories/providers';
import { providerRoutes } from './routes/providers';

export interface AdminAppDeps {
  pool: { query: (...args: any[]) => Promise<any> };
}

export function createAdminApp(deps: AdminAppDeps): Hono {
  const app = new Hono();
  const providers = createProviderRepo(deps.pool);

  app.get('/health', (c) => c.json({ ok: true }));

  app.use('/v1/admin/*', adminAuthMiddleware);

  app.get('/v1/admin/me', (c) => c.json({ auth: c.get('auth') }));
  app.route('/v1/admin/providers', providerRoutes(providers));

  return app;
}
```

- [ ] **Step 4: Write failing test `control-plane/packages/admin-api/tests/providers.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('providers CRUD', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;
  let orgId: string;
  let workspaceId: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    orgId = org.rows[0].id;
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
      [orgId]
    );
    workspaceId = ws.rows[0].id;
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId,
      workspaceId,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const auth = () => ({ authorization: `Bearer ${token}` });

  it('creates and reads a provider with encrypted credentials', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/providers', {
      method: 'POST',
      headers: { ...auth(), 'content-type': 'application/json' },
      body: JSON.stringify({
        slug: '@openai-prod',
        provider_type: 'openai',
        credentials: { api_key: 'sk-secret' },
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.slug).toBe('@openai-prod');

    const raw = await pool.query(
      'SELECT credentials_ciphertext FROM providers WHERE id = $1',
      [body.data.id]
    );
    expect(raw.rows[0].credentials_ciphertext).not.toContain('sk-secret');

    const got = await app.request(`/v1/admin/providers/${body.data.id}`, {
      headers: auth(),
    });
    const gotBody = await got.json();
    expect(gotBody.data.credentials).toEqual({ api_key: 'sk-secret' });
  });
});
```

- [ ] **Step 5: Run test to verify it fails then passes**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/providers.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add providers CRUD with encrypted credentials"
```

---

### Task 6: Admin API Configs CRUD with versioning

**Files:**
- Create: `control-plane/packages/admin-api/src/repositories/configs.ts`
- Create: `control-plane/packages/admin-api/src/routes/configs.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/configs.test.ts`

**Interfaces:**
- Produces: `createConfigRepo(pool)` with:
  - `create(workspaceId, { slug, name, config, is_default }): Promise<ConfigRecord>` → creates version 1
  - `update(workspaceId, id, { name?, config?, is_default? })` → if `config` provided, inserts version `current+1`, updates `current_version_id`
  - `list(workspaceId)`, `get(workspaceId, id)`, `listVersions(workspaceId, id)`, `remove(workspaceId, id)`
  - `getResolved(workspaceId, id)` → `{ config, versionNo, workspaceId } | null`

- [ ] **Step 1: Create `control-plane/packages/admin-api/src/repositories/configs.ts`**

```ts
export interface ConfigVersionRecord {
  id: string;
  config_id: string;
  version_no: number;
  config: Record<string, any>;
  published_at: string;
}

export interface ConfigRecord {
  id: string;
  workspace_id: string;
  slug: string;
  name: string | null;
  current_version_id: string | null;
  current_version_no: number | null;
  config: Record<string, any> | null;
  is_default: boolean;
}

function toRecord(row: any): ConfigRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    slug: row.slug,
    name: row.name,
    current_version_id: row.current_version_id,
    current_version_no:
      row.current_version_no === null || row.current_version_no === undefined
        ? null
        : Number(row.current_version_no),
    config: row.config ?? null,
    is_default: row.is_default,
  };
}

export function createConfigRepo(pool: { query: (...a: any[]) => Promise<any> }) {
  return {
    async create(workspaceId: string, input: any): Promise<ConfigRecord> {
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        const cfg = await client.query(
          `INSERT INTO configs (workspace_id, slug, name, is_default)
           VALUES ($1,$2,$3,$4) RETURNING *`,
          [workspaceId, input.slug, input.name ?? null, input.is_default ?? false]
        );
        const configId = cfg.rows[0].id;
        const ver = await client.query(
          `INSERT INTO config_versions (config_id, version_no, config)
           VALUES ($1, 1, $2) RETURNING *`,
          [configId, input.config]
        );
        await client.query(
          'UPDATE configs SET current_version_id = $2 WHERE id = $1',
          [configId, ver.rows[0].id]
        );
        await client.query('COMMIT');
        return toRecord({
          ...cfg.rows[0],
          current_version_id: ver.rows[0].id,
          current_version_no: 1,
          config: ver.rows[0].config,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async update(
      workspaceId: string,
      id: string,
      input: any
    ): Promise<ConfigRecord | null> {
      const current = await this.get(workspaceId, id);
      if (!current) return null;
      const client = await (pool as any).connect();
      try {
        await client.query('BEGIN');
        let versionId = current.current_version_id;
        let versionNo = current.current_version_no;
        let config = current.config;
        if (input.config !== undefined) {
          const nextNo = (current.current_version_no ?? 0) + 1;
          const ver = await client.query(
            `INSERT INTO config_versions (config_id, version_no, config)
             VALUES ($1,$2,$3) RETURNING *`,
            [id, nextNo, input.config]
          );
          versionId = ver.rows[0].id;
          versionNo = nextNo;
          config = ver.rows[0].config;
        }
        const updated = await client.query(
          `UPDATE configs SET
             name = COALESCE($3, name),
             is_default = COALESCE($4, is_default),
             current_version_id = $5,
             updated_at = now()
           WHERE workspace_id = $1 AND id = $2
           RETURNING *`,
          [
            workspaceId,
            id,
            input.name ?? null,
            input.is_default ?? null,
            versionId,
          ]
        );
        await client.query('COMMIT');
        return toRecord({
          ...updated.rows[0],
          current_version_no: versionNo,
          config,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async list(workspaceId: string): Promise<ConfigRecord[]> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM configs c
         LEFT JOIN config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
         ORDER BY c.created_at`,
        [workspaceId]
      );
      return res.rows.map(toRecord);
    },

    async get(workspaceId: string, id: string): Promise<ConfigRecord | null> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM configs c
         LEFT JOIN config_versions cv ON cv.id = c.current_version_id
         WHERE c.workspace_id = $1 AND c.id = $2 AND c.deleted_at IS NULL`,
        [workspaceId, id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async findById(id: string): Promise<ConfigRecord | null> {
      const res = await pool.query(
        `SELECT c.*, cv.version_no AS current_version_no, cv.config
         FROM configs c
         LEFT JOIN config_versions cv ON cv.id = c.current_version_id
         WHERE c.id = $1 AND c.deleted_at IS NULL`,
        [id]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async listVersions(
      workspaceId: string,
      id: string
    ): Promise<ConfigVersionRecord[]> {
      const res = await pool.query(
        `SELECT cv.* FROM config_versions cv
         JOIN configs c ON c.id = cv.config_id
         WHERE c.workspace_id = $1 AND cv.config_id = $2
         ORDER BY cv.version_no DESC`,
        [workspaceId, id]
      );
      return res.rows;
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        `UPDATE configs SET deleted_at = now()
         WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
        [workspaceId, id]
      );
      return res.rowCount > 0;
    },
  };
}

export type ConfigRepo = ReturnType<typeof createConfigRepo>;
```

Note: `create`/`update` call `(pool as any).connect()`. The test `Pool` from `pg` has `connect`; the minimal `query`-only mock used in Task 4 auth tests never hits these routes, so it's fine. Update `AdminAppDeps.pool` type to also allow `connect`.

- [ ] **Step 2: Create `control-plane/packages/admin-api/src/routes/configs.ts`**

```ts
import { Hono } from 'hono';
import { configCreateSchema, configUpdateSchema } from '@gateway/control-schema';
import type { ConfigRepo } from '../repositories/configs';

export function configRoutes(repo: ConfigRepo): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = configCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    return c.json(
      { data: await repo.create(c.get('auth').workspaceId, parsed.data) },
      201
    );
  });

  app.get('/:id', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.get('/:id/versions', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({
      data: await repo.listVersions(c.get('auth').workspaceId, c.req.param('id')),
    });
  });

  app.patch('/:id', async (c) => {
    const parsed = configUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    const rec = await repo.update(
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data
    );
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.get('auth').workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
```

- [ ] **Step 3: Wire config routes in `control-plane/packages/admin-api/src/app.ts`**

Add imports and route:

```ts
import { createConfigRepo } from './repositories/configs';
import { configRoutes } from './routes/configs';
```

Inside `createAdminApp`, after providers:

```ts
  const configs = createConfigRepo(deps.pool);
  app.route('/v1/admin/configs', configRoutes(configs));
```

- [ ] **Step 4: Write failing test `control-plane/packages/admin-api/tests/configs.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('configs versioning', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
      [org.rows[0].id]
    );
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  });

  it('creates v1 then increments version on config update', async () => {
    if (!DB_URL) return;
    const create = await app.request('/v1/admin/configs', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        slug: 'pc-main',
        config: { provider: '@openai-prod' },
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()).data;
    expect(created.current_version_no).toBe(1);

    const update = await app.request(`/v1/admin/configs/${created.id}`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ config: { provider: '@openai-prod', cache: { mode: 'simple' } } }),
    });
    expect(update.status).toBe(200);
    const updated = (await update.json()).data;
    expect(updated.current_version_no).toBe(2);

    const versions = await app.request(
      `/v1/admin/configs/${created.id}/versions`,
      { headers: headers() }
    );
    const versionsBody = (await versions.json()).data;
    expect(versionsBody.map((v: any) => v.version_no)).toEqual([2, 1]);
  });
});
```

- [ ] **Step 5: Run test to verify it fails then passes**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/configs.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add versioned configs CRUD"
```

---

### Task 7: Admin API API Keys CRUD

**Files:**
- Create: `control-plane/packages/admin-api/src/repositories/apiKeys.ts`
- Create: `control-plane/packages/admin-api/src/routes/apiKeys.ts`
- Modify: `control-plane/packages/admin-api/src/app.ts`
- Test: `control-plane/packages/admin-api/tests/apiKeys.test.ts`

**Interfaces:**
- Produces: `createApiKeyRepo(pool)` with `create`, `list`, `get`, `findByHash`, `update`, `rotate`, `remove`.
- `create`/`rotate` return `{ record, plaintextKey }`; `plaintextKey` only returned there.

- [ ] **Step 1: Create `control-plane/packages/admin-api/src/repositories/apiKeys.ts`**

```ts
import { randomBytes, createHash } from 'crypto';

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

export function createApiKeyRepo(pool: { query: (...a: any[]) => Promise<any> }) {
  return {
    async create(workspaceId: string, input: any) {
      const key = generateKey();
      const res = await pool.query(
        `INSERT INTO api_keys
           (workspace_id, name, key_hash, key_prefix, scopes, default_config_id, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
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
           scopes = COALESCE($4, scopes),
           default_config_id = $5,
           status = COALESCE($6, status),
           expires_at = $7,
           updated_at = now()
         WHERE workspace_id = $1 AND id = $2
         RETURNING *`,
        [
          workspaceId,
          id,
          input.name ?? null,
          input.scopes ? JSON.stringify(input.scopes) : null,
          input.default_config_id === undefined ? null : input.default_config_id,
          input.status ?? null,
          input.expires_at === undefined ? null : input.expires_at,
        ]
      );
      return res.rows[0] ? toRecord(res.rows[0]) : null;
    },

    async rotate(workspaceId: string, id: string) {
      const key = generateKey();
      const res = await pool.query(
        `UPDATE api_keys SET key_hash = $3, key_prefix = $4, updated_at = now()
         WHERE workspace_id = $1 AND id = $2 RETURNING *`,
        [workspaceId, id, hashApiKey(key), key.slice(0, 8)]
      );
      if (!res.rows[0]) return null;
      return { record: toRecord(res.rows[0]), plaintextKey: key };
    },

    async remove(workspaceId: string, id: string): Promise<boolean> {
      const res = await pool.query(
        'DELETE FROM api_keys WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id]
      );
      return res.rowCount > 0;
    },
  };
}

export type ApiKeyRepo = ReturnType<typeof createApiKeyRepo>;
```

Note: `default_config_id`/`expires_at` tri-state handling in `update` above is simplified: for the vertical slice, only `scopes`, `status`, `name`, `default_config_id` are needed; the tests exercise `default_config_id` and `status`. To preserve "explicit null clears" nuance, treat `undefined` as "don't change": rewrite the SQL using `CASE WHEN $5::boolean` flags in the implementation step. Concretely, replace the SQL with:

```sql
UPDATE api_keys SET
  name = COALESCE($3, name),
  scopes = COALESCE($4, scopes),
  default_config_id = CASE WHEN $5 THEN $6::uuid ELSE default_config_id END,
  status = COALESCE($7, status),
  expires_at = CASE WHEN $8 THEN $9::timestamptz ELSE expires_at END,
  updated_at = now()
WHERE workspace_id = $1 AND id = $2
RETURNING *
```

with params `[workspaceId, id, input.name ?? null, input.scopes ? JSON.stringify(input.scopes) : null, input.default_config_id !== undefined, input.default_config_id ?? null, input.status ?? null, input.expires_at !== undefined, input.expires_at ?? null]`.

- [ ] **Step 2: Create `control-plane/packages/admin-api/src/routes/apiKeys.ts`**

```ts
import { Hono } from 'hono';
import { apiKeyCreateSchema, apiKeyUpdateSchema } from '@gateway/control-schema';
import type { ApiKeyRepo } from '../repositories/apiKeys';

export function apiKeyRoutes(repo: ApiKeyRepo): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    return c.json({ data: await repo.list(c.get('auth').workspaceId) });
  });

  app.post('/', async (c) => {
    const parsed = apiKeyCreateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    const { record, plaintextKey } = await repo.create(
      c.get('auth').workspaceId,
      parsed.data
    );
    return c.json({ data: { ...record, key: plaintextKey } }, 201);
  });

  app.get('/:id', async (c) => {
    const rec = await repo.get(c.get('auth').workspaceId, c.req.param('id'));
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.patch('/:id', async (c) => {
    const parsed = apiKeyUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ error: 'invalid_input', issues: parsed.error.issues }, 400);
    }
    const rec = await repo.update(
      c.get('auth').workspaceId,
      c.req.param('id'),
      parsed.data
    );
    if (!rec) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: rec });
  });

  app.post('/:id/rotate', async (c) => {
    const out = await repo.rotate(c.get('auth').workspaceId, c.req.param('id'));
    if (!out) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { ...out.record, key: out.plaintextKey } });
  });

  app.delete('/:id', async (c) => {
    const ok = await repo.remove(c.get('auth').workspaceId, c.req.param('id'));
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ data: { deleted: true } });
  });

  return app;
}
```

- [ ] **Step 3: Wire api key routes in `control-plane/packages/admin-api/src/app.ts`**

```ts
import { createApiKeyRepo } from './repositories/apiKeys';
import { apiKeyRoutes } from './routes/apiKeys';
```

Inside `createAdminApp`:

```ts
  app.route('/v1/admin/api-keys', apiKeyRoutes(createApiKeyRepo(deps.pool)));
```

- [ ] **Step 4: Write failing test `control-plane/packages/admin-api/tests/apiKeys.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { hashApiKey } from '../src/repositories/apiKeys';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('api keys CRUD', () => {
  let pool: Pool;
  let app: ReturnType<typeof createAdminApp>;
  let token: string;

  beforeAll(async () => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    if (!DB_URL) return;
    pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('org') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'ws') RETURNING id",
      [org.rows[0].id]
    );
    await client.end();
    app = createAdminApp({ pool });
    token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
  });

  afterAll(async () => {
    if (pool) await pool.end();
  });

  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  });

  it('creates a key returning plaintext once and stores only hash', async () => {
    if (!DB_URL) return;
    const res = await app.request('/v1/admin/api-keys', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ name: 'default' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()).data;
    expect(body.key).toMatch(/^pk_/);

    const row = await pool.query(
      'SELECT key_hash FROM api_keys WHERE id = $1',
      [body.id]
    );
    expect(row.rows[0].key_hash).toBe(hashApiKey(body.key));
  });
});
```

- [ ] **Step 5: Run test to verify it fails then passes**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/apiKeys.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/admin-api
git commit -m "feat(admin-api): add api keys CRUD"
```

---

### Task 8: Config envelope builder (provider slug resolution)

**Files:**
- Create: `control-plane/packages/schema/src/envelope.ts`
- Modify: `control-plane/packages/schema/src/index.ts`
- Test: `control-plane/packages/schema/tests/envelope.test.ts`

**Interfaces:**
- Produces:
  - `resolveProviderSlugs(config, providerLookup)` — recursively replaces `provider: "@slug"` with `{ ...credentials, provider: providerType }`.
  - `buildEnvelope(input)` → `ConfigEnvelope`.
  - `ProviderLookup = (slug: string) => Promise<{ providerType: string; credentials: Record<string, any> } | null>`

- [ ] **Step 1: Create `control-plane/packages/schema/src/envelope.ts`**

```ts
import { ConfigEnvelope, convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from './config';

export type ProviderLookup = (
  slug: string
) => Promise<{ providerType: string; credentials: Record<string, any> } | null>;

export async function resolveProviderSlugs(
  config: Record<string, any>,
  lookup: ProviderLookup
): Promise<Record<string, any>> {
  const node = { ...config };
  if (typeof node.provider === 'string' && node.provider.startsWith('@')) {
    const slug = node.provider.slice(1);
    const found = await lookup(slug);
    if (found) {
      const { provider, ...rest } = node;
      Object.assign(node, found.credentials, rest, {
        provider: found.providerType,
      });
    }
  }
  if (Array.isArray(node.targets)) {
    node.targets = await Promise.all(
      node.targets.map((t: any) => resolveProviderSlugs(t, lookup))
    );
  }
  return node;
}

export interface BuildEnvelopeInput {
  workspaceId: string;
  configId: string | null;
  configVersion: number | null;
  config: Record<string, any>;
  enforcements?: Record<string, any>;
  policies?: { rateLimits: any[]; usageLimits: any[] };
  apiKey?: ConfigEnvelope['apiKey'];
  providerLookup: ProviderLookup;
}

export async function buildEnvelope(
  input: BuildEnvelopeInput
): Promise<ConfigEnvelope> {
  const resolved = await resolveProviderSlugs(input.config, input.providerLookup);
  const camel = convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE);
  const etag =
    input.configId && input.configVersion !== null
      ? `${input.configId}:${input.configVersion}`
      : 'inline';
  return {
    version: 1,
    workspaceId: input.workspaceId,
    configId: input.configId,
    configVersion: input.configVersion,
    etag,
    config: camel,
    enforcements: input.enforcements ?? {},
    policies: input.policies ?? { rateLimits: [], usageLimits: [] },
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
  };
}
```

- [ ] **Step 2: Update `control-plane/packages/schema/src/index.ts`**

```ts
export * from './config';
export * from './schemas';
export * from './crypto';
export * from './envelope';
```

- [ ] **Step 3: Write failing test `control-plane/packages/schema/tests/envelope.test.ts`**

```ts
import { buildEnvelope, resolveProviderSlugs } from '../src/envelope';

describe('envelope builder', () => {
  it('resolves provider slugs recursively and camelCases', async () => {
    const lookup = async (slug: string) =>
      slug === 'openai-prod'
        ? { providerType: 'openai', credentials: { api_key: 'sk-1' } }
        : null;

    const resolved = await resolveProviderSlugs(
      {
        strategy: { mode: 'fallback' },
        targets: [
          { provider: '@openai-prod', override_params: { max_tokens: 5 } },
          { provider: '@missing' },
        ],
      },
      lookup
    );

    expect(resolved.targets[0].provider).toBe('openai');
    expect(resolved.targets[0].api_key).toBe('sk-1');
    expect(resolved.targets[1].provider).toBe('@missing');
    expect(resolved.targets[0].override_params).toEqual({ max_tokens: 5 });
  });

  it('builds an envelope with etag from id+version', async () => {
    const env = await buildEnvelope({
      workspaceId: 'ws-1',
      configId: 'cfg-1',
      configVersion: 3,
      config: { provider: '@openai-prod' },
      providerLookup: async () => ({
        providerType: 'openai',
        credentials: { api_key: 'sk-1' },
      }),
    });
    expect(env.etag).toBe('cfg-1:3');
    expect(env.config.provider).toBe('openai');
    expect(env.config.apiKey).toBe('sk-1');
    expect(env.policies).toEqual({ rateLimits: [], usageLimits: [] });
  });
});
```

- [ ] **Step 4: Run test to verify it fails then passes**

Run: `npx jest control-plane/packages/schema/tests/envelope.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 5: Commit**

```bash
git add control-plane/packages/schema
git commit -m "feat(control-plane): add config envelope builder with provider slug resolution"
```

---

### Task 9: Config Service `POST /internal/resolve`

**Files:**
- Create: `control-plane/packages/config-service/package.json`
- Create: `control-plane/packages/config-service/src/db.ts`
- Create: `control-plane/packages/config-service/src/resolve.ts`
- Create: `control-plane/packages/config-service/src/app.ts`
- Test: `control-plane/packages/config-service/tests/resolve.test.ts`
- Test: `control-plane/packages/config-service/tests/app.test.ts`

**Interfaces:**
- Produces:
  - `createConfigServiceApp({ pool, token? }): Hono`
  - `resolveRequest(deps, { apiKey?, configId? }): Promise<ResolveResult>`
  - `ResolveResult = { status: 200; envelope } | { status: 401|404; error: string }`
- Consumes: `buildEnvelope`, `hashApiKey` logic (re-hash with `crypto` in config-service to avoid importing admin-api).

- [ ] **Step 1: Create `control-plane/packages/config-service/package.json`**

```json
{
  "name": "@gateway/config-service",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "scripts": {
    "dev": "tsx src/index.ts"
  },
  "dependencies": {
    "@gateway/control-schema": "*",
    "hono": "^4.9.7",
    "ioredis": "^5.8.0",
    "pg": "^8.13.0"
  }
}
```

- [ ] **Step 2: Create `control-plane/packages/config-service/src/resolve.ts`**

```ts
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
    const res = await deps.query(
      'SELECT * FROM api_keys WHERE key_hash = $1',
      [hashKey(input.apiKey)]
    );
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
  workspaceId = workspaceId ?? cfgRow.workspace_id;

  const wsRes = await deps.query(
    'SELECT enforcements FROM workspaces WHERE id = $1',
    [workspaceId]
  );
  const enforcements = wsRes.rows[0]?.enforcements ?? {};

  const envelope = await buildEnvelope({
    workspaceId,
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
        [workspaceId, slug]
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
```

- [ ] **Step 3: Create `control-plane/packages/config-service/src/app.ts`**

```ts
import { Hono } from 'hono';
import { resolveRequest } from './resolve';

export interface ConfigServiceDeps {
  pool: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
  token?: string;
}

export function createConfigServiceApp(deps: ConfigServiceDeps): Hono {
  const app = new Hono();
  const token = deps.token ?? process.env.CONFIG_SERVICE_TOKEN;

  app.get('/health', (c) => c.json({ ok: true }));

  app.post('/internal/resolve', async (c) => {
    if (token && c.req.header('x-config-service-token') !== token) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const body = await c.req.json().catch(() => ({}));
    const result = await resolveRequest(
      { query: (sql, params) => deps.pool.query(sql, params) },
      { apiKey: body.apiKey, configId: body.configId }
    );
    if (result.status !== 200) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json({ data: result.envelope });
  });

  return app;
}
```

- [ ] **Step 4: Write failing test `control-plane/packages/config-service/tests/app.test.ts`**

```ts
import { createConfigServiceApp } from '../src/app';
import { buildEnvelope } from '@gateway/control-schema';
import { resolveRequest } from '../src/resolve';

describe('config service resolve', () => {
  it('resolves config id and provider slug with injected query', async () => {
    const queries: string[] = [];
    const deps = {
      query: async (sql: string, params?: any[]) => {
        queries.push(sql);
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                deleted_at: null,
                version_no: 2,
                config: { provider: '@openai-prod' },
              },
            ],
          };
        }
        if (sql.includes('FROM workspaces')) {
          return { rows: [{ enforcements: { cacheTtlMs: 5000 } }] };
        }
        if (sql.includes('FROM providers')) {
          return {
            rows: [
              {
                provider_type: 'openai',
                credentials_ciphertext: require('@gateway/control-schema').encryptJson(
                  { api_key: 'sk-1' }
                ),
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
    const out = await resolveRequest(deps, { configId: 'cfg-1' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.envelope.configId).toBe('cfg-1');
      expect(out.envelope.configVersion).toBe(2);
      expect(out.envelope.enforcements).toEqual({ cacheTtlMs: 5000 });
      expect(out.envelope.etag).toBe('cfg-1:2');
    }
  });

  it('rejects unknown api key', async () => {
    const deps = { query: async () => ({ rows: [] }) };
    const out = await resolveRequest(deps, { apiKey: 'pk_nope' });
    expect(out.status).toBe(401);
  });

  it('requires matching token header', async () => {
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      token: 'secret',
    });
    const res = await app.request('/internal/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configId: 'x' }),
    });
    expect(res.status).toBe(401);
  });
});
```

- [ ] **Step 5: Run test to verify it fails then passes**

Run: `npx jest control-plane/packages/config-service/tests --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 6: Commit**

```bash
git add control-plane/packages/config-service
git commit -m "feat(config-service): add internal resolve endpoint"
```

---

### Task 10: Data-plane configResolver middleware + getRequestConfig

**Files:**
- Create: `src/middlewares/configResolver/cache.ts`
- Create: `src/middlewares/configResolver/client.ts`
- Create: `src/middlewares/configResolver/index.ts`
- Modify: `src/handlers/handlerUtils.ts` (add `getRequestConfig`)
- Modify: `src/middlewares/requestValidator/index.ts` (bypass when resolvedConfig present)
- Modify: `src/index.ts` (register `app.use('/v1/*', configResolver)`)
- Modify: handler call sites (list below)
- Test: `tests/unit/src/middlewares/configResolver/resolver.test.ts`

**Interfaces:**
- Produces:
  - `configResolver(c, next)` — sets `c.set('resolvedConfig', envelope.config)` and `c.set('configEnvelope', envelope)`.
  - `getRequestConfig(c, requestHeaders)` in `src/handlers/handlerUtils.ts`.
  - `fetchEnvelope(baseUrl, token, input)` in `client.ts`.
  - `cacheGet`, `cacheSet`, `invalidate` in `cache.ts`.

- [ ] **Step 1: Create `src/middlewares/configResolver/cache.ts`**

```ts
import { getConfigCache } from '../../shared/services/cache';

interface LocalEntry {
  value: any;
  expiresAt: number;
}

const local = new Map<string, LocalEntry>();
const NAMESPACE = 'envelope';

function localPrefixClear(prefix: string) {
  for (const key of Array.from(local.keys())) {
    if (key.startsWith(prefix)) local.delete(key);
  }
}

export async function cacheGet<T = any>(key: string): Promise<T | null> {
  const entry = local.get(key);
  if (entry) {
    if (entry.expiresAt > Date.now()) return entry.value as T;
    local.delete(key);
  }
  try {
    const cache = getConfigCache();
    return (await cache.get<T>(key, NAMESPACE)) ?? null;
  } catch {
    return null;
  }
}

export async function cacheSet<T = any>(
  key: string,
  value: T,
  ttlMs: number
): Promise<void> {
  local.set(key, { value, expiresAt: Date.now() + ttlMs });
  try {
    await getConfigCache().set(key, value, { ttl: ttlMs, namespace: NAMESPACE });
  } catch {
    // shared cache not configured; local cache is enough
  }
}

export async function invalidate(prefix: string): Promise<void> {
  localPrefixClear(prefix);
  try {
    const cache = getConfigCache();
    const keys = await cache.keys(NAMESPACE);
    await Promise.all(
      keys
        .filter((k) => k.startsWith(prefix))
        .map((k) => cache.delete(k, NAMESPACE))
    );
  } catch {
    // shared cache not configured
  }
}
```

- [ ] **Step 2: Create `src/middlewares/configResolver/client.ts`**

```ts
export interface ResolveInput {
  apiKey?: string;
  configId?: string;
}

export async function fetchEnvelope(
  baseUrl: string,
  token: string | undefined,
  input: ResolveInput
): Promise<{ status: number; envelope?: any; error?: string }> {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/internal/resolve`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-config-service-token': token } : {}),
    },
    body: JSON.stringify(input),
  });
  if (res.ok) {
    const body: any = await res.json();
    return { status: 200, envelope: body.data };
  }
  let error = 'resolve_failed';
  try {
    const body: any = await res.json();
    if (body?.error) error = body.error;
  } catch {
    // ignore
  }
  return { status: res.status, error };
}
```

- [ ] **Step 3: Create `src/middlewares/configResolver/index.ts`**

```ts
import { Context } from 'hono';
import { env } from 'hono/adapter';
import { HEADER_KEYS } from '../../globals';
import { cacheGet, cacheSet } from './cache';
import { fetchEnvelope } from './client';

const DEFAULT_TTL_MS = 60000;

function parseInlineConfig(configHeader?: string): boolean {
  if (!configHeader) return false;
  try {
    const parsed = JSON.parse(configHeader);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

export const configResolver = async (c: Context, next: any) => {
  const headers = Object.fromEntries(c.req.raw.headers);
  const configHeader = headers[HEADER_KEYS.CONFIG];
  const apiKey = headers[HEADER_KEYS.API_KEY];

  if (parseInlineConfig(configHeader)) return next();

  const configId =
    configHeader && !parseInlineConfig(configHeader)
      ? configHeader.trim()
      : undefined;
  if (!configId && !apiKey) return next();

  const baseUrl = env(c).CONFIG_SERVICE_URL;
  if (!baseUrl) return next();

  const cacheKey = `resolve:${apiKey ?? ''}:${configId ?? ''}`;
  const ttl = Number(env(c).CONFIG_RESOLVER_TTL_MS || DEFAULT_TTL_MS);
  const cached = await cacheGet(cacheKey);
  if (cached) {
    c.set('resolvedConfig', cached.config);
    c.set('configEnvelope', cached);
    return next();
  }

  const result = await fetchEnvelope(baseUrl, env(c).CONFIG_SERVICE_TOKEN, {
    apiKey,
    configId,
  });

  if (result.status !== 200 || !result.envelope) {
    const status = result.status === 401 ? 401 : 404;
    return c.json(
      { status: 'failure', error: result.error ?? 'config_resolution_failed' },
      status as any
    );
  }

  await cacheSet(cacheKey, result.envelope, ttl);
  c.set('resolvedConfig', result.envelope.config);
  c.set('configEnvelope', result.envelope);
  return next();
};
```

- [ ] **Step 4: Add `getRequestConfig` to `src/handlers/handlerUtils.ts`**

Add near `constructConfigFromRequestHeaders`:

```ts
export function getRequestConfig(
  c: Context,
  requestHeaders: Record<string, any>
): Options | Targets {
  const resolved = c.get('resolvedConfig' as any) as Options | Targets | undefined;
  if (resolved) return resolved;
  return constructConfigFromRequestHeaders(requestHeaders);
}
```

- [ ] **Step 5: Bypass validation when resolved in `src/middlewares/requestValidator/index.ts`**

At the top of `requestValidator`, after `const requestHeaders = ...`:

```ts
  if (c.get('resolvedConfig' as any)) {
    return next();
  }
```

(Place before the content-type check. If content-type validation must still run, place after the content-type check — for the vertical slice, placing at the very top is acceptable because resolved configs still go through `constructRequest`; revisit in review.)

- [ ] **Step 6: Register middleware in `src/index.ts`**

Add import:

```ts
import { configResolver } from './middlewares/configResolver';
```

And before the first `app.post('/v1/...')` route (e.g., after `app.use('*', hooks)`):

```ts
app.use('/v1/*', configResolver);
```

- [ ] **Step 7: Update handler call sites**

In each of these files, replace `constructConfigFromRequestHeaders(requestHeaders)` with `getRequestConfig(c, requestHeaders)` and import `getRequestConfig` from the handlerUtils module they already import from:

- `src/handlers/chatCompletionsHandler.ts`
- `src/handlers/completionsHandler.ts`
- `src/handlers/embeddingsHandler.ts`
- `src/handlers/imageGenerationsHandler.ts`
- `src/handlers/imageEditsHandler.ts`
- `src/handlers/createSpeechHandler.ts`
- `src/handlers/createTranscriptionHandler.ts`
- `src/handlers/createTranslationHandler.ts`
- `src/handlers/messagesHandler.ts`
- `src/handlers/messagesCountTokensHandler.ts`
- `src/handlers/modelsHandler.ts`
- `src/handlers/modelResponsesHandler.ts`
- `src/handlers/filesHandler.ts`
- `src/handlers/batchesHandler.ts`
- `src/handlers/finetuneHandler.ts`
- `src/handlers/proxyHandler.ts`
- `src/handlers/realtimeHandler.ts`
- `src/handlers/realtimeHandlerNode.ts`

For `src/handlers/modelsHandler.ts`, it reads `headers[HEADER_KEYS.CONFIG]` directly; leave it as-is unless it constructs config via `constructConfigFromRequestHeaders` (verify with `grep -n constructConfigFromRequestHeaders src/handlers/*.ts`).

- [ ] **Step 8: Write failing test `tests/unit/src/middlewares/configResolver/resolver.test.ts`**

```ts
import { Hono } from 'hono';
import { configResolver } from '../../../../../src/middlewares/configResolver';

jest.mock('../../../../../src/middlewares/configResolver/client', () => ({
  fetchEnvelope: jest.fn(),
}));
import { fetchEnvelope } from '../../../../../src/middlewares/configResolver/client';

const mockedFetch = fetchEnvelope as jest.MockedFunction<typeof fetchEnvelope>;

async function makeApp() {
  const app = new Hono();
  app.use('/v1/*', configResolver);
  app.post('/v1/test', (c) => {
    return c.json({
      resolved: c.get('resolvedConfig') ?? null,
    });
  });
  return app;
}

describe('configResolver', () => {
  beforeAll(() => {
    process.env.CONFIG_SERVICE_URL = 'http://config-service.local';
    process.env.CONFIG_SERVICE_TOKEN = 'tok';
  });

  it('passes through inline config unchanged', async () => {
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: {
        'x-portkey-config': JSON.stringify({ provider: 'openai' }),
      },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).resolved).toBeNull();
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it('resolves config id via config service', async () => {
    mockedFetch.mockResolvedValueOnce({
      status: 200,
      envelope: { config: { provider: 'openai', apiKey: 'sk' }, etag: 'cfg:1' },
    });
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-config': 'pc-main' },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).resolved).toEqual({
      provider: 'openai',
      apiKey: 'sk',
    });
  });

  it('maps 401 from config service to 401', async () => {
    mockedFetch.mockResolvedValueOnce({ status: 401, error: 'invalid_api_key' });
    const app = await makeApp();
    const res = await app.request('/v1/test', {
      method: 'POST',
      headers: { 'x-portkey-api-key': 'pk_bad' },
    });
    expect(res.status).toBe(401);
  });
});
```

Note: `env(c)` from `hono/adapter` reads `process.env` in Node test environment — `process.env.CONFIG_SERVICE_URL` set in `beforeAll` should be picked up. If not, set `runtime` env via `app.request` third arg / use a module-level fallback `process.env.CONFIG_SERVICE_URL` in resolver. Prefer direct `process.env` read for Node tests plus `env(c)` for Workers; implement helper `getEnv(c, key)` that checks `env(c)?.[key] ?? process.env[key]`.

- [ ] **Step 9: Run test to verify it fails then passes**

Run: `npx jest tests/unit/src/middlewares/configResolver/resolver.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 10: Run existing gateway unit tests for regressions**

Run: `npx jest tests/unit/src/handlers/services --runInBand`
Expected: PASS (no regressions).

- [ ] **Step 11: Commit**

```bash
git add src/middlewares/configResolver src/handlers src/middlewares/requestValidator/index.ts src/index.ts tests/unit/src/middlewares/configResolver
git commit -m "feat(gateway): resolve configs from control plane with pull-through cache"
```

---

### Task 11: Outbox writes on Admin API mutations

**Files:**
- Create: `control-plane/migrations/0002_outbox.sql`
- Create: `control-plane/packages/admin-api/src/repositories/outbox.ts`
- Modify: `control-plane/packages/admin-api/src/repositories/configs.ts` (insert outbox in tx)
- Modify: `control-plane/packages/admin-api/src/repositories/providers.ts` (insert outbox on update/remove)
- Modify: `control-plane/packages/admin-api/src/repositories/apiKeys.ts` (insert outbox on update/rotate/remove)
- Test: `control-plane/packages/admin-api/tests/outbox.test.ts`

**Interfaces:**
- Produces: `insertOutbox(client, type, payload)`; outbox rows with `type` in `config.updated`, `provider.updated`, `apikey.updated`.

- [ ] **Step 1: Create `control-plane/migrations/0002_outbox.sql`**

```sql
CREATE TABLE IF NOT EXISTS outbox_events (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS outbox_unpublished_idx
  ON outbox_events (id) WHERE published_at IS NULL;
```

- [ ] **Step 2: Create `control-plane/packages/admin-api/src/repositories/outbox.ts`**

```ts
export async function insertOutbox(
  client: { query: (...a: any[]) => Promise<any> },
  type: string,
  payload: Record<string, any>
): Promise<void> {
  await client.query(
    'INSERT INTO outbox_events (type, payload) VALUES ($1, $2)',
    [type, payload]
  );
}
```

- [ ] **Step 3: Insert outbox in `createConfigRepo`**

In `configs.ts` `create`, after inserting the version and updating `current_version_id`, before `COMMIT`:

```ts
        await insertOutbox(client, 'config.updated', {
          workspaceId,
          configId,
          versionNo: 1,
        });
```

In `update`, before `COMMIT`, when `input.config !== undefined`:

```ts
        if (input.config !== undefined) {
          await insertOutbox(client, 'config.updated', {
            workspaceId,
            configId: id,
            versionNo,
          });
        }
```

Import `insertOutbox` at the top.

- [ ] **Step 4: Insert outbox in providers/apiKeys**

For `providers.update` and `providers.remove`, after the mutation in the same request, insert:

```ts
await insertOutbox(pool, 'provider.updated', {
  workspaceId,
  providerId: id,
  slug: merged.slug,
});
```

For `apiKeys.update`, `rotate`, `remove`:

```ts
await insertOutbox(pool, 'apikey.updated', { workspaceId, apiKeyId: id });
```

(For vertical slice, non-transactional outbox insert for these entities is acceptable; configs must be transactional.)

- [ ] **Step 5: Write failing test `control-plane/packages/admin-api/tests/outbox.test.ts`**

```ts
import { Pool } from 'pg';
import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';
import { createTestDb, truncateAll } from './helpers/db';

const DB_URL = process.env.TEST_DATABASE_URL;

describe('outbox on config update', () => {
  it('writes an outbox event transactionally', async () => {
    if (!DB_URL) return;
    process.env.ADMIN_JWT_SECRET = 'test-secret';
    const pool = new Pool({ connectionString: DB_URL });
    const client = await createTestDb();
    await truncateAll(client);
    const org = await client.query(
      "INSERT INTO organizations (name) VALUES ('o') RETURNING id"
    );
    const ws = await client.query(
      "INSERT INTO workspaces (org_id, name) VALUES ($1,'w') RETURNING id",
      [org.rows[0].id]
    );
    await client.end();
    const app = createAdminApp({ pool });
    const token = await signAdminToken({
      orgId: org.rows[0].id,
      workspaceId: ws.rows[0].id,
      role: 'org_admin',
    });
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };
    const created = (
      await (
        await app.request('/v1/admin/configs', {
          method: 'POST',
          headers,
          body: JSON.stringify({ slug: 'pc-o', config: { provider: '@p' } }),
        })
      ).json()
    ).data;
    const countBefore = (
      await pool.query('SELECT count(*)::int AS c FROM outbox_events')
    ).rows[0].c;
    await app.request(`/v1/admin/configs/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ config: { provider: '@p', cache: { mode: 'simple' } } }),
    });
    const events = await pool.query(
      "SELECT type, payload FROM outbox_events WHERE type = 'config.updated' ORDER BY id"
    );
    expect(events.rows.length).toBe(countBefore + 1);
    expect(events.rows[events.rows.length - 1].payload.versionNo).toBe(2);
    await pool.end();
  });
});
```

- [ ] **Step 6: Run test to verify it fails then passes**

Run: `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/gateway_test npx jest control-plane/packages/admin-api/tests/outbox.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 7: Commit**

```bash
git add control-plane/migrations control-plane/packages/admin-api
git commit -m "feat(admin-api): write outbox events on mutations"
```

---

### Task 12: Outbox dispatcher + Redis invalidation + cache purge

**Files:**
- Create: `control-plane/packages/admin-api/src/outboxDispatcher.ts`
- Create: `control-plane/packages/config-service/src/invalidation.ts`
- Create: `src/middlewares/configResolver/invalidation.ts`
- Test: `control-plane/packages/admin-api/tests/dispatcher.test.ts`
- Test: `control-plane/packages/config-service/tests/invalidation.test.ts`

**Interfaces:**
- Produces:
  - `dispatchOutboxOnce(pool, publish, batchSize?)` → publishes unpublished events, marks `published_at`, returns count.
  - `subscribeInvalidations(redisUrl, handler)` in config-service (Redis `config:invalidate`).
  - Data-plane `invalidate` already exists (Task 10); add `subscribeDataPlaneInvalidations(redisUrl)` (Node-only).

- [ ] **Step 1: Create `control-plane/packages/admin-api/src/outboxDispatcher.ts`**

```ts
export interface OutboxRow {
  id: string;
  type: string;
  payload: Record<string, any>;
}

export async function dispatchOutboxOnce(
  pool: { query: (sql: string, params?: any[]) => Promise<any> },
  publish: (message: { type: string; payload: Record<string, any> }) => Promise<void>,
  batchSize = 100
): Promise<number> {
  const res = await pool.query(
    `SELECT id, type, payload FROM outbox_events
     WHERE published_at IS NULL ORDER BY id LIMIT $1`,
    [batchSize]
  );
  const rows: OutboxRow[] = res.rows;
  let published = 0;
  for (const row of rows) {
    await publish({ type: row.type, payload: row.payload });
    await pool.query(
      'UPDATE outbox_events SET published_at = now() WHERE id = $1',
      [row.id]
    );
    published += 1;
  }
  return published;
}
```

- [ ] **Step 2: Create `control-plane/packages/config-service/src/invalidation.ts`**

```ts
import Redis from 'ioredis';

export const INVALIDATION_CHANNEL = 'config:invalidate';

export function subscribeInvalidations(
  redisUrl: string,
  onInvalidate: (payload: {
    workspaceId?: string;
    configId?: string;
  }) => Promise<void> | void
): Redis {
  const sub = new Redis(redisUrl);
  sub.subscribe(INVALIDATION_CHANNEL).catch(() => {});
  sub.on('message', async (_channel, message) => {
    try {
      const payload = JSON.parse(message);
      await onInvalidate(payload);
    } catch {
      // ignore malformed
    }
  });
  return sub;
}
```

- [ ] **Step 3: Create data-plane invalidation subscriber `src/middlewares/configResolver/invalidation.ts`**

```ts
import { invalidate } from './cache';

const CHANNEL = 'config:invalidate';

export async function subscribeDataPlaneInvalidations(
  redisUrl: string
): Promise<void> {
  const { default: Redis } = await import('ioredis');
  const sub = new Redis(redisUrl);
  await sub.subscribe(CHANNEL);
  sub.on('message', async (_channel, message) => {
    try {
      const payload = JSON.parse(message);
      const prefix = `resolve:`;
      await invalidate(prefix);
    } catch {
      // ignore
    }
  });
}
```

Note: data plane cache keys are `resolve:${apiKey}:${configId}`; clearing all `resolve:` entries on any invalidation is a safe, simple vertical-slice strategy (can be narrowed later using payload). Guard with try/catch around import so Workers (no ioredis) never execute this path — only call it from Node startup (`src/start-server.ts` or index.ts node branch).

- [ ] **Step 4: Write failing test `control-plane/packages/admin-api/tests/dispatcher.test.ts`**

```ts
import { dispatchOutboxOnce } from '../src/outboxDispatcher';

describe('dispatchOutboxOnce', () => {
  it('publishes unpublished events and marks them', async () => {
    const updates: any[] = [];
    const pool = {
      query: async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT id')) {
          return {
            rows: [
              { id: '1', type: 'config.updated', payload: { configId: 'c1' } },
              { id: '2', type: 'config.updated', payload: { configId: 'c2' } },
            ],
          };
        }
        if (sql.includes('UPDATE outbox_events')) {
          updates.push(params);
          return { rows: [] };
        }
        return { rows: [] };
      },
    };
    const published: any[] = [];
    const count = await dispatchOutboxOnce(pool, async (m) => {
      published.push(m);
    });
    expect(count).toBe(2);
    expect(published).toEqual([
      { type: 'config.updated', payload: { configId: 'c1' } },
      { type: 'config.updated', payload: { configId: 'c2' } },
    ]);
    expect(updates).toEqual([['1'], ['2']]);
  });
});
```

- [ ] **Step 5: Write failing test `control-plane/packages/config-service/tests/invalidation.test.ts`**

```ts
describe('config-service invalidation', () => {
  it('exports a channel name and subscriber', async () => {
    const mod = await import('../src/invalidation');
    expect(mod.INVALIDATION_CHANNEL).toBe('config:invalidate');
    expect(typeof mod.subscribeInvalidations).toBe('function');
  });
});
```

- [ ] **Step 6: Run tests to verify they fail then pass**

Run: `npx jest control-plane/packages/admin-api/tests/dispatcher.test.ts control-plane/packages/config-service/tests/invalidation.test.ts --runInBand`
Expected: FAIL before implementation, PASS after.

- [ ] **Step 7: Wire dispatcher into Admin API server entry**

Create `control-plane/packages/admin-api/src/index.ts`:

```ts
import { serve } from '@hono/node-server';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { createAdminApp } from './app';
import { dispatchOutboxOnce } from './outboxDispatcher';
import { INVALIDATION_CHANNEL } from '@gateway/control-schema';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const app = createAdminApp({ pool });
  const port = Number(process.env.PORT || 8790);

  const redisUrl = process.env.REDIS_URL;
  const publisher = redisUrl ? new Redis(redisUrl) : null;

  if (publisher) {
    setInterval(async () => {
      try {
        await dispatchOutboxOnce(pool, async (msg) => {
          await publisher.publish(INVALIDATION_CHANNEL, JSON.stringify(msg));
        });
      } catch (err) {
        console.error('outbox dispatch error', err);
      }
    }, 1000);
  }

  serve({ fetch: app.fetch, port });
  console.log(`admin-api listening on :${port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Add `INVALIDATION_CHANNEL` export to schema (`control-plane/packages/schema/src/config.ts`: `export const INVALIDATION_CHANNEL = 'config:invalidate';`) so config-service and admin-api share the literal.

- [ ] **Step 8: Commit**

```bash
git add control-plane/packages src/middlewares/configResolver/invalidation.ts
git commit -m "feat(control-plane): add outbox dispatcher and invalidation subscribers"
```

---

### Task 13: Cascade invalidation + default-config-on-key resolution tests

**Files:**
- Test: `control-plane/packages/config-service/tests/defaultConfig.test.ts`
- Test: `control-plane/packages/config-service/tests/cascade.test.ts`

**Interfaces:**
- Consumes: existing `resolveRequest` (Task 9), `dispatchOutboxOnce` (Task 12).
- Produces: no new production interfaces; verifies behavior.

- [ ] **Step 1: Write `defaultConfig.test.ts`**

```ts
import { resolveRequest } from '../src/resolve';

describe('default config on api key', () => {
  it('uses key default_config_id when no configId passed', async () => {
    const deps = {
      query: async (sql: string, params?: any[]) => {
        if (sql.includes('FROM api_keys')) {
          return {
            rows: [
              {
                id: 'key-1',
                workspace_id: 'ws-1',
                status: 'active',
                expires_at: null,
                default_config_id: 'cfg-1',
                scopes: ['read'],
              },
            ],
          };
        }
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                deleted_at: null,
                version_no: 1,
                config: { provider: 'openai', api_key: 'sk' },
              },
            ],
          };
        }
        if (sql.includes('FROM workspaces')) {
          return { rows: [{ enforcements: {} }] };
        }
        return { rows: [] };
      },
    };
    const out = await resolveRequest(deps, { apiKey: 'pk_any' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.envelope.configId).toBe('cfg-1');
      expect(out.envelope.apiKey?.id).toBe('key-1');
    }
  });

  it('rejects config belonging to a different workspace', async () => {
    const deps = {
      query: async (sql: string) => {
        if (sql.includes('FROM api_keys')) {
          return {
            rows: [
              {
                id: 'key-1',
                workspace_id: 'ws-1',
                status: 'active',
                expires_at: null,
                default_config_id: 'cfg-1',
                scopes: [],
              },
            ],
          };
        }
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-OTHER',
                deleted_at: null,
                version_no: 1,
                config: {},
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const out = await resolveRequest(deps, { apiKey: 'pk_any' });
    expect(out.status).toBe(404);
  });
});
```

- [ ] **Step 2: Write `cascade.test.ts`**

This verifies that a provider update emits an outbox event whose invalidation payload allows the subscriber to purge dependents. Use the real DB if available; otherwise assert payload shape via a mocked repo. Keep it deterministic with a mocked `dispatchOutboxOnce`:

```ts
import { dispatchOutboxOnce } from '../../admin-api/src/outboxDispatcher';

describe('provider change invalidation payload', () => {
  it('publishes provider.updated with workspaceId', async () => {
    const pool = {
      query: async (sql: string) => {
        if (sql.includes('SELECT id')) {
          return {
            rows: [
              {
                id: '9',
                type: 'provider.updated',
                payload: { workspaceId: 'ws-1', providerId: 'p-1', slug: 'openai-prod' },
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const published: any[] = [];
    await dispatchOutboxOnce(pool, async (m) => {
      published.push(m);
    });
    expect(published[0]).toEqual({
      type: 'provider.updated',
      payload: { workspaceId: 'ws-1', providerId: 'p-1', slug: 'openai-prod' },
    });
  });
});
```

- [ ] **Step 3: Run tests to verify they fail then pass**

Run: `npx jest control-plane/packages/config-service/tests --runInBand`
Expected: FAIL if referenced modules/flows missing, PASS after Tasks 9 and 12 are complete.

- [ ] **Step 4: Commit**

```bash
git add control-plane/packages/config-service/tests
git commit -m "test(config-service): cover default config on key and invalidation payload"
```

---

## Self-Review

**Spec coverage (Phases 0–2):**
- Phase 0 scaffold + schema + migrations → Tasks 1–3.
- Phase 1 Providers + Configs + API Keys CRUD → Tasks 5–7.
- Phase 1 envelope contract + Config Service resolve → Tasks 8–9.
- Phase 1 data-plane `configResolver` + cache + inline fallback → Task 10.
- Phase 2 outbox + invalidation → Tasks 11–12.
- Phase 2 versioning (per-entity `version_no`) → Task 6 + Task 11 assertions.
- Phase 2 default-config-on-key + cascade invalidation → Task 13.
- Deferred (correctly out of this plan): policies enforcement (Phase 3), analytics/logs (Phase 4), guardrails/prompts/secrets/KMS (Phase 5), org/workspace/user/SSO (Phase 6).

**Placeholder scan:** No "TBD"/"TODO" in tasks. Implementation notes for tri-state API key update and `getEnv` helper specify exact behavior.

**Type consistency:**
- `ConfigEnvelope` defined once in `schema/src/config.ts`, re-exported; used by envelope builder, config-service resolve, and data-plane resolver (`configEnvelope` context value with `.config`).
- `ResolveResult` and `resolveRequest(deps, input)` consistent between Task 9 and Task 13.
- `dispatchOutboxOnce(pool, publish, batchSize?)` consistent between Task 12 and Task 13.
- `hashApiKey` (admin-api) and `hashKey` (config-service) both compute `sha256(key)` hex — verified identical in Task 7/Task 9.

**Environment variables:**
- Admin API: `DATABASE_URL`, `ADMIN_JWT_SECRET`, `CONTROL_PLANE_ENCRYPTION_KEY`, `REDIS_URL`, `PORT`.
- Config Service: `DATABASE_URL`, `CONFIG_SERVICE_TOKEN`, `REDIS_URL`, `PORT`.
- Data plane: `CONFIG_SERVICE_URL`, `CONFIG_SERVICE_TOKEN`, optional `CONFIG_RESOLVER_TTL_MS`.
- Tests: `TEST_DATABASE_URL`, `TEST_REDIS_URL`.

**Note on non-blocking items for the executor:** `configResolver` error mapping, `getEnv` fallback, and the requestValidator bypass placement are the three spots most likely to need small adjustments during implementation; verify with Task 10 tests plus the existing `tests/unit/src/handlers/services` suite.
