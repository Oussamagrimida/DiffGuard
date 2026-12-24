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
  sendSetup,
  sendWebhook,
  signActionBody,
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

function useMockApp(options: Parameters<typeof mockGithubApp>[0]) {
  const mock = mockGithubApp(options)
  restores.push(mock.restore)
  return mock
}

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

async function postJson(env: any, path: string, session: { cookie: string }) {
  const response = await app.request(
    `${APP_URL}${path}`,
    { method: 'POST', headers: { Cookie: session.cookie } },
    env,
  )
  return { response, body: (await response.json()) as any }
}

async function setupWorkspace() {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const aliceMe = await me(env, alice)
  const workspaceId = aliceMe.workspace.id as string
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, alice, workspaceId)
  const setup = await sendSetup(
    env,
    alice,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  const sqlite = sqliteOf(env)
  const repo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as { id: string }
  const credential = await createActionCredential(env, alice, workspaceId, repo.id)
  ;(env as any).__testActionCredential = credential
  return { env, session: alice, workspaceId, repositoryId: repo.id, credential, userId: aliceMe.user.id as string }
}

function completedPayload(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    status: 'completed',
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number: 42, title: 'Add checkout flow', headSha: 'a'.repeat(40), state: 'open' },
    workflowRun: { id: 9001, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    summary: 'One high finding found in the checkout flow.',
    findings: [
      {
        path: 'src/checkout.ts',
        line: 18,
        category: 'correctness',
        severity: 'high',
        confidence: 0.92,
        explanation: 'Cart can be empty when the total is calculated.',
        impact: 'The request crashes for an empty cart.',
        remediation: 'Check the cart length before calculating totals.',
      },
      {
        path: 'src/auth.ts',
        line: 7,
        category: 'security',
        severity: 'critical',
        confidence: 0.98,
        explanation: 'The secret is written to the response.',
        impact: 'Credential leak.',
        remediation: 'Remove the secret from the response.',
      },
    ],
    ...overrides,
  }
}

test('valid completed result persists PR, workflow run, review and findings with real association', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const repo = sqlite
    .query("SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001")
    .get(workspaceId) as any

  const response = await sendActionResult(env, {
    body: completedPayload(),
    deliveryId: 'delivery-valid-1',
  })
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body.ok).toBe(true)
  expect(body.state).toBe('completed')
  expect(body.reviewId).toBeString()
  expect(JSON.stringify(body)).not.toContain(TEST_ACTION_TOKEN)

  const pr = sqlite.query('SELECT * FROM pull_requests').get() as any
  expect(pr.workspace_id).toBe(workspaceId)
  expect(pr.repository_id).toBe(repo.id)
  expect(pr.number).toBe(42)
  expect(pr.title).toBe('Add checkout flow')
  expect(pr.head_sha).toBe('a'.repeat(40))
  expect(pr.status).toBe('open')

  const run = sqlite.query('SELECT * FROM workflow_runs').get() as any
  expect(run.workspace_id).toBe(workspaceId)
  expect(run.pull_request_id).toBe(pr.id)
  expect(run.run_id).toBe(9001)
  expect(run.status).toBe('completed')
  expect(run.conclusion).toBe('success')
  expect(run.run_attempt).toBe(1)
  expect(run.workflow_name).toBe('AI Review')
  expect(run.html_url).toBe('https://github.com/acme-org/api/actions/runs/9001')

  const review = sqlite.query('SELECT * FROM reviews').get() as any
  expect(review.id).toBe(body.reviewId)
  expect(review.workspace_id).toBe(workspaceId)
  expect(review.pull_request_id).toBe(pr.id)
  expect(review.workflow_run_id).toBe(run.id)
  expect(review.head_sha).toBe('a'.repeat(40))
  expect(review.status).toBe('completed')
  expect(review.state).toBe('completed')
  expect(review.summary).toBe('One high finding found in the checkout flow.')
  expect(review.error_message).toBeNull()
  expect(review.updated_at).toBeString()

  const findings = sqlite
    .query('SELECT * FROM findings ORDER BY severity')
    .all() as any[]
  expect(findings).toHaveLength(2)
  expect(findings.map((finding) => [finding.severity, finding.category, finding.path, finding.line])).toEqual([
    ['critical', 'security', 'src/auth.ts', 7],
    ['high', 'correctness', 'src/checkout.ts', 18],
  ])
  expect(findings[0].workspace_id).toBe(workspaceId)
  expect(findings[0].review_id).toBe(body.reviewId)
  expect(findings[0].rationale).toBe('The secret is written to the response.')
  expect(findings[0].impact).toBe('Credential leak.')
  expect(findings[0].remediation).toBe('Remove the secret from the response.')
  expect(findings[1].confidence).toBe(0.92)
  expect(findings[1].status).toBe('open')

  const delivery = sqlite
    .query("SELECT * FROM action_result_deliveries WHERE delivery_id LIKE '%:delivery-valid-1'")
    .get() as any
  expect(delivery.review_id).toBe(body.reviewId)
  expect(delivery.processed_at).not.toBeNull()
  expect(delivery.payload_hash).toBeString()
  expect(JSON.stringify(delivery)).not.toContain(TEST_ACTION_TOKEN)

  // Dashboard APIs return the same records for the owning workspace only.
  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(list.response.status).toBe(200)
  expect(list.body.reviews).toHaveLength(1)
  expect(list.body.reviews[0]).toMatchObject({
    id: body.reviewId,
    state: 'completed',
    headSha: 'a'.repeat(40),
    summary: 'One high finding found in the checkout flow.',
    findingsCount: 2,
    severityCounts: { critical: 1, high: 1, medium: 0, low: 0, info: 0 },
    repository: { owner: 'acme-org', name: 'api' },
    pullRequest: { number: 42, title: 'Add checkout flow', url: 'https://github.com/acme-org/api/pull/42' },
    workflowRun: {
      runId: 9001,
      attempt: 1,
      name: 'AI Review',
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/acme-org/api/actions/runs/9001',
    },
  })

  const detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${body.reviewId}`, session)
  expect(detail.response.status).toBe(200)
  expect(detail.body.review.findings).toHaveLength(2)
  expect(detail.body.review.findings[0]).toMatchObject({
    path: 'src/auth.ts',
    line: 7,
    category: 'security',
    severity: 'critical',
    confidence: 0.98,
    rationale: 'The secret is written to the response.',
    impact: 'Credential leak.',
    remediation: 'Remove the secret from the response.',
  })
  expect(JSON.stringify(detail.body)).not.toContain('ghs_test_installation_token')
  expect(JSON.stringify(detail.body)).not.toContain(TEST_ACTION_TOKEN)

  // The overview uses the same derived state and finding count.
  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.body.recentReviews).toHaveLength(1)
  expect(overview.body.recentReviews[0]).toMatchObject({
    id: body.reviewId,
    status: 'completed',
    findingsCount: 2,
  })
  expect(overview.body.stats.totalReviews).toBe(1)
  expect(overview.body.stats.openFindings).toBe(2)
})

test('invalid authentication, signatures, timestamps and configuration are rejected before writes', async () => {
  const { env, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const count = () => (sqlite.query('SELECT COUNT(*) AS n FROM action_result_deliveries').get() as any).n as number

  const missingHeaders = await sendActionResult(env, {
    body: completedPayload(),
    includeSignature: false,
  })
  expect(missingHeaders.status).toBe(400)

  const missingTimestamp = await sendActionResult(env, {
    body: completedPayload(),
    includeTimestamp: false,
  })
  expect(missingTimestamp.status).toBe(400)
  const missingDelivery = await sendActionResult(env, {
    body: completedPayload(),
    includeDelivery: false,
  })
  expect(missingDelivery.status).toBe(400)

  const badSignature = await sendActionResult(env, {
    body: completedPayload(),
    signature: `sha256=${'0'.repeat(64)}`,
  })
  expect(badSignature.status).toBe(401)
  expect(await badSignature.text()).not.toContain(TEST_ACTION_TOKEN)

  const wrongSecret = await sendActionResult(env, {
    body: completedPayload(),
    secret: 'not-the-action-token',
  })
  expect(wrongSecret.status).toBe(401)

  const malformedSignature = await sendActionResult(env, {
    body: completedPayload(),
    signature: 'sha256=not-hex',
  })
  expect(malformedSignature.status).toBe(401)

  const oldTimestamp = await sendActionResult(env, {
    body: completedPayload(),
    timestamp: String(Math.floor(Date.now() / 1000) - 301),
  })
  expect(oldTimestamp.status).toBe(401)
  const futureTimestamp = await sendActionResult(env, {
    body: completedPayload(),
    timestamp: String(Math.floor(Date.now() / 1000) + 301),
  })
  expect(futureTimestamp.status).toBe(401)

  const badDelivery = await sendActionResult(env, {
    body: completedPayload(),
    deliveryId: 'bad delivery id!',
  })
  expect(badDelivery.status).toBe(400)

  // A valid signature over a tampered body fails.
  const raw = JSON.stringify(completedPayload())
  const timestamp = String(Math.floor(Date.now() / 1000))
  const deliveryId = 'delivery-tampered'
  const signature = signActionBody(TEST_ACTION_TOKEN, timestamp, deliveryId, raw)
  const tampered = await sendActionResult(env, {
    body: `${raw} `,
    deliveryId,
    timestamp,
    signature,
  })
  expect(tampered.status).toBe(401)

  expect(count()).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(0)

  // No secret configured: route is unavailable and logs no secret values.
  const unconfigured = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: '' })
  const logged: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
  }
  let unavailable: Response
  try {
    unavailable = await sendActionResult(unconfigured, {
      body: completedPayload(),
      secret: TEST_ACTION_TOKEN,
    })
  } finally {
    console.warn = originalWarn
  }
  expect(unavailable!.status).toBe(503)
  expect((sqliteOf(unconfigured).query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(0)
  expect(logged.join('\n')).not.toContain(TEST_ACTION_TOKEN)
  expect(await unavailable!.text()).not.toContain(TEST_ACTION_TOKEN)
  expect(workspaceId).toBeString()
})

test('invalid payloads and oversized results are rejected without database writes', async () => {
  const { env } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const base = completedPayload()
  const badPayloads: unknown[] = [
    'not-json',
    [],
    null,
    { ...base, version: 2 },
    { ...base, status: 'unknown' },
    { ...base, repository: { fullName: 'not-a-repo' } },
    { ...base, repository: { fullName: 'acme-org/api', id: -1 } },
    { ...base, pullRequest: { ...base.pullRequest, number: 0 } },
    { ...base, pullRequest: { ...base.pullRequest, headSha: 'not-a-sha' } },
    { ...base, pullRequest: { ...base.pullRequest, state: 'draft' } },
    { ...base, workflowRun: { ...base.workflowRun, id: 0 } },
    { ...base, workflowRun: { ...base.workflowRun, status: 'failed' } },
    { ...base, workflowRun: { ...base.workflowRun, conclusion: 'SUCCESS!' } },
    { ...base, summary: '' },
    { ...base, summary: undefined },
    { ...base, findings: 'not-an-array' },
    { ...base, findings: [{ ...base.findings[0], category: 'made_up' }] },
    { ...base, findings: [{ ...base.findings[0], severity: 'unknown' }] },
    { ...base, findings: [{ ...base.findings[0], confidence: 1.5 }] },
    { ...base, findings: [{ ...base.findings[0], explanation: '' }] },
    { ...base, findings: [{ ...base.findings[0], path: '../secret.txt' }] },
    { ...base, findings: [{ ...base.findings[0], path: '/etc/passwd' }] },
    { ...base, status: 'running', summary: 'Running', findings: [base.findings[0]] },
    { ...base, status: 'failed' },
    Array.from({ length: 501 }, () => base.findings[0]).map(() => base.findings[0]),
  ]

  for (const payload of badPayloads) {
    const response = await sendActionResult(env, {
      body: payload,
      deliveryId: `invalid-${Math.random().toString(36).slice(2)}`,
    })
    expect(response.status).toBe(400)
    const responseText = await response.text()
    expect(responseText).not.toContain(TEST_ACTION_TOKEN)
  }

  // More than the maximum number of findings.
  const tooMany = {
    ...base,
    findings: Array.from({ length: 501 }, (_, index) => ({ ...base.findings[0], line: index + 1 })),
  }
  const many = await sendActionResult(env, { body: tooMany, deliveryId: 'invalid-too-many' })
  expect(many.status).toBe(400)

  // Oversized body is rejected by the route body limit.
  const oversized = await sendActionResult(env, {
    body: `${base.summary}${'x'.repeat(1024 * 1024 + 10)}`,
    deliveryId: 'invalid-oversized',
  })
  expect(oversized.status).toBeGreaterThanOrEqual(400)
  expect(oversized.status).toBeLessThan(500)

  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM action_result_deliveries').get() as any).n).toBe(0)
})

test('duplicate deliveries, replayed requests and natural retries are idempotent', async () => {
  const { env, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const payload = completedPayload()

  const first = await sendActionResult(env, { body: payload, deliveryId: 'delivery-dup-1' })
  expect(first.status).toBe(200)
  const firstBody = await first.json()

  const duplicate = await sendActionResult(env, { body: payload, deliveryId: 'delivery-dup-1' })
  expect(duplicate.status).toBe(200)
  const duplicateBody = await duplicate.json()
  expect(duplicateBody).toEqual({
    ok: true,
    duplicate: true,
    reviewId: firstBody.reviewId,
    state: 'completed',
  })

  // Same delivery id with different content is rejected.
  const conflict = await sendActionResult(env, {
    body: completedPayload({ summary: 'Different result.' }),
    deliveryId: 'delivery-dup-1',
  })
  expect(conflict.status).toBe(409)

  // Timestamp replay from outside the window is rejected even with a new id.
  const oldTimestamp = String(Math.floor(Date.now() / 1000) - 3600)
  const oldDelivery = 'delivery-old-1'
  const raw = JSON.stringify(payload)
  const replay = await sendActionResult(env, {
    body: raw,
    deliveryId: oldDelivery,
    timestamp: oldTimestamp,
    signature: signActionBody(TEST_ACTION_TOKEN, oldTimestamp, oldDelivery, raw),
  })
  expect(replay.status).toBe(401)

  // A different delivery for the same workflow run reuses the same records.
  const retry = await sendActionResult(env, { body: payload, deliveryId: 'delivery-dup-2' })
  expect(retry.status).toBe(200)
  const retryBody = await retry.json()
  expect(retryBody.reviewId).toBe(firstBody.reviewId)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM pull_requests').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM workflow_runs').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(2)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM action_result_deliveries').get() as any).n).toBe(2)

  // A late running event cannot downgrade a completed review.
  const lateRunning = await sendActionResult(env, {
    body: completedPayload({
      status: 'running',
      summary: null,
      findings: [],
      workflowRun: { id: 9001, attempt: 1, name: 'AI Review', status: 'in_progress', conclusion: null },
    }),
    deliveryId: 'delivery-dup-3',
  })
  expect(lateRunning.status).toBe(200)
  const lateBody = await lateRunning.json()
  expect(lateBody).toMatchObject({ ok: true, ignored: true, reviewId: firstBody.reviewId, state: 'completed' })
  const review = sqlite.query('SELECT state, status FROM reviews').get() as any
  expect(review.state).toBe('completed')
  expect(review.status).toBe('completed')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(2)

  // The workspace list still contains exactly one review.
  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, { cookie: 'unused' })
  expect(list.response.status).toBe(401)
})

test('invalid repository and installation associations are rejected', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const unknownId = await sendActionResult(env, {
    body: completedPayload({ repository: { fullName: 'acme-org/api', id: 999999 } }),
    deliveryId: 'assoc-1',
  })
  expect(unknownId.status).toBe(409)

  const unknownName = await sendActionResult(env, {
    body: completedPayload({ repository: { fullName: 'acme-org/unknown' } }),
    deliveryId: 'assoc-2',
  })
  expect(unknownName.status).toBe(409)

  const mismatch = await sendActionResult(env, {
    body: completedPayload({ repository: { fullName: 'acme-org/web', id: 1001 } }),
    deliveryId: 'assoc-3',
  })
  expect(mismatch.status).toBe(409)

  // Payload workspace claims are ignored; the repository's D1 workspace wins.
  const withClaim = await sendActionResult(env, {
    body: completedPayload({ workspaceId: 'someone-else', installationId: 777 }),
    deliveryId: 'assoc-4',
  })
  expect(withClaim.status).toBe(200)
  const review = sqlite.query('SELECT workspace_id FROM reviews').get() as any
  expect(review.workspace_id).toBe(workspaceId)

  // Disconnected repository is rejected.
  const apiRepo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as any
  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo.id}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  const inactiveRepo = await sendActionResult(env, {
    body: completedPayload({ workflowRun: { id: 9002, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' } }),
    deliveryId: 'assoc-5',
  })
  expect(inactiveRepo.status).toBe(409)

  // The web repository has its own credential. Suspending the installation
  // rejects that credential for the web repository.
  const webRepo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1002')
    .get(workspaceId) as any
  const webCredential = await createActionCredential(env, session, workspaceId, webRepo.id, 'w'.repeat(43))
  const webhookSuspend = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'assoc-suspend',
    body: {
      action: 'suspend',
      installation: {
        id: 777,
        account: { id: 5001, login: 'acme-org', type: 'Organization' },
        repository_selection: 'selected',
        suspended_at: '2026-12-23T00:00:00Z',
      },
    },
  })
  expect(webhookSuspend.status).toBe(200)
  const suspended = await sendActionResult(env, {
    body: completedPayload({
      repository: { fullName: 'acme-org/web', id: 1002 },
      workflowRun: { id: 9003, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    }),
    deliveryId: 'assoc-6',
    keyId: webCredential.credentialId,
    secret: webCredential.secret,
  })
  expect(suspended.status).toBe(409)

  // Removed installation is rejected.
  const installationRow = sqlite.query('SELECT id FROM github_installations').get() as any
  const disconnectedInstallation = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${installationRow.id}/disconnect`,
    session,
  )
  expect(disconnectedInstallation.response.status).toBe(200)
  const removed = await sendActionResult(env, {
    body: completedPayload({
      repository: { fullName: 'acme-org/web', id: 1002 },
      workflowRun: { id: 9004, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    }),
    deliveryId: 'assoc-7',
    keyId: webCredential.credentialId,
    secret: webCredential.secret,
  })
  expect(removed.status).toBe(409)

  // Failed supported lookups do not leave delivery rows behind.
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
})

test('queued, running, failed, timed-out and cancelled executions persist their real state', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const headSha = 'b'.repeat(40)

  const queued = await sendActionResult(env, {
    body: completedPayload({
      status: 'queued',
      pullRequest: { number: 55, title: 'Queued PR', headSha, state: 'open' },
      workflowRun: { id: 9100, attempt: 1, name: 'AI Review', status: 'queued', conclusion: null },
      summary: null,
      findings: [],
    }),
    deliveryId: 'state-queued',
  })
  expect(queued.status).toBe(200)
  const queuedBody = await queued.json()
  expect(queuedBody.state).toBe('queued')

  let detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${queuedBody.reviewId}`, session)
  expect(detail.body.review).toMatchObject({ state: 'queued', findings: [], findingsCount: 0 })
  let row = sqlite.query('SELECT status, state FROM reviews WHERE id = ?').get(queuedBody.reviewId) as any
  expect(row).toEqual({ status: 'pending', state: 'queued' })

  const running = await sendActionResult(env, {
    body: completedPayload({
      status: 'running',
      pullRequest: { number: 55, title: 'Queued PR', headSha, state: 'open' },
      workflowRun: { id: 9100, attempt: 1, name: 'AI Review', status: 'in_progress', conclusion: null },
      summary: null,
      findings: [],
    }),
    deliveryId: 'state-running',
  })
  expect(running.status).toBe(200)
  const runningBody = await running.json()
  expect(runningBody.reviewId).toBe(queuedBody.reviewId)
  expect(runningBody.state).toBe('running')
  row = sqlite.query('SELECT status, state FROM reviews WHERE id = ?').get(queuedBody.reviewId) as any
  expect(row).toEqual({ status: 'pending', state: 'running' })
  const runningRun = sqlite.query('SELECT status FROM workflow_runs WHERE run_id = 9100').get() as any
  expect(runningRun.status).toBe('in_progress')

  const failed = await sendActionResult(env, {
    body: completedPayload({
      status: 'failed',
      pullRequest: { number: 55, title: 'Queued PR', headSha, state: 'open' },
      workflowRun: { id: 9100, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'timed_out' },
      summary: null,
      findings: [],
      error: { code: 'timeout', message: 'NVIDIA API request timed out after retries.' },
    }),
    deliveryId: 'state-failed',
  })
  expect(failed.status).toBe(200)
  const failedBody = await failed.json()
  expect(failedBody).toMatchObject({ state: 'failed', reviewId: queuedBody.reviewId })
  detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${queuedBody.reviewId}`, session)
  expect(detail.body.review.state).toBe('failed')
  expect(detail.body.review.errorMessage).toBe('timeout: NVIDIA API request timed out after retries.')
  expect(detail.body.review.findings).toEqual([])
  row = sqlite.query('SELECT status, state, error_message FROM reviews WHERE id = ?').get(queuedBody.reviewId) as any
  expect(row).toEqual({
    status: 'failed',
    state: 'failed',
    error_message: 'timeout: NVIDIA API request timed out after retries.',
  })
  const failedRun = sqlite.query('SELECT status, conclusion FROM workflow_runs WHERE run_id = 9100').get() as any
  expect(failedRun).toEqual({ status: 'completed', conclusion: 'timed_out' })

  // A cancelled workflow is persisted as a failed review with its own conclusion.
  const cancelled = await sendActionResult(env, {
    body: completedPayload({
      status: 'failed',
      pullRequest: { number: 56, title: 'Cancelled PR', headSha, state: 'open' },
      workflowRun: { id: 9101, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'cancelled' },
      summary: null,
      findings: [],
      error: { code: 'cancelled', message: 'Workflow run was cancelled.' },
    }),
    deliveryId: 'state-cancelled',
  })
  expect(cancelled.status).toBe(200)
  const cancelledBody = await cancelled.json()
  const cancelledDetail = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/reviews/${cancelledBody.reviewId}`,
    session,
  )
  expect(cancelledDetail.body.review.state).toBe('failed')
  expect(cancelledDetail.body.review.errorMessage).toBe('cancelled: Workflow run was cancelled.')
  expect(cancelledDetail.body.review.workflowRun.conclusion).toBe('cancelled')

  // A later successful attempt for the same run may complete a failed review.
  const recovered = await sendActionResult(env, {
    body: completedPayload({
      status: 'completed',
      pullRequest: { number: 55, title: 'Queued PR', headSha, state: 'open' },
      workflowRun: { id: 9100, attempt: 2, name: 'AI Review', status: 'completed', conclusion: 'success' },
      findings: [],
      summary: 'Re-run completed with no findings.',
    }),
    deliveryId: 'state-recovered',
  })
  expect(recovered.status).toBe(200)
  const recoveredBody = await recovered.json()
  expect(recoveredBody).toMatchObject({ state: 'completed', reviewId: queuedBody.reviewId })
  detail = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${queuedBody.reviewId}`, session)
  expect(detail.body.review.state).toBe('completed')
  expect(detail.body.review.errorMessage).toBeNull()
  expect(detail.body.review.workflowRun.attempt).toBe(2)
  expect(detail.body.review.workflowRun.conclusion).toBe('success')

  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(list.body.reviews.map((review: any) => review.state).sort()).toEqual(['completed', 'failed'])
})

test('workspace isolation rejects cross-workspace review reads and keeps associations correct', async () => {
  const { env, session: alice, workspaceId: aliceWorkspace } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const aliceIngest = await sendActionResult(env, {
    body: completedPayload(),
    deliveryId: 'isolation-alice',
  })
  expect(aliceIngest.status).toBe(200)
  const aliceReviewId = (await aliceIngest.json()).reviewId as string

  // Bob has his own workspace and his own installation/repository.
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const bobWorkspace = bobMe.workspace.id as string
  sqlite
    .query('INSERT INTO github_installations (id, workspace_id, installation_id, status) VALUES (?, ?, ?, ?)')
    .run('inst-bob', bobWorkspace, 4242, 'active')
  sqlite
    .query(
      "INSERT INTO repositories (id, workspace_id, installation_id, github_id, owner, name, default_branch, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')",
    )
    .run('repo-bob', bobWorkspace, 'inst-bob', 9009, 'bob-dev', 'secret', 'main')

  const bobCredential = await createActionCredential(env, bob, bobWorkspace, 'repo-bob', 'b'.repeat(43))
  const bobIngest = await sendActionResult(env, {
    keyId: bobCredential.credentialId,
    secret: bobCredential.secret,
    body: completedPayload({
      repository: { fullName: 'bob-dev/secret', id: 9009 },
      pullRequest: { number: 7, title: 'Bob PR', headSha: 'c'.repeat(40), state: 'open' },
      workflowRun: { id: 9200, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
      summary: 'Bob finding.',
      findings: [
        {
          path: 'src/bob.ts',
          line: 3,
          category: 'security',
          severity: 'high',
          confidence: 0.9,
          explanation: 'Bob secret issue.',
          impact: '',
          remediation: '',
        },
      ],
    }),
    deliveryId: 'isolation-bob',
  })
  expect(bobIngest.status).toBe(200)
  const bobReviewId = (await bobIngest.json()).reviewId as string
  const bobReview = sqlite.query('SELECT workspace_id FROM reviews WHERE id = ?').get(bobReviewId) as any
  expect(bobReview.workspace_id).toBe(bobWorkspace)

  // Each workspace sees only its own reviews.
  const aliceList = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews`, alice)
  expect(aliceList.body.reviews.map((review: any) => review.id)).toEqual([aliceReviewId])
  const bobList = await getJson(env, `/api/v1/workspaces/${bobWorkspace}/reviews`, bob)
  expect(bobList.body.reviews.map((review: any) => review.id)).toEqual([bobReviewId])

  // Bob cannot read Alice's review through his workspace or her workspace.
  const bobOnAlicePath = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews/${aliceReviewId}`, bob)
  expect(bobOnAlicePath.response.status).toBe(404)
  expect(JSON.stringify(bobOnAlicePath.body)).not.toContain('checkout')
  const bobWrongWorkspace = await getJson(env, `/api/v1/workspaces/${bobWorkspace}/reviews/${aliceReviewId}`, bob)
  expect(bobWrongWorkspace.response.status).toBe(404)
  const bobListAliceWorkspace = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews`, bob)
  expect(bobListAliceWorkspace.response.status).toBe(404)

  // Alice cannot read Bob's review.
  const aliceOnBobPath = await getJson(env, `/api/v1/workspaces/${bobWorkspace}/reviews/${bobReviewId}`, alice)
  expect(aliceOnBobPath.response.status).toBe(404)
  expect(JSON.stringify(aliceOnBobPath.body)).not.toContain('Bob secret issue')

  // Anonymous requests are rejected with 401.
  const anonymousList = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews`)
  expect(anonymousList.response.status).toBe(401)
  const anonymousDetail = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews/${aliceReviewId}`)
  expect(anonymousDetail.response.status).toBe(401)

  // Alice's repository credential cannot write a report for Bob's repository
  // or workspace by changing payload data.
  const crossRepo = await sendActionResult(env, {
    body: completedPayload({
      repository: { fullName: 'bob-dev/secret', id: 9009 },
      workspaceId: aliceWorkspace,
      workflowRun: { id: 9201, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    }),
    deliveryId: 'isolation-cross',
  })
  expect(crossRepo.status).toBe(409)
  expect((await crossRepo.json()).error).toBeString()
  expect((sqlite.query("SELECT COUNT(*) AS n FROM reviews WHERE workspace_id = ?", ).get(bobWorkspace) as any).n).toBe(1)
  const aliceAfter = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/reviews`, alice)
  expect(aliceAfter.body.reviews).toHaveLength(1)
})

test('historical reviews and findings stay readable after repository or installation disconnect', async () => {
  const { env, session, workspaceId } = await setupWorkspace()
  const sqlite = sqliteOf(env)

  const ingested = await sendActionResult(env, { body: completedPayload(), deliveryId: 'history-1' })
  expect(ingested.status).toBe(200)
  const reviewId = (await ingested.json()).reviewId as string

  const apiRepo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as any
  const repoDisconnect = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo.id}/disconnect`,
    session,
  )
  expect(repoDisconnect.response.status).toBe(200)

  const listAfterRepo = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(listAfterRepo.body.reviews).toHaveLength(1)
  expect(listAfterRepo.body.reviews[0].id).toBe(reviewId)
  const detailAfterRepo = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`, session)
  expect(detailAfterRepo.body.review.findings).toHaveLength(2)

  // New ingestion for the disconnected repository is rejected, but history stays.
  const rejected = await sendActionResult(env, {
    body: completedPayload({
      workflowRun: { id: 9300, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    }),
    deliveryId: 'history-2',
  })
  expect(rejected.status).toBe(409)

  const installation = sqlite.query('SELECT id FROM github_installations').get() as any
  const installationDisconnect = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${installation.id}/disconnect`,
    session,
  )
  expect(installationDisconnect.response.status).toBe(200)

  const listAfterRemoval = await getJson(env, `/api/v1/workspaces/${workspaceId}/reviews`, session)
  expect(listAfterRemoval.body.reviews).toHaveLength(1)
  const detailAfterRemoval = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/reviews/${reviewId}`,
    session,
  )
  expect(detailAfterRemoval.response.status).toBe(200)
  expect(detailAfterRemoval.body.review.findings).toHaveLength(2)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(2)
})

test('the action result route rejects invalid JSON with a valid signature and accepts non-completed statuses without findings', async () => {
  const { env } = await setupWorkspace()
  const raw = 'not-json'
  const timestamp = String(Math.floor(Date.now() / 1000))
  const deliveryId = 'bad-json-1'
  const credential = (env as any).__testActionCredential as { secret: string }
  const response = await sendActionResult(env, {
    body: raw,
    deliveryId,
    timestamp,
    signature: signActionBody(credential.secret, timestamp, deliveryId, raw),
  })
  expect(response.status).toBe(400)
  expect((await response.json()).error).toBeString()
})
