-- Phase 2: review result ingestion from the GitHub Action.
--
-- The existing CHECK constraint on reviews.status is kept so current rows and
-- queries stay valid. The new state column stores the full lifecycle the
-- dashboard shows: queued, running, completed or failed. reviews.status stays
-- 'pending' while a review is queued or running.
--
-- Existing rows are preserved and backfilled.

ALTER TABLE workflow_runs ADD COLUMN conclusion TEXT;
ALTER TABLE workflow_runs ADD COLUMN run_attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE workflow_runs ADD COLUMN workflow_name TEXT;
ALTER TABLE workflow_runs ADD COLUMN html_url TEXT;

ALTER TABLE reviews ADD COLUMN state TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE reviews ADD COLUMN error_message TEXT;
ALTER TABLE reviews ADD COLUMN updated_at TEXT;

UPDATE reviews
SET state = CASE status
    WHEN 'completed' THEN 'completed'
    WHEN 'failed' THEN 'failed'
    ELSE 'queued'
  END,
  updated_at = created_at;

-- One review per workflow run. NULL workflow_run_id rows (older data) are not
-- constrained. This backs idempotent Action ingestion.
CREATE UNIQUE INDEX idx_reviews_workflow_run ON reviews(workflow_run_id) WHERE workflow_run_id IS NOT NULL;
CREATE INDEX idx_reviews_workspace ON reviews(workspace_id);
CREATE INDEX idx_workflow_runs_workspace ON workflow_runs(workspace_id);

-- Action result deliveries are recorded to reject replays and duplicate work.
CREATE TABLE action_result_deliveries (
  delivery_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  review_id TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE INDEX idx_action_result_deliveries_received ON action_result_deliveries(received_at);

-- Findings gain category and the info severity. findings has no child tables,
-- so rebuilding it is safe and keeps every historical finding row.
CREATE TABLE findings_new (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  line INTEGER,
  category TEXT NOT NULL DEFAULT 'general',
  severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  title TEXT NOT NULL,
  rationale TEXT NOT NULL,
  impact TEXT,
  remediation TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO findings_new
  (id, workspace_id, review_id, path, line, category, severity, confidence, title, rationale, impact, remediation, status, created_at)
SELECT
  id, workspace_id, review_id, path, line, 'general', severity, confidence, title, rationale, impact, remediation, status, created_at
FROM findings;

DROP TABLE findings;
ALTER TABLE findings_new RENAME TO findings;

CREATE INDEX idx_findings_review ON findings(review_id);
CREATE INDEX idx_findings_workspace ON findings(workspace_id);
