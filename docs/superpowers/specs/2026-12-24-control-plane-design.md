# Control Plane + Persistent Layer for the AI Gateway

**Date:** 2026-12-24
**Status:** Approved (awaiting implementation plan)
**Scope:** End-to-end design for a production-grade control plane, Postgres persistence, and config distribution to the existing data plane.

## Problem

The AI Gateway (this repo) is a stateless data plane: every request carries its full configuration inline via headers (`x-portkey-config`, `x-portkey-provider`, plus provider-specific `x-portkey-*` headers). Configs have no persistent identity, no versioning, no secret management, and no way to be managed centrally. For a production deployment we need:

1. A **control plane** to configure gateway behavior (providers, configs, keys, policies, guardrails).
2. A **persistent layer** (Postgres) to store that configuration.
3. A mechanism to **publish** changes from the control plane to the data plane.
4. A **caching** strategy in the data plane so it does not hit the control plane (or a DB) on every request.

## Decisions

- **Tenancy model:** multi-tenant SaaS (`organization` → `workspace` scoping).
- **Config reference model:** config ID + pull-through cache (client sends `x-portkey-config` as an id/slug; gateway resolves from local cache, falling back to the control plane). Full inline config remains supported as a fallback.
- **Control plane scope:** full parity with Portkey's public feature surface.
- **Control plane location:** same repo, new module (npm workspaces).
- **Architecture:** split Admin API (writes) from a read-only Config Service (hot path) — Approach B.

## Reference: Portkey feature surface

The target feature set (from Portkey's public docs):

- **Multi-tenancy:** organizations → workspaces, users, members/roles, invites, SSO/OIDC/SCIM, email domains, audit logs.
- **Routing config object:** `strategy` (single / loadbalance / fallback / conditional), recursive `targets`, provider **slug** (`@openai-prod`) resolving to credentials, `virtual_key` (legacy), `passthrough`, `cache` (simple/semantic), `retry`, `cb_config` (circuit breaker), `override_params`/`default_params`/`drop_params`, `forward_headers`, `custom_host`, `request_timeout`, guardrails/hooks.
- **Entities (Admin API CRUD):** Providers (Model Catalog, encrypted credentials, model/workspace access), Configs (versioned), API Keys (with attached default config), Virtual Keys, Prompts (+ versions/partials/labels/collections), Guardrails, Policies (Usage Limits + Rate Limits), Secret References.
- **Analytics:** cost, tokens, latency, error rate, cache-hit rate, status codes, requests, users (time-series + grouped).
- **Data-plane-level settings:** org-wide enforcements (cache TTL, debug log, gateway lockout), security/encryption (KMS envelope), JWT verification.

## Section 1 — Topology & repo layout

Two new services in this repo (npm workspaces). The data plane (`src/`) is mostly unchanged but gains a resolution layer.

```
gateway/                      # existing data plane (routing/providers unchanged)
control-plane/
  packages/
    schema/                   # shared: Zod schemas, config types, migration SQL, "config envelope" contract
    admin-api/                # Admin API (Hono) — full CRUD, auth, RBAC
    config-service/           # read-only hot-path service for the data plane
  migrations/                 # Postgres migrations (single source of truth)
```

- **Admin API** — owns all writes. Postgres (primary) + Redis. Publishes change events on every mutation.
- **Config Service** — read-only. Postgres (replica) + Redis + in-memory LRU. Exposes only what the data plane needs; returns a **self-contained "config envelope"** so the gateway makes one round-trip.
- **Data plane** — gains a `configResolver` middleware; routing/providers/handlers stay as-is.

**Config envelope contract:** the single resolved object returned by the Config Service, containing:

- the config with provider credentials already substituted (decrypted),
- resolved guardrails/hooks,
- the caller's policies (rate/budget limits),
- workspace enforcements (cache TTL, debug flag, lockout).

The data plane treats the envelope as opaque input to its existing `tryTargetsRecursively` flow.

## Section 2 — Postgres data model (core)

Multi-tenant scoping: `organization` → `workspace` → everything else.

**Identity / tenancy**

- `organizations` — settings, security/encryption config (KMS)
- `workspaces` — name, enforcements, settings
- `users`, `org_memberships`, `workspace_members` (roles), `user_invites`, `audit_logs`

**Routing primitives**

- `providers` — `slug` (unique per workspace), `provider_type`, credentials (encrypted at rest / `secret_ref`), model access, status
- `configs` — id, slug, `current_version_id`, `is_default`, metadata, `deleted_at` (soft delete)
- `config_versions` — immutable, `version_no`, full `config jsonb`, `published_at`
- `api_keys` — `key_hash` (+ prefix), workspace, scopes, status, `default_config_id`, metadata schema, `expires_at`
- `virtual_keys` — legacy, preserved for compatibility

**Policy / governance**

- `policies` (generic), `usage_limits` (budgets), `rate_limits` (rpm/tpm/cost, window, action)
- `guardrails`, `prompts` + `prompt_versions`/`partials`/`labels`/`collections`
- `secret_references`, `enforcements` (org/workspace data-plane settings)

**Analytics**

- `request_logs` (partitioned) + usage counters — recommend a separate analytics store (ClickHouse); Postgres for metadata only.

### Versioning tiers

`config_versions.version_no` is a **per-entity** monotonic integer (each config counts 1, 2, 3… independently; not a global sequence). The only *global* monotonic value is the `outbox_events` auto-increment id, which orders invalidation events on the publish stream — a different axis from entity versioning.

| Tier | Entities | Mechanism |
|---|---|---|
| **Full versioning** (immutable history + rollback + publish) | Configs, Prompts (+ partials), Guardrails | `*_versions` tables with per-entity `version_no`; `current_version_id` pointer |
| **Change-tracking only** (etag/`updated_at` + invalidation, no history) | Providers, API Keys, Virtual Keys, Policies (rate/budget), Secret References, Enforcements | `updated_at` + etag; dependent invalidation on change |
| **No versioning** | Users, Members, Invites, Organizations, Workspaces | `audit_logs` is the history |

## Section 3 — Publish flow (control plane → data plane)

1. Admin API mutates a config → transactionally writes `config_versions`, updates `current_version_id`, and inserts an `outbox_events` row in the same transaction.
2. A dispatcher (LISTEN/NOTIFY or poll) drains `outbox_events` → publishes `config:invalidate` to Redis pub/sub.
3. **Config Service** subscribes → purges its Redis + in-memory cache for that `(workspace, config_id)`.
4. **Data plane** also subscribes to the same channel → purges its local/Redis cache entries.

Safety net: every cached envelope has a short TTL (30–60s), so a missed pub/sub message self-heals. Updates propagate in <1s with the channel, ≤60s without.

**Cascade invalidation.** Tier-2 entities are referenced *by* Tier-1 entities, so a write to a Tier-2 entity fans out invalidation to its dependents:

- Provider credential/model-access change → invalidate every config referencing `@slug`.
- Guardrail version change → invalidate configs referencing that `guardrail_version_id`.
- Policy change → invalidate the keys/workspaces that policy is attached to.
- API key revoke/default-config change → invalidate the key's resolve entry (and stop serving it).

The publish fan-out is therefore a dependency graph, not a 1:1 write→invalidate mapping.

## Section 4 — Data plane config resolution & caching

New `configResolver` middleware (runs after `requestValidator`):

- `x-portkey-config` is a JSON object → inline mode (today's path, unchanged; fallback / no-control-plane mode).
- `x-portkey-config` is a string id/slug (`pc-***`) and/or `x-portkey-api-key` present → resolve via Config Service.
- `x-portkey-api-key` present with no config → resolve the key's attached `default_config_id` + policies.

Caching uses the existing `CacheService` backends (`getConfigCache()` already stubbed):

- L1: in-memory LRU (per isolate/worker). L2: Redis (shared). Keyed by `config:{ws}:{id}` / `key:{hash}` / `enforce:{ws}`.
- `etag`/version in the envelope enables conditional GETs.
- Negative caching for deleted/missing configs (short TTL).

**Security constraint:** the envelope carries decrypted provider credentials, so it may only live in L1/L2 (TLS+AUTH Redis, in-memory). The file cache backend is forbidden for config envelopes. Config Service ↔ data plane is authenticated (shared secret / mTLS) — never public.

## Section 5 — Auth & tenancy

- **Admin API** — JWT auth (`jose`). RBAC: org admin / workspace manager / member. SSO/OIDC/SCIM deferred; `organizations.auth_settings` shape reserved now.
- **Config Service** — internal-only, never public. Authenticated to the data plane via shared secret or mTLS. Receives the end-user's `x-portkey-api-key`, hashes it (`key_hash`), scopes everything to that key's workspace. Holds no admin credentials.
- **Data plane** — gains `x-portkey-api-key` support; key validation delegated to Config Service resolve. No config CRUD on the data plane.

User/member/role data is **never synced to the data plane** — it exists only in control-plane Postgres to authorize Admin API edits. The data plane's only identity concept is `api_keys`. Inbound IdP provisioning (SSO/OIDC/SCIM, Phase 6) writes into the control plane only; it also never touches the data plane.

## Section 6 — Policy enforcement (rate limits, budgets, circuit breakers)

Enforcement at the data-plane edge, Redis as shared state (data plane already has a Redis backend).

- **Rate limits** — envelope carries limit defs (rpm/tpm/daily-cost, window, action); Redis sliding-window/token-bucket counters scoped by `workspace`/`api_key`; over-limit → 429.
- **Budgets** — Redis counters with periodic flush to Postgres/ClickHouse; exhaustion blocks or alerts per policy.
- **Circuit breakers** — `cb_config` already in the data plane; lift open/closed state from per-instance to Redis (shared across edge nodes).

Fail-open: if Redis is down, policy enforcement allows requests and skips counting (never blocks traffic); config resolution falls back to cached envelope.

## Section 7 — Analytics & logs pipeline

The data plane already builds a `LogObject` per request via `LogsService`. Add an async, batched, best-effort exporter:

- Data plane → `POST /v1/ingest/logs` (batched, backoff, drops under backpressure).
- Ingestion → queue → ClickHouse for `request_logs`/analytics (cost, tokens, latency, cache-hit rate, error/status, feedback, users, metadata grouping, time-series).
- Usage counters aggregate from the same stream.
- Postgres stays for control metadata only. First self-hosted cut may land `request_logs` in Postgres with a documented migration path to ClickHouse.
- Existing Node-only surfaces (`/log/stream`, `logsService`) remain as local-debug view; the new exporter is the production path.

## Section 8 — Security & encryption

- Provider credentials/secrets encrypted at rest (KMS envelope per `organizations.encryption_settings`), stored as `secret_ref`/ciphertext. Plaintext only transiently inside the envelope.
- `api_keys` stored as `key_hash` + prefix; never recoverable.
- Config Service ↔ data plane: mTLS/shared-secret; TLS on Redis/Postgres links.
- Data plane keeps existing SSRF/custom-host hardening; envelopes inherit those guards.

## Section 9 — Phased build order

1. **Phase 0** — npm workspaces scaffold, `schema` package, migrations, Postgres + Redis infra, CI.
2. **Phase 1** — Providers + Configs + API Keys CRUD (Admin API), Config Service `resolve`/`get config`, data-plane `configResolver` (pull-through cache, inline fallback). *Unlocks "configs are stored and served."*
3. **Phase 2** — Publish/invalidation (outbox + pub/sub), config versioning, default-config-on-key.
4. **Phase 3** — Policies (rate limits + budgets) and shared circuit-breaker state via Redis.
5. **Phase 4** — Logs ingestion + analytics (cost/tokens/latency) + dashboards.
6. **Phase 5** — Prompts, Guardrails CRUD, Secret References, KMS envelope encryption.
7. **Phase 6** — Org/workspace management, users, roles, SSO/SCIM, audit logs, enforcements.

Each phase is independently shippable; Phases 0–2 form the vertical slice to prove out first.

## Open questions / deferred

- Message bus choice (Redis pub/sub first; outbox dispatcher may later move to a durable stream such as Redis Streams/Kafka/NATS).
- Analytics store: ClickHouse recommended; exact schema deferred to Phase 4.
- ORM/migration tool choice (e.g., Drizzle/Kysely/Prisma) — decided at Phase 0.
- Exact envelope wire format / versioning header — decided at Phase 1.
