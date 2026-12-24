-- Phase 3: Auto-Fix lifecycle and independent verification records.
--
-- Existing fix_attempts and verification_runs rows are preserved. The legacy
-- fix_attempts.status CHECK constraint stays valid; the new state column stores
-- the full lifecycle shown in the dashboard. verification_runs gains kind so
-- test execution and independent verification stay separate records.

ALTER TABLE fix_attempts ADD COLUMN state TEXT NOT NULL DEFAULT 'proposed';
ALTER TABLE fix_attempts ADD COLUMN started_at TEXT;
ALTER TABLE fix_attempts ADD COLUMN completed_at TEXT;
ALTER TABLE fix_attempts ADD COLUMN failure_reason TEXT;
ALTER TABLE fix_attempts ADD COLUMN rollback_status TEXT;
ALTER TABLE fix_attempts ADD COLUMN commit_url TEXT;
-- JSON array of stable Action finding references (finding-<16 hex>).
ALTER TABLE fix_attempts ADD COLUMN findings TEXT;

UPDATE fix_attempts
SET state = CASE status
    WHEN 'applied' THEN 'succeeded'
    WHEN 'failed' THEN 'failed'
    WHEN 'rejected' THEN 'rolled_back'
    ELSE 'running'
  END;

-- kind distinguishes a test/basic-validation run from the independent model
-- verification. Existing rows were test runs.
ALTER TABLE verification_runs ADD COLUMN kind TEXT NOT NULL DEFAULT 'test';
ALTER TABLE verification_runs ADD COLUMN failure_reason TEXT;
ALTER TABLE verification_runs ADD COLUMN timed_out INTEGER NOT NULL DEFAULT 0;
-- For kind = 'independent': 1 passed, 0 failed, NULL not evaluated.
ALTER TABLE verification_runs ADD COLUMN verified INTEGER;

-- One Auto-Fix summary per review: whether Auto-Fix was enabled, which findings
-- were eligible or excluded and why, and the final overall status.
CREATE TABLE review_autofixes (
  review_id TEXT PRIMARY KEY REFERENCES reviews(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN (
    'disabled', 'not_eligible', 'skipped', 'running',
    'succeeded', 'unverified', 'failed', 'rolled_back'
  )),
  max_attempts INTEGER,
  eligible_count INTEGER NOT NULL DEFAULT 0,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  exclusion_reasons TEXT,
  eligible_findings TEXT,
  excluded_findings TEXT,
  started_at TEXT,
  completed_at TEXT,
  failure_reason TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_review_autofixes_workspace ON review_autofixes(workspace_id);
CREATE INDEX idx_fix_attempts_workspace ON fix_attempts(workspace_id);
CREATE INDEX idx_verification_runs_workspace ON verification_runs(workspace_id);
CREATE INDEX idx_verification_runs_attempt_kind ON verification_runs(fix_attempt_id, kind);
