# Config Sync (Control Plane → Data Plane) Design

**Date:** 2026-12-24
**Status:** Approved (awaiting implementation plan)
**Scope:** Version-based config synchronization from control plane to data plane, replacing the outbox + Redis pub/sub invalidation + TTL pull-through design from `2026-12-24-control-plane-design.md` (Sections 3–4). Sections 1–2 and 5–9 of that design (topology, tenancy, CRUD, auth, security, phases) still apply.

## Problem

The initial vertical slice synced configs with TTL-based pull-through caching and a Redis `config:invalidate` pub/sub channel driven by an outbox. That has three problems we want to fix:

1. TTL-based validity means cache correctness depends on wall-clock time, not the content version.
2. Workers cannot hold long-lived Redis subscriptions, so push invalidation is unreliable on the edge.
3. Resolving references (provider slugs → credentials, guardrails, policies) on the read path couples the hot path to composition logic and DB reads.

We want config sync where **content is immutable and valid by version**, the data plane **pulls by version**, Redis keeps content **as long as its version is referenced** (no time-based expiry), and updates arrive within **30–60 seconds**.

## Decisions

- **Freshness:** periodic version-pointer poll every **30–60s** (configurable).
- **No TTL in Redis:** artifacts are immutable and versioned; retention is by release reference, not time.
- **Pull is version-based.** The data plane pulls only artifacts whose version changed.
- **Version pointer:** a **per-workspace monotonic `release`** bumped on any change to any synced entity in that workspace.
- **Pull granularity:** an immutable **manifest** (entity type/id → artifact version) plus **per-entity artifacts**; data plane diffs manifests and pulls only changed artifacts.
- **Credentials:** compiled artifacts (including provider credentials) are stored **decrypted in the trusted/private Redis** (TLS + AUTH, private network) and served over the authenticated internal channel. Data plane keeps them in memory/private cache; never logs them.
- **Inline config fallback retained:** `x-portkey-config` as a JSON object still works with no control plane dependency.
- **Source of truth is Postgres.** Redis holds derived artifacts/manifests/pointers and can be rebuilt from Postgres.

## Terminology

- **Gateway config** — the authored, versioned entity (`configs` / `config_versions`): routing strategy/targets, provider bindings, params, cache/retry/timeout, guardrails. Used instead of bare "config" to avoid confusion with control-plane configuration.
- **Compiled gateway config** — the resolved, runtime-ready artifact for a gateway config (`artifact:cfg:{configId}@{version}`).
- **Artifact** — generic term for any versioned sync object: compiled gateway config, key resolve record, or workspace enforcements.

## Section 1 — Sync model overview

```
Admin write ──▶ enqueue publish job (same PG tx)
Publish worker (serialized per workspace):
   compile affected artifacts (cascade)
   ──▶ write artifacts to Redis (immutable, versioned, no TTL)
   ──▶ write manifest for new release (Redis + PG, immutable)
   ──▶ advance workspace release pointer (PG then Redis)  ← last step

Data plane:
   cold miss ──▶ bootstrap resolve (apiKey/config → workspace, release, key/config artifacts)
   steady   ──▶ serve from cached artifacts (by version, active manifest snapshot)
                every 30–60s poll workspace release(s)
                if release changed: fetch manifest → diff → batch-fetch changed artifacts
                                     → store artifacts → swap manifest+release atomically
```

Key properties:

- Compilation happens in the control plane; the data plane executes already-compiled artifacts.
- A request is served against a single manifest snapshot so key record, config, and enforcements are mutually consistent.
- Release pointer advances only after all artifacts + manifest for that release are written, so the data plane never observes a release with missing artifacts.

## Section 2 — What is synced (artifact set)

| Artifact                | Redis key                              | Contents                                                                                                                                                                    | Version bumps when                                                                   |
| ----------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Compiled gateway config | `artifact:cfg:{configId}@{version}`    | Fully resolved gateway config: strategy/targets, provider type + decrypted credentials, params (`override/default/drop`), cache/retry/timeout/cb, resolved guardrails/hooks | gateway config version changes, or a referenced provider/guardrail changes (cascade) |
| Key resolve record      | `artifact:key:{keyId}@{version}`       | workspace, status (active/revoked), expiry, scopes, `default_config_id`, attached policies                                                                                  | key edited/rotated/revoked/default changed, or attached policy changes               |
| Workspace enforcements  | `artifact:enf:{workspaceId}@{version}` | cache TTL, debug-log flag, lockout, security settings, workspace policies                                                                                                   | enforcements/policies change                                                         |
| Manifest                | `manifest:{workspaceId}:{release}`     | Immutable map `{ configs: {id→version}, keys: {id→version}, enforcements: version }`                                                                                        | each new release                                                                     |
| Release pointer         | `release:{workspaceId}`                | Current release integer                                                                                                                                                     | each publish                                                                         |

**Request resolution:**

- `x-portkey-api-key` → (cold miss) bootstrap resolves key hash → keyId → key artifact → workspace + default config.
- `x-portkey-config` id → bootstrap resolves configId → workspace + config artifact.
- Manifest keys on entity ids; the data plane retains a local `keyHash → keyId` mapping after bootstrap.
- Key revocation: key artifact gains a new version (status revoked) or is removed from the manifest; the data plane treats it as invalid on the next pull.

**Not synced:** users, members, roles, invites, org auth/SSO (control plane only). Logs/analytics flow data plane → control plane.

## Section 3 — Release, manifest & storage model

**Postgres (source of truth):**

- `workspaces.release BIGINT NOT NULL DEFAULT 0` — monotonic per workspace.
- `release_manifests (workspace_id, release BIGINT, manifest JSONB, created_at, UNIQUE(workspace_id, release))` — immutable.
- `publish_jobs (id, workspace_id, entity_type, entity_id, status, attempts, created_at, processed_at)` — durable queue (transactional enqueue with mutations).
- Existing tables (`configs`, `config_versions`, `providers`, `api_keys`, …) stay as-is.

**Redis (private, TLS + AUTH; no TTL):**

- `artifact:cfg:{id}@{version}`, `artifact:key:{id}@{version}`, `artifact:enf:{ws}@{version}` — immutable JSON blobs.
- `manifest:{ws}:{release}` — immutable manifest JSON.
- `release:{ws}` — current release pointer (mirror of Postgres).

**Invariants:**

- Artifact version = the release that last compiled it. Unchanged entities keep their prior version in the new manifest.
- Redis keys never expire. Pruning is by **release retention**: keep current + last `N` releases (default 3). GC removes artifacts/manifests not referenced by any retained manifest, with a short grace window for in-flight readers.
- **Rollback:** publish a new release whose manifest reuses an older artifact version set (new release number; old manifests untouched).
- Redis is derived state: if artifacts are missing, Config Service can recompile them from Postgres (or the data plane retries).

## Section 4 — Publish / compile pipeline & cascade

**Pipeline:**

1. Admin API mutation writes the entity + a `publish_jobs` row in the same Postgres transaction and returns.
2. Publish worker drains jobs, serialized **per workspace** (Postgres advisory lock). `newRelease = current + 1`.
3. Worker compiles affected artifacts using `newRelease` as the version for changed entities.
4. Worker writes artifacts to Redis → builds new manifest from the previous manifest with updated versions → writes manifest (Redis + Postgres) → **last** advances `workspaces.release` (Postgres) and `release:{ws}` (Redis).
5. On failure before pointer advance: old release remains current; orphan artifacts are harmless; job retries.

**Cascade (dependency graph):**

| Changed entity                       | Recompiled artifacts                               |
| ------------------------------------ | -------------------------------------------------- |
| Gateway config (new version)         | that compiled gateway config                       |
| Provider (creds/type/status)         | every config referencing `@slug` in that workspace |
| Guardrail                            | every config referencing that guardrail/version    |
| API key (edit/rotate/revoke/default) | that key record                                    |
| Policy (rate/budget)                 | affected key records and/or workspace enforcements |
| Enforcements / workspace settings    | workspace enforcements                             |

**Consistency:** releases are serialized per workspace; concurrent writes coalesce into queued jobs processed in order. Manifest diffing is deterministic; identical content may reuse an existing version (optional content-hash dedupe).

## Section 5 — Data-plane resolve + poll protocol

**Internal Config Service endpoints** (shared-token/mTLS):

- `POST /internal/bootstrap { apiKey?, configId? }` → `{ workspaceId, release, manifest, artifacts: { key?, config?, enforcements? } }`.
- `POST /internal/releases { workspaceIds: [...] }` → `{ [workspaceId]: release }` (batched pointer poll).
- `GET /internal/manifests/:ws/:release` → manifest JSON.
- `POST /internal/artifacts/batch { workspaceId, refs: [{ type, id, version }] }` → artifacts map.

**Per-request flow:**

1. Resolve key hash via the local `hash → keyId` mapping, then look up the key artifact version and config id/version from the workspace's active manifest snapshot using cached artifacts (memory L1; data-plane Redis L2 on Node keyed by version, no TTL).
2. Cold miss → `bootstrap` → store release/manifest/artifacts → serve.
3. Freshness: track `lastCheckedAt` per workspace; when `now - lastCheckedAt ≥ pollInterval` (30–60s):
   - poll `releases`; if a workspace's release differs: fetch its manifest, diff against local manifest, `artifacts/batch` fetch changed refs, store all new artifacts, then swap manifest + release **atomically**.
   - Any fetch error → keep the old snapshot; retry next tick.
4. **Workers nuance:** no reliable background loop; polling is lazy/throttled at request time (optionally `waitUntil` so the request isn't slowed), plus cold-miss bootstrap.
   **Node:** background interval over cached workspaces plus request-time catch-up.
5. **Failure behavior:**
   - Control plane unreachable → serve last-known-good snapshot.
   - Cold + unreachable + no inline config → `503`.
   - Inline `x-portkey-config` JSON → works without the control plane.
   - Partial artifact fetch → never swap; keep old snapshot.
6. **Local cache:** retain versions referenced by the active manifest (+ one prior snapshot grace); prune others after swap. Never log credential-bearing artifacts.

## Section 6 — Components & replacement of current implementation

**Control plane (keep & extend):**

- Keep: Admin API CRUD + JWT auth (`auth.ts`), schema package, migration `0001_init.sql`, crypto helper.
- Add: artifact/manifest types in `packages/schema`; migrations for `workspaces.release`, `release_manifests`, `publish_jobs`; compilers + cascade resolver + publish worker (per-workspace serialized) writing Redis; Config Service endpoints above (reads Redis, recompiles from Postgres if missing).

**Data plane (replace current sync path):**

- Add: `artifactStore` (versioned memory + Redis, no TTL, manifest-driven prune), `workspaceSyncer` (poll/diff/atomic swap), manifest-based request resolution.
- Keep: `getRequestConfig`, requestValidator bypass, handler wiring, inline config fallback.
- Remove/replace: outbox → Redis `config:invalidate` publishing and subscribers, TTL pull-through cache in `src/middlewares/configResolver/cache.ts`, envelope-builder resolve shape (replaced by the compiled gateway config artifact).

**Phasing:**

1. Artifact/manifest/release schema + compilers + cascade + publish worker (Postgres + Redis).
2. Config Service: `bootstrap`, `releases`, `manifests`, `artifacts/batch` endpoints.
3. Data-plane artifact store + workspace syncer + manifest-based resolve (Node first, then Workers lazy polling).
4. Remove old sync path; tests: compile/cascade, publish atomicity & monotonic releases, poll/diff/atomic swap, revoke propagation, offline fallback, retention GC.
5. Rollback tooling + metrics/observability.

## Open / deferred

- Retention count `N` default 3 (configurable).
- Content-hash dedupe of identical artifact versions (optional).
- Data-plane shared cache on Workers (in-isolate memory only vs Cloudflare KV/Durable Objects) — deferred.
- Compiler implementation details (JSON shapes) finalized during implementation planning.
- Publish worker placement (in-process loop in admin-api vs separate worker process) — deferred to planning.
