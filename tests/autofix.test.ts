import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { resetInstallationTokenCache } from '../src/worker/githubApp'
import {
  TEST_ACTION_TOKEN,
  createActionCredential,
  createAppEnv,
  createTestDb,
  mockGithubApp,
  sendActionResult,
  sendAutofixResult,
  sendSetup,
  sendWebhook,
  signIn,
  sqliteOf,
  startInstall,
  type MockAppInstallation,
} from './helpers'

const APP_URL = 'https://app.test'
const SHA = 'a'.repeat(40)
const COMMIT_SHA = 'b'.repeat(40)
const FINDING_KEY = 'finding-0123456789abcdef'
const STARTED_AT = '2026-12-23T10:00:00.000Z'
const ATTEMPT_STARTED_AT = '2026-12-23T10:01:00.000Z'
const COMPLETED_AT = '2026-12-23T10:02:00.000Z'

const ORG_INSTALLATION: MockAppInstallation = {
  installation: {
    id: 777,
    account: { id: 5001, login: 'acme-org', type: 'Organization' },
    repository_selection: 'selected',
    suspended_at: null,
  },
  repositories: [
    {
      id: 1001,
      name: 'api',
      full_name: 'acme-org/api',
      owner: { login: 'acme-org' },
      default_branch: 'main',
      private: true,
    },
    {
      id: 1002,
      name: 'web',
      full_name: 'acme-org/web',
      owner: { login: 'acme-org' },
      default_branch: 'main',
      private: false,
    },
  ],
}

const restores: Array<() => void> = []
afterEach(() => {
  while (restores.length > 0) restores.pop()!()
})
beforeEach(() => {
  resetInstallationTokenCache()
})

async function me(env: any, session: { cookie: string }) {
  const response = await app.request(`${APP_URL}/api/v1/auth/me`, { headers: { Cookie: session.cookie } }, env)
  return (await response.json()) as any
}

async function getJson(env: any, path: string, session?: { cookie: string }) {
  const response = await app.request(
    `${APP_URL}${path}`,
    session ? { headers: { Cookie: session.cookie } } : undefined,
    env,
  )
  return { response, body: (await response.json()) as any }
}

async function setupWorkspace() {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const aliceMe = await me(env, alice)
  const workspaceId = aliceMe.workspace.id as string
  const mock = mockGithubApp({ installations: [ORG_INSTALLATION] })
  restores.push(mock.restore)
  const started = await startInstall(env, alice, workspaceId)
  const setup = await sendSetup(
    env,
    alice,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  const sqlite = sqliteOf(env)
  const repoTarget = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as { id: string }
  const webTarget = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1002')
    .get(workspaceId) as { id: string }
  const credential = await createActionCredential(env, alice, workspaceId, repoTarget.id)
  ;(env as any).__testActionCredential = credential
  return {
    env,
    session: alice,
    userId: aliceMe.user.id as string,
    workspaceId,
    repositoryId: repoTarget.id,
    webRepositoryId: webTarget.id,
    credential,
  }
}

function reviewPayload(runId = 9001, number = 42, status: 'running' | 'completed' = 'running', extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    status,
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number, title: 'Add checkout flow', headSha: SHA, state: 'open' },
    workflowRun: {
      id: runId,
      attempt: 1,
      name: 'AI Review',
      status: status === 'running' ? 'in_progress' : 'completed',
      conclusion: status === 'running' ? null : 'success',
    },
    summary: status === 'completed' ? 'One high finding found in the checkout flow.' : null,
    findings: [],
    ...extra,
  }
}

function runningAttempt(overrides: Record<string, unknown> = {}) {
  return {
    attemptNumber: 1,
    status: 'running',
    findingKeys: [FINDING_KEY],
    changedFiles: ['src/checkout.ts'],
    commitSha: null,
    commitUrl: null,
    startedAt: ATTEMPT_STARTED_AT,
    completedAt: null,
    failureReason: null,
    rollbackStatus: null,
    test: null,
    verification: null,
    ...overrides,
  }
}

function passedTest(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'test',
    command: 'pytest -q',
    status: 'passed',
    exitCode: 0,
    timedOut: false,
    output: '1 passed',
    failureReason: null,
    ...overrides,
  }
}

function failedTest(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'test',
    command: 'pytest -q',
    status: 'failed',
    exitCode: 1,
    timedOut: false,
    output: '1 failed',
    failureReason: 'test_command_exit_code_1',
    ...overrides,
  }
}

function autofixBase(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    status: 'running',
    maxAttempts: 2,
    eligibleCount: 1,
    excludedCount: 1,
    exclusionReasons: { low_confidence: 1 },
    eligibleFindings: [
      {
        key: FINDING_KEY,
        path: 'src/checkout.ts',
        line: 18,
        category: 'correctness',
        severity: 'high',
        confidence: 0.92,
      },
    ],
    excludedFindings: [
      {
        key: null,
        path: 'src/util.ts',
        line: null,
        category: null,
        severity: 'low',
        confidence: 0.3,
        reason: 'low_confidence',
      },
    ],
    attempts: [],
    startedAt: STARTED_AT,
    completedAt: null,
    failureReason: null,
    ...overrides,
  }
}

function reportBody(autofix: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number: 42, headSha: SHA },
    workflowRun: { id: 9001 },
    autofix,
    ...overrides,
  }
}

async function startReview(env: any, runId = 9001, number = 42, extra: Record<string, unknown> = {}) {
  const response = await sendActionResult(env, {
    body: reviewPayload(runId, number, 'running', extra),
    deliveryId: `start-${runId}-${number}`,
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as any
  return body.reviewId as string
}

test('verified Auto-Fix lifecycle persists separate evidence, scrubs secrets and shows verified state', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const reviewId = await startReview(env)

  const running = await sendAutofixResult(env, {
    body: reportBody(autofixBase({ attempts: [runningAttempt()] })),
    deliveryId: 'af-run-1',
  })
  expect(running.status).toBe(200)
  expect(await running.json()).toMatchObject({ ok: true, autofix: true, status: 'running', attempts: 1 })
  const storedRunning = sqlite.query('SELECT status FROM review_autofixes WHERE review_id = ?').get(reviewId) as any
  expect(storedRunning.status).toBe('running')

  const succeededAttempt = runningAttempt({
    status: 'succeeded',
    commitSha: COMMIT_SHA,
    commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
    completedAt: COMPLETED_AT,
    test: passedTest({ output: '1 passed; token ghp_secret123456 and nvapi-abc123 leaked here' }),
    verification: {
      status: 'passed',
      failureReason: null,
      completedAt: COMPLETED_AT,
    },
  })
  const finalReport = reportBody(
    autofixBase({
      status: 'succeeded',
      completedAt: COMPLETED_AT,
      attempts: [succeededAttempt],
    }),
  )
  const done = await sendAutofixResult(env, { body: finalReport, deliveryId: 'af-done-1' })
  expect(done.status).toBe(200)
  expect(await done.json()).toMatchObject({ ok: true, status: 'succeeded', attempts: 1 })

  const summary = sqlite.query('SELECT * FROM review_autofixes WHERE review_id = ?').get(reviewId) as any
  expect(summary).toMatchObject({
    workspace_id: workspaceId,
    status: 'succeeded',
    enabled: 1,
    eligible_count: 1,
    excluded_count: 1,
  })
  const attempt = sqlite.query('SELECT * FROM fix_attempts WHERE review_id = ?').get(reviewId) as any
  expect(attempt).toMatchObject({
    workspace_id: workspaceId,
    review_id: reviewId,
    attempt_number: 1,
    status: 'applied',
    state: 'succeeded',
    commit_sha: COMMIT_SHA,
    commit_url: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
  })
  expect(JSON.parse(attempt.findings)).toEqual([FINDING_KEY])
  expect(JSON.parse(attempt.changed_files)).toEqual(['src/checkout.ts'])

  const verificationRows = sqlite
    .query('SELECT kind, status, verified, evidence FROM verification_runs ORDER BY kind')
    .all() as any[]
  expect(verificationRows).toHaveLength(2)
  const independent = verificationRows.find((row) => row.kind === 'independent')
  const testRow = verificationRows.find((row) => row.kind === 'test')
  expect(independent).toMatchObject({ status: 'passed', verified: 1, evidence: null })
  expect(testRow).toMatchObject({ status: 'passed' })
  expect(testRow.evidence).toContain('1 passed')
  expect(testRow.evidence).not.toContain('ghp_secret123456')
  expect(testRow.evidence).not.toContain('nvapi-abc123')
  expect(JSON.stringify(verificationRows)).not.toContain('ghp_secret123456')

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.response.status).toBe(200)
  expect(detail.body.review.autofix).toMatchObject({
    enabled: true,
    status: 'succeeded',
    eligibleCount: 1,
    excludedCount: 1,
    exclusionReasons: { low_confidence: 1 },
    summary: {
      committed: true,
      commitSha: COMMIT_SHA,
      commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
      testsPassed: true,
      independentVerification: 'passed',
      verified: true,
      strongestEvidence: 'independent_verification',
    },
  })
  expect(detail.body.review.autofix.eligibleFindings[0]).toMatchObject({
    key: FINDING_KEY,
    path: 'src/checkout.ts',
    line: 18,
    category: 'correctness',
    severity: 'high',
  })
  expect(detail.body.review.autofix.excludedFindings[0]).toMatchObject({
    path: 'src/util.ts',
    reason: 'low_confidence',
  })
  expect(detail.body.review.autofix.attempts[0]).toMatchObject({
    attemptNumber: 1,
    status: 'succeeded',
    changedFiles: ['src/checkout.ts'],
    verification: { status: 'passed' },
    test: { status: 'passed', exitCode: 0 },
  })
  expect(JSON.stringify(detail.body)).not.toContain('ghp_secret123456')

  // Duplicate delivery id and identical content with a new delivery id are idempotent.
  const duplicateDelivery = await sendAutofixResult(env, { body: finalReport, deliveryId: 'af-done-1' })
  expect(duplicateDelivery.status).toBe(200)
  expect(await duplicateDelivery.json()).toMatchObject({ duplicate: true, reviewId })
  const identical = await sendAutofixResult(env, { body: finalReport, deliveryId: 'af-done-2' })
  expect(identical.status).toBe(200)
  expect(await identical.json()).toMatchObject({ ok: true, ignored: true, status: 'succeeded' })

  // Conflicting terminal updates are rejected and earlier evidence is preserved.
  const conflicting = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'succeeded',
        completedAt: COMPLETED_AT,
        attempts: [{ ...succeededAttempt, changedFiles: ['src/other.ts'] }],
      }),
    ),
    deliveryId: 'af-conflict-1',
  })
  expect(conflicting.status).toBe(409)
  expect((await conflicting.json()).error).toBeString()
  expect((sqlite.query('SELECT COUNT(*) AS n FROM fix_attempts').get() as any).n).toBe(1)
})

test('multiple attempts keep history, report rollbacks and reject invalid transitions', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const reviewId = await startReview(env)

  const first = await sendAutofixResult(env, {
    body: reportBody(autofixBase({ attempts: [runningAttempt()] })),
    deliveryId: 'multi-run',
  })
  expect(first.status).toBe(200)

  const rolledBackOne = runningAttempt({
    status: 'rolled_back',
    completedAt: COMPLETED_AT,
    failureReason: 'test_validation_failed',
    rollbackStatus: 'verified',
    test: failedTest(),
    verification: {
      status: 'failed',
      failureReason: 'independent_verification_not_confirmed',
      completedAt: COMPLETED_AT,
    },
  })
  const secondAttemptRunning = runningAttempt({
    attemptNumber: 2,
    startedAt: COMPLETED_AT,
    changedFiles: [],
  })
  const secondReport = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'running',
        attempts: [rolledBackOne, secondAttemptRunning],
      }),
    ),
    deliveryId: 'multi-attempt-2',
  })
  expect(secondReport.status).toBe(200)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM fix_attempts WHERE review_id = ?').get(reviewId) as any).n).toBe(2)
  const firstRow = sqlite
    .query('SELECT state, status, rollback_status, failure_reason FROM fix_attempts WHERE review_id = ? AND attempt_number = 1')
    .get(reviewId) as any
  expect(firstRow).toMatchObject({
    state: 'rolled_back',
    status: 'rejected',
    rollback_status: 'verified',
    failure_reason: 'test_validation_failed',
  })

  // A later report cannot remove an earlier attempt or rewrite its terminal result.
  const erased = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'running',
        attempts: [runningAttempt()],
      }),
    ),
    deliveryId: 'multi-erased',
  })
  expect(erased.status).toBe(409)
  expect((await erased.json()).code).toBe('attempt_history_mismatch')
  const rewritten = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'running',
        attempts: [{ ...rolledBackOne, changedFiles: ['src/other.ts'] }, secondAttemptRunning],
      }),
    ),
    deliveryId: 'multi-rewrite',
  })
  expect(rewritten.status).toBe(409)

  const rolledBackTwo = runningAttempt({
    attemptNumber: 2,
    status: 'rolled_back',
    completedAt: COMPLETED_AT,
    failureReason: 'independent_verification_failed',
    rollbackStatus: 'verified',
    test: passedTest(),
    verification: {
      status: 'failed',
      failureReason: 'independent_verification_not_confirmed',
      completedAt: COMPLETED_AT,
    },
  })
  const finalReport = reportBody(
    autofixBase({
      status: 'rolled_back',
      completedAt: COMPLETED_AT,
      failureReason: 'independent_verification_failed',
      attempts: [rolledBackOne, rolledBackTwo],
    }),
  )
  const final = await sendAutofixResult(env, { body: finalReport, deliveryId: 'multi-final' })
  expect(final.status).toBe(200)
  expect(await final.json()).toMatchObject({ status: 'rolled_back', attempts: 2 })

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.body.review.autofix.attempts).toHaveLength(2)
  expect(detail.body.review.autofix.attempts[0]).toMatchObject({
    attemptNumber: 1,
    status: 'rolled_back',
    rollbackStatus: 'verified',
    failureReason: 'test_validation_failed',
  })
  expect(detail.body.review.autofix.attempts[1]).toMatchObject({
    attemptNumber: 2,
    status: 'rolled_back',
    rollbackStatus: 'verified',
    verification: { status: 'failed' },
  })
  expect(detail.body.review.autofix.summary).toMatchObject({
    committed: false,
    testsPassed: true,
    independentVerification: 'failed',
    verified: false,
    strongestEvidence: 'verification_failed',
  })

  const backwards = await sendAutofixResult(env, {
    body: reportBody(autofixBase({ status: 'running', attempts: [rolledBackOne, rolledBackTwo] })),
    deliveryId: 'multi-backwards',
  })
  expect(backwards.status).toBe(409)
  expect((await backwards.json()).code).toBe('invalid_state_transition')

  // Invalid combinations are rejected before any write.
  const unverifiedClaim = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'succeeded',
        completedAt: COMPLETED_AT,
        attempts: [
          runningAttempt({
            status: 'succeeded',
            commitSha: COMMIT_SHA,
            commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
            completedAt: COMPLETED_AT,
            test: passedTest(),
            verification: null,
          }),
        ],
      }),
    ),
    deliveryId: 'multi-invalid',
  })
  expect(unverifiedClaim.status).toBe(400)
})

test('committed fix without independent verification is unverified, never a verified success', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const reviewId = await startReview(env, 9100, 43)

  const unverifiedAttempt = runningAttempt({
    status: 'unverified',
    commitSha: COMMIT_SHA,
    commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
    completedAt: COMPLETED_AT,
    test: passedTest({ kind: 'basic_validation', command: null, output: 'syntax ok' }),
    verification: { status: 'not_performed', failureReason: null, completedAt: null },
  })
  const report = reportBody(
    autofixBase({
      status: 'unverified',
      completedAt: COMPLETED_AT,
      attempts: [unverifiedAttempt],
    }),
    { pullRequest: { number: 43, headSha: SHA }, workflowRun: { id: 9100 } },
  )
  const response = await sendAutofixResult(env, { body: report, deliveryId: 'unverified-1' })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ status: 'unverified', attempts: 1 })

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.body.review.autofix.attempts[0]).toMatchObject({
    status: 'unverified',
    commitSha: COMMIT_SHA,
    test: { kind: 'basic_validation', status: 'passed' },
    verification: { status: 'not_performed' },
  })
  expect(detail.body.review.autofix.summary).toMatchObject({
    committed: true,
    testsPassed: true,
    independentVerification: 'not_performed',
    verified: false,
    strongestEvidence: 'tests_passed',
  })

  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  // A committed attempt without independent verification is terminal. It must
  // never be counted as pending independent verification.
  expect(overview.body.stats.verification).toEqual({ verified: 0, failed: 0, unavailable: 0, pending: 0 })
})

test('failed verification and unavailable verification are distinct from passed tests', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const reviewId = await startReview(env, 9200, 44)
  const failedAttempt = runningAttempt({
    status: 'failed',
    completedAt: COMPLETED_AT,
    failureReason: 'verification_execution_failed',
    rollbackStatus: 'not_verified',
    test: passedTest(),
    verification: {
      status: 'unavailable',
      failureReason: 'verification_execution_failed',
      completedAt: COMPLETED_AT,
    },
  })
  const report = reportBody(
    autofixBase({
      status: 'failed',
      completedAt: COMPLETED_AT,
      failureReason: 'verification_execution_failed',
      attempts: [failedAttempt],
    }),
    { pullRequest: { number: 44, headSha: SHA }, workflowRun: { id: 9200 } },
  )
  const response = await sendAutofixResult(env, { body: report, deliveryId: 'verify-unavailable' })
  expect(response.status).toBe(200)

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.body.review.autofix.attempts[0]).toMatchObject({
    status: 'failed',
    rollbackStatus: 'not_verified',
    test: { status: 'passed' },
    verification: { status: 'unavailable', failureReason: 'verification_execution_failed' },
  })
  expect(detail.body.review.autofix.summary).toMatchObject({
    committed: false,
    testsPassed: true,
    independentVerification: 'unavailable',
    verified: false,
    strongestEvidence: 'verification_failed',
  })
})

test('autofix ingestion enforces repository, workspace, PR, commit and signature association', async () => {
  const { env, session, workspaceId, webRepositoryId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const reviewId = await startReview(env, 9300, 45)

  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobDetail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, bob)
  expect(bobDetail.response.status).toBe(404)

  const report = reportBody(
    autofixBase({ attempts: [runningAttempt()] }),
    { pullRequest: { number: 45, headSha: SHA }, workflowRun: { id: 9300 } },
  )
  const valid = await sendAutofixResult(env, { body: report, deliveryId: 'assoc-valid' })
  expect(valid.status).toBe(200)

  // A credential for acme-org/api cannot report against acme-org/web.
  const wrongRepo = await sendAutofixResult(env, {
    body: { ...report, repository: { fullName: 'acme-org/web', id: 1002 } },
    deliveryId: 'assoc-wrong-repo',
  })
  expect(wrongRepo.status).toBe(409)

  // A web credential can authenticate, but no review exists for that web repo.
  const webCredential = await createActionCredential(env, session, workspaceId, webRepositoryId, 'w'.repeat(43))
  const noReview = await sendAutofixResult(env, {
    body: { ...report, repository: { fullName: 'acme-org/web', id: 1002 } },
    deliveryId: 'assoc-web-no-review',
    keyId: webCredential.credentialId,
    secret: webCredential.secret,
  })
  expect(noReview.status).toBe(409)

  const wrongPr = await sendAutofixResult(env, {
    body: { ...report, pullRequest: { number: 46, headSha: SHA } },
    deliveryId: 'assoc-wrong-pr',
  })
  expect(wrongPr.status).toBe(409)
  const wrongHead = await sendAutofixResult(env, {
    body: { ...report, pullRequest: { number: 45, headSha: 'c'.repeat(40) } },
    deliveryId: 'assoc-wrong-head',
  })
  expect(wrongHead.status).toBe(409)
  const wrongRun = await sendAutofixResult(env, {
    body: { ...report, workflowRun: { id: 9999 } },
    deliveryId: 'assoc-wrong-run',
  })
  expect(wrongRun.status).toBe(409)

  const badSignature = await sendAutofixResult(env, {
    body: report,
    deliveryId: 'assoc-bad-signature',
    signature: `sha256=${'0'.repeat(64)}`,
  })
  expect(badSignature.status).toBe(401)
  const stale = await sendAutofixResult(env, {
    body: report,
    deliveryId: 'assoc-stale',
    timestamp: String(Math.floor(Date.now() / 1000) - 600),
  })
  expect(stale.status).toBe(401)
  const missingHeaders = await sendAutofixResult(env, {
    body: report,
    deliveryId: 'assoc-missing',
    includeKeyId: false,
  })
  expect(missingHeaders.status).toBe(400)

  // No rejected request created attempts in another workspace or on the review.
  expect((sqlite.query('SELECT COUNT(*) AS n FROM review_autofixes').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM fix_attempts').get() as any).n).toBe(1)
  const bobWorkspace = await me(env, bob)
  expect(bobWorkspace.workspace.id).not.toBe(workspaceId)
  const bobReviews = await getJson(env, `/api/v1/workspaces/${bobWorkspace.workspace.id}/reviews/${reviewId}`, bob)
  expect(bobReviews.response.status).toBe(404)
})

test('workflow completion and stale reads reconcile running Auto-Fix reports without inventing rollback', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  // Review completed first, Auto-Fix still running when the workflow is cancelled.
  const inlineBody = reviewPayload(9400, 46, 'completed', {
    autofix: autofixBase({ status: 'running', attempts: [runningAttempt()] }),
  })
  const started = await sendActionResult(env, { body: inlineBody, deliveryId: 'reconcile-review' })
  expect(started.status).toBe(200)
  const reviewId = (await started.json()).reviewId as string

  const cancelled = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'reconcile-cancel',
    body: {
      action: 'completed',
      repository: { id: 1001, full_name: 'acme-org/api' },
      installation: { id: 777 },
      workflow_run: {
        id: 9400,
        run_attempt: 1,
        head_sha: SHA,
        conclusion: 'cancelled',
        name: 'AI Review',
      },
    },
  })
  expect(cancelled.status).toBe(200)
  expect(await cancelled.json()).toEqual({ ok: true, ignored: false })

  const autofix = sqlite.query('SELECT status, failure_reason FROM review_autofixes WHERE review_id = ?').get(reviewId) as any
  expect(autofix.status).toBe('failed')
  expect(autofix.failure_reason).toContain('workflow_cancelled:')
  const attempt = sqlite.query('SELECT state, status, rollback_status FROM fix_attempts WHERE review_id = ?').get(reviewId) as any
  expect(attempt).toMatchObject({ state: 'failed', status: 'failed', rollback_status: null })

  // A late success report cannot overwrite the reconciled failed state.
  const late = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({
        status: 'succeeded',
        completedAt: COMPLETED_AT,
        attempts: [
          runningAttempt({
            status: 'succeeded',
            commitSha: COMMIT_SHA,
            commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
            completedAt: COMPLETED_AT,
            test: passedTest(),
            verification: { status: 'passed', failureReason: null, completedAt: COMPLETED_AT },
          }),
        ],
      }),
      { pullRequest: { number: 46, headSha: SHA }, workflowRun: { id: 9400 } },
    ),
    deliveryId: 'reconcile-late-success',
  })
  expect(late.status).toBe(409)
  expect((await late.json()).code).toBe('invalid_state_transition')

  // Stale reads close a running Auto-Fix and its running attempt safely.
  const staleReviewId = await startReview(env, 9401, 47)
  const staleAutofix = await sendAutofixResult(env, {
    body: reportBody(
      autofixBase({ attempts: [runningAttempt()] }),
      { pullRequest: { number: 47, headSha: SHA }, workflowRun: { id: 9401 } },
    ),
    deliveryId: 'reconcile-stale-autofix',
  })
  expect(staleAutofix.status).toBe(200)
  const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  sqlite.prepare('UPDATE reviews SET updated_at = ? WHERE id = ?').run(oldTime, staleReviewId)
  sqlite.prepare('UPDATE review_autofixes SET updated_at = ?, started_at = ? WHERE review_id = ?').run(oldTime, oldTime, staleReviewId)
  sqlite.prepare('UPDATE fix_attempts SET created_at = ? WHERE review_id = ?').run(oldTime, staleReviewId)

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${staleReviewId}`, session)
  expect(detail.response.status).toBe(200)
  expect(detail.body.review.autofix.status).toBe('failed')
  expect(detail.body.review.autofix.failureReason).toContain('stale_no_result:')
  expect(detail.body.review.autofix.attempts[0].status).toBe('failed')
  expect(detail.body.review.autofix.attempts[0].rollbackStatus).toBeNull()
})

test('review result payload accepts an optional autofix snapshot and preserves Phase 2 payloads', async () => {
  const { env, session, workspaceId } = await setupWorkspace()

  const legacy = await sendActionResult(env, {
    body: reviewPayload(9500, 48, 'completed'),
    deliveryId: 'inline-legacy',
  })
  expect(legacy.status).toBe(200)
  const legacyId = (await legacy.json()).reviewId as string
  const legacyDetail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${legacyId}`, session)
  expect(legacyDetail.response.status).toBe(200)
  expect(legacyDetail.body.review.autofix).toBeNull()

  const withAutofix = await sendActionResult(env, {
    body: reviewPayload(9501, 49, 'completed', {
      autofix: autofixBase({
        status: 'succeeded',
        completedAt: COMPLETED_AT,
        attempts: [
          runningAttempt({
            status: 'succeeded',
            commitSha: COMMIT_SHA,
            commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
            completedAt: COMPLETED_AT,
            test: passedTest(),
            verification: { status: 'passed', failureReason: null, completedAt: COMPLETED_AT },
          }),
        ],
      }),
    }),
    deliveryId: 'inline-with-autofix',
  })
  expect(withAutofix.status).toBe(200)
  const reviewId = (await withAutofix.json()).reviewId as string
  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.body.review.autofix.summary).toMatchObject({
    verified: true,
    strongestEvidence: 'independent_verification',
  })
})
