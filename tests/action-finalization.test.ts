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

async function postJson(env: any, path: string, session: { cookie: string }, body: unknown = {}) {
  const response = await app.request(
    `${APP_URL}${path}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: session.cookie },
      body: JSON.stringify(body),
    },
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
  const credential = await createActionCredential(env, alice, workspaceId, repoTarget.id)
  ;(env as any).__testActionCredential = credential
  return { env, session: alice, userId: aliceMe.user.id as string, workspaceId, repositoryId: repoTarget.id, credential }
}

function runningPayload(runId: number, number = 42) {
  return {
    version: 1,
    status: 'running',
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number, title: 'Add checkout flow', headSha: 'a'.repeat(40), state: 'open' },
    workflowRun: { id: runId, attempt: 1, name: 'AI Review', status: 'in_progress', conclusion: null },
    summary: null,
    findings: [],
  }
}

function completedPayload(runId: number, number = 43) {
  return {
    version: 1,
    status: 'completed',
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number, title: 'Completed PR', headSha: 'a'.repeat(40), state: 'open' },
    workflowRun: { id: runId, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    summary: 'No issues found.',
    findings: [],
  }
}

test('repository credentials are scoped, encrypted at rest, rotatable and revocable', async () => {
  const { env, session, workspaceId, repositoryId, credential } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  // D1 holds ciphertext only, never the plaintext secret or master key.
  const stored = sqlite.query('SELECT * FROM action_credentials WHERE id = ?').get(credential.credentialId) as any
  expect(stored.status).toBe('active')
  expect(stored.secret_ciphertext).toBeString()
  expect(stored.secret_iv).toBeString()
  expect(stored.secret_ciphertext).not.toContain(credential.secret)
  expect(JSON.stringify(stored)).not.toContain(credential.secret)
  expect(JSON.stringify(stored)).not.toContain(TEST_ACTION_TOKEN)

  const metadata = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    session,
  )
  expect(metadata.response.status).toBe(200)
  expect(metadata.body.credential).toMatchObject({
    credentialId: credential.credentialId,
    repositoryId,
    status: 'active',
  })
  expect(JSON.stringify(metadata.body)).not.toContain(credential.secret)
  expect(JSON.stringify(metadata.body)).not.toContain(TEST_ACTION_TOKEN)

  // A valid report updates last_used_at.
  const accepted = await sendActionResult(env, { body: completedPayload(9401) })
  expect(accepted.status).toBe(200)
  const used = sqlite.query('SELECT last_used_at FROM action_credentials WHERE id = ?').get(credential.credentialId) as any
  expect(used.last_used_at).toBeString()

  // A credential for one repository cannot authenticate a report for another.
  const webRepo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1002')
    .get(workspaceId) as { id: string }
  const webCredential = await createActionCredential(env, session, workspaceId, webRepo.id, 'w'.repeat(43))
  const crossScope = await sendActionResult(env, {
    body: {
      ...completedPayload(9402),
      repository: { fullName: 'acme-org/web', id: 1002 },
    },
    keyId: credential.credentialId,
    secret: credential.secret,
  })
  expect(crossScope.status).toBe(409)
  expect((await crossScope.json()).error).toBeString()
  const webAccepted = await sendActionResult(env, {
    body: {
      ...completedPayload(9403),
      repository: { fullName: 'acme-org/web', id: 1002 },
    },
    keyId: webCredential.credentialId,
    secret: webCredential.secret,
  })
  expect(webAccepted.status).toBe(200)

  // The same delivery id is namespaced per repository, so one repository
  // cannot reserve or poison another repository's delivery ids.
  const apiDelivery = await sendActionResult(env, { body: completedPayload(9408), deliveryId: 'shared-delivery' })
  expect(apiDelivery.status).toBe(200)
  const webDelivery = await sendActionResult(env, {
    body: { ...completedPayload(9409), repository: { fullName: 'acme-org/web', id: 1002 } },
    deliveryId: 'shared-delivery',
    keyId: webCredential.credentialId,
    secret: webCredential.secret,
  })
  expect(webDelivery.status).toBe(200)

  // A key id with the wrong secret fails the HMAC check.
  const wrongSecret = await sendActionResult(env, {
    body: completedPayload(9404),
    keyId: credential.credentialId,
    secret: 'x'.repeat(43),
  })
  expect(wrongSecret.status).toBe(401)

  // Revocation takes effect immediately.
  const revoked = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential/revoke`,
    session,
  )
  expect(revoked.response.status).toBe(200)
  expect(revoked.body.credential).toBeNull()
  expect(revoked.body.revokedCount).toBe(1)
  expect(JSON.stringify(revoked.body)).not.toContain(credential.secret)
  const afterRevoke = await sendActionResult(env, { body: completedPayload(9405) })
  expect(afterRevoke.status).toBe(401)

  // Rotation issues a new credential id; the revoked id stays invalid.
  const rotated = await createActionCredential(env, session, workspaceId, repositoryId, 'r'.repeat(43))
  expect(rotated.credentialId).not.toBe(credential.credentialId)
  const oldAfterRotate = await sendActionResult(env, {
    body: completedPayload(9406),
    keyId: credential.credentialId,
    secret: credential.secret,
  })
  expect(oldAfterRotate.status).toBe(401)
  const newAfterRotate = await sendActionResult(env, {
    body: completedPayload(9407),
    keyId: rotated.credentialId,
    secret: rotated.secret,
  })
  expect(newAfterRotate.status).toBe(200)
  const rows = sqlite
    .query('SELECT status, secret_ciphertext FROM action_credentials WHERE repository_id = ? ORDER BY created_at, id')
    .all(repositoryId) as any[]
  expect(rows.filter((row) => row.status === 'active')).toHaveLength(1)
  expect(JSON.stringify(rows)).not.toContain('r'.repeat(43))
  expect(JSON.stringify(rows)).not.toContain(credential.secret)
})

test('credential management rejects invalid secrets and enforces workspace roles and isolation', async () => {
  const { env, session, workspaceId, repositoryId, credential } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const invalid = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    session,
    { secret: 'too-short' },
  )
  expect(invalid.response.status).toBe(400)
  expect((sqlite.query("SELECT COUNT(*) AS n FROM action_credentials WHERE status = 'active'").get() as any).n).toBe(1)

  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const bobWorkspace = bobMe.workspace.id as string

  // Another workspace cannot read or manage Alice's credential.
  const bobRead = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`, bob)
  expect(bobRead.response.status).toBe(404)
  const bobCreate = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    bob,
    { secret: 'b'.repeat(43) },
  )
  expect(bobCreate.response.status).toBe(404)
  const bobRevoke = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential/revoke`,
    bob,
  )
  expect(bobRevoke.response.status).toBe(404)

  // A workspace member can read metadata but cannot rotate or revoke.
  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(workspaceId, bobMe.user.id, 'member')
  const memberRead = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`, bob)
  expect(memberRead.response.status).toBe(200)
  expect(JSON.stringify(memberRead.body)).not.toContain(credential.secret)
  const memberCreate = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    bob,
    { secret: 'm'.repeat(43) },
  )
  expect(memberCreate.response.status).toBe(403)
  const memberRevoke = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential/revoke`,
    bob,
  )
  expect(memberRevoke.response.status).toBe(403)

  // A disconnected repository cannot receive a new credential.
  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  const inactive = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    session,
    { secret: 'n'.repeat(43) },
  )
  expect(inactive.response.status).toBe(409)
  expect(bobWorkspace).toBeString()
})

test('workflow_run webhook reconciles cancelled, timed-out and missing-result runs', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const running = await sendActionResult(env, { body: runningPayload(9501), deliveryId: 'wf-run-1' })
  expect(running.status).toBe(200)
  const reviewId = (await running.json()).reviewId as string

  const cancelled = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-1',
    body: {
      action: 'completed',
      repository: { id: 1001, full_name: 'acme-org/api' },
      installation: { id: 777 },
      workflow_run: {
        id: 9501,
        run_attempt: 1,
        head_sha: 'a'.repeat(40),
        conclusion: 'cancelled',
        name: 'AI Review',
      },
    },
  })
  expect(cancelled.status).toBe(200)
  expect(await cancelled.json()).toEqual({ ok: true, ignored: false })

  const review = sqlite.query('SELECT status, state, error_message FROM reviews WHERE id = ?').get(reviewId) as any
  expect(review.status).toBe('failed')
  expect(review.state).toBe('failed')
  expect(review.error_message).toContain('workflow_cancelled:')
  expect(review.error_message).toContain('cancelled before a review result arrived')
  const run = sqlite.query('SELECT status, conclusion, workflow_name FROM workflow_runs WHERE run_id = 9501').get() as any
  expect(run.status).toBe('completed')
  expect(run.conclusion).toBe('cancelled')
  expect(run.workflow_name).toBe('AI Review')

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detail.body.review.state).toBe('failed')
  expect(detail.body.review.errorMessage).toContain('workflow_cancelled:')
  expect(detail.body.review.workflowRun.conclusion).toBe('cancelled')

  // Duplicate delivery is ignored; a second delivery for the same finished
  // review is ignored without overwriting the stored state.
  const duplicate = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-1',
    body: { action: 'completed', repository: { id: 1001 }, workflow_run: { id: 9501 } },
  })
  expect(await duplicate.json()).toEqual({ ok: true, duplicate: true })
  const late = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-late',
    body: {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9501, head_sha: 'a'.repeat(40), conclusion: 'success' },
    },
  })
  expect(await late.json()).toEqual({ ok: true, ignored: true })
  expect((sqlite.query('SELECT error_message FROM reviews WHERE id = ?').get(reviewId) as any).error_message).toContain(
    'workflow_cancelled:',
  )

  // Timed-out and success-without-result runs get clear explanations too.
  const timedOutStart = await sendActionResult(env, { body: runningPayload(9502, 44), deliveryId: 'wf-run-2' })
  expect(timedOutStart.status).toBe(200)
  const timedOutId = (await timedOutStart.json()).reviewId as string
  const timedOut = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-2',
    body: {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9502, head_sha: 'a'.repeat(40), conclusion: 'timed_out' },
    },
  })
  expect(timedOut.status).toBe(200)
  expect((sqlite.query('SELECT error_message FROM reviews WHERE id = ?').get(timedOutId) as any).error_message).toContain(
    'workflow_timed_out:',
  )

  const missingStart = await sendActionResult(env, { body: runningPayload(9503, 45), deliveryId: 'wf-run-3' })
  expect(missingStart.status).toBe(200)
  const missingId = (await missingStart.json()).reviewId as string
  const missing = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-3',
    body: {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9503, head_sha: 'a'.repeat(40), conclusion: 'success' },
    },
  })
  expect(missing.status).toBe(200)
  expect((sqlite.query('SELECT error_message FROM reviews WHERE id = ?').get(missingId) as any).error_message).toContain(
    'workflow_no_result:',
  )

  // Completed reviews are never overwritten by a late workflow event.
  const completed = await sendActionResult(env, { body: completedPayload(9504, 46), deliveryId: 'wf-run-4' })
  expect(completed.status).toBe(200)
  const completedId = (await completed.json()).reviewId as string
  const lateFailure = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-done-4',
    body: {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9504, head_sha: 'a'.repeat(40), conclusion: 'failure' },
    },
  })
  expect(lateFailure.status).toBe(200)
  expect(await lateFailure.json()).toEqual({ ok: true, ignored: true })
  const completedReview = sqlite.query('SELECT status, state, error_message FROM reviews WHERE id = ?').get(completedId) as any
  expect(completedReview.status).toBe('completed')
  expect(completedReview.state).toBe('completed')
  expect(completedReview.error_message).toBeNull()
})

test('workflow_run webhook rejects wrong installation, head SHA and repository scope', async () => {
  const { env } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const started = await sendActionResult(env, { body: runningPayload(9601, 47), deliveryId: 'wf-scope-run' })
  expect(started.status).toBe(200)
  const reviewId = (await started.json()).reviewId as string

  const cases = [
    {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 888 },
      workflow_run: { id: 9601, head_sha: 'a'.repeat(40), conclusion: 'cancelled' },
    },
    {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9601, head_sha: 'b'.repeat(40), conclusion: 'cancelled' },
    },
    {
      action: 'completed',
      repository: { id: 999999 },
      installation: { id: 777 },
      workflow_run: { id: 9601, head_sha: 'a'.repeat(40), conclusion: 'cancelled' },
    },
    {
      action: 'in_progress',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9601, head_sha: 'a'.repeat(40), conclusion: 'cancelled' },
    },
  ]
  let index = 0
  for (const body of cases) {
    index += 1
    const response = await sendWebhook(env, {
      event: 'workflow_run',
      deliveryId: `wf-scope-${index}`,
      body,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, ignored: true })
  }
  const review = sqlite.query('SELECT status, state, error_message FROM reviews WHERE id = ?').get(reviewId) as any
  expect(review.status).toBe('pending')
  expect(review.state).toBe('running')
  expect(review.error_message).toBeNull()

  // An unsigned workflow_run webhook is rejected before any lookup.
  const unsigned = await sendWebhook(env, {
    event: 'workflow_run',
    deliveryId: 'wf-scope-unsigned',
    includeSignature: false,
    body: {
      action: 'completed',
      repository: { id: 1001 },
      installation: { id: 777 },
      workflow_run: { id: 9601, conclusion: 'cancelled' },
    },
  })
  expect(unsigned.status).toBe(401)
})

test('stale queued or running reviews are reconciled with a clear explanation', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const oldStart = await sendActionResult(env, { body: runningPayload(9701, 48), deliveryId: 'stale-old' })
  expect(oldStart.status).toBe(200)
  const oldId = (await oldStart.json()).reviewId as string
  const freshStart = await sendActionResult(env, { body: runningPayload(9702, 49), deliveryId: 'stale-fresh' })
  expect(freshStart.status).toBe(200)
  const freshId = (await freshStart.json()).reviewId as string

  const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  const freshTime = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  sqlite.prepare('UPDATE reviews SET updated_at = ? WHERE id = ?').run(oldTime, oldId)
  sqlite.prepare('UPDATE reviews SET updated_at = ? WHERE id = ?').run(freshTime, freshId)

  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(list.response.status).toBe(200)
  const oldReview = list.body.reviews.find((review: any) => review.id === oldId)
  const freshReview = list.body.reviews.find((review: any) => review.id === freshId)
  expect(oldReview.state).toBe('failed')
  expect(oldReview.errorMessage).toContain('stale_no_result:')
  expect(oldReview.errorMessage).toContain('within 24 hours')
  expect(freshReview.state).toBe('running')

  const storedOld = sqlite.query('SELECT status, state, error_message FROM reviews WHERE id = ?').get(oldId) as any
  expect(storedOld.status).toBe('failed')
  expect(storedOld.state).toBe('failed')
  expect(storedOld.error_message).toContain('stale_no_result:')
  const storedFresh = sqlite.query('SELECT status, state FROM reviews WHERE id = ?').get(freshId) as any
  expect(storedFresh.status).toBe('pending')
  expect(storedFresh.state).toBe('running')

  // Overview reads apply the same reconciliation.
  const oldStart2 = await sendActionResult(env, { body: runningPayload(9703, 50), deliveryId: 'stale-overview' })
  expect(oldStart2.status).toBe(200)
  const oldId2 = (await oldStart2.json()).reviewId as string
  sqlite.prepare('UPDATE reviews SET updated_at = ? WHERE id = ?').run(oldTime, oldId2)
  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.body.recentReviews.find((review: any) => review.id === oldId2)).toMatchObject({
    status: 'failed',
  })
})

test('stale running Auto-Fix attempts are reconciled with ISO completed_at and stale_no_result failure_reason', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const started = await sendActionResult(env, { body: runningPayload(9704, 51), deliveryId: 'stale-autofix-start' })
  expect(started.status).toBe(200)
  const reviewId = (await started.json()).reviewId as string

  const autofixRunning = await sendAutofixResult(env, {
    deliveryId: 'stale-autofix-running',
    body: {
      version: 1,
      repository: { fullName: 'acme-org/api', id: 1001 },
      pullRequest: { number: 51, headSha: 'a'.repeat(40) },
      workflowRun: { id: 9704 },
      autofix: {
        enabled: true,
        status: 'running',
        maxAttempts: 3,
        eligibleCount: 1,
        excludedCount: 0,
        exclusionReasons: {},
        eligibleFindings: [
          {
            key: 'finding-0123456789abcdef',
            path: 'src/app.ts',
            line: 10,
            category: 'security',
            severity: 'high',
            confidence: 0.9,
          },
        ],
        excludedFindings: [],
        attempts: [
          {
            attemptNumber: 1,
            status: 'running',
            findingKeys: ['finding-0123456789abcdef'],
            changedFiles: [],
          },
        ],
      },
    },
  })
  expect(autofixRunning.status).toBe(200)

  const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString()
  sqlite.prepare('UPDATE review_autofixes SET updated_at = ? WHERE review_id = ?').run(oldTime, reviewId)
  sqlite.prepare('UPDATE fix_attempts SET created_at = ? WHERE review_id = ?').run(oldTime, reviewId)

  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(list.response.status).toBe(200)

  const autofixRow = sqlite
    .query('SELECT status, failure_reason, completed_at FROM review_autofixes WHERE review_id = ?')
    .get(reviewId) as any
  expect(autofixRow.status).toBe('failed')
  expect(autofixRow.failure_reason).toContain('stale_no_result:')
  expect(autofixRow.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)

  const attemptRow = sqlite
    .query('SELECT state, status, completed_at, failure_reason FROM fix_attempts WHERE review_id = ?')
    .get(reviewId) as any
  expect(attemptRow.state).toBe('failed')
  expect(attemptRow.status).toBe('failed')
  expect(attemptRow.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
  expect(attemptRow.failure_reason).toContain('stale_no_result:')
})
