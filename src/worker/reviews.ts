// Workspace-scoped review queries for the dashboard. Every query filters by
// the workspace resolved from the caller's membership.

import { reconcileStaleReviews } from './reviewReconciliation'

export type ReviewState = 'queued' | 'running' | 'completed' | 'failed'

export type ReviewWorkflow = {
  id: string
  runId: number
  attempt: number
  name: string | null
  status: string
  conclusion: string | null
  url: string | null
}

export type ReviewPullRequest = {
  id: string
  number: number
  title: string
  state: string
  url: string
}

export type ReviewRepository = {
  id: string
  owner: string
  name: string
}

export type ReviewListItem = {
  id: string
  state: ReviewState
  headSha: string
  summary: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  pullRequest: ReviewPullRequest
  repository: ReviewRepository
  workflowRun: ReviewWorkflow | null
  findingsCount: number
  severityCounts: { critical: number; high: number; medium: number; low: number; info: number }
}

export type ReviewFinding = {
  id: string
  path: string
  line: number | null
  category: string
  severity: string
  confidence: number
  title: string
  rationale: string
  impact: string | null
  remediation: string | null
  status: string
  createdAt: string
}

export type ReviewAutofixFinding = {
  key: string | null
  path: string | null
  line: number | null
  category: string | null
  severity: string | null
  confidence: number | null
  reason: string | null
}

export type ReviewAutofixTest = {
  kind: string
  command: string | null
  status: string
  exitCode: number | null
  timedOut: boolean
  output: string | null
  failureReason: string | null
}

export type ReviewAutofixVerification = {
  status: 'not_performed' | 'passed' | 'failed' | 'unavailable'
  verified: boolean | null
  failureReason: string | null
}

export type ReviewAutofixAttempt = {
  attemptNumber: number
  status: string
  findingKeys: string[]
  changedFiles: string[]
  commitSha: string | null
  commitUrl: string | null
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
  rollbackStatus: string | null
  test: ReviewAutofixTest | null
  verification: ReviewAutofixVerification | null
}

export type ReviewAutofixSummary = {
  committed: boolean
  commitSha: string | null
  commitUrl: string | null
  testsPassed: boolean
  independentVerification: 'not_performed' | 'passed' | 'failed' | 'unavailable'
  verified: boolean
  strongestEvidence:
    | 'independent_verification'
    | 'tests_passed'
    | 'fix_committed'
    | 'fix_attempted'
    | 'verification_failed'
    | 'none'
}

export type ReviewAutofix = {
  enabled: boolean
  status: string
  maxAttempts: number | null
  eligibleCount: number
  excludedCount: number
  exclusionReasons: Record<string, number>
  eligibleFindings: ReviewAutofixFinding[]
  excludedFindings: ReviewAutofixFinding[]
  attempts: ReviewAutofixAttempt[]
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
  summary: ReviewAutofixSummary
}

export type ReviewDetail = ReviewListItem & {
  findings: ReviewFinding[]
  autofix?: ReviewAutofix | null
}

const STATE_EXPRESSION = `CASE
  WHEN r.status = 'completed' THEN 'completed'
  WHEN r.status = 'failed' THEN 'failed'
  WHEN r.state IN ('queued', 'running') THEN r.state
  ELSE 'queued'
END`

const REVIEW_SELECT = `SELECT
  r.id, r.head_sha, r.summary, r.error_message, r.created_at, r.updated_at,
  ${STATE_EXPRESSION} AS review_state,
  pr.id AS pr_id, pr.number AS pr_number, pr.title AS pr_title, pr.status AS pr_status,
  repo.id AS repo_id, repo.owner AS repo_owner, repo.name AS repo_name,
  wr.id AS workflow_id, wr.run_id AS workflow_run_id, wr.run_attempt AS workflow_attempt,
  wr.workflow_name AS workflow_name, wr.status AS workflow_status,
  wr.conclusion AS workflow_conclusion, wr.html_url AS workflow_url,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id) AS findings_count,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id AND f.severity = 'critical') AS critical_count,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id AND f.severity = 'high') AS high_count,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id AND f.severity = 'medium') AS medium_count,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id AND f.severity = 'low') AS low_count,
  (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id AND f.severity = 'info') AS info_count
FROM reviews r
JOIN pull_requests pr ON pr.id = r.pull_request_id
JOIN repositories repo ON repo.id = pr.repository_id
LEFT JOIN workflow_runs wr ON wr.id = r.workflow_run_id`

type ReviewRow = {
  id: string
  head_sha: string
  summary: string | null
  error_message: string | null
  created_at: string
  updated_at: string | null
  review_state: string
  pr_id: string
  pr_number: number
  pr_title: string
  pr_status: string
  repo_id: string
  repo_owner: string
  repo_name: string
  workflow_id: string | null
  workflow_run_id: number | null
  workflow_attempt: number | null
  workflow_name: string | null
  workflow_status: string | null
  workflow_conclusion: string | null
  workflow_url: string | null
  findings_count: number | string
  critical_count: number | string
  high_count: number | string
  medium_count: number | string
  low_count: number | string
  info_count: number | string
}

type FindingRow = {
  id: string
  path: string
  line: number | null
  category: string | null
  severity: string
  confidence: number
  title: string
  rationale: string
  impact: string | null
  remediation: string | null
  status: string
  created_at: string
}

function normalizeState(value: string): ReviewState {
  if (value === 'completed' || value === 'failed' || value === 'running' || value === 'queued') return value
  return 'queued'
}

function mapReviewRow(row: ReviewRow): ReviewListItem {
  const state = normalizeState(row.review_state)
  return {
    id: row.id,
    state,
    headSha: row.head_sha,
    summary: row.summary,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
    pullRequest: {
      id: row.pr_id,
      number: row.pr_number,
      title: row.pr_title,
      state: row.pr_status,
      url: `https://github.com/${row.repo_owner}/${row.repo_name}/pull/${row.pr_number}`,
    },
    repository: { id: row.repo_id, owner: row.repo_owner, name: row.repo_name },
    workflowRun: row.workflow_id
      ? {
          id: row.workflow_id,
          runId: Number(row.workflow_run_id),
          attempt: Number(row.workflow_attempt ?? 1),
          name: row.workflow_name,
          status: row.workflow_status ?? 'completed',
          conclusion: row.workflow_conclusion,
          url:
            row.workflow_url ??
            `https://github.com/${row.repo_owner}/${row.repo_name}/actions/runs/${row.workflow_run_id}`,
        }
      : null,
    findingsCount: Number(row.findings_count) || 0,
    severityCounts: {
      critical: Number(row.critical_count) || 0,
      high: Number(row.high_count) || 0,
      medium: Number(row.medium_count) || 0,
      low: Number(row.low_count) || 0,
      info: Number(row.info_count) || 0,
    },
  }
}

export async function listWorkspaceReviews(
  db: D1Database,
  workspaceId: string,
  limit = 50,
): Promise<ReviewListItem[]> {
  await reconcileStaleReviews(db, workspaceId)
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit) || 50))
  const rows = await db
    .prepare(
      `${REVIEW_SELECT}
       WHERE r.workspace_id = ?
       ORDER BY COALESCE(r.updated_at, r.created_at) DESC, r.created_at DESC
       LIMIT ?`,
    )
    .bind(workspaceId, safeLimit)
    .all<ReviewRow>()
  return (rows.results ?? []).map(mapReviewRow)
}

export async function getWorkspaceReview(
  db: D1Database,
  workspaceId: string,
  reviewId: string,
): Promise<ReviewDetail | null> {
  await reconcileStaleReviews(db, workspaceId)
  const row = await db
    .prepare(`${REVIEW_SELECT} WHERE r.workspace_id = ? AND r.id = ?`)
    .bind(workspaceId, reviewId)
    .first<ReviewRow>()
  if (!row) return null
  const findingsResult = await db
    .prepare(
      `SELECT id, path, line, category, severity, confidence, title, rationale, impact, remediation, status, created_at
       FROM findings
       WHERE workspace_id = ? AND review_id = ?
       ORDER BY CASE severity
                  WHEN 'critical' THEN 0
                  WHEN 'high' THEN 1
                  WHEN 'medium' THEN 2
                  WHEN 'low' THEN 3
                  WHEN 'info' THEN 4
                  ELSE 5
                END, path ASC, COALESCE(line, 0) ASC, created_at ASC`,
    )
    .bind(workspaceId, reviewId)
    .all<FindingRow>()
  const autofix = await getReviewAutofix(db, workspaceId, reviewId)
  return {
    ...mapReviewRow(row),
    findings: (findingsResult.results ?? []).map((finding) => ({
      id: finding.id,
      path: finding.path,
      line: finding.line,
      category: finding.category ?? 'general',
      severity: finding.severity,
      confidence: finding.confidence,
      title: finding.title,
      rationale: finding.rationale,
      impact: finding.impact,
      remediation: finding.remediation,
      status: finding.status,
      createdAt: finding.created_at,
    })),
    autofix,
  }
}

type AutofixSummaryRow = {
  review_id: string
  workspace_id: string
  enabled: number
  status: string
  max_attempts: number | null
  eligible_count: number
  excluded_count: number
  exclusion_reasons: string | null
  eligible_findings: string | null
  excluded_findings: string | null
  started_at: string | null
  completed_at: string | null
  failure_reason: string | null
}

type AutofixAttemptRow = {
  id: string
  attempt_number: number
  status: string
  state: string | null
  commit_sha: string | null
  commit_url: string | null
  changed_files: string | null
  findings: string | null
  started_at: string | null
  completed_at: string | null
  failure_reason: string | null
  rollback_status: string | null
}

type AutofixVerificationRow = {
  id: string
  fix_attempt_id: string
  kind: string | null
  command: string
  exit_code: number | null
  status: string
  evidence: string | null
  failure_reason: string | null
  timed_out: number | null
  verified: number | null
}

function parseJsonArray<T>(value: string | null): T[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function parseJsonObject(value: string | null): Record<string, number> {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, number> = {}
    for (const [key, count] of Object.entries(parsed)) {
      if (typeof count === 'number' && Number.isFinite(count)) result[key] = count
    }
    return result
  } catch {
    return {}
  }
}

function mapAttemptState(state: string | null, legacyStatus: string): string {
  if (state && state !== 'proposed') return state
  if (legacyStatus === 'applied') return 'succeeded'
  if (legacyStatus === 'failed') return 'failed'
  if (legacyStatus === 'rejected') return 'rolled_back'
  return 'running'
}

function mapIndependentVerification(row: AutofixVerificationRow | undefined): ReviewAutofixVerification | null {
  if (!row) return null
  const status: ReviewAutofixVerification['status'] =
    row.status === 'passed'
      ? 'passed'
      : row.status === 'failed'
        ? 'failed'
        : row.status === 'error'
          ? 'unavailable'
          : 'not_performed'
  return {
    status,
    verified: row.verified === null || row.verified === undefined ? null : Boolean(row.verified),
    failureReason: row.failure_reason ?? null,
  }
}

async function getReviewAutofix(db: D1Database, workspaceId: string, reviewId: string): Promise<ReviewAutofix | null> {
  const summaryRow = await db
    .prepare('SELECT * FROM review_autofixes WHERE workspace_id = ? AND review_id = ?')
    .bind(workspaceId, reviewId)
    .first<AutofixSummaryRow>()
  if (!summaryRow) return null
  const attemptsResult = await db
    .prepare('SELECT * FROM fix_attempts WHERE workspace_id = ? AND review_id = ? ORDER BY attempt_number ASC')
    .bind(workspaceId, reviewId)
    .all<AutofixAttemptRow>()
  const attemptRows = attemptsResult.results ?? []
  const verificationRows = await db
    .prepare(
      `SELECT vr.* FROM verification_runs vr
       JOIN fix_attempts fa ON fa.id = vr.fix_attempt_id
       WHERE fa.workspace_id = ? AND fa.review_id = ?`,
    )
    .bind(workspaceId, reviewId)
    .all<AutofixVerificationRow>()
  const byAttempt = new Map<string, { test?: AutofixVerificationRow; independent?: AutofixVerificationRow }>()
  for (const row of verificationRows.results ?? []) {
    const entry = byAttempt.get(row.fix_attempt_id) ?? {}
    if (row.kind === 'independent') entry.independent = row
    else entry.test = row
    byAttempt.set(row.fix_attempt_id, entry)
  }
  const attempts: ReviewAutofixAttempt[] = attemptRows.map((attempt) => {
    const rows = byAttempt.get(attempt.id) ?? {}
    const testRow = rows.test
    return {
      attemptNumber: attempt.attempt_number,
      status: mapAttemptState(attempt.state, attempt.status),
      findingKeys: parseJsonArray<string>(attempt.findings),
      changedFiles: parseJsonArray<string>(attempt.changed_files),
      commitSha: attempt.commit_sha,
      commitUrl: attempt.commit_url,
      startedAt: attempt.started_at,
      completedAt: attempt.completed_at,
      failureReason: attempt.failure_reason,
      rollbackStatus: attempt.rollback_status,
      test: testRow
        ? {
            kind: testRow.command === 'basic deterministic syntax validation' ? 'basic_validation' : 'test',
            command: testRow.command,
            status: testRow.status,
            exitCode: testRow.exit_code,
            timedOut: Boolean(testRow.timed_out),
            output: testRow.evidence,
            failureReason: testRow.failure_reason,
          }
        : null,
      verification: mapIndependentVerification(rows.independent),
    }
  })
  const committedAttempt = attempts.find((attempt) => attempt.commitSha !== null) ?? null
  const latestAttempt = attempts[attempts.length - 1] ?? null
  const focus = committedAttempt ?? latestAttempt
  const independentVerification = focus?.verification?.status ?? 'not_performed'
  const testsPassed = focus?.test?.status === 'passed'
  const committed = Boolean(committedAttempt?.commitSha)
  const verified = committed && committedAttempt?.status === 'succeeded' && independentVerification === 'passed'
  let strongestEvidence: ReviewAutofixSummary['strongestEvidence'] = 'none'
  if (verified) strongestEvidence = 'independent_verification'
  else if (independentVerification === 'failed' || independentVerification === 'unavailable') {
    strongestEvidence = 'verification_failed'
  } else if (committed && testsPassed) strongestEvidence = 'tests_passed'
  else if (committed) strongestEvidence = 'fix_committed'
  else if (attempts.length > 0 || summaryRow.status === 'running') {
    strongestEvidence = 'fix_attempted'
  }
  return {
    enabled: Boolean(summaryRow.enabled),
    status: summaryRow.status,
    maxAttempts: summaryRow.max_attempts,
    eligibleCount: summaryRow.eligible_count,
    excludedCount: summaryRow.excluded_count,
    exclusionReasons: parseJsonObject(summaryRow.exclusion_reasons),
    eligibleFindings: parseJsonArray<ReviewAutofixFinding>(summaryRow.eligible_findings),
    excludedFindings: parseJsonArray<ReviewAutofixFinding>(summaryRow.excluded_findings),
    attempts,
    startedAt: summaryRow.started_at,
    completedAt: summaryRow.completed_at,
    failureReason: summaryRow.failure_reason,
    summary: {
      committed,
      commitSha: committedAttempt?.commitSha ?? null,
      commitUrl: committedAttempt?.commitUrl ?? null,
      testsPassed,
      independentVerification,
      verified,
      strongestEvidence,
    },
  }
}
