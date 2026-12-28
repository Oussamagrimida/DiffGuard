-- Repository synchronization and onboarding separation.
--
-- GitHub App access, workspace repository connection and synchronization
-- status are separate states. Existing rows are preserved and backfilled so
-- historical status values keep their meaning:
--   status = 'active'       -> access granted, connected
--   status = 'disconnected' -> access granted, disconnected from DiffGuard
--   status = 'removed'      -> access removed in GitHub (or installation gone)
--
-- The legacy repositories.status column stays in sync as a derived value so
-- existing queries and history remain valid.

ALTER TABLE repositories ADD COLUMN github_access TEXT NOT NULL DEFAULT 'granted';
ALTER TABLE repositories ADD COLUMN connection_state TEXT NOT NULL DEFAULT 'connected';
ALTER TABLE repositories ADD COLUMN github_removed_at TEXT;

UPDATE repositories SET connection_state = 'disconnected' WHERE status = 'disconnected';
UPDATE repositories SET github_access = 'removed', connection_state = 'disconnected'
 WHERE status = 'removed';

-- synchronization status for each installation
ALTER TABLE github_installations ADD COLUMN sync_state TEXT NOT NULL DEFAULT 'idle';
ALTER TABLE github_installations ADD COLUMN sync_error TEXT;

-- workspace_linked separates the workspace association from the GitHub App
-- installation access. A local disconnect sets workspace_linked = 0 and does
-- not claim that the App was uninstalled in GitHub.
ALTER TABLE github_installations ADD COLUMN workspace_linked INTEGER NOT NULL DEFAULT 1;

UPDATE github_installations
SET sync_state = CASE WHEN last_synced_at IS NOT NULL THEN 'synced' ELSE 'idle' END;

UPDATE github_installations SET workspace_linked = 0 WHERE status = 'removed';
