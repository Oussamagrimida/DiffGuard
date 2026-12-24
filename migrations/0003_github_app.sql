-- GitHub App integration: installation metadata, repository connection
-- status, and browser-bound install state.
--
-- Existing rows are preserved. New columns have safe defaults so current
-- repository rows stay active.

ALTER TABLE github_installations ADD COLUMN account_id INTEGER;
ALTER TABLE github_installations ADD COLUMN account_login TEXT;
ALTER TABLE github_installations ADD COLUMN account_type TEXT;
ALTER TABLE github_installations ADD COLUMN repository_selection TEXT;
ALTER TABLE github_installations ADD COLUMN last_synced_at TEXT;
ALTER TABLE github_installations ADD COLUMN suspended_at TEXT;

ALTER TABLE repositories ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
-- active: connected to the workspace and selected in the GitHub App.
-- disconnected: selected in GitHub, but the user disconnected it in DiffGuard.
-- removed: no longer selected for the installation, or the installation went away.
ALTER TABLE repositories ADD COLUMN status TEXT NOT NULL DEFAULT 'active';

-- Short-lived, single-use install state. Only hashes are stored. The state is
-- bound to the signed-in user, the workspace and a browser cookie so a setup
-- callback cannot attach an installation to another workspace.
CREATE TABLE github_install_states (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_github_install_states_expires ON github_install_states(expires_at);
CREATE INDEX idx_repositories_installation ON repositories(installation_id);
