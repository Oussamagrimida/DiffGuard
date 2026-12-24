-- Phase 4: workspace switching, invitations and provider key confirmation.
--
-- Existing sessions, users, workspaces, memberships, repositories, reviews and
-- credentials are preserved. No table is rebuilt and no existing row is deleted.
--
-- sessions.workspace_id stores the workspace the browser last selected for a
-- session. NULL keeps the default behavior (the user's personal workspace).
ALTER TABLE sessions ADD COLUMN workspace_id TEXT;

-- provider_credentials stores metadata only, never a plaintext key. The NVIDIA
-- setup is a manual GitHub Actions secret; confirming it records who confirmed
-- and when, and that DiffGuard did not read or verify the secret value.
ALTER TABLE provider_credentials ADD COLUMN secret_name TEXT;
ALTER TABLE provider_credentials ADD COLUMN confirmed_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE provider_credentials ADD COLUMN confirmed_at TEXT;

-- Workspace invitations. Only the SHA-256 hash of the single-use token is
-- stored. Invitations expire and can be revoked. Email delivery is not built:
-- an owner or admin copies the one-time link and shares it directly.
CREATE TABLE workspace_invitations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT
);

CREATE INDEX idx_workspace_invitations_workspace ON workspace_invitations(workspace_id);
CREATE INDEX idx_workspace_invitations_email ON workspace_invitations(email);
CREATE INDEX idx_provider_credentials_provider ON provider_credentials(workspace_id, provider);
