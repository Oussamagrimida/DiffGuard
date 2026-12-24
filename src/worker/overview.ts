// Workspace overview data. Every value comes from D1 rows that belong to the
// workspace. Empty workspaces return zeros and empty lists; nothing is faked.

import { getWorkspaceActivity, type WorkspaceActivity } from './activity'
import { getActiveCredentialMetadataForRepositories } from './actionCredentials'
import {
  getRepositoryActivityCounts,
  mapRepository,
  type ApiRepository,
  type RepositoryRow,
} from './installations'
import { getWorkspaceOnboarding, type OnboardingState } from './onboarding'
import { reconcileStaleReviews } from './reviewReconciliation'
import type { Env } from './types'

export type RecentReview = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  summary: string | null
  errorMessage: string | null
  createdAt: string
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
  findingsCount: number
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
  repositories: ApiRepository[]
  recentReviews: RecentReview[]
  activity: WorkspaceActivity
  onboarding: OnboardingState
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

export async function getWorkspaceOverview(
  db: D1Database,
  workspaceId: string,
  options: {
    env?: Env | { GITHUB_APP_SLUG?: string; GITHUB_APP_ID?: string; GITHUB_APP_PRIVATE_KEY?: string; GITHUB_WEBHOOK_SECRET?: string }
    workspace?: { id: string; name: string; type: string; role: string }
  } = {},
): Promise<WorkspaceOverview> {
  await reconcileStaleReviews(db, workspaceId)
  const repoRows = await db
    .prepare(
      `SELECT * FROM repositories
       WHERE workspace_id = ? AND status = 'active'
       ORDER BY owner, name`,
    )
    .bind(workspaceId)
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
              pr.number AS pr_number, pr.title AS pr_title,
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
      repo_owner: string
      repo_name: string
      findings_count: number | string
    }>()

  const [totalReviews, openFindings, verified, failed, unavailable, pending, credentials, activityCounts, workspace] =
    await Promise.all([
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
      getActiveCredentialMetadataForRepositories(db, workspaceId),
      getRepositoryActivityCounts(db, workspaceId),
      options.workspace
        ? Promise.resolve(options.workspace)
        : db
            .prepare('SELECT id, name, type FROM workspaces WHERE id = ?')
            .bind(workspaceId)
            .first<{ id: string; name: string; type: string }>()
            .then((row) => (row ? { ...row, role: 'member' } : null)),
    ])

  const [activity, onboarding] = await Promise.all([
    getWorkspaceActivity(db, workspaceId),
    workspace
      ? getWorkspaceOnboarding(db, workspace, options.env ?? {})
      : Promise.resolve(null),
  ])

  const repositories = (repoRows.results ?? []).map((row) =>
    mapRepository(row, credentials.get(row.id) ?? null, activityCounts.get(row.id) ?? null),
  )

  return {
    stats: {
      connectedRepositories: repositories.length,
      activeInstallations: await count(
        db,
        "SELECT COUNT(*) AS n FROM github_installations WHERE workspace_id = ? AND status = 'active'",
        workspaceId,
      ),
      totalReviews,
      openFindings,
      verification: { verified, failed, unavailable, pending },
    },
    repositories,
    recentReviews: (reviews.results ?? []).map((row) => ({
      id: row.id,
      status: row.review_state,
      summary: row.summary,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      pullRequest: { number: row.pr_number, title: row.pr_title },
      repository: { owner: row.repo_owner, name: row.repo_name },
      findingsCount: Number(row.findings_count) || 0,
    })),
    activity,
    onboarding: onboarding as OnboardingState,
  }
}
