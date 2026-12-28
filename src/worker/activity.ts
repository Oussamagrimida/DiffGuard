// Workspace activity metrics and lists derived from persisted D1 rows.
// Every value is workspace-scoped. Nothing is estimated or fabricated.

export const ACTIVITY_RANGE_DAYS = 30

export type ActivityBucket = {
  reviewsStarted: number
  reviewsCompleted: number
  reviewsFailed: number
  reviewsActive: number
  autofixAttempts: number
  fixesSucceeded: number
  fixesFailed: number
  fixesUnverified: number
  fixesRolledBack: number
  fixesRunning: number
  independentVerificationPassed: number
  independentVerificationFailed: number
  independentVerificationUnavailable: number
  testRunsPassed: number
  testRunsFailed: number
  testRunsError: number
}

export type WorkspaceActivity = {
  generatedAt: string
  range: { days: number; from: string; to: string }
  last30Days: ActivityBucket
  allTime: ActivityBucket
  currentlyConnectedRepositories: number
  activeActionCredentials: number
}

async function count(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const row = await db
    .prepare(sql)
    .bind(...params)
    .first<{ n: number | string }>()
  return Number(row?.n ?? 0) || 0
}

// created_at rows can use SQLite CURRENT_TIMESTAMP ('YYYY-MM-DD HH:MM:SS') or
// ISO strings. Normalize the separator before comparing with the cutoff.
const NORMALIZED_CREATED = "replace(COALESCE(created_at, ''), 'T', ' ')"

async function bucket(db: D1Database, workspaceId: string, cutoff: string | null): Promise<ActivityBucket> {
  const reviewWhere = cutoff ? 'workspace_id = ? AND ' + NORMALIZED_CREATED + ' >= ?' : 'workspace_id = ?'
  const reviewParams = cutoff ? [workspaceId, cutoff] : [workspaceId]

  const attemptWhere = cutoff ? 'workspace_id = ? AND ' + NORMALIZED_CREATED + ' >= ?' : 'workspace_id = ?'
  const verificationWhere = cutoff ? 'workspace_id = ? AND ' + NORMALIZED_CREATED + ' >= ?' : 'workspace_id = ?'
  const effectiveState = `CASE
    WHEN state IS NULL OR state = 'proposed' THEN
      CASE status
        WHEN 'applied' THEN 'succeeded'
        WHEN 'failed' THEN 'failed'
        WHEN 'rejected' THEN 'rolled_back'
        ELSE 'running'
      END
    ELSE state
  END`

  const [
    reviewsStarted,
    reviewsCompleted,
    reviewsFailed,
    reviewsActive,
    autofixAttempts,
    fixesSucceeded,
    fixesFailed,
    fixesUnverified,
    fixesRolledBack,
    fixesRunning,
    ivPassed,
    ivFailed,
    ivUnavailable,
    testPassed,
    testFailed,
    testError,
  ] = await Promise.all([
    count(db, `SELECT COUNT(*) AS n FROM reviews WHERE ${reviewWhere}`, ...reviewParams),
    count(db, `SELECT COUNT(*) AS n FROM reviews WHERE ${reviewWhere} AND status = 'completed'`, ...reviewParams),
    count(db, `SELECT COUNT(*) AS n FROM reviews WHERE ${reviewWhere} AND status = 'failed'`, ...reviewParams),
    count(db, `SELECT COUNT(*) AS n FROM reviews WHERE ${reviewWhere} AND status = 'pending'`, ...reviewParams),
    count(db, `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere}`, ...reviewParams),
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere} AND (${effectiveState}) = 'succeeded'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere} AND (${effectiveState}) = 'failed'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere} AND (${effectiveState}) = 'unverified'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere} AND (${effectiveState}) = 'rolled_back'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts WHERE ${attemptWhere} AND (${effectiveState}) = 'running'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind = 'independent' AND status = 'passed'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind = 'independent' AND status = 'failed'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind = 'independent' AND status = 'error'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind <> 'independent' AND status = 'passed'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind <> 'independent' AND status = 'failed'`,
      ...reviewParams,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM verification_runs WHERE ${verificationWhere} AND kind <> 'independent' AND status = 'error'`,
      ...reviewParams,
    ),
  ])

  return {
    reviewsStarted,
    reviewsCompleted,
    reviewsFailed,
    reviewsActive,
    autofixAttempts,
    fixesSucceeded,
    fixesFailed,
    fixesUnverified,
    fixesRolledBack,
    fixesRunning,
    independentVerificationPassed: ivPassed,
    independentVerificationFailed: ivFailed,
    independentVerificationUnavailable: ivUnavailable,
    testRunsPassed: testPassed,
    testRunsFailed: testFailed,
    testRunsError: testError,
  }
}

export async function getWorkspaceActivity(
  db: D1Database,
  workspaceId: string,
  now = new Date(),
): Promise<WorkspaceActivity> {
  const from = new Date(now.getTime() - ACTIVITY_RANGE_DAYS * 24 * 60 * 60 * 1000)
  const cutoff = from.toISOString().slice(0, 19).replace('T', ' ')
  const [last30Days, allTime, connectedRepositories, activeCredentials] = await Promise.all([
    bucket(db, workspaceId, cutoff),
    bucket(db, workspaceId, null),
    count(
      db,
      `SELECT COUNT(*) AS n FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.workspace_id = ? AND r.status = 'active'
         AND i.workspace_linked = 1 AND i.status <> 'removed'`,
      workspaceId,
    ),
    count(
      db,
      `SELECT COUNT(*) AS n FROM action_credentials c
       JOIN repositories r ON r.id = c.repository_id
       JOIN github_installations i ON i.id = r.installation_id
       WHERE c.workspace_id = ? AND c.status = 'active' AND r.workspace_id = ? AND r.status = 'active'
         AND i.workspace_linked = 1 AND i.status <> 'removed'`,
      workspaceId,
      workspaceId,
    ),
  ])
  return {
    generatedAt: now.toISOString(),
    range: { days: ACTIVITY_RANGE_DAYS, from: from.toISOString(), to: now.toISOString() },
    last30Days,
    allTime,
    currentlyConnectedRepositories: connectedRepositories,
    activeActionCredentials: activeCredentials,
  }
}

// --- Activity list routes ---------------------------------------------------

const ATTEMPT_STATE_SQL = `CASE
  WHEN fa.state IS NULL OR fa.state = 'proposed' THEN
    CASE fa.status
      WHEN 'applied' THEN 'succeeded'
      WHEN 'failed' THEN 'failed'
      WHEN 'rejected' THEN 'rolled_back'
      ELSE 'running'
    END
  ELSE fa.state
END`

export type WorkspaceAutofixItem = {
  reviewId: string
  reviewStatus: string
  attemptNumber: number
  status: string
  commitSha: string | null
  commitUrl: string | null
  changedFiles: string[]
  rollbackStatus: string | null
  failureReason: string | null
  startedAt: string | null
  completedAt: string | null
  createdAt: string
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

function parseStringArray(value: string | null): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export async function listWorkspaceAutofixAttempts(
  db: D1Database,
  workspaceId: string,
  limit = 50,
): Promise<WorkspaceAutofixItem[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit) || 50))
  const rows = await db
    .prepare(
      `SELECT fa.review_id, fa.attempt_number, fa.commit_sha, fa.commit_url, fa.changed_files,
              fa.rollback_status, fa.failure_reason, fa.started_at, fa.completed_at, fa.created_at,
              (${ATTEMPT_STATE_SQL}) AS attempt_state,
              ra.status AS review_autofix_status,
              r.status AS review_db_status, r.state AS review_state,
              pr.number AS pr_number, pr.title AS pr_title,
              repo.owner AS repo_owner, repo.name AS repo_name
       FROM fix_attempts fa
       JOIN reviews r ON r.id = fa.review_id AND r.workspace_id = fa.workspace_id
       LEFT JOIN review_autofixes ra ON ra.review_id = fa.review_id AND ra.workspace_id = fa.workspace_id
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       WHERE fa.workspace_id = ?
       ORDER BY fa.created_at DESC, fa.attempt_number DESC
       LIMIT ?`,
    )
    .bind(workspaceId, safeLimit)
    .all<{
      review_id: string
      attempt_number: number
      commit_sha: string | null
      commit_url: string | null
      changed_files: string | null
      rollback_status: string | null
      failure_reason: string | null
      started_at: string | null
      completed_at: string | null
      created_at: string
      attempt_state: string
      review_autofix_status: string | null
      review_db_status: string
      review_state: string | null
      pr_number: number
      pr_title: string
      repo_owner: string
      repo_name: string
    }>()
  return (rows.results ?? []).map((row) => ({
    reviewId: row.review_id,
    reviewStatus: row.review_autofix_status ?? 'unknown',
    attemptNumber: row.attempt_number,
    status: row.attempt_state,
    commitSha: row.commit_sha,
    commitUrl: row.commit_url,
    changedFiles: parseStringArray(row.changed_files),
    rollbackStatus: row.rollback_status,
    failureReason: row.failure_reason,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    pullRequest: { number: row.pr_number, title: row.pr_title },
    repository: { owner: row.repo_owner, name: row.repo_name },
  }))
}

export type WorkspaceVerificationItem = {
  id: string
  kind: 'test' | 'basic_validation' | 'independent'
  status: string
  command: string
  exitCode: number | null
  timedOut: boolean
  verified: boolean | null
  failureReason: string | null
  createdAt: string
  reviewId: string
  attemptNumber: number | null
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

export async function listWorkspaceVerificationRuns(
  db: D1Database,
  workspaceId: string,
  limit = 100,
): Promise<WorkspaceVerificationItem[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit) || 100))
  const rows = await db
    .prepare(
      `SELECT vr.id, vr.kind, vr.status, vr.command, vr.exit_code, vr.timed_out, vr.verified,
              vr.failure_reason, vr.created_at,
              fa.attempt_number, fa.review_id,
              pr.number AS pr_number, pr.title AS pr_title,
              repo.owner AS repo_owner, repo.name AS repo_name
       FROM verification_runs vr
       JOIN fix_attempts fa ON fa.id = vr.fix_attempt_id AND fa.workspace_id = vr.workspace_id
       JOIN reviews r ON r.id = fa.review_id AND r.workspace_id = vr.workspace_id
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       WHERE vr.workspace_id = ?
       ORDER BY vr.created_at DESC
       LIMIT ?`,
    )
    .bind(workspaceId, safeLimit)
    .all<{
      id: string
      kind: string | null
      status: string
      command: string
      exit_code: number | null
      timed_out: number | null
      verified: number | null
      failure_reason: string | null
      created_at: string
      attempt_number: number | null
      review_id: string
      pr_number: number
      pr_title: string
      repo_owner: string
      repo_name: string
    }>()
  return (rows.results ?? []).map((row) => {
    const kind: WorkspaceVerificationItem['kind'] =
      row.kind === 'independent'
        ? 'independent'
        : row.command === 'basic deterministic syntax validation'
          ? 'basic_validation'
          : 'test'
    return {
      id: row.id,
      kind,
      status: row.status,
      command: row.command,
      exitCode: row.exit_code,
      timedOut: Boolean(row.timed_out),
      verified: row.verified === null || row.verified === undefined ? null : Boolean(row.verified),
      failureReason: row.failure_reason,
      createdAt: row.created_at,
      reviewId: row.review_id,
      attemptNumber: row.attempt_number,
      pullRequest: { number: row.pr_number, title: row.pr_title },
      repository: { owner: row.repo_owner, name: row.repo_name },
    }
  })
}
