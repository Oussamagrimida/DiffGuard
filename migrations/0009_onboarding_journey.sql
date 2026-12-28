-- Guided first-review onboarding state.
--
-- Stores the workspace-selected repository and explicit user confirmations
-- for steps DiffGuard cannot verify independently. No secret values are
-- stored here: only who confirmed, when, and for which repository.
--
-- Existing sessions, workspaces, repositories, credentials and review history
-- are preserved.

ALTER TABLE github_install_states ADD COLUMN return_to TEXT NOT NULL DEFAULT 'repositories';

CREATE TABLE workspace_onboarding_selections (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE onboarding_confirmations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL CHECK (step_key IN ('actions_secrets', 'workflow')),
  confirmed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (workspace_id, repository_id, step_key)
);

CREATE INDEX idx_onboarding_confirmations_workspace ON onboarding_confirmations(workspace_id);
CREATE INDEX idx_onboarding_confirmations_repository ON onboarding_confirmations(repository_id);
