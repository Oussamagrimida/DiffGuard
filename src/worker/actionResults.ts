// Review result ingestion from the AI Code Reviewer GitHub Action.
//
// Authentication uses HMAC-SHA256 with a repository-scoped credential. The
// credential id travels in X-DiffGuard-Key-Id; the secret is never sent in the
// request. The Action sends a timestamp, a unique delivery id and a signature
// over "<timestamp>\n<delivery-id>\n<raw-body>". Requests outside a five minute
// window are rejected. Delivery ids and workflow run ids make ingestion
// replay-safe and idempotent.
//
// Ownership is never taken from the payload. The credential row decides the
// repository and workspace, and the repository row plus its active GitHub App
// installation must agree with the payload and with each other.

import { authenticateActionRequest, reserveActionDelivery } from './actionAuth'
import {
  ingestAutofixForReview,
  validateAutofixPayload,
  type AutofixPayload,
} from './autofixResults'
import { ActionIngestError } from './ingestError'
import type { InstallationStatus } from './installations'
import { checkRateLimit, hashedIpKey } from './rateLimit'
import type { Env } from './types'

export { ACTION_TIMESTAMP_WINDOW_SECONDS, verifyActionSignature } from './actionAuth'
export { ActionIngestError }
export const ACTION_MAX_FINDINGS = 500
export const ACTION_PAYLOAD_VERSION = 1

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const SHA_PATTERN = /^[0-9a-fA-F]{40}$/
const ERROR_CODE_PATTERN = /^[A-Za-z0-9._-]{1,60}$/
const CONCLUSION_PATTERN = /^[a-z_]{1,40}$/
const FINDING_CATEGORIES = new Set([
  'correctness',
  'security',
  'concurrency',
  'performance',
  'resource_management',
  'error_handling',
  'edge_case',
  'missing_test',
])
const FINDING_SEVERITIES = new Set(['critical', 'high', 'medium', 'low', 'info'])
const REVIEW_STATES = new Set(['queued', 'running', 'completed', 'failed'])
const PR_STATES = new Set(['open', 'closed', 'merged'])
const WORKFLOW_STATUSES = new Set(['queued', 'in_progress', 'completed'])

export type ActionFinding = {
  path: string
  line: number | null
  category: string
  severity: string
  confidence: number
  explanation: string
  impact: string | null
  remediation: string | null
}

export type ActionReviewPayload = {
  version: 1
  status: 'queued' | 'running' | 'completed' | 'failed'
  repository: { fullName: string; id: number | null }
  pullRequest: {
    number: number
    title: string | null
    headSha: string
    state: 'open' | 'closed' | 'merged'
  }
  workflowRun: {
    id: number
    attempt: number
    name: string | null
    status: 'queued' | 'in_progress' | 'completed' | null
    conclusion: string | null
  }
  summary: string | null
  findings: ActionFinding[]
  error: { code: string | null; message: string } | null
  autofix: AutofixPayload | null
}

type RecordLike = Record<string, unknown>

function isRecord(value: unknown): value is RecordLike {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalid(message: string): never {
  throw new ActionIngestError(400, 'invalid_payload', message)
}

function hasControl(value: string, allowWhitespace = false): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code === 127 || (code < 32 && !(allowWhitespace && (char === '\n' || char === '\r' || char === '\t')))) {
      return true
    }
  }
  return false
}

function readString(
  value: unknown,
  field: string,
  options: { min?: number; max: number; optional?: boolean; allowWhitespace?: boolean },
): string | null {
  if (value === undefined || value === null) {
    if (options.optional) return null
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'string') invalid(`${field} must be a string.`)
  if (hasControl(value, options.allowWhitespace ?? false)) invalid(`${field} contains invalid characters.`)
  const length = value.length
  if (length > options.max) invalid(`${field} is too long.`)
  if (length < (options.min ?? 0)) invalid(`${field} is too short.`)
  return value
}

function readSafePath(value: unknown): string {
  const path = readString(value, 'findings[].path', { min: 1, max: 512 })
  if (!path) invalid('findings[].path is required.')
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) invalid('findings[].path is invalid.')
  const parts = path.split('/')
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    invalid('findings[].path is invalid.')
  }
  return path
}

function readPositiveInt(value: unknown, field: string, max: number, optional = false): number | null {
  if (value === undefined || value === null) {
    if (optional) return null
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > max) {
    invalid(`${field} must be a positive integer.`)
  }
  return value
}

export function validateActionPayload(raw: unknown): ActionReviewPayload {
  if (!isRecord(raw)) invalid('Payload must be a JSON object.')
  if (raw.version !== ACTION_PAYLOAD_VERSION) invalid('Unsupported payload version.')
  if (typeof raw.status !== 'string' || !REVIEW_STATES.has(raw.status)) invalid('status is invalid.')
  const status = raw.status as ActionReviewPayload['status']

  const repositoryRaw = raw.repository
  if (!isRecord(repositoryRaw)) invalid('repository is required.')
  const fullName = readString(repositoryRaw.fullName, 'repository.fullName', { min: 3, max: 200 })
  if (!fullName || !REPOSITORY_PATTERN.test(fullName)) invalid('repository.fullName is invalid.')
  const repositoryId = readPositiveInt(repositoryRaw.id, 'repository.id', Number.MAX_SAFE_INTEGER, true)

  const prRaw = raw.pullRequest
  if (!isRecord(prRaw)) invalid('pullRequest is required.')
  const number = readPositiveInt(prRaw.number, 'pullRequest.number', 2_000_000_000)
  if (number === null) invalid('pullRequest.number is required.')
  const headShaRaw = readString(prRaw.headSha, 'pullRequest.headSha', { min: 40, max: 40 })
  if (!headShaRaw || !SHA_PATTERN.test(headShaRaw)) invalid('pullRequest.headSha is invalid.')
  const headSha = headShaRaw.toLowerCase()
  const title = readString(prRaw.title, 'pullRequest.title', { max: 500, optional: true, allowWhitespace: true })
  let prState: ActionReviewPayload['pullRequest']['state'] = 'open'
  if (prRaw.state !== undefined && prRaw.state !== null) {
    if (typeof prRaw.state !== 'string' || !PR_STATES.has(prRaw.state)) invalid('pullRequest.state is invalid.')
    prState = prRaw.state as ActionReviewPayload['pullRequest']['state']
  }

  const runRaw = raw.workflowRun
  if (!isRecord(runRaw)) invalid('workflowRun is required.')
  const runId = readPositiveInt(runRaw.id, 'workflowRun.id', Number.MAX_SAFE_INTEGER)
  if (runId === null) invalid('workflowRun.id is required.')
  const attempt = readPositiveInt(runRaw.attempt, 'workflowRun.attempt', 1000, true) ?? 1
  const workflowName = readString(runRaw.name, 'workflowRun.name', {
    max: 200,
    optional: true,
    allowWhitespace: true,
  })
  let workflowStatus: ActionReviewPayload['workflowRun']['status'] = null
  if (runRaw.status !== undefined && runRaw.status !== null) {
    if (typeof runRaw.status !== 'string' || !WORKFLOW_STATUSES.has(runRaw.status)) {
      invalid('workflowRun.status is invalid.')
    }
    workflowStatus = runRaw.status as ActionReviewPayload['workflowRun']['status']
  }
  let conclusion: string | null = null
  if (runRaw.conclusion !== undefined && runRaw.conclusion !== null) {
    if (typeof runRaw.conclusion !== 'string' || !CONCLUSION_PATTERN.test(runRaw.conclusion)) {
      invalid('workflowRun.conclusion is invalid.')
    }
    conclusion = runRaw.conclusion
  }

  const summaryRaw = raw.summary
  let summary: string | null = null
  if (summaryRaw !== undefined && summaryRaw !== null) {
    summary = readString(summaryRaw, 'summary', { max: 8000, allowWhitespace: true })
    if (summary !== null && summary.trim().length === 0) summary = null
  }
  if (status === 'completed' && !summary) invalid('summary is required for a completed review.')

  const findingsRaw = raw.findings
  if (status === 'completed' && !Array.isArray(findingsRaw)) invalid('findings must be an array.')
  if (findingsRaw !== undefined && findingsRaw !== null && !Array.isArray(findingsRaw)) {
    invalid('findings must be an array.')
  }
  const rawFindings = Array.isArray(findingsRaw) ? findingsRaw : []
  if (rawFindings.length > ACTION_MAX_FINDINGS) invalid('Too many findings.')
  if (status !== 'completed' && rawFindings.length > 0) {
    invalid('Findings are only accepted for a completed review.')
  }

  const findings: ActionFinding[] = []
  for (const item of rawFindings) {
    if (!isRecord(item)) invalid('Each finding must be an object.')
    const path = readSafePath(item.path)
    const line = readPositiveInt(item.line, 'findings[].line', 10_000_000, true)
    if (typeof item.category !== 'string' || !FINDING_CATEGORIES.has(item.category)) {
      invalid('findings[].category is invalid.')
    }
    if (typeof item.severity !== 'string' || !FINDING_SEVERITIES.has(item.severity)) {
      invalid('findings[].severity is invalid.')
    }
    if (
      typeof item.confidence !== 'number' ||
      !Number.isFinite(item.confidence) ||
      item.confidence < 0 ||
      item.confidence > 1
    ) {
      invalid('findings[].confidence must be between 0 and 1.')
    }
    const explanation = readString(item.explanation, 'findings[].explanation', {
      min: 1,
      max: 8000,
      allowWhitespace: true,
    })
    if (!explanation || explanation.trim().length === 0) invalid('findings[].explanation is required.')
    const impact = readString(item.impact, 'findings[].impact', {
      max: 4000,
      optional: true,
      allowWhitespace: true,
    })
    const remediation = readString(item.remediation, 'findings[].remediation', {
      max: 4000,
      optional: true,
      allowWhitespace: true,
    })
    findings.push({
      path,
      line,
      category: item.category,
      severity: item.severity,
      confidence: item.confidence,
      explanation,
      impact: impact && impact.trim().length > 0 ? impact : null,
      remediation: remediation && remediation.trim().length > 0 ? remediation : null,
    })
  }

  let error: ActionReviewPayload['error'] = null
  if (raw.error !== undefined && raw.error !== null) {
    if (!isRecord(raw.error)) invalid('error must be an object.')
    const errorMessage = readString(raw.error.message, 'error.message', {
      min: 1,
      max: 2000,
      optional: raw.status !== 'failed',
      allowWhitespace: true,
    })
    let errorCode: string | null = null
    if (raw.error.code !== undefined && raw.error.code !== null) {
      if (typeof raw.error.code !== 'string' || !ERROR_CODE_PATTERN.test(raw.error.code)) {
        invalid('error.code is invalid.')
      }
      errorCode = raw.error.code
    }
    if (status === 'failed') {
      if (!errorMessage || errorMessage.trim().length === 0) invalid('error.message is required for a failed review.')
      error = { code: errorCode, message: errorMessage.trim() }
    } else if (errorMessage) {
      error = { code: errorCode, message: errorMessage.trim() }
    }
  }
  if (status === 'failed' && !error) invalid('error.message is required for a failed review.')

  let autofix: AutofixPayload | null = null
  if (raw.autofix !== undefined && raw.autofix !== null) {
    autofix = validateAutofixPayload(raw.autofix)
  }

  return {
    version: 1,
    status,
    repository: { fullName, id: repositoryId },
    pullRequest: { number, title: title && title.trim().length > 0 ? title.trim() : null, headSha, state: prState },
    workflowRun: { id: runId, attempt, name: workflowName, status: workflowStatus, conclusion },
    summary,
    findings,
    error,
    autofix,
  }
}

function deriveState(row: {
  status: string
  state?: string | null
}): 'queued' | 'running' | 'completed' | 'failed' {
  if (row.status === 'completed') return 'completed'
  if (row.status === 'failed') return 'failed'
  if (row.state === 'running' || row.state === 'queued') return row.state
  return 'queued'
}

function dbReviewStatus(state: ActionReviewPayload['status']): 'pending' | 'completed' | 'failed' {
  if (state === 'completed') return 'completed'
  if (state === 'failed') return 'failed'
  return 'pending'
}

function dbWorkflowStatus(payload: ActionReviewPayload): 'queued' | 'in_progress' | 'completed' {
  if (payload.workflowRun.status) return payload.workflowRun.status
  if (payload.status === 'queued') return 'queued'
  if (payload.status === 'running') return 'in_progress'
  return 'completed'
}

function buildTitle(finding: ActionFinding): string {
  const firstLine = finding.explanation.split(/\r?\n/)[0]?.trim() ?? ''
  if (firstLine.length === 0) return `${finding.severity} ${finding.category} finding`
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine
}

type RepositoryLookup = {
  id: string
  workspace_id: string
  installation_id: string
  github_id: number
  owner: string
  name: string
  status: string
  installation_status: InstallationStatus
  installation_workspace_id: string
  installation_workspace_linked: number
}

type PullRequestRow = {
  id: string
  workspace_id: string
  repository_id: string
  number: number
  title: string
  head_sha: string
  status: string
}

type WorkflowRunRow = {
  id: string
  workspace_id: string
  pull_request_id: string
  run_id: number
  head_sha: string
  status: string
}

type ReviewRow = {
  id: string
  workspace_id: string
  pull_request_id: string
  workflow_run_id: string | null
  head_sha: string
  status: string
  state: string | null
  summary: string | null
  error_message: string | null
}

async function resolveRepository(
  env: Env,
  payload: { repository: { fullName: string; id: number | null } },
  credential: { repositoryId: string; workspaceId: string },
): Promise<RepositoryLookup> {
  const db = env.DB
  const row = await db
    .prepare(
      `SELECT r.id, r.workspace_id, r.installation_id, r.github_id, r.owner, r.name, r.status,
              i.status AS installation_status, i.workspace_id AS installation_workspace_id,
              i.workspace_linked AS installation_workspace_linked
       FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.id = ? AND r.workspace_id = ?`,
    )
    .bind(credential.repositoryId, credential.workspaceId)
    .first<RepositoryLookup>()
  if (!row) throw new ActionIngestError(404, 'repository_not_connected', 'Repository is not connected.')
  if (
    (payload.repository.id !== null && row.github_id !== payload.repository.id) ||
    `${row.owner}/${row.name}`.toLowerCase() !== payload.repository.fullName.toLowerCase()
  ) {
    throw new ActionIngestError(409, 'credential_scope_mismatch', 'Credential does not belong to this repository.')
  }
  if (row.workspace_id !== row.installation_workspace_id) {
    throw new ActionIngestError(409, 'invalid_association', 'Repository association is invalid.')
  }
  if (row.status !== 'active') {
    throw new ActionIngestError(409, 'repository_inactive', 'Repository is not connected.')
  }
  if (row.installation_status !== 'active' || row.installation_workspace_linked !== 1) {
    throw new ActionIngestError(409, 'installation_inactive', 'GitHub App installation is not active.')
  }
  return row
}

export async function ingestActionPayload(
  env: Env,
  payload: ActionReviewPayload,
  options: {
    deliveryId: string
    payloadHash: string
    credentialId: string
    repositoryId: string
    workspaceId: string
  },
): Promise<{ reviewId: string; state: string; ignored: boolean }> {
  const db = env.DB
  const repo = await resolveRepository(env, payload, {
    repositoryId: options.repositoryId,
    workspaceId: options.workspaceId,
  })
  const now = new Date().toISOString()
  const headSha = payload.pullRequest.headSha
  const prNumber = payload.pullRequest.number

  const existingPr = await db
    .prepare('SELECT * FROM pull_requests WHERE repository_id = ? AND number = ?')
    .bind(repo.id, prNumber)
    .first<PullRequestRow>()
  const prId = existingPr?.id ?? crypto.randomUUID()
  const prTitle = payload.pullRequest.title ?? existingPr?.title ?? `Pull request #${prNumber}`

  const existingRun = await db
    .prepare('SELECT * FROM workflow_runs WHERE run_id = ?')
    .bind(payload.workflowRun.id)
    .first<WorkflowRunRow>()
  if (existingRun) {
    if (existingRun.workspace_id !== repo.workspace_id) {
      throw new ActionIngestError(409, 'run_conflict', 'Workflow run belongs to another workspace.')
    }
    if (existingRun.pull_request_id !== prId) {
      throw new ActionIngestError(409, 'run_conflict', 'Workflow run is linked to another pull request.')
    }
    if (existingRun.head_sha.toLowerCase() !== headSha) {
      throw new ActionIngestError(409, 'run_conflict', 'Workflow run is recorded for another commit.')
    }
  }
  const runId = existingRun?.id ?? crypto.randomUUID()
  const workflowStatus = dbWorkflowStatus(payload)
  const conclusion =
    payload.workflowRun.conclusion ??
    (payload.status === 'completed' ? 'success' : payload.status === 'failed' ? 'failure' : null)
  const workflowUrl = `https://github.com/${repo.owner}/${repo.name}/actions/runs/${payload.workflowRun.id}`

  const existingReview = await db
    .prepare('SELECT * FROM reviews WHERE workflow_run_id = ?')
    .bind(runId)
    .first<ReviewRow>()
  if (existingReview) {
    if (existingReview.workspace_id !== repo.workspace_id || existingReview.pull_request_id !== prId) {
      throw new ActionIngestError(409, 'review_conflict', 'Review association is invalid.')
    }
    if (existingReview.head_sha.toLowerCase() !== headSha) {
      throw new ActionIngestError(409, 'review_conflict', 'Review is recorded for another commit.')
    }
  }

  const existingState = existingReview ? deriveState(existingReview) : null

  // Never downgrade a completed review, and never let a late failure erase a
  // completed one. A later attempt may still complete a previously failed run.
  const ignored =
    existingReview !== null &&
    ((existingState === 'completed' &&
      (payload.status === 'queued' || payload.status === 'running' || payload.status === 'failed')) ||
      (existingState === 'failed' && (payload.status === 'queued' || payload.status === 'running')))
  if (ignored && existingReview) {
    await db
      .prepare('UPDATE action_result_deliveries SET review_id = ?, processed_at = ? WHERE delivery_id = ?')
      .bind(existingReview.id, now, options.deliveryId)
      .run()
    return { reviewId: existingReview.id, state: existingState ?? 'queued', ignored: true }
  }

  const reviewId = existingReview?.id ?? crypto.randomUUID()
  const effectiveState = payload.status
  const summary =
    effectiveState === 'failed'
      ? payload.summary ?? existingReview?.summary ?? null
      : payload.summary ?? existingReview?.summary ?? null
  const errorMessage =
    effectiveState === 'failed' && payload.error
      ? payload.error.code
        ? `${payload.error.code}: ${payload.error.message}`
        : payload.error.message
      : null

  const statements: D1PreparedStatement[] = []
  if (existingPr) {
    statements.push(
      db
        .prepare('UPDATE pull_requests SET title = ?, head_sha = ?, status = ?, updated_at = ? WHERE id = ?')
        .bind(prTitle, headSha, payload.pullRequest.state, now, prId),
    )
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO pull_requests (id, workspace_id, repository_id, number, title, head_sha, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(prId, repo.workspace_id, repo.id, prNumber, prTitle, headSha, payload.pullRequest.state, now, now),
    )
  }

  if (existingRun) {
    statements.push(
      db
        .prepare(
          `UPDATE workflow_runs
           SET head_sha = ?, status = ?, conclusion = ?, run_attempt = ?, workflow_name = ?, html_url = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          headSha,
          workflowStatus,
          conclusion,
          payload.workflowRun.attempt,
          payload.workflowRun.name,
          workflowUrl,
          now,
          runId,
        ),
    )
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO workflow_runs
             (id, workspace_id, pull_request_id, run_id, head_sha, status, conclusion, run_attempt, workflow_name, html_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          runId,
          repo.workspace_id,
          prId,
          payload.workflowRun.id,
          headSha,
          workflowStatus,
          conclusion,
          payload.workflowRun.attempt,
          payload.workflowRun.name,
          workflowUrl,
          now,
          now,
        ),
    )
  }

  if (existingReview) {
    statements.push(
      db
        .prepare(
          `UPDATE reviews
           SET head_sha = ?, status = ?, state = ?, summary = ?, error_message = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(headSha, dbReviewStatus(effectiveState), effectiveState, summary, errorMessage, now, reviewId),
    )
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO reviews
             (id, workspace_id, pull_request_id, workflow_run_id, head_sha, status, state, summary, error_message, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          reviewId,
          repo.workspace_id,
          prId,
          runId,
          headSha,
          dbReviewStatus(effectiveState),
          effectiveState,
          summary,
          errorMessage,
          now,
          now,
        ),
    )
  }

  if (effectiveState === 'completed') {
    statements.push(db.prepare('DELETE FROM findings WHERE review_id = ? AND workspace_id = ?').bind(reviewId, repo.workspace_id))
    for (const finding of payload.findings) {
      statements.push(
        db
          .prepare(
            `INSERT INTO findings
               (id, workspace_id, review_id, path, line, category, severity, confidence, title, rationale, impact, remediation, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
          )
          .bind(
            crypto.randomUUID(),
            repo.workspace_id,
            reviewId,
            finding.path,
            finding.line,
            finding.category,
            finding.severity,
            finding.confidence,
            buildTitle(finding),
            finding.explanation,
            finding.impact,
            finding.remediation,
            now,
          ),
      )
    }
  }

  statements.push(
    db
      .prepare('UPDATE action_result_deliveries SET review_id = ?, processed_at = ? WHERE delivery_id = ?')
      .bind(reviewId, now, options.deliveryId),
  )
  statements.push(
    db
      .prepare(
        `UPDATE action_credentials SET last_used_at = ?
         WHERE id = ? AND repository_id = ? AND workspace_id = ? AND status = 'active'`,
      )
      .bind(now, options.credentialId, repo.id, repo.workspace_id),
  )
  await db.batch(statements)
  if (payload.autofix) {
    await ingestAutofixForReview(db, {
      workspaceId: repo.workspace_id,
      reviewId,
      repoOwner: repo.owner,
      repoName: repo.name,
      autofix: payload.autofix,
    })
  }
  return { reviewId, state: effectiveState, ignored: false }
}

async function authenticateAndRateLimitAction(env: Env, rawBody: string, headers: Headers) {
  const auth = await authenticateActionRequest(env, rawBody, headers)
  if (!auth.ok) {
    if (auth.failure.status !== 503) {
      const abuse = await checkRateLimit(
        env.RL_ACTION_ABUSE,
        await hashedIpKey('act-bad', headers),
        'RL_ACTION_ABUSE',
      )
      if (!abuse.allowed) {
        return {
          ok: false as const,
          failure: { status: 429, body: { error: 'Too many authentication failures.' } },
        }
      }
    }
    return auth
  }
  const verified = await checkRateLimit(
    env.RL_ACTION_VERIFIED,
    `act-ok:${auth.value.credential.repository_id}`,
    'RL_ACTION_VERIFIED',
  )
  if (!verified.allowed) {
    return {
      ok: false as const,
      failure: { status: 429, body: { error: 'Rate limit exceeded.' } },
    }
  }
  return auth
}

export async function handleActionIngest(
  env: Env,
  rawBody: string,
  headers: Headers,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const auth = await authenticateAndRateLimitAction(env, rawBody, headers)
  if (!auth.ok) return auth.failure
  const credential = auth.value.credential

  let raw: unknown
  try {
    raw = JSON.parse(rawBody)
  } catch {
    return { status: 400, body: { error: 'Invalid JSON payload.' } }
  }

  let payload: ActionReviewPayload
  try {
    payload = validateActionPayload(raw)
  } catch (error) {
    if (error instanceof ActionIngestError) return { status: error.status, body: { error: error.message } }
    throw error
  }

  const db = env.DB
  const receivedAt = new Date().toISOString()
  const reserved = await reserveActionDelivery(db, auth.value.scopedDeliveryId, rawBody, receivedAt)
  if (!reserved.ok) {
    if (reserved.status === 200 && reserved.body.duplicate) {
      return {
        status: 200,
        body: { ...reserved.body, state: payload.status },
      }
    }
    return { status: reserved.status, body: reserved.body }
  }

  try {
    const result = await ingestActionPayload(env, payload, {
      deliveryId: auth.value.scopedDeliveryId,
      payloadHash: '',
      credentialId: credential.id,
      repositoryId: credential.repository_id,
      workspaceId: credential.workspace_id,
    })
    return {
      status: 200,
      body: { ok: true, reviewId: result.reviewId, state: result.state, ignored: result.ignored },
    }
  } catch (error) {
    await db.prepare('DELETE FROM action_result_deliveries WHERE delivery_id = ?').bind(auth.value.scopedDeliveryId).run().catch(() => {})
    if (error instanceof ActionIngestError) {
      return { status: error.status, body: { error: error.message, code: error.code } }
    }
    console.error('[action-ingest] Result processing failed:', error instanceof Error ? error.name : 'unknown error')
    return { status: 500, body: { error: 'Review result could not be stored.' } }
  }
}

type ActionAutofixReportPayload = {
  version: 1
  repository: { fullName: string; id: number | null }
  pullRequest: { number: number; headSha: string }
  workflowRun: { id: number }
  autofix: AutofixPayload
}

function validateAutofixReportPayload(raw: unknown): ActionAutofixReportPayload {
  if (!isRecord(raw)) invalid('Payload must be a JSON object.')
  if (raw.version !== ACTION_PAYLOAD_VERSION) invalid('Unsupported payload version.')
  const repositoryRaw = raw.repository
  if (!isRecord(repositoryRaw)) invalid('repository is required.')
  const fullName = readString(repositoryRaw.fullName, 'repository.fullName', { min: 3, max: 200 })
  if (!fullName || !REPOSITORY_PATTERN.test(fullName)) invalid('repository.fullName is invalid.')
  const repositoryId = readPositiveInt(repositoryRaw.id, 'repository.id', Number.MAX_SAFE_INTEGER, true)
  const prRaw = raw.pullRequest
  if (!isRecord(prRaw)) invalid('pullRequest is required.')
  const number = readPositiveInt(prRaw.number, 'pullRequest.number', 2_000_000_000)
  if (number === null) invalid('pullRequest.number is required.')
  const headShaRaw = readString(prRaw.headSha, 'pullRequest.headSha', { min: 40, max: 40 })
  if (!headShaRaw || !SHA_PATTERN.test(headShaRaw)) invalid('pullRequest.headSha is invalid.')
  const runRaw = raw.workflowRun
  if (!isRecord(runRaw)) invalid('workflowRun is required.')
  const runId = readPositiveInt(runRaw.id, 'workflowRun.id', Number.MAX_SAFE_INTEGER)
  if (runId === null) invalid('workflowRun.id is required.')
  const autofix = validateAutofixPayload(raw.autofix)
  return {
    version: 1,
    repository: { fullName, id: repositoryId },
    pullRequest: { number, headSha: headShaRaw.toLowerCase() },
    workflowRun: { id: runId },
    autofix,
  }
}

// Auto-Fix lifecycle ingestion. Uses the same repository credential, HMAC
// signature, timestamp window and replay protection as review results. The
// credential and the existing review decide the workspace and association.
export async function handleAutofixIngest(
  env: Env,
  rawBody: string,
  headers: Headers,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const auth = await authenticateAndRateLimitAction(env, rawBody, headers)
  if (!auth.ok) return auth.failure
  const credential = auth.value.credential

  let raw: unknown
  try {
    raw = JSON.parse(rawBody)
  } catch {
    return { status: 400, body: { error: 'Invalid JSON payload.' } }
  }

  let payload: ActionAutofixReportPayload
  try {
    payload = validateAutofixReportPayload(raw)
  } catch (error) {
    if (error instanceof ActionIngestError) {
      return { status: error.status, body: { error: error.message, code: error.code } }
    }
    throw error
  }

  const db = env.DB
  let repo: RepositoryLookup
  try {
    repo = await resolveRepository(env, payload, {
      repositoryId: credential.repository_id,
      workspaceId: credential.workspace_id,
    })
  } catch (error) {
    if (error instanceof ActionIngestError) {
      return { status: error.status, body: { error: error.message, code: error.code } }
    }
    throw error
  }

  const pr = await db
    .prepare('SELECT * FROM pull_requests WHERE workspace_id = ? AND repository_id = ? AND number = ?')
    .bind(repo.workspace_id, repo.id, payload.pullRequest.number)
    .first<PullRequestRow>()
  if (!pr) return { status: 409, body: { error: 'Auto-Fix report does not match a review.', code: 'review_not_found' } }
  if (pr.head_sha.toLowerCase() !== payload.pullRequest.headSha) {
    return { status: 409, body: { error: 'Pull request commit does not match the Auto-Fix report.', code: 'review_conflict' } }
  }
  const run = await db
    .prepare('SELECT * FROM workflow_runs WHERE workspace_id = ? AND pull_request_id = ? AND run_id = ?')
    .bind(repo.workspace_id, pr.id, payload.workflowRun.id)
    .first<WorkflowRunRow>()
  if (!run || run.head_sha.toLowerCase() !== payload.pullRequest.headSha) {
    return { status: 409, body: { error: 'Workflow run does not match the Auto-Fix report.', code: 'run_conflict' } }
  }
  const review = await db
    .prepare('SELECT * FROM reviews WHERE workspace_id = ? AND workflow_run_id = ?')
    .bind(repo.workspace_id, run.id)
    .first<ReviewRow>()
  if (!review || review.pull_request_id !== pr.id || review.head_sha.toLowerCase() !== payload.pullRequest.headSha) {
    return { status: 409, body: { error: 'Auto-Fix report does not match a review.', code: 'review_not_found' } }
  }

  const receivedAt = new Date().toISOString()
  const reserved = await reserveActionDelivery(db, auth.value.scopedDeliveryId, rawBody, receivedAt)
  if (!reserved.ok) {
    if (reserved.status === 200 && reserved.body.duplicate) {
      return {
        status: 200,
        body: {
          ...reserved.body,
          reviewId: reserved.body.reviewId ?? review.id,
          autofix: true,
          status: payload.autofix.status,
        },
      }
    }
    return { status: reserved.status, body: reserved.body }
  }

  try {
    const result = await ingestAutofixForReview(db, {
      workspaceId: repo.workspace_id,
      reviewId: review.id,
      repoOwner: repo.owner,
      repoName: repo.name,
      autofix: payload.autofix,
    })
    const now = new Date().toISOString()
    await db.batch([
      db
        .prepare('UPDATE action_result_deliveries SET review_id = ?, processed_at = ? WHERE delivery_id = ?')
        .bind(review.id, now, auth.value.scopedDeliveryId),
      db
        .prepare(
          `UPDATE action_credentials SET last_used_at = ?
           WHERE id = ? AND repository_id = ? AND workspace_id = ? AND status = 'active'`,
        )
        .bind(now, credential.id, repo.id, repo.workspace_id),
    ])
    return {
      status: 200,
      body: {
        ok: true,
        autofix: true,
        reviewId: result.reviewId,
        status: result.status,
        attempts: result.attempts,
        ignored: result.ignored,
      },
    }
  } catch (error) {
    await db.prepare('DELETE FROM action_result_deliveries WHERE delivery_id = ?').bind(auth.value.scopedDeliveryId).run().catch(() => {})
    if (error instanceof ActionIngestError) {
      return { status: error.status, body: { error: error.message, code: error.code } }
    }
    console.error('[autofix-ingest] Report processing failed:', error instanceof Error ? error.name : 'unknown error')
    return { status: 500, body: { error: 'Auto-Fix result could not be stored.' } }
  }
}
