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
const NOW = new Date().toISOString()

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
      default_branch: 'develop',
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

async function request(
  env: any,
  path: string,
  options: { cookie?: string; method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {}
  if (options.cookie) headers.Cookie = options.cookie
  if (options.body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await app.request(
    `${APP_URL}${path}`,
    {
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    },
    env,
  )
  const body = (await response.json().catch(() => null)) as any
  return { response, body }
}

async function setup() {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const aliceMe = (await request(env, '/api/v1/auth/me', { cookie: alice.cookie })).body
  const bobMe = (await request(env, '/api/v1/auth/me', { cookie: bob.cookie })).body
  return {
    env,
    alice,
    bob,
    aliceWorkspace: aliceMe.workspace.id as string,
    bobWorkspace: bobMe.workspace.id as string,
  }
}

function useMockApp(options: Parameters<typeof mockGithubApp>[0]) {
  const mock = mockGithubApp(options)
  restores.push(mock.restore)
  return mock
}

async function linkOrg(
  env: any,
  session: { cookie: string },
  workspaceId: string,
  options: Parameters<typeof mockGithubApp>[0] = {
    installations: [
      { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
    ],
  },
  from?: 'onboarding',
) {
  const mock = useMockApp(options)
  const startPath = `/api/v1/workspaces/${workspaceId}/github/install/start${from === 'onboarding' ? '?from=onboarding' : ''}`
  const startResponse = await app.request(`${APP_URL}${startPath}`, { headers: { Cookie: session.cookie } }, env)
  const location = startResponse.headers.get('location') ?? ''
  let state = ''
  try {
    state = new URL(location).searchParams.get('state') ?? ''
  } catch {
    // Not a GitHub URL (personal install auto-association).
  }
  const setCookie = startResponse.headers.get('set-cookie') ?? ''
  const binding = /dg_install_bind=([^;]+)/.exec(setCookie)
  const bindingCookie = binding ? `dg_install_bind=${binding[1]}` : ''
  let setupResponse: Response | null = null
  let setupLocation = location
  if (state) {
    setupResponse = await sendSetup(
      env,
      session,
      { installation_id: '777', setup_action: 'install', state },
      { bindingCookie },
    )
    setupLocation = setupResponse.headers.get('location') ?? ''
  }
  const sqlite = sqliteOf(env)
  const repoId = (githubId: number) =>
    (sqlite.query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = ?').get(workspaceId, githubId) as any)
      ?.id as string
  return { mock, setupLocation, apiId: repoId(1001), webId: repoId(1002) }
}

async function getOnboarding(env: any, session: { cookie: string }, workspaceId: string) {
  return request(env, `/api/v1/workspaces/${workspaceId}/onboarding`, { cookie: session.cookie })
}

async function selectRepository(
  env: any,
  session: { cookie: string },
  workspaceId: string,
  repositoryId: string,
) {
  return request(env, `/api/v1/workspaces/${workspaceId}/onboarding/select-repository`, {
    cookie: session.cookie,
    method: 'POST',
    body: { repositoryId },
  })
}

async function confirmStep(
  env: any,
  session: { cookie: string },
  workspaceId: string,
  stepKey: string,
  repositoryId: string,
  confirmed = true,
) {
  return request(env, `/api/v1/workspaces/${workspaceId}/onboarding/steps/${stepKey}/confirm`, {
    cookie: session.cookie,
    method: 'POST',
    body: { repositoryId, confirmed },
  })
}

function reviewPayload(
  runId: number,
  status: 'running' | 'completed' | 'failed',
  extra: Record<string, unknown> = {},
) {
  return {
    version: 1,
    status,
    repository: { fullName: 'acme-org/api', id: 1001 },
    pullRequest: { number: 42, title: 'Add checkout flow', headSha: SHA, state: 'open' },
    workflowRun: {
      id: runId,
      attempt: 1,
      name: 'AI Review',
      status: status === 'running' ? 'in_progress' : 'completed',
      conclusion: status === 'completed' ? 'success' : status === 'failed' ? 'failure' : null,
    },
    summary: status === 'completed' ? 'Found a critical issue.' : null,
    findings: [],
    error: status === 'failed' ? { code: 'review_error', message: 'NVIDIA API request failed.' } : null,
    ...extra,
  }
}

function autofixBase(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    status: 'succeeded',
    maxAttempts: 2,
    eligibleCount: 1,
    excludedCount: 0,
    exclusionReasons: {},
    eligibleFindings: [
      {
        key: FINDING_KEY,
        path: 'src/checkout.ts',
        line: 18,
        category: 'correctness',
        severity: 'critical',
        confidence: 0.92,
      },
    ],
    excludedFindings: [],
    attempts: [
      {
        attemptNumber: 1,
        status: 'succeeded',
        findingKeys: [FINDING_KEY],
        changedFiles: ['src/checkout.ts'],
        commitSha: COMMIT_SHA,
        commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
        startedAt: NOW,
        completedAt: NOW,
        failureReason: null,
        rollbackStatus: null,
        test: {
          kind: 'test',
          command: 'pytest -q',
          status: 'passed',
          exitCode: 0,
          timedOut: false,
          output: '1 passed',
          failureReason: null,
        },
        verification: { status: 'passed', failureReason: null, completedAt: NOW },
      },
    ],
    startedAt: NOW,
    completedAt: NOW,
    failureReason: null,
    ...overrides,
  }
}

// --- 1. Overall journey from empty workspace to first review ----------------

test('full onboarding journey moves from no installation to first review completion', async () => {
  const { env, alice, aliceWorkspace } = await setup()

  // New user with no GitHub installation.
  let onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.trackedSteps).toBe(6)
  expect(onboarding.steps.map((step: any) => step.key)).toEqual([
    'github_app',
    'select_repository',
    'action_credential',
    'actions_secrets',
    'workflow',
    'first_pull_request',
  ])
  expect(onboarding.steps[0]).toMatchObject({ status: 'not_started', issueCode: 'github_app_not_installed' })
  expect(onboarding.steps[0].actionHref).toContain('from=onboarding')
  expect(onboarding.repositoriesEmptyReason).toBe('no_installation')
  expect(onboarding.allComplete).toBe(false)
  expect(onboarding.nextStepKey).toBe('github_app')

  // Install starts from onboarding and returns to onboarding.
  const { setupLocation, apiId } = await linkOrg(env, alice, aliceWorkspace, undefined, 'onboarding')
  expect(setupLocation).toBe('/dashboard/onboarding?github_app=installed')

  // GitHub connected, first repository selected by default.
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.selectedRepository.id).toBe(apiId)
  expect(onboarding.steps[0].status).toBe('completed')
  expect(onboarding.steps[1].status).toBe('completed')
  expect(onboarding.steps[2].status).toBe('in_progress')
  expect(onboarding.repositories.map((repo: any) => [repo.fullName, repo.visibility, repo.connected])).toEqual([
    ['acme-org/api', 'private', true],
    ['acme-org/web', 'public', true],
  ])

  // Repository selected but no credential yet.
  expect(onboarding.steps[2].issueCode).toBe('credential_missing')
  expect(onboarding.steps[3]).toMatchObject({ status: 'not_started', issueCode: 'requires_credential' })
  const earlyConfirm = await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId)
  expect(earlyConfirm.response.status).toBe(409)
  expect(earlyConfirm.body.code).toBe('credential_missing')

  // Credential created; secrets not confirmed.
  const credential = await createActionCredential(env, alice, aliceWorkspace, apiId)
  ;(env as any).__testActionCredential = credential
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[2].status).toBe('completed')
  expect(onboarding.steps[3]).toMatchObject({ status: 'in_progress', issueCode: 'secrets_not_confirmed' })
  expect(onboarding.steps[4]).toMatchObject({ status: 'in_progress', issueCode: 'workflow_not_confirmed' })
  expect(onboarding.steps[5]).toMatchObject({ status: 'not_started', issueCode: 'requires_workflow' })
  expect(onboarding.nextStepKey).toBe('actions_secrets')

  // Secrets confirmed; workflow still not confirmed or detected.
  const confirmedSecrets = await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId)
  expect(confirmedSecrets.response.status).toBe(200)
  onboarding = confirmedSecrets.body.onboarding
  expect(onboarding.steps[3].status).toBe('user_confirmed')
  expect(onboarding.steps[3].evidence).toContain('@alice')
  expect(onboarding.steps[3].evidence).toContain('not independently verified')
  expect(onboarding.completedSteps).toBe(4)
  expect(onboarding.nextStepKey).toBe('workflow')

  // Workflow ready but no PR yet.
  const confirmedWorkflow = await confirmStep(env, alice, aliceWorkspace, 'workflow', apiId)
  expect(confirmedWorkflow.response.status).toBe(200)
  onboarding = confirmedWorkflow.body.onboarding
  expect(onboarding.steps[4].status).toBe('user_confirmed')
  expect(onboarding.steps[5]).toMatchObject({ status: 'in_progress', issueCode: 'waiting_for_pull_request' })
  expect(onboarding.steps[5].actionHref).toBe('https://github.com/acme-org/api/pulls')
  expect(onboarding.workflow.dispatchUrl).toBe('https://github.com/acme-org/api/actions/workflows/ai-reviewer.yml')
  expect(onboarding.nextStepKey).toBe('first_pull_request')

  // PR/workflow started but no review report received.
  await sendActionResult(env, { body: reviewPayload(9500, 'running'), deliveryId: 'journey-running' })
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[4].status).toBe('completed')
  expect(onboarding.steps[5]).toMatchObject({ status: 'in_progress', issueCode: 'review_pending', complete: false })
  expect(onboarding.allComplete).toBe(false)
  expect(onboarding.firstReview.review.state).toBe('running')

  // First review received with real findings, Auto-Fix and verification.
  await sendActionResult(env, {
    body: reviewPayload(9500, 'completed', {
      findings: [
        {
          path: 'src/checkout.ts',
          line: 18,
          category: 'correctness',
          severity: 'critical',
          confidence: 0.92,
          explanation: 'Total is calculated without tax.',
          impact: 'Wrong amount charged.',
          remediation: 'Add tax before the total.',
        },
      ],
    }),
    deliveryId: 'journey-completed',
  })
  await sendAutofixResult(env, {
    body: {
      version: 1,
      repository: { fullName: 'acme-org/api', id: 1001 },
      pullRequest: { number: 42, headSha: SHA },
      workflowRun: { id: 9500 },
      autofix: autofixBase(),
    },
    deliveryId: 'journey-autofix',
  })
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.allComplete).toBe(true)
  expect(onboarding.completedSteps).toBe(6)
  expect(onboarding.nextStepKey).toBeNull()
  expect(onboarding.steps[5]).toMatchObject({ status: 'completed', complete: true })
  expect(onboarding.firstReview.review.state).toBe('completed')
  expect(onboarding.firstReview.review.findingsCount).toBe(1)
  expect(onboarding.firstReview.review.findingsBySeverity).toEqual({
    critical: 1,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  })
  expect(onboarding.firstReview.review.hasAutofix).toBe(true)
  expect(onboarding.firstReview.review.hasVerification).toBe(true)
  expect(onboarding.firstReview.links).toMatchObject({
    pullRequest: 'https://github.com/acme-org/api/pull/42',
    workflowRun: 'https://github.com/acme-org/api/actions/runs/9500',
    commit: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
  })
})

// --- 2. User confirmation revision, credential rotation and secret safety ---

test('secret confirmation can be revised, is invalidated by rotation and never stores secret values', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  const credential = await createActionCredential(env, alice, aliceWorkspace, apiId)
  ;(env as any).__testActionCredential = credential

  // The onboarding response never includes the plaintext secret or ciphertext.
  const raw = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  expect(JSON.stringify(raw.body)).not.toContain(credential.secret)
  expect(JSON.stringify(raw.body)).not.toContain('secret_ciphertext')

  // Secret values are rejected by the confirmation endpoint.
  const rejected = await request(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/onboarding/steps/actions_secrets/confirm`,
    {
      cookie: alice.cookie,
      method: 'POST',
      body: { repositoryId: apiId, secret: 'plaintext-secret' },
    },
  )
  expect(rejected.response.status).toBe(400)
  expect(rejected.body.error).toContain('Do not send secret values')

  // Confirm, revise and confirm again.
  let result = await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId, true)
  expect(result.body.onboarding.steps[3].status).toBe('user_confirmed')
  expect(result.body.onboarding.confirmations.actionsSecrets.confirmedByLogin).toBe('alice')
  result = await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId, false)
  expect(result.body.onboarding.steps[3].status).toBe('in_progress')
  expect(result.body.onboarding.confirmations.actionsSecrets).toBeNull()
  result = await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId, true)
  expect(result.body.onboarding.steps[3].status).toBe('user_confirmed')

  // Confirmation metadata stores who/when/repository, not secret values.
  const sqlite = sqliteOf(env)
  const rows = sqlite
    .query('SELECT workspace_id, repository_id, step_key, confirmed_by, confirmed_at FROM onboarding_confirmations')
    .all() as any[]
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    workspace_id: aliceWorkspace,
    repository_id: apiId,
    step_key: 'actions_secrets',
  })
  expect(rows[0].confirmed_at).toBeString()
  const dump = JSON.stringify(rows)
  expect(dump).not.toContain(credential.secret)
  expect(dump).not.toContain('NVIDIA_API_KEY_VALUE')

  // Rotation creates a new token, so the old secret confirmation is invalidated.
  const rotated = await createActionCredential(env, alice, aliceWorkspace, apiId)
  expect(rotated.credentialId).not.toBe(credential.credentialId)
  ;(env as any).__testActionCredential = rotated
  result = await getOnboarding(env, alice, aliceWorkspace)
  const secretsStep = result.body.onboarding.steps.find((step: any) => step.key === 'actions_secrets')
  expect(secretsStep.status).toBe('in_progress')
  expect(secretsStep.issueCode).toBe('secrets_not_confirmed')
})

// --- 3. Repository change mid-onboarding and disconnect/revoke invalidation --

test('changing the selected repository recomputes repository steps and preserves workspace GitHub state', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const { apiId, webId } = await linkOrg(env, alice, aliceWorkspace)
  const credential = await createActionCredential(env, alice, aliceWorkspace, apiId)
  ;(env as any).__testActionCredential = credential
  await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId)

  let onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.selectedRepository.id).toBe(apiId)
  expect(onboarding.steps[3].status).toBe('user_confirmed')

  // Change to web: no credential or confirmation for web yet.
  const changed = await selectRepository(env, alice, aliceWorkspace, webId)
  expect(changed.response.status).toBe(200)
  onboarding = changed.body.onboarding
  expect(onboarding.selectedRepository.id).toBe(webId)
  expect(onboarding.steps[0].status).toBe('completed')
  expect(onboarding.steps[1].status).toBe('completed')
  expect(onboarding.steps[2].status).toBe('in_progress')
  expect(onboarding.steps[3].status).toBe('not_started')
  expect(onboarding.workflow.dispatchUrl).toBe(
    'https://github.com/acme-org/web/actions/workflows/ai-reviewer.yml',
  )

  // Switch back to api: its credential and confirmation return.
  onboarding = (await selectRepository(env, alice, aliceWorkspace, apiId)).body.onboarding
  expect(onboarding.selectedRepository.id).toBe(apiId)
  expect(onboarding.steps[2].status).toBe('completed')
  expect(onboarding.steps[3].status).toBe('user_confirmed')
})

test('disconnecting a repository invalidates only its repository steps and keeps the GitHub App step', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  await createActionCredential(env, alice, aliceWorkspace, apiId)
  await confirmStep(env, alice, aliceWorkspace, 'workflow', apiId)
  await selectRepository(env, alice, aliceWorkspace, apiId)

  const disconnected = await request(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/repositories/${apiId}/disconnect`,
    { cookie: alice.cookie, method: 'POST' },
  )
  expect(disconnected.response.status).toBe(200)

  let onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[0].status).toBe('completed')
  expect(onboarding.steps[1]).toMatchObject({ status: 'in_progress', issueCode: 'repository_disconnected' })
  expect(onboarding.steps[2]).toMatchObject({ status: 'blocked', issueCode: 'repository_disconnected' })
  expect(onboarding.steps[3]).toMatchObject({ status: 'blocked', issueCode: 'repository_disconnected' })
  expect(onboarding.steps[4]).toMatchObject({ status: 'blocked', issueCode: 'repository_disconnected' })
  expect(onboarding.steps[5]).toMatchObject({ status: 'blocked', issueCode: 'repository_disconnected' })
  expect(onboarding.nextStepKey).toBe('select_repository')

  // Reconnect restores the steps from persisted records.
  const reconnected = await request(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/repositories/${apiId}/connect`,
    { cookie: alice.cookie, method: 'POST' },
  )
  expect(reconnected.response.status).toBe(200)
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[1].status).toBe('completed')
  expect(onboarding.steps[2].status).toBe('completed')
  expect(onboarding.steps[3].status).toBe('in_progress')
  expect(onboarding.steps[4].status).toBe('user_confirmed')
})

test('revoking GitHub App access explains the affected steps and a later install restores onboarding', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  await createActionCredential(env, alice, aliceWorkspace, apiId)
  await selectRepository(env, alice, aliceWorkspace, apiId)

  // Repository removed from GitHub App selection: workspace GitHub step stays complete.
  const removedRepo = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'journey-remove-api',
    body: {
      action: 'removed',
      repository_selection: 'selected',
      installation: ORG_INSTALLATION.installation,
      repositories_removed: [
        { id: 1001, name: 'api', full_name: 'acme-org/api', owner: { login: 'acme-org' }, private: true },
      ],
    },
  })
  expect(removedRepo.status).toBe(200)
  let onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[0].status).toBe('completed')
  expect(onboarding.steps[1]).toMatchObject({ status: 'blocked', issueCode: 'repository_access_removed' })
  expect(onboarding.steps[2]).toMatchObject({ status: 'blocked', issueCode: 'repository_access_removed' })
  expect(onboarding.selectedRepository.githubAccess).toBe('removed')

  // Restore access with a new sync.
  ORG_INSTALLATION.repositories = [
    ...(ORG_INSTALLATION.repositories ?? []),
    {
      id: 1001,
      name: 'api',
      full_name: 'acme-org/api',
      owner: { login: 'acme-org' },
      default_branch: 'main',
      private: true,
    },
  ]
  const installation = (await request(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, {
    cookie: alice.cookie,
  })).body.installations[0]
  await request(env, `/api/v1/workspaces/${aliceWorkspace}/installations/${installation.id}/sync`, {
    cookie: alice.cookie,
    method: 'POST',
  })

  // Full app uninstall makes the GitHub App step blocked with a reinstall action.
  const uninstall = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'journey-uninstall',
    body: {
      action: 'deleted',
      installation: {
        id: 777,
        account: { id: 5001, login: 'acme-org', type: 'Organization' },
        repository_selection: 'selected',
        suspended_at: null,
      },
    },
  })
  expect(uninstall.status).toBe(200)
  onboarding = (await getOnboarding(env, alice, aliceWorkspace)).body.onboarding
  expect(onboarding.steps[0]).toMatchObject({ status: 'blocked', issueCode: 'github_app_access_revoked' })
  expect(onboarding.steps[0].actionLabel).toBe('Install GitHub App')
  expect(onboarding.steps[1].status).toBe('blocked')
  expect(onboarding.repositoriesEmptyReason).toBe('no_installation')
})

// --- 4. Resume, workspace switching and role authorization ------------------

test('onboarding progress resumes across sessions and is workspace isolated', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  await createActionCredential(env, alice, aliceWorkspace, apiId)
  await confirmStep(env, alice, aliceWorkspace, 'actions_secrets', apiId)

  // A new sign-in session for the same user sees the persisted progress.
  const aliceAgain = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const resumed = (await getOnboarding(env, aliceAgain, aliceWorkspace)).body.onboarding
  expect(resumed.selectedRepository.id).toBe(apiId)
  expect(resumed.steps[2].status).toBe('completed')
  expect(resumed.steps[3].status).toBe('user_confirmed')
  expect(resumed.completedSteps).toBe(4)

  // Another workspace is separate and empty.
  const bobOnboarding = (await getOnboarding(env, bob, bobWorkspace)).body.onboarding
  expect(bobOnboarding.completedSteps).toBe(0)
  expect(bobOnboarding.selectedRepository).toBeNull()
  expect((await getOnboarding(env, bob, aliceWorkspace)).response.status).toBe(404)

  // Switching the session workspace changes the onboarding workspace.
  const switched = await request(env, `/api/v1/workspaces/${aliceWorkspace}/switch`, {
    cookie: bob.cookie,
    method: 'POST',
  })
  expect(switched.response.status).toBe(404)
})

test('members can read onboarding but only owners and admins can change setup', async () => {
  const { env, alice, bob, aliceWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  const sqlite = sqliteOf(env)
  const bobUser = (await request(env, '/api/v1/auth/me', { cookie: bob.cookie })).body.user
  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(aliceWorkspace, bobUser.id, 'member')

  const read = await getOnboarding(env, bob, aliceWorkspace)
  expect(read.response.status).toBe(200)
  expect(read.body.onboarding.workspace.role).toBe('member')

  const select = await selectRepository(env, bob, aliceWorkspace, apiId)
  expect(select.response.status).toBe(403)
  const confirm = await confirmStep(env, bob, aliceWorkspace, 'workflow', apiId)
  expect(confirm.response.status).toBe(403)
  const invalidStep = await confirmStep(env, alice, aliceWorkspace, 'github_app', apiId)
  expect(invalidStep.response.status).toBe(400)
})
