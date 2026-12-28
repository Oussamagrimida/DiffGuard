// First-review progress derived from real persisted records.
//
// Every event in this response comes from a row that exists in D1. Nothing is
// invented or simulated. Pending work is represented by the review state, not
// by fabricated event rows.

import { reconcileStaleReviews } from './reviewReconciliation'

export type FirstReviewEventStatus = 'completed' | 'in_progress' | 'failed' | 'skipped'

export type FirstReviewEvent = {
  key:
    | 'pr_detected'
    | 'workflow_started'
    | 'review_running'
    | 'findings_received'
    | 'autofix_running'
    | 'commit_created'
    | 'tests_passed'
    | 'tests_failed'
    | 'verification_passed'
    | 'verification_failed'
    | 'verification_skipped'
  title: string
  status: FirstReviewEventStatus
  at: string | null
  detail: string
  href: string | null
}

export type FirstReviewState = {
  hasReview: boolean
  generatedAt: string
  review: {
    id: string
    state: 'queued' | 'running' | 'completed' | 'failed'
    summary: string | null
    errorMessage: string | null
    createdAt: string
    updatedAt: string
    pullRequest: { number: number; title: string; state: string; url: string }
    repository: { id: string; owner: string; name: string }
    workflowRun: {
      runId: number
      status: string
      conclusion: string | null
      url: string
    } | null
    findingsCount: number
    findingsBySeverity: { critical: number; high: number; medium: number; low: number; info: number }
    hasAutofix: boolean
    hasVerification: boolean
  } | null
  events: FirstReviewEvent[]
  links: { pullRequest: string; workflowRun: string | null; commit: string | null } | null
  repositories: Array<{ id: string; fullName: string; pullsUrl: string }>
}

type ReviewProgressRow = {
  id: string
  state: string | null
  status: string
  summary: string | null
  error_message: string | null
  created_at: string
  updated_at: string | null
  pr_number: number
  pr_title: string
  pr_state: string
  pr_created_at: string
  repo_id: string
  repo_owner: string
  repo_name: string
  wr_run_id: number | null
  wr_status: string | null
  wr_conclusion: string | null
  wr_url: string | null
  wr_created_at: string | null
  findings_count: number | string
  latest_finding_at: string | null
}

type AutofixSummaryRow = {
  enabled: number
  status: string
  eligible_count: number
  excluded_count: number
  started_at: string | null
  completed_at: string | null
  failure_reason: string | null
  updated_at: string | null
}

type AttemptRow = {
  id: string
  attempt_number: number
  status: string
  state: string | null
  commit_sha: string | null
  commit_url: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string
}

type VerificationRow = {
  id: string
  kind: string | null
  status: string
  command: string
  exit_code: number | null
  failure_reason: string | null
  created_at: string
}

function normalizeState(value: string | null, legacyStatus: string): 'queued' | 'running' | 'completed' | 'failed' {
  if (legacyStatus === 'completed') return 'completed'
  if (legacyStatus === 'failed') return 'failed'
  if (value === 'running') return 'running'
  if (value === 'queued') return 'queued'
  return 'queued'
}

function attemptState(row: AttemptRow): string {
  if (row.state && row.state !== 'proposed') return row.state
  if (row.status === 'applied') return 'succeeded'
  if (row.status === 'failed') return 'failed'
  if (row.status === 'rejected') return 'rolled_back'
  return 'running'
}

function autofixEventStatus(status: string): FirstReviewEventStatus {
  if (status === 'running' || status === 'queued') return 'in_progress'
  if (status === 'failed' || status === 'rolled_back') return 'failed'
  if (status === 'disabled' || status === 'not_eligible' || status === 'skipped') return 'skipped'
  return 'completed'
}

export async function getWorkspaceFirstReview(
  db: D1Database,
  workspaceId: string,
  options: { repositoryId?: string } = {},
): Promise<FirstReviewState> {
  await reconcileStaleReviews(db, workspaceId)

  const repositoryFilter = options.repositoryId ? 'AND r.id = ?' : ''
  const repositoryParams = options.repositoryId ? [workspaceId, workspaceId, options.repositoryId] : [workspaceId, workspaceId]
  const repoRows = await db
    .prepare(
      `SELECT r.id, r.owner, r.name FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.workspace_id = ? AND i.workspace_id = ? AND i.workspace_linked = 1 AND i.status <> 'removed'
         AND r.status = 'active' ${repositoryFilter}
       ORDER BY r.owner, r.name LIMIT 10`,
    )
    .bind(...repositoryParams)
    .all<{ id: string; owner: string; name: string }>()
  const repositories = (repoRows.results ?? []).map((row) => ({
    id: row.id,
    fullName: `${row.owner}/${row.name}`,
    pullsUrl: `https://github.com/${row.owner}/${row.name}/pulls`,
  }))

  const reviewRepositoryFilter = options.repositoryId ? 'AND pr.repository_id = ?' : ''
  const reviewParams = options.repositoryId ? [workspaceId, options.repositoryId] : [workspaceId]
  const row = await db
    .prepare(
      `SELECT r.id, r.state, r.status, r.summary, r.error_message, r.created_at, r.updated_at,
              pr.number AS pr_number, pr.title AS pr_title, pr.status AS pr_state, pr.created_at AS pr_created_at,
              repo.id AS repo_id, repo.owner AS repo_owner, repo.name AS repo_name,
              wr.run_id AS wr_run_id, wr.status AS wr_status, wr.conclusion AS wr_conclusion,
              wr.html_url AS wr_url, wr.created_at AS wr_created_at,
              (SELECT COUNT(*) FROM findings f WHERE f.review_id = r.id) AS findings_count,
              (SELECT MAX(f.created_at) FROM findings f WHERE f.review_id = r.id) AS latest_finding_at
       FROM reviews r
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       JOIN repositories repo ON repo.id = pr.repository_id
       LEFT JOIN workflow_runs wr ON wr.id = r.workflow_run_id
       WHERE r.workspace_id = ? ${reviewRepositoryFilter}
       ORDER BY COALESCE(r.updated_at, r.created_at) DESC, r.created_at DESC
       LIMIT 1`,
    )
    .bind(...reviewParams)
    .first<ReviewProgressRow>()

  if (!row) {
    return {
      hasReview: false,
      generatedAt: new Date().toISOString(),
      review: null,
      events: [],
      links: null,
      repositories,
    }
  }

  const state = normalizeState(row.state, row.status)
  const prUrl = `https://github.com/${row.repo_owner}/${row.repo_name}/pull/${row.pr_number}`
  const workflowUrl = row.wr_run_id
    ? row.wr_url ?? `https://github.com/${row.repo_owner}/${row.repo_name}/actions/runs/${row.wr_run_id}`
    : null
  const findingsCount = Number(row.findings_count) || 0

  const [autofixSummary, attemptRows, verificationRows, findingRows] = await Promise.all([
    db
      .prepare('SELECT * FROM review_autofixes WHERE workspace_id = ? AND review_id = ?')
      .bind(workspaceId, row.id)
      .first<AutofixSummaryRow>(),
    db
      .prepare('SELECT * FROM fix_attempts WHERE workspace_id = ? AND review_id = ? ORDER BY attempt_number ASC')
      .bind(workspaceId, row.id)
      .all<AttemptRow>(),
    db
      .prepare(
        `SELECT vr.id, vr.kind, vr.status, vr.command, vr.exit_code, vr.failure_reason, vr.created_at
         FROM verification_runs vr
         JOIN fix_attempts fa ON fa.id = vr.fix_attempt_id
         WHERE vr.workspace_id = ? AND fa.workspace_id = ? AND fa.review_id = ?
         ORDER BY vr.created_at DESC`,
      )
      .bind(workspaceId, workspaceId, row.id)
      .all<VerificationRow>(),
    db
      .prepare(
        `SELECT severity, COUNT(*) AS n FROM findings
         WHERE workspace_id = ? AND review_id = ?
         GROUP BY severity`,
      )
      .bind(workspaceId, row.id)
      .all<{ severity: string; n: number | string }>(),
  ])
  const attempts = attemptRows.results ?? []
  const verifications = verificationRows.results ?? []
  const findingsBySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  for (const finding of findingRows.results ?? []) {
    if (
      finding.severity === 'critical' ||
      finding.severity === 'high' ||
      finding.severity === 'medium' ||
      finding.severity === 'low' ||
      finding.severity === 'info'
    ) {
      findingsBySeverity[finding.severity] = Number(finding.n) || 0
    }
  }
  const testRuns = verifications.filter((item) => item.kind !== 'independent')
  const independentRuns = verifications.filter((item) => item.kind === 'independent')

  const events: FirstReviewEvent[] = []

  events.push({
    key: 'pr_detected',
    title: 'Pull Request detected',
    status: 'completed',
    at: row.pr_created_at,
    detail: `Pull request #${row.pr_number} "${row.pr_title}" was reported to DiffGuard.`,
    href: prUrl,
  })

  if (row.wr_run_id !== null) {
    events.push({
      key: 'workflow_started',
      title: 'Workflow started',
      status: row.wr_status === 'completed' ? 'completed' : 'in_progress',
      at: row.wr_created_at,
      detail:
        row.wr_status === 'completed'
          ? `Workflow run ${row.wr_run_id} completed${row.wr_conclusion ? ` with conclusion ${row.wr_conclusion}` : ''}.`
          : `Workflow run ${row.wr_run_id} is ${row.wr_status ?? 'in progress'}.`,
      href: workflowUrl,
    })
  }

  events.push({
    key: 'review_running',
    title: 'Review running',
    status: state === 'completed' ? 'completed' : state === 'failed' ? 'failed' : 'in_progress',
    at: state === 'queued' || state === 'running' ? row.created_at : row.updated_at ?? row.created_at,
    detail:
      state === 'completed'
        ? 'The review completed and reported its result.'
        : state === 'failed'
          ? row.error_message ?? 'The review failed without an error message.'
          : state === 'running'
            ? 'The review is running.'
            : 'The review is queued.',
    href: null,
  })

  if (state === 'completed') {
    events.push({
      key: 'findings_received',
      title: 'Findings received',
      status: 'completed',
      at: row.latest_finding_at ?? row.updated_at ?? row.created_at,
      detail:
        findingsCount === 0
          ? 'The review completed with no findings.'
          : `${findingsCount} ${findingsCount === 1 ? 'finding' : 'findings'} received.`,
      href: `/dashboard/reviews/${row.id}`,
    })
  }

  const latestAttempt = attempts[attempts.length - 1] ?? null
  if (autofixSummary || attempts.length > 0) {
    const status = autofixSummary?.status ?? (latestAttempt ? attemptState(latestAttempt) : 'unknown')
    const detailParts = [`Status: ${status}.`]
    if (autofixSummary) {
      detailParts.push(`${autofixSummary.eligible_count} eligible, ${autofixSummary.excluded_count} excluded.`)
      if (autofixSummary.failure_reason) detailParts.push(autofixSummary.failure_reason)
    }
    events.push({
      key: 'autofix_running',
      title: 'Auto-Fix running',
      status: autofixEventStatus(status),
      at: autofixSummary?.started_at ?? latestAttempt?.started_at ?? latestAttempt?.created_at ?? null,
      detail: detailParts.join(' '),
      href: null,
    })
  }

  const committedAttempt = [...attempts].reverse().find((attempt) => Boolean(attempt.commit_sha)) ?? null
  let commitLink: string | null = null
  if (committedAttempt?.commit_sha) {
    const sha = committedAttempt.commit_sha
    commitLink =
      committedAttempt.commit_url ?? `https://github.com/${row.repo_owner}/${row.repo_name}/commit/${sha}`
    events.push({
      key: 'commit_created',
      title: 'Commit created',
      status: 'completed',
      at: committedAttempt.completed_at ?? committedAttempt.started_at ?? committedAttempt.created_at,
      detail: `Auto-Fix created commit ${sha.slice(0, 7)} on attempt ${committedAttempt.attempt_number}.`,
      href: commitLink,
    })
  }

  const latestTest = testRuns[0]
  if (latestTest && latestTest.status !== 'not_run') {
    const passed = latestTest.status === 'passed'
    events.push({
      key: passed ? 'tests_passed' : 'tests_failed',
      title: passed ? 'Tests passed' : 'Tests failed',
      status: passed ? 'completed' : 'failed',
      at: latestTest.created_at,
      detail:
        latestTest.status === 'error'
          ? `Test run could not complete${latestTest.failure_reason ? `: ${latestTest.failure_reason}` : '.'}`
          : `${latestTest.command} ${passed ? 'passed' : 'failed'}${latestTest.exit_code !== null ? ` (exit code ${latestTest.exit_code})` : ''}.`,
      href: null,
    })
  }

  const latestIndependent = independentRuns[0]
  if (latestIndependent) {
    if (latestIndependent.status === 'passed') {
      events.push({
        key: 'verification_passed',
        title: 'Independent verification passed',
        status: 'completed',
        at: latestIndependent.created_at,
        detail: 'Independent verification passed for the Auto-Fix attempt.',
        href: commitLink,
      })
    } else if (latestIndependent.status === 'failed' || latestIndependent.status === 'error') {
      events.push({
        key: 'verification_failed',
        title: 'Independent verification failed',
        status: 'failed',
        at: latestIndependent.created_at,
        detail:
          latestIndependent.status === 'error'
            ? 'Independent verification could not be completed.'
            : latestIndependent.failure_reason ?? 'Independent verification ran and failed.',
        href: commitLink,
      })
    } else {
      events.push({
        key: 'verification_skipped',
        title: 'Independent verification skipped',
        status: 'skipped',
        at: latestIndependent.created_at,
        detail: 'Independent verification was not run for this attempt.',
        href: commitLink,
      })
    }
  } else if (state === 'completed' || state === 'failed') {
    events.push({
      key: 'verification_skipped',
      title: 'Independent verification skipped',
      status: 'skipped',
      at: row.updated_at ?? row.created_at,
      detail: 'No independent verification was recorded for this review.',
      href: commitLink,
    })
  }

  return {
    hasReview: true,
    generatedAt: new Date().toISOString(),
    review: {
      id: row.id,
      state,
      summary: row.summary,
      errorMessage: row.error_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at ?? row.created_at,
      pullRequest: {
        number: row.pr_number,
        title: row.pr_title,
        state: row.pr_state,
        url: prUrl,
      },
      repository: { id: row.repo_id, owner: row.repo_owner, name: row.repo_name },
      workflowRun: row.wr_run_id
        ? {
            runId: Number(row.wr_run_id),
            status: row.wr_status ?? 'completed',
            conclusion: row.wr_conclusion,
            url: workflowUrl!,
          }
        : null,
      findingsCount,
      findingsBySeverity,
      hasAutofix: Boolean(autofixSummary) || attempts.length > 0,
      hasVerification: verifications.length > 0,
    },
    events,
    links: { pullRequest: prUrl, workflowRun: workflowUrl, commit: commitLink },
    repositories,
  }
}
