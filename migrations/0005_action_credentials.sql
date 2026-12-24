-- Phase 2 finalization: repository-scoped credentials for Action result ingestion.
--
-- The client generates each credential secret and sends it once to the server.
-- D1 stores only an AES-GCM ciphertext encrypted with the server-only
-- ACTION_RESULT_TOKEN master key. Plaintext credentials are never stored in D1
-- and are never returned by the API. One credential covers one repository.

CREATE TABLE action_credentials (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  secret_ciphertext TEXT NOT NULL,
  secret_iv TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  last_used_at TEXT
);

-- At most one active credential per repository. Rotation revokes the old row
-- and inserts a new row in one batch.
CREATE UNIQUE INDEX idx_action_credentials_active_repo
  ON action_credentials(repository_id) WHERE status = 'active';

CREATE INDEX idx_action_credentials_workspace ON action_credentials(workspace_id);
CREATE INDEX idx_action_credentials_repository ON action_credentials(repository_id);
