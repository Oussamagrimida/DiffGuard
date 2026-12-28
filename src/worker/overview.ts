// Workspace overview data. Every value comes from D1 rows that belong to the
// workspace. Empty workspaces return zeros and empty lists; nothing is faked.
// Onboarding is a separate page and is not duplicated here.

import { getWorkspaceActivity, type WorkspaceActivity } from './activity'
import { getActiveCredentialMetadataForRepositories } from './actionCredentials'
import {
  getRepositoryActivityCounts,
  mapRepository,
  type ApiRepository,
  type RepositoryRow,
} from './installations'
import { reconcileStaleReviews } from './reviewReconciliation'
import type { Env } from './types'

export type RecentReview = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  summary: string | null
  errorMessage: string | null
  createdAt: string
  pullRequest: { number: number; title: string; state: string; url: string }
  repository: { owner: string; name: string }
  findingsCount: number
}

export type SeverityCounts = { critical: number; high: number; medium: number; low: number; info: number }

export type AutofixOutcomes = {
  total: number
  succeeded: number
  unverified: number
  failed: number
  rolledBack: number
  running: number
}

export type PullRequestStatusCounts = { open: number; closed: number; merged: number; total: number }

export type AttentionItem = {
  id: string
  kind: 'review' | 'autofix' | 'verification'
  title: string
  detail: string
  status: string
  href: string
  repository: { owner: string; name: string }
  pullRequest: { number: number; title: string }
  createdAt: string
}

export type WorkspaceOverview = {
  stats: {
    connectedRepositories: number
    activeInstallations: number
    totalReviews: number
    openFindings: number
    // Independent verification only. Tests are counted separately in activity.
    // pending counts running attempts without a final independent verification.
    // unavailable counts independent verification runs that errored.
    verification: { verified: number; failed: number; unavailable: number; pending: number }
  }
  findingsBySeverity: SeverityCounts
  openFindingsBySeverity: SeverityCounts
  autofixOutcomes: AutofixOutcomes
  pullRequests: PullRequestStatusCounts
  attention: AttentionItem[]
  repositories: ApiRepository[]
  recentReviews: RecentReview[]
  activity: WorkspaceActivity
}

async function count(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const row = await db
    .prepare(sql)
    .bind(...params)
    .first<{ n: number | string }>()
  return Number(row?.n ?? 0) || 0
}

// Legacy rows use status. state is authoritative for new rows; 'proposed' with
// a legacy status maps to the effective Phase 3 state.
const EFFECTIVE_ATTEMPT_STATE = `CASE
  WHEN state IS NULL OR state = 'proposed' THEN
    CASE status
      WHEN 'applied' THEN 'succeeded'
      WHEN 'failed' THEN 'failed'
      WHEN 'rejected' THEN 'rolled_back'
      ELSE 'running'
    END
  ELSE state
END`

const EFFECTIVE_ATTEMPT_STATE_FA = `CASE
  WHEN fa.state IS NULL OR fa.state = 'proposed' THEN
    CASE fa.status
      WHEN 'applied' THEN 'succeeded'
      WHEN 'failed' THEN 'failed'
      WHEN 'rejected' THEN 'rolled_back'
      ELSE 'running'
    END
  ELSE fa.state
END`

const ZERO_SEVERITIES: SeverityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }

export async function getWorkspaceOverview(
  db: D1Database,
  workspaceId: string,
  _options: {
    env?: Env | { GITHUB_APP_SLUG?: string; GITHUB_APP_ID?: string; GITHUB_APP_PRIVATE_KEY?: string; GITHUB_WEBHOOK_SECRET?: string }
    workspace?: { id: string; name: string; type: string; role: string }
  } = {},
): Promise<WorkspaceOverview> {
  await reconcileStaleReviews(db, workspaceId)
  const repoRows = await db
    .prepare(
      `SELECT r.* FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.workspace_id = ? AND i.workspace_id = ? AND i.workspace_linked = 1 AND i.status <> 'removed'
         AND r.status = 'active'
       ORDER BY r.owner, r.name`,
    )
    .bind(workspaceId, workspaceId)
    .all<RepositoryRow>()

  const reviews = await db
    .prepare(
      `SELECT r.id, r.summary, r.error_message, r.created_at,
              CASE
                WHEN r.status = 'completed' THEN 'completed'
                WHEN r.status = 'failed' THEN 'failed'
                WHEN r.state IN ('queued', 'running') THEN r.state
                ELSE 'queued'
              END AS review_state,
              pr.number AS pr_number, pr.title AS pr_title, pr.status AS pr_status,
              repo.owner AS repo_owner, repo.name AS repo_name,
              (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id) AS findings_count
       FROM reviews r
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       WHERE r.workspace_id = ?
       ORDER BY COALESCE(r.updated_at, r.created_at) DESC, r.created_at DESC
       LIMIT 10`,
    )
    .bind(workspaceId)
    .all<{
      id: string
      review_state: RecentReview['status']
      summary: string | null
      error_message: string | null
      created_at: string
      pr_number: number
      pr_title: string
      pr_status: string
      repo_owner: string
      repo_name: string
      findings_count: number | string
    }>()

  const [
    totalReviews,
    openFindings,
    verified,
    failed,
    unavailable,
    pending,
    severityRow,
    autofixRow,
    prStatusRow,
    autofixAttentionRows,
    verificationAttentionRows,
    credentials,
    activityCounts,
  ] = await Promise.all([
    count(db, 'SELECT COUNT(*) AS n FROM reviews WHERE workspace_id = ?', workspaceId),
    count(db, "SELECT COUNT(*) AS n FROM findings WHERE workspace_id = ? AND status = 'open'", workspaceId),
    // Verification statistics count only independent verification, never the
    // test command result. A passed test is not independent verification.
    count(
      db,
      "SELECT COUNT(*) AS n FROM verification_runs WHERE workspace_id = ? AND kind = 'independent' AND status = 'passed'",
      workspaceId,
    ),
    count(
      db,
      "SELECT COUNT(*) AS n FROM verification_runs WHERE workspace_id = ? AND kind = 'independent' AND status = 'failed'",
      workspaceId,
    ),
    // error means the independent verification could not be completed.
    count(
      db,
      "SELECT COUNT(*) AS n FROM verification_runs WHERE workspace_id = ? AND kind = 'independent' AND status = 'error'",
      workspaceId,
    ),
    // Pending means a non-terminal (running/proposed) attempt that has no
    // final independent verification yet. Terminal attempts (succeeded,
    // unverified, failed, rolled_back) are never counted as pending.
    count(
      db,
      `SELECT COUNT(*) AS n FROM fix_attempts fa
       WHERE fa.workspace_id = ?
         AND (${EFFECTIVE_ATTEMPT_STATE}) = 'running'
         AND NOT EXISTS (
           SELECT 1 FROM verification_runs vr
           WHERE vr.fix_attempt_id = fa.id
             AND vr.workspace_id = fa.workspace_id
             AND vr.kind = 'independent'
             AND vr.status IN ('passed', 'failed', 'error')
         )`,
      workspaceId,
    ),
    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END), 0) AS critical,
           COALESCE(SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END), 0) AS high,
           COALESCE(SUM(CASE WHEN severity = 'medium' THEN 1 ELSE 0 END), 0) AS medium,
           COALESCE(SUM(CASE WHEN severity = 'low' THEN 1 ELSE 0 END), 0) AS low,
           COALESCE(SUM(CASE WHEN severity = 'info' THEN 1 ELSE 0 END), 0) AS info,
           COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'critical' THEN 1 ELSE 0 END), 0) AS open_critical,
           COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'high' THEN 1 ELSE 0 END), 0) AS open_high,
           COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'medium' THEN 1 ELSE 0 END), 0) AS open_medium,
           COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'low' THEN 1 ELSE 0 END), 0) AS open_low,
           COALESCE(SUM(CASE WHEN status = 'open' AND severity = 'info' THEN 1 ELSE 0 END), 0) AS open_info
         FROM findings
         WHERE workspace_id = ?`,
      )
      .bind(workspaceId)
      .first<Record<string, number | string>>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN (${EFFECTIVE_ATTEMPT_STATE}) = 'succeeded' THEN 1 ELSE 0 END), 0) AS succeeded,
           COALESCE(SUM(CASE WHEN (${EFFECTIVE_ATTEMPT_STATE}) = 'unverified' THEN 1 ELSE 0 END), 0) AS unverified,
           COALESCE(SUM(CASE WHEN (${EFFECTIVE_ATTEMPT_STATE}) = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
           COALESCE(SUM(CASE WHEN (${EFFECTIVE_ATTEMPT_STATE}) = 'rolled_back' THEN 1 ELSE 0 END), 0) AS rolled_back,
           COALESCE(SUM(CASE WHEN (${EFFECTIVE_ATTEMPT_STATE}) = 'running' THEN 1 ELSE 0 END), 0) AS running
         FROM fix_attempts
         WHERE workspace_id = ?`,
      )
      .bind(workspaceId)
      .first<Record<string, number | string>>(),
    db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open,
           COALESCE(SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END), 0) AS closed,
           COALESCE(SUM(CASE WHEN status = 'merged' THEN 1 ELSE 0 END), 0) AS merged
         FROM pull_requests
         WHERE workspace_id = ?`,
      )
      .bind(workspaceId)
      .first<Record<string, number | string>>(),
    db
      .prepare(
        `SELECT fa.review_id, fa.attempt_number, (${EFFECTIVE_ATTEMPT_STATE_FA}) AS attempt_state,
              fa.failure_reason, fa.created_at,
              pr.number AS pr_number, pr.title AS pr_title,
              repo.owner AS repo_owner, repo.name AS repo_name
       FROM fix_attempts fa
       JOIN reviews r ON r.id = fa.review_id AND r.workspace_id = fa.workspace_id
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       WHERE fa.workspace_id = ? AND (${EFFECTIVE_ATTEMPT_STATE_FA}) IN ('failed', 'unverified', 'rolled_back')
       ORDER BY fa.created_at DESC, fa.attempt_number DESC
       LIMIT 5`,
      )
      .bind(workspaceId)
      .all<{
        review_id: string
        attempt_number: number
        attempt_state: string
        failure_reason: string | null
        created_at: string
        pr_number: number
        pr_title: string
        repo_owner: string
        repo_name: string
      }>(),
    db
      .prepare(
        `SELECT vr.id, vr.status, vr.failure_reason, vr.created_at,
              fa.review_id, fa.attempt_number,
              pr.number AS pr_number, pr.title AS pr_title,
              repo.owner AS repo_owner, repo.name AS repo_name
       FROM verification_runs vr
       JOIN fix_attempts fa ON fa.id = vr.fix_attempt_id AND fa.workspace_id = vr.workspace_id
       JOIN reviews r ON r.id = fa.review_id AND r.workspace_id = vr.workspace_id
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       WHERE vr.workspace_id = ? AND vr.kind = 'independent' AND vr.status IN ('failed', 'error')
       ORDER BY vr.created_at DESC
       LIMIT 5`,
      )
      .bind(workspaceId)
      .all<{
        id: string
        status: string
        failure_reason: string | null
        created_at: string
        review_id: string
        attempt_number: number | null
        pr_number: number
        pr_title: string
        repo_owner: string
        repo_name: string
      }>(),
    getActiveCredentialMetadataForRepositories(db, workspaceId),
    getRepositoryActivityCounts(db, workspaceId),
  ])

  const activity = await getWorkspaceActivity(db, workspaceId)
  const activeInstallations = await count(
    db,
    "SELECT COUNT(*) AS n FROM github_installations WHERE workspace_id = ? AND workspace_linked = 1 AND status = 'active'",
    workspaceId,
  )

  const num = (value: number | string | undefined | null): number => Number(value ?? 0) || 0
  const findingsBySeverity: SeverityCounts = {
    critical: num(severityRow?.critical),
    high: num(severityRow?.high),
    medium: num(severityRow?.medium),
    low: num(severityRow?.low),
    info: num(severityRow?.info),
  }
  const openFindingsBySeverity: SeverityCounts = {
    critical: num(severityRow?.open_critical),
    high: num(severityRow?.open_high),
    medium: num(severityRow?.open_medium),
    low: num(severityRow?.open_low),
    info: num(severityRow?.open_info),
  }
  const autofixOutcomes: AutofixOutcomes = {
    total: num(autofixRow?.total),
    succeeded: num(autofixRow?.succeeded),
    unverified: num(autofixRow?.unverified),
    failed: num(autofixRow?.failed),
    rolledBack: num(autofixRow?.rolled_back),
    running: num(autofixRow?.running),
  }
  const pullRequests: PullRequestStatusCounts = {
    open: num(prStatusRow?.open),
    closed: num(prStatusRow?.closed),
    merged: num(prStatusRow?.merged),
    total: num(prStatusRow?.total),
  }

  const repositories = (repoRows.results ?? []).map((row) =>
    mapRepository(row, credentials.get(row.id) ?? null, activityCounts.get(row.id) ?? null),
  )

  const recentReviews: RecentReview[] = (reviews.results ?? []).map((row) => ({
    id: row.id,
    status: row.review_state,
    summary: row.summary,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    pullRequest: {
      number: row.pr_number,
      title: row.pr_title,
      state: row.pr_status,
      url: `https://github.com/${row.repo_owner}/${row.repo_name}/pull/${row.pr_number}`,
    },
    repository: { owner: row.repo_owner, name: row.repo_name },
    findingsCount: Number(row.findings_count) || 0,
  }))

  const attention: AttentionItem[] = []
  for (const review of recentReviews) {
    if (review.status === 'failed' || review.status === 'running' || review.status === 'queued') {
      attention.push({
        id: `review:${review.id}`,
        kind: 'review',
        title: `${review.repository.owner}/${review.repository.name} #${review.pullRequest.number}`,
        detail:
          review.status === 'failed'
            ? review.errorMessage ?? review.summary ?? 'The review failed.'
            : review.status === 'running'
              ? `Review running: ${review.pullRequest.title}`
              : `Review queued: ${review.pullRequest.title}`,
        status: review.status,
        href: `/dashboard/reviews/${review.id}`,
        repository: review.repository,
        pullRequest: { number: review.pullRequest.number, title: review.pullRequest.title },
        createdAt: review.createdAt,
      })
    }
  }
  for (const row of autofixAttentionRows.results ?? []) {
    attention.push({
      id: `autofix:${row.review_id}:${row.attempt_number}`,
      kind: 'autofix',
      title: `${row.repo_owner}/${row.repo_name} #${row.pr_number}`,
      detail: `Auto-Fix attempt ${row.attempt_number}: ${row.attempt_state.replace('_', ' ')}${
        row.failure_reason ? ` — ${row.failure_reason}` : ''
      }`,
      status: row.attempt_state,
      href: `/dashboard/reviews/${row.review_id}`,
      repository: { owner: row.repo_owner, name: row.repo_name },
      pullRequest: { number: row.pr_number, title: row.pr_title },
      createdAt: row.created_at,
    })
  }
  for (const row of verificationAttentionRows.results ?? []) {
    attention.push({
      id: `verification:${row.id}`,
      kind: 'verification',
      title: `${row.repo_owner}/${row.repo_name} #${row.pr_number}`,
      detail: `Independent verification ${row.status === 'error' ? 'unavailable' : 'failed'}${
        row.failure_reason ? ` — ${row.failure_reason}` : ''
      }`,
      status: row.status,
      href: `/dashboard/reviews/${row.review_id}`,
      repository: { owner: row.repo_owner, name: row.repo_name },
      pullRequest: { number: row.pr_number, title: row.pr_title },
      createdAt: row.created_at,
    })
  }

  return {
    stats: {
      connectedRepositories: repositories.length,
      activeInstallations,
      totalReviews,
      openFindings,
      verification: { verified, failed, unavailable, pending },
    },
    findingsBySeverity,
    openFindingsBySeverity,
    autofixOutcomes,
    pullRequests,
    attention,
    repositories,
    recentReviews,
    activity,
  }
}

export { ZERO_SEVERITIES }
