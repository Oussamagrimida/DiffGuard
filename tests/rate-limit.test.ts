import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { resetInstallationTokenCache } from '../src/worker/githubApp'
import {
  TEST_ACTION_TOKEN,
  createActionCredential,
  type MockAppInstallation,
  createAppEnv,
  createMockRateLimiter,
  createTestDb,
  mockGithubApp,
  sendActionResult,
  sendAutofixResult,
  sendSetup,
  sendWebhook,
  signIn,
  sqliteOf,
  startInstall,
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
  const res = await app.request(`${APP_URL}/api/v1/auth/me`, { headers: { Cookie: session.cookie } }, env)
  return (await res.json()) as any
}

async function setupEnvWithRepo(overrides: Record<string, unknown> = {}) {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN, ...overrides })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const aliceMe = await me(env, alice)
  const workspaceId = aliceMe.workspace.id as string
  const mock = mockGithubApp({ installations: [ORG_INSTALLATION] })
  restores.push(mock.restore)
  const started = await startInstall(env, alice, workspaceId)
  await sendSetup(
    env,
    alice,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  const sqlite = sqliteOf(env)
  const repoA = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as { id: string }
  const repoB = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1002')
    .get(workspaceId) as { id: string }
  const credA = await createActionCredential(env, alice, workspaceId, repoA.id, 'a'.repeat(43))
  const credB = await createActionCredential(env, alice, workspaceId, repoB.id, 'b'.repeat(43))
  ;(env as any).__testActionCredential = credA
  return { env, alice, workspaceId, repoA: repoA.id, repoB: repoB.id, credA, credB }
}

function actionPayload(repoFullName: string, repoId: number, runId: number, prNumber = 42) {
  return {
    version: 1,
    status: 'completed',
    repository: { fullName: repoFullName, id: repoId },
    pullRequest: { number: prNumber, title: 'PR', headSha: 'a'.repeat(40), state: 'open' },
    workflowRun: { id: runId, attempt: 1, name: 'AI Review', status: 'completed', conclusion: 'success' },
    summary: 'Clean.',
    findings: [],
  }
}

test('invalid webhook signatures trigger RL_WEBHOOK_INVALID without throttling valid or duplicate webhooks', async () => {
  const whInvalid = createMockRateLimiter(2)
  const env = createAppEnv(createTestDb(), { RL_WEBHOOK_INVALID: whInvalid.limiter })

  // 2 invalid-signature requests return 401; 3rd returns 429; X-Forwarded-For cannot bypass cf-connecting-ip
  for (let i = 0; i < 2; i += 1) {
    const bad = await app.request(
      `${APP_URL}/api/v1/webhooks/github`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GitHub-Event': 'ping',
          'X-GitHub-Delivery': `bad-${i}`,
          'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
          'cf-connecting-ip': '203.0.113.10',
          'x-forwarded-for': `198.51.100.${i}`,
        },
        body: '{}',
      },
      env,
    )
    expect(bad.status).toBe(401)
  }

  const throttled = await app.request(
    `${APP_URL}/api/v1/webhooks/github`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'ping',
        'X-GitHub-Delivery': 'bad-3',
        'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
        'cf-connecting-ip': '203.0.113.10',
        'x-forwarded-for': '198.51.100.99',
      },
      body: '{}',
    },
    env,
  )
  expect(throttled.status).toBe(429)
  expect(throttled.headers.get('Retry-After')).toBe('60')
  expect(await throttled.json()).toEqual({ error: 'Too many invalid webhook requests.' })
  expect(whInvalid.keys.every((k) => !k.includes('203.0.113.10'))).toBe(true)

  // Valid GitHub webhook from the same IP still succeeds and duplicate delivery remains idempotent.
  const valid1 = await sendWebhook(env, { event: 'ping', deliveryId: 'valid-ping-1', body: { zen: 'ok' } })
  expect(valid1.status).toBe(200)
  const validDup = await sendWebhook(env, { event: 'ping', deliveryId: 'valid-ping-1', body: { zen: 'ok' } })
  expect(validDup.status).toBe(200)
  expect(await validDup.json()).toEqual({ ok: true, duplicate: true })
})

test('Action reporting separates RL_ACTION_ABUSE from RL_ACTION_VERIFIED and isolates repositories', async () => {
  const abuse = createMockRateLimiter(2)
  const verified = createMockRateLimiter(2)
  const { env, repoA, repoB, credA, credB } = await setupEnvWithRepo({
    RL_ACTION_ABUSE: abuse.limiter,
    RL_ACTION_VERIFIED: verified.limiter,
  })

  // Unauthenticated requests claiming credA's Key-Id with a bad signature increment RL_ACTION_ABUSE, not credA's RL_ACTION_VERIFIED.
  for (let i = 0; i < 2; i += 1) {
    const bad = await sendActionResult(env, {
      body: actionPayload('acme-org/api', 1001, 8000 + i),
      keyId: credA.credentialId,
      secret: 'wrong'.padEnd(43, 'x'),
      deliveryId: `bad-act-${i}`,
    })
    expect(bad.status).toBe(401)
  }
  const abuseLimited = await sendActionResult(env, {
    body: actionPayload('acme-org/api', 1001, 8003),
    keyId: credA.credentialId,
    secret: 'wrong'.padEnd(43, 'x'),
    deliveryId: 'bad-act-3',
  })
  expect(abuseLimited.status).toBe(429)
  expect(verified.counts.size).toBe(0)

  // Valid requests for repoA hit verified limit after 2 requests (including /action/autofix), while repoB remains isolated.
  const ok1 = await sendActionResult(env, {
    body: actionPayload('acme-org/api', 1001, 8101),
    keyId: credA.credentialId,
    secret: credA.secret,
    deliveryId: 'ok-a-1',
  })
  expect(ok1.status).toBe(200)

  const ok2 = await sendAutofixResult(env, {
    body: {
      version: 1,
      repository: { fullName: 'acme-org/api', id: 1001 },
      pullRequest: { number: 42, headSha: 'a'.repeat(40) },
      workflowRun: { id: 8101 },
      autofix: { enabled: false, status: 'disabled', eligibleCount: 0, excludedCount: 0, eligibleFindings: [], excludedFindings: [], attempts: [] },
    },
    keyId: credA.credentialId,
    secret: credA.secret,
    deliveryId: 'ok-a-2',
  })
  expect(ok2.status).toBe(200)

  const limitedA = await sendActionResult(env, {
    body: actionPayload('acme-org/api', 1001, 8102),
    keyId: credA.credentialId,
    secret: credA.secret,
    deliveryId: 'ok-a-3',
  })
  expect(limitedA.status).toBe(429)
  expect(limitedA.headers.get('Retry-After')).toBe('60')
  expect(verified.counts.get(`act-ok:${repoA}`)).toBe(3)

  const okB = await sendActionResult(env, {
    body: actionPayload('acme-org/web', 1002, 8201),
    keyId: credB.credentialId,
    secret: credB.secret,
    deliveryId: 'ok-b-1',
  })
  expect(okB.status).toBe(200)
  expect(verified.counts.get(`act-ok:${repoB}`)).toBe(1)
})

test('invitation token endpoints enforce RL_INVITE_TOKEN without exposing raw tokens and isolate users', async () => {
  const inviteLimiter = createMockRateLimiter(2)
  const env = createAppEnv(createTestDb(), { RL_INVITE_TOKEN: inviteLimiter.limiter })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })

  const secretToken = 'secret-invite-token-value-123456'
  for (let i = 0; i < 2; i += 1) {
    const res = await app.request(
      `${APP_URL}/api/v1/invitations/${secretToken}`,
      { headers: { Cookie: alice.cookie } },
      env,
    )
    expect(res.status).toBe(200)
  }
  const limitedAccept = await app.request(
    `${APP_URL}/api/v1/invitations/${secretToken}/accept`,
    { method: 'POST', headers: { Cookie: alice.cookie } },
    env,
  )
  expect(limitedAccept.status).toBe(429)
  expect(inviteLimiter.keys.every((k) => !k.includes(secretToken))).toBe(true)

  // Bob has an independent actor budget when inspecting a different token.
  const bobRes = await app.request(
    `${APP_URL}/api/v1/invitations/different-token-value-999`,
    { headers: { Cookie: bob.cookie } },
    env,
  )
  expect(bobRes.status).toBe(200)
})

test('sensitive credential and invitation mutations enforce RL_SENSITIVE_MUTATION per actor and workspace', async () => {
  const mutLimiter = createMockRateLimiter(2)
  const { env, alice, workspaceId, repoA } = await setupEnvWithRepo({
    RL_SENSITIVE_MUTATION: mutLimiter.limiter,
  })
  mutLimiter.counts.clear()

  // Create second org workspace for Alice.
  const ws2Res = await app.request(
    `${APP_URL}/api/v1/workspaces`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ name: 'Org Two' }),
    },
    env,
  )
  expect(ws2Res.status).toBe(201)
  const ws2Id = ((await ws2Res.json()) as any).workspace.id as string

  // 2 credential rotations in workspace 1 succeed; 3rd returns 429.
  for (let i = 0; i < 2; i += 1) {
    const res = await app.request(
      `${APP_URL}/api/v1/workspaces/${workspaceId}/repositories/${repoA}/action-credential`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
        body: JSON.stringify({ secret: `${i}`.repeat(43) }),
      },
      env,
    )
    expect(res.status).toBe(201)
  }
  const limited = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/repositories/${repoA}/action-credential/revoke`,
    { method: 'POST', headers: { Cookie: alice.cookie } },
    env,
  )
  expect(limited.status).toBe(429)

  // Alice in workspace 2 is isolated and succeeds.
  const invWs2 = await app.request(
    `${APP_URL}/api/v1/workspaces/${ws2Id}/invitations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ email: 'new@example.test', role: 'member' }),
    },
    env,
  )
  expect(invWs2.status).toBe(201)
})

test('unavailable or failing RateLimit bindings fail open without returning 500', async () => {
  const failing = createMockRateLimiter(1, { throwError: true })
  const { env, alice, workspaceId, repoA, credA } = await setupEnvWithRepo({
    RL_WEBHOOK_INVALID: failing.limiter,
    RL_ACTION_ABUSE: failing.limiter,
    RL_ACTION_VERIFIED: failing.limiter,
    RL_INVITE_TOKEN: failing.limiter,
    RL_SENSITIVE_MUTATION: failing.limiter,
  })

  const badWebhook = await sendWebhook(env, {
    event: 'ping',
    deliveryId: 'fail-open-wh',
    signature: 'sha256=' + '0'.repeat(64),
    body: {},
  })
  expect(badWebhook.status).toBe(401)

  const okAction = await sendActionResult(env, {
    body: actionPayload('acme-org/api', 1001, 8901),
    keyId: credA.credentialId,
    secret: credA.secret,
    deliveryId: 'fail-open-act',
  })
  expect(okAction.status).toBe(200)

  const okCred = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/repositories/${repoA}/action-credential`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: alice.cookie },
      body: JSON.stringify({ secret: 'z'.repeat(43) }),
    },
    env,
  )
  expect(okCred.status).toBe(201)
})
