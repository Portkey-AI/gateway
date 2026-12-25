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
