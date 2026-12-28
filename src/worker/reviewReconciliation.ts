// Server-side reconciliation for reviews whose Action workflow ended without a
// final DiffGuard report. GitHub can stop a cancelled job before the Action's
// final `if: always()` step runs. Two mechanisms close those gaps:
//
// 1. The authenticated GitHub App `workflow_run` webhook marks an existing
//    queued/running review as failed when its workflow run completes with a
//    non-success conclusion (or with success but no reported result).
// 2. Workspace reads apply a 24 hour stale cutoff so a review never stays
//    queued/running indefinitely if a webhook is never delivered.
//
// Neither mechanism creates reviews or findings. They only reconcile records
// that already belong to the same workspace, repository and workflow run.

export const STALE_REVIEW_MS = 24 * 60 * 60 * 1000
export const STALE_REVIEW_CODE = 'stale_no_result'

type RecordLike = Record<string, unknown>

function asRecord(value: unknown): RecordLike | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordLike) : null
}

function positiveInt(value: unknown, max = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : null
}

export async function reconcileStaleReviews(db: D1Database, workspaceId: string, now = new Date()): Promise<number> {
  const nowIso = now.toISOString()
  const cutoff = new Date(now.getTime() - STALE_REVIEW_MS).toISOString()
  const staleMessage = `${STALE_REVIEW_CODE}: No workflow result was received within 24 hours. The run may have been cancelled or never finished.`
  const results = await db.batch([
    db
      .prepare(
        `UPDATE reviews
         SET status = 'failed', state = 'failed', error_message = ?, updated_at = ?
         WHERE workspace_id = ?
           AND status = 'pending'
           AND state IN ('queued', 'running')
           AND COALESCE(updated_at, created_at) <= ?`,
      )
      .bind(staleMessage, nowIso, workspaceId, cutoff),
    db
      .prepare(
        `UPDATE review_autofixes
         SET status = 'failed', failure_reason = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?
         WHERE workspace_id = ? AND status = 'running' AND COALESCE(updated_at, started_at) <= ?`,
      )
      .bind(
        `${STALE_REVIEW_CODE}: Auto-Fix did not report a result within 24 hours.`,
        nowIso,
        nowIso,
        workspaceId,
        cutoff,
      ),
    db
      .prepare(
        `UPDATE fix_attempts
         SET state = 'failed', status = 'failed', completed_at = COALESCE(completed_at, ?), failure_reason = ?
         WHERE workspace_id = ? AND state = 'running' AND created_at <= ?`,
      )
      .bind(
        nowIso,
        `${STALE_REVIEW_CODE}: Auto-Fix attempt did not report a result within 24 hours.`,
        workspaceId,
        cutoff,
      ),
  ])
  return results[0]?.meta?.changes ?? 0
}

type WorkflowRunRow = {
  id: string
  workspace_id: string
  run_id: number
  run_attempt: number | null
  head_sha: string
}

type RepositoryRow = {
  id: string
  workspace_id: string
  owner: string
  name: string
  github_installation_id: number
  installation_status: string
}

type ReviewRow = {
  id: string
  workspace_id: string
  status: string
  state: string | null
}

type AutofixRow = {
  review_id: string
  status: string
}

export type WorkflowRunEventResult = { updated: boolean; ignored: boolean }

function outcomeForConclusion(conclusion: string): { code: string; message: string } {
  if (conclusion === 'cancelled') {
    return {
      code: 'workflow_cancelled',
      message: 'The workflow run was cancelled before a review result arrived.',
    }
  }
  if (conclusion === 'timed_out') {
    return {
      code: 'workflow_timed_out',
      message: 'The workflow run timed out before a review result arrived.',
    }
  }
  if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') {
    return {
      code: 'workflow_no_result',
      message: 'The workflow run completed without a DiffGuard review result.',
    }
  }
  return {
    code: 'workflow_failed',
    message: `The workflow run ended with conclusion ${conclusion} before a review result arrived.`,
  }
}

export async function handleWorkflowRunEvent(db: D1Database, payload: unknown): Promise<WorkflowRunEventResult> {
  const body = asRecord(payload)
  if (!body) throw new Error('Invalid workflow_run payload.')
  const action = typeof body.action === 'string' ? body.action : ''
  if (action !== 'completed') return { updated: false, ignored: true }

  const repositoryRaw = asRecord(body.repository)
  const runRaw = asRecord(body.workflow_run)
  const repositoryId = repositoryRaw ? positiveInt(repositoryRaw.id) : null
  const runId = runRaw ? positiveInt(runRaw.id) : null
  if (!repositoryRaw || !runRaw || repositoryId === null || runId === null) {
    throw new Error('Invalid workflow_run payload.')
  }

  const repository = await db
    .prepare(
      `SELECT r.id, r.workspace_id, r.owner, r.name,
              i.installation_id AS github_installation_id,
              i.status AS installation_status
       FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.github_id = ?`,
    )
    .bind(repositoryId)
    .first<RepositoryRow>()
  if (!repository) return { updated: false, ignored: true }

  // A payload signed by GitHub for another installation cannot touch this
  // repository's records.
  const installationRaw = asRecord(body.installation)
  if (installationRaw) {
    const payloadInstallationId = positiveInt(installationRaw.id)
    if (payloadInstallationId !== null && payloadInstallationId !== repository.github_installation_id) {
      return { updated: false, ignored: true }
    }
  }

  const run = await db
    .prepare(
      `SELECT wr.id, wr.workspace_id, wr.run_id, wr.run_attempt, wr.head_sha
       FROM workflow_runs wr
       JOIN pull_requests pr ON pr.id = wr.pull_request_id
       WHERE wr.run_id = ? AND pr.repository_id = ? AND wr.workspace_id = ?`,
    )
    .bind(runId, repository.id, repository.workspace_id)
    .first<WorkflowRunRow>()
  if (!run || run.workspace_id !== repository.workspace_id) {
    return { updated: false, ignored: true }
  }

  const payloadHead = typeof runRaw.head_sha === 'string' ? runRaw.head_sha : ''
  if (payloadHead && /^[0-9a-fA-F]{40}$/.test(payloadHead) && payloadHead.toLowerCase() !== run.head_sha.toLowerCase()) {
    return { updated: false, ignored: true }
  }

  const review = await db
    .prepare('SELECT id, workspace_id, status, state FROM reviews WHERE workflow_run_id = ?')
    .bind(run.id)
    .first<ReviewRow>()
  if (!review || review.workspace_id !== repository.workspace_id) {
    return { updated: false, ignored: true }
  }

  const autofix = await db
    .prepare('SELECT review_id, status FROM review_autofixes WHERE review_id = ? AND workspace_id = ?')
    .bind(review.id, repository.workspace_id)
    .first<AutofixRow>()
  const autofixRunning = autofix?.status === 'running'

  if (review.status === 'completed' || review.status === 'failed') {
    // A completed review may still have an Auto-Fix that never reported its
    // final state (cancel or missing report). Reconcile only that running row.
    if (!autofixRunning) return { updated: false, ignored: true }
  } else if (review.state !== 'queued' && review.state !== 'running') {
    return { updated: false, ignored: true }
  }

  const rawConclusion = typeof runRaw.conclusion === 'string' ? runRaw.conclusion : ''
  const conclusion = /^[a-z_]{1,40}$/.test(rawConclusion) ? rawConclusion : 'failure'
  const outcome = outcomeForConclusion(conclusion)
  const attempt = positiveInt(runRaw.run_attempt, 1000) ?? run.run_attempt ?? 1
  const workflowName =
    typeof runRaw.name === 'string' && runRaw.name.trim().length > 0 ? runRaw.name.trim().slice(0, 200) : null
  const htmlUrl = `https://github.com/${repository.owner}/${repository.name}/actions/runs/${runId}`
  const now = new Date().toISOString()

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE workflow_runs
         SET status = 'completed', conclusion = ?, run_attempt = ?,
             workflow_name = COALESCE(?, workflow_name), html_url = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(conclusion, attempt, workflowName, htmlUrl, now, run.id, repository.workspace_id),
  ]
  if (review.status === 'pending' || review.status === 'failed' || review.status === 'completed') {
    if (review.status === 'pending') {
      statements.push(
        db
          .prepare(
            `UPDATE reviews
             SET status = 'failed', state = 'failed', error_message = ?, updated_at = ?
             WHERE id = ? AND workspace_id = ? AND status = 'pending' AND state IN ('queued', 'running')`,
          )
          .bind(`${outcome.code}: ${outcome.message}`, now, review.id, repository.workspace_id),
      )
    }
  }
  if (autofixRunning) {
    const autofixMessage = `${outcome.code}: Auto-Fix did not report a result before the workflow ended.`
    statements.push(
      db
        .prepare(
          `UPDATE review_autofixes
           SET status = 'failed', failure_reason = ?, completed_at = COALESCE(completed_at, ?), updated_at = ?
           WHERE review_id = ? AND workspace_id = ? AND status = 'running'`,
        )
        .bind(autofixMessage, now, now, review.id, repository.workspace_id),
    )
    statements.push(
      db
        .prepare(
          `UPDATE fix_attempts
           SET state = 'failed', status = 'failed', completed_at = COALESCE(completed_at, ?), failure_reason = ?
           WHERE review_id = ? AND workspace_id = ? AND state = 'running'`,
        )
        .bind(now, autofixMessage, review.id, repository.workspace_id),
    )
  }
  await db.batch(statements)
  return { updated: true, ignored: false }
}
