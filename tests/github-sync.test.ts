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
const STARTED_AT = new Date().toISOString()
const COMPLETED_AT = new Date().toISOString()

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

async function request(env: any, path: string, options: { cookie?: string; method?: string; body?: unknown } = {}) {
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

async function getJson(env: any, path: string, session: { cookie: string }) {
  return request(env, path, { cookie: session.cookie })
}

async function postJson(env: any, path: string, session: { cookie: string }) {
  return request(env, path, { cookie: session.cookie, method: 'POST' })
}

async function me(env: any, session: { cookie: string }) {
  return (await request(env, '/api/v1/auth/me', { cookie: session.cookie })).body
}

async function setup() {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const aliceMe = await me(env, alice)
  const bobMe = await me(env, bob)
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

async function linkOrg(env: any, session: { cookie: string }, workspaceId: string, mockOptions?: Parameters<typeof mockGithubApp>[0]) {
  const mock = useMockApp(
    mockOptions ?? {
      installations: [
        { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
      ],
    },
  )
  const started = await startInstall(env, session, workspaceId)
  const setupResponse = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setupResponse.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  const sqlite = sqliteOf(env)
  const repoId = (githubId: number) =>
    (sqlite.query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = ?').get(workspaceId, githubId) as any)
      .id as string
  return { mock, apiId: repoId(1001), webId: repoId(1002) }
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
    summary: status === 'completed' ? 'Found a critical issue.' : status === 'failed' ? null : null,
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
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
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
        verification: {
          status: 'passed',
          failureReason: null,
          completedAt: COMPLETED_AT,
        },
      },
    ],
    startedAt: STARTED_AT,
    completedAt: COMPLETED_AT,
    failureReason: null,
    ...overrides,
  }
}

// --- 1. Disconnect persistence and explicit reconnect -----------------------

test('a repository disconnected in DiffGuard stays disconnected after sync, webhooks and GitHub removal', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  const options = {
    installations: [
      { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
    ],
  }
  const { apiId } = await linkOrg(env, alice, aliceWorkspace, options)

  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/repositories/${apiId}/disconnect`,
    alice,
  )
  expect(disconnected.response.status).toBe(200)
  expect(disconnected.body.repository).toMatchObject({
    status: 'disconnected',
    githubAccess: 'granted',
    connectionState: 'disconnected',
  })
  // Disconnect is a DiffGuard action and leaves the GitHub installation active.
  const installationRow = sqlite.query('SELECT status, workspace_linked FROM github_installations').get() as any
  expect(installationRow.status).toBe('active')
  expect(installationRow.workspace_linked).toBe(1)

  // Sync keeps the user choice.
  const installation = (await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, alice)).body
    .installations[0]
  const synced = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/installations/${installation.id}/sync`,
    alice,
  )
  expect(synced.response.status).toBe(200)
  expect(synced.body.sync).toEqual({ total: 2, active: 1, disconnected: 1, removed: 0, skipped: 0 })
  let row = sqlite.query('SELECT * FROM repositories WHERE id = ?').get(apiId) as any
  expect(row).toMatchObject({
    status: 'disconnected',
    github_access: 'granted',
    connection_state: 'disconnected',
  })

  // The connected API hides it; the installation API exposes it for reconnect.
  const connectedList = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, alice)
  expect(connectedList.body.repositories.map((repo: any) => repo.name)).toEqual(['web'])
  const installationView = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, alice)
  expect(installationView.body.installations[0].repositories.map((repo: any) => repo.name)).toEqual(['web'])
  expect(
    installationView.body.installations[0].inactiveRepositories.map((repo: any) => [repo.name, repo.status]),
  ).toEqual([['api', 'disconnected']])

  // Removing from GitHub access and adding it back keeps the user disconnect.
  const removed = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'disc-remove',
    body: {
      action: 'removed',
      repository_selection: 'selected',
      installation: ORG_INSTALLATION.installation,
      repositories_removed: [
        { id: 1001, name: 'api', full_name: 'acme-org/api', owner: { login: 'acme-org' }, private: true },
      ],
    },
  })
  expect(removed.status).toBe(200)
  row = sqlite.query('SELECT * FROM repositories WHERE id = ?').get(apiId) as any
  expect(row.status).toBe('removed')
  expect(row.github_access).toBe('removed')
  expect(row.connection_state).toBe('disconnected')

  const addedBack = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'disc-add',
    body: {
      action: 'added',
      repository_selection: 'selected',
      installation: ORG_INSTALLATION.installation,
      repositories_added: [
        { id: 1001, name: 'api', full_name: 'acme-org/api', owner: { login: 'acme-org' }, private: true },
      ],
    },
  })
  expect(addedBack.status).toBe(200)
  row = sqlite.query('SELECT * FROM repositories WHERE id = ?').get(apiId) as any
  expect(row).toMatchObject({
    status: 'disconnected',
    github_access: 'granted',
    connection_state: 'disconnected',
  })

  // Only an explicit connect action reconnects it.
  const reconnected = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/repositories/${apiId}/connect`,
    alice,
  )
  expect(reconnected.response.status).toBe(200)
  expect(reconnected.body.repository).toMatchObject({
    status: 'active',
    githubAccess: 'granted',
    connectionState: 'connected',
  })
})

// --- 2. Repository removal, addition, missing access, pagination -----------

test('repository removal updates availability, additions do not duplicate rows and inaccessible repositories cannot connect', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  const options = {
    installations: [
      { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
    ],
  }
  const { apiId, webId } = await linkOrg(env, alice, aliceWorkspace, options)

  // Webhook addition of a new repository.
  const added = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'add-docs',
    body: {
      action: 'added',
      repository_selection: 'selected',
      installation: ORG_INSTALLATION.installation,
      repositories_added: [
        { id: 1003, name: 'docs', full_name: 'acme-org/docs', owner: { login: 'acme-org' }, private: false },
      ],
    },
  })
  expect(added.status).toBe(200)
  expect((sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE github_id = 1003").get() as any).n).toBe(1)

  // Removing web from GitHub App access updates availability immediately.
  const removed = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'remove-web',
    body: {
      action: 'removed',
      repository_selection: 'selected',
      installation: ORG_INSTALLATION.installation,
      repositories_removed: [
        { id: 1002, name: 'web', full_name: 'acme-org/web', owner: { login: 'acme-org' }, private: false },
      ],
    },
  })
  expect(removed.status).toBe(200)
  const webRow = sqlite.query('SELECT * FROM repositories WHERE id = ?').get(webId) as any
  expect(webRow).toMatchObject({ status: 'removed', github_access: 'removed', connection_state: 'connected' })
  expect(webRow.github_removed_at).toBeString()

  const installationView = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, alice)
  expect(installationView.body.installations[0].repositories.map((repo: any) => repo.name).sort()).toEqual([
    'api',
    'docs',
  ])
  expect(
    installationView.body.installations[0].inactiveRepositories.map((repo: any) => [repo.name, repo.status]),
  ).toEqual([['web', 'removed']])

  // A repository removed from GitHub access cannot be connected.
  const forbiddenConnect = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/repositories/${webId}/connect`,
    alice,
  )
  expect(forbiddenConnect.response.status).toBe(409)

  // Sync detects a repository that disappeared from GitHub and marks it removed.
  options.installations[0].repositories = options.installations[0].repositories.filter((repo) => repo.id !== 1001)
  resetInstallationTokenCache()
  const installation = installationView.body.installations[0]
  const synced = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/installations/${installation.id}/sync`,
    alice,
  )
  expect(synced.response.status).toBe(200)
  const apiRow = sqlite.query('SELECT * FROM repositories WHERE id = ?').get(apiId) as any
  expect(apiRow.status).toBe('removed')
  expect(apiRow.github_access).toBe('removed')
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE github_id IN (1001, 1002, 1003)').get() as any).n,
  ).toBe(3)
})

test('repositories sync across every GitHub API page without omissions', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  const total = 250
  const repositories = Array.from({ length: total }, (_, index) => ({
    id: 5000 + index,
    name: `repo-${String(index + 1).padStart(3, '0')}`,
    full_name: `acme-org/repo-${String(index + 1).padStart(3, '0')}`,
    owner: { login: 'acme-org' },
    default_branch: 'main',
    private: false,
  }))
  useMockApp({
    installations: [{ installation: ORG_INSTALLATION.installation, repositories }],
  })
  const started = await startInstall(env, alice, aliceWorkspace)
  const setupResponse = await sendSetup(
    env,
    alice,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setupResponse.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')

  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(aliceWorkspace) as any).n,
  ).toBe(total)
  expect(
    (sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE name = 'repo-250'").get() as any).n,
  ).toBe(1)
  expect((sqlite.query('SELECT COUNT(DISTINCT github_id) AS n FROM repositories').get() as any).n).toBe(total)
})

test('existing GitHub App installations are found across multiple installation pages', async () => {
  const env = createAppEnv(createTestDb())
  const alice = await signIn(env, { id: 101, login: 'alice-dev', name: 'Alice', email: 'alice@example.test' })
  const aliceMe = await me(env, alice)
  const others = Array.from({ length: 120 }, (_, index) => ({
    installation: {
      id: 7000 + index,
      account: { id: 9000 + index, login: `other-${index}`, type: 'User' },
      repository_selection: 'selected' as const,
      suspended_at: null,
    },
    repositories: [],
  }))
  const target: MockAppInstallation = {
    installation: {
      id: 9001,
      account: { id: 101, login: 'alice-dev', type: 'User' },
      repository_selection: 'selected',
      suspended_at: null,
    },
    repositories: [
      {
        id: 12001,
        name: 'notes',
        full_name: 'alice-dev/notes',
        owner: { login: 'alice-dev' },
        default_branch: 'main',
        private: false,
      },
    ],
  }
  useMockApp({ installations: [...others, target] })

  const started = await startInstall(env, alice, aliceMe.workspace.id)
  expect(started.location).toBe('/dashboard/repositories?github_app=installed')
  const row = sqliteOf(env).query('SELECT installation_id, workspace_linked FROM github_installations').get() as any
  expect(row.installation_id).toBe(9001)
  expect(row.workspace_linked).toBe(1)
})

test('sync marks an installation unavailable when GitHub no longer has it', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  const options = {
    installations: [
      { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
    ],
  }
  const { mock } = await linkOrg(env, alice, aliceWorkspace, options)
  const installation = (await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, alice)).body
    .installations[0]

  // GitHub now returns 404 for this installation.
  options.installations.length = 0
  resetInstallationTokenCache()
  const synced = await postJson(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/installations/${installation.id}/sync`,
    alice,
  )
  expect(synced.response.status).toBe(409)
  const instRow = sqlite.query('SELECT status, sync_state FROM github_installations WHERE id = ?').get(installation.id) as any
  expect(instRow.status).toBe('removed')
  expect(instRow.sync_state).toBe('failed')
  const repoStatuses = sqlite
    .query('SELECT github_access, status FROM repositories WHERE workspace_id = ? ORDER BY github_id')
    .all(aliceWorkspace) as any[]
  expect(repoStatuses).toEqual([
    { github_access: 'removed', status: 'removed' },
    { github_access: 'removed', status: 'removed' },
  ])
  expect(mock.calls.length).toBeGreaterThan(0)
})

test('sync never moves a repository that belongs to another workspace', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  sqlite
    .query('INSERT INTO github_installations (id, workspace_id, installation_id, status) VALUES (?, ?, ?, ?)')
    .run('inst-bob', bobWorkspace, 4242, 'active')
  sqlite
    .query(
      'INSERT INTO repositories (id, workspace_id, installation_id, github_id, owner, name, default_branch, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('repo-bob', bobWorkspace, 'inst-bob', 9009, 'bob-dev', 'secret', 'main', 'active')

  const options = {
    installations: [
      {
        installation: ORG_INSTALLATION.installation,
        repositories: [
          ...(ORG_INSTALLATION.repositories ?? []),
          {
            id: 9009,
            name: 'secret',
            full_name: 'bob-dev/secret',
            owner: { login: 'bob-dev' },
            default_branch: 'main',
            private: true,
          },
        ],
      },
    ],
  }
  const { mock } = await linkOrg(env, alice, aliceWorkspace, options)
  const rows = sqlite.query('SELECT * FROM repositories WHERE github_id = 9009').all() as any[]
  expect(rows).toHaveLength(1)
  expect(rows[0].workspace_id).toBe(bobWorkspace)
  expect(rows[0].installation_id).toBe('inst-bob')
  const bobList = await getJson(env, `/api/v1/workspaces/${bobWorkspace}/repositories`, bob)
  expect(bobList.body.repositories.map((repo: any) => repo.name)).toEqual(['secret'])
  const aliceList = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, alice)
  expect(aliceList.body.repositories.map((repo: any) => repo.name)).toEqual(['api', 'web'])
  expect(mock.calls.length).toBeGreaterThan(0)
})

// --- 3. Webhook idempotency -------------------------------------------------

test('duplicate and replayed repository webhook deliveries are idempotent', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)
  await linkOrg(env, alice, aliceWorkspace)
  const body = {
    action: 'added',
    repository_selection: 'all',
    installation: ORG_INSTALLATION.installation,
    repositories_added: [
      { id: 1003, name: 'docs', full_name: 'acme-org/docs', owner: { login: 'acme-org' }, private: false },
      { id: 1003, name: 'docs', full_name: 'acme-org/docs', owner: { login: 'acme-org' }, private: false },
    ],
  }
  const first = await sendWebhook(env, { event: 'installation_repositories', deliveryId: 'idem-1', body })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ ok: true, ignored: false })
  const duplicate = await sendWebhook(env, { event: 'installation_repositories', deliveryId: 'idem-1', body })
  expect(await duplicate.json()).toEqual({ ok: true, duplicate: true })
  const repeat = await sendWebhook(env, { event: 'installation_repositories', deliveryId: 'idem-2', body })
  expect(await repeat.json()).toEqual({ ok: true, ignored: false })

  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE github_id = 1003').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as any).n).toBe(2)
  expect(
    (sqlite.query('SELECT repository_selection FROM github_installations').get() as any).repository_selection,
  ).toBe('all')
})

// --- 4. First-review progress transitions ----------------------------------

test('first review progress follows real review, Auto-Fix and verification records', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  const credential = await createActionCredential(env, alice, aliceWorkspace, apiId)
  ;(env as any).__testActionCredential = credential

  // Before any review: honest waiting state with a GitHub link.
  const before = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/first-review`, alice)
  expect(before.response.status).toBe(200)
  expect(before.body.firstReview).toMatchObject({ hasReview: false, review: null, events: [] })
  expect(before.body.firstReview.repositories[0]).toMatchObject({
    fullName: 'acme-org/api',
    pullsUrl: 'https://github.com/acme-org/api/pulls',
  })

  // Running review: only real events so far.
  await sendActionResult(env, { body: reviewPayload(9100, 'running'), deliveryId: 'fr-running' })
  let progress = (await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/first-review`, alice)).body.firstReview
  expect(progress.hasReview).toBe(true)
  expect(progress.review.state).toBe('running')
  expect(progress.events.map((event: any) => event.key)).toEqual([
    'pr_detected',
    'workflow_started',
    'review_running',
  ])
  expect(progress.events.find((event: any) => event.key === 'review_running').status).toBe('in_progress')
  expect(progress.events.find((event: any) => event.key === 'pr_detected').href).toBe(
    'https://github.com/acme-org/api/pull/42',
  )
  expect(progress.links.workflowRun).toBe('https://github.com/acme-org/api/actions/runs/9100')

  // Auto-Fix running report.
  const runningAutofix = await sendAutofixResult(env, {
    body: {
      version: 1,
      repository: { fullName: 'acme-org/api', id: 1001 },
      pullRequest: { number: 42, headSha: SHA },
      workflowRun: { id: 9100 },
      autofix: autofixBase({
        status: 'running',
        completedAt: null,
        attempts: [
          {
            ...autofixBase().attempts[0],
            status: 'running',
            commitSha: null,
            commitUrl: null,
            completedAt: null,
            test: null,
            verification: null,
          },
        ],
      }),
    },
    deliveryId: 'fr-autofix-running',
  })
  expect(runningAutofix.status).toBe(200)
  progress = (await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/first-review`, alice)).body.firstReview
  expect(progress.events.map((event: any) => event.key)).toContain('autofix_running')
  expect(progress.events.find((event: any) => event.key === 'autofix_running').status).toBe('in_progress')

  // Completed review with findings and verified Auto-Fix evidence.
  const completedPayload = reviewPayload(9100, 'completed', {
    verdict: undefined,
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
    autofix: autofixBase(),
  })
  const completed = await sendActionResult(env, { body: completedPayload, deliveryId: 'fr-completed' })
  expect(completed.status).toBe(200)

  progress = (await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/first-review`, alice)).body.firstReview
  expect(progress.review.state).toBe('completed')
  const keys = progress.events.map((event: any) => event.key)
  expect(keys).toContain('findings_received')
  expect(keys).toContain('autofix_running')
  expect(keys).toContain('commit_created')
  expect(keys).toContain('tests_passed')
  expect(keys).toContain('verification_passed')
  expect(progress.events.find((event: any) => event.key === 'findings_received').detail).toContain('1 finding')
  expect(progress.links.commit).toBe(`https://github.com/acme-org/api/commit/${COMMIT_SHA}`)
  expect(progress.review.findingsCount).toBe(1)

  // Workspace isolation: another workspace cannot read this progress.
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const outsider = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/first-review`, bob)
  expect(outsider.response.status).toBe(404)
})

// --- 5. Overview data accuracy ---------------------------------------------

test('overview reports real findings, Auto-Fix outcomes, pull request status and attention items', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const { apiId } = await linkOrg(env, alice, aliceWorkspace)
  const credential = await createActionCredential(env, alice, aliceWorkspace, apiId)
  ;(env as any).__testActionCredential = credential

  // Freshly connected workspace with no reviews has the data for a waiting state.
  const empty = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/overview`, alice)
  expect(empty.response.status).toBe(200)
  expect(empty.body.stats.totalReviews).toBe(0)
  expect(empty.body.stats.connectedRepositories).toBe(2)
  expect(empty.body.repositories[0].links.pulls).toBe('https://github.com/acme-org/api/pulls')
  expect('onboarding' in empty.body).toBe(false)

  // Failed review: creates attention and a pull request record.
  await sendActionResult(env, {
    body: reviewPayload(9201, 'failed', {
      pullRequest: { number: 41, title: 'Broken change', headSha: SHA, state: 'closed' },
    }),
    deliveryId: 'ov-failed',
  })

  // Completed review with two findings of different severities and a verified Auto-Fix.
  await sendActionResult(env, {
    body: reviewPayload(9202, 'completed', {
      pullRequest: { number: 42, title: 'Add checkout flow', headSha: SHA, state: 'merged' },
      findings: [
        {
          path: 'src/a.ts',
          line: 5,
          category: 'security',
          severity: 'critical',
          confidence: 0.95,
          explanation: 'SQL injection in query.',
          impact: null,
          remediation: null,
        },
        {
          path: 'src/b.ts',
          line: 10,
          category: 'correctness',
          severity: 'high',
          confidence: 0.85,
          explanation: 'Null check missing.',
          impact: null,
          remediation: null,
        },
      ],
      autofix: autofixBase(),
    }),
    deliveryId: 'ov-completed',
  })

  // Add a failed attempt and a failed independent verification for accuracy checks.
  const sqlite = sqliteOf(env)
  const reviewRow = sqlite
    .query("SELECT id FROM reviews WHERE workspace_id = ? AND status = 'completed'")
    .get(aliceWorkspace) as any
  sqlite
    .query(
      `INSERT INTO fix_attempts (id, workspace_id, review_id, attempt_number, status, state, created_at)
       VALUES (?, ?, ?, 2, 'failed', 'failed', ?)`,
    )
    .run('attempt-failed', aliceWorkspace, reviewRow.id, new Date().toISOString())
  sqlite
    .query(
      `INSERT INTO verification_runs (id, workspace_id, fix_attempt_id, kind, command, status, verified, created_at)
       VALUES (?, ?, ?, 'independent', 'independent verification', 'failed', 0, ?)`,
    )
    .run('verify-failed', aliceWorkspace, 'attempt-failed', new Date().toISOString())

  const overview = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/overview`, alice)
  expect(overview.response.status).toBe(200)
  expect(overview.body.findingsBySeverity).toEqual({ critical: 1, high: 1, medium: 0, low: 0, info: 0 })
  expect(overview.body.openFindingsBySeverity).toEqual({ critical: 1, high: 1, medium: 0, low: 0, info: 0 })
  expect(overview.body.stats.openFindings).toBe(2)
  expect(overview.body.autofixOutcomes).toMatchObject({ total: 2, succeeded: 1, failed: 1 })
  expect(overview.body.pullRequests).toEqual({ open: 0, closed: 1, merged: 1, total: 2 })
  expect(overview.body.recentReviews.map((review: any) => review.pullRequest.state).sort()).toEqual([
    'closed',
    'merged',
  ])
  expect(overview.body.recentReviews.find((review: any) => review.pullRequest.number === 42).pullRequest.url).toBe(
    'https://github.com/acme-org/api/pull/42',
  )
  const attentionKinds = overview.body.attention.map((item: any) => item.kind)
  expect(attentionKinds).toContain('review')
  expect(attentionKinds).toContain('autofix')
  expect(attentionKinds).toContain('verification')
  expect(
    overview.body.attention.find((item: any) => item.kind === 'review').detail,
  ).toContain('NVIDIA API request failed')
  expect(overview.body.stats.verification).toEqual({ verified: 1, failed: 1, unavailable: 0, pending: 0 })
  expect('onboarding' in overview.body).toBe(false)

  // Another workspace sees none of this data.
  const bobOverview = await getJson(env, `/api/v1/workspaces/${bobWorkspace}/overview`, bob)
  expect(bobOverview.body.stats.totalReviews).toBe(0)
  expect(bobOverview.body.recentReviews).toEqual([])
  expect(bobOverview.body.attention).toEqual([])
  const bobOnAlice = await getJson(env, `/api/v1/workspaces/${aliceWorkspace}/overview`, bob)
  expect(bobOnAlice.response.status).toBe(404)
})
