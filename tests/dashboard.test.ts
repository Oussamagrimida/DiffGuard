import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { resetInstallationTokenCache } from '../src/worker/githubApp'
import {
  createAppEnv,
  createTestDb,
  mockGithubApp,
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

function useMockApp(options: Parameters<typeof mockGithubApp>[0]) {
  const mock = mockGithubApp(options)
  restores.push(mock.restore)
  return mock
}

async function me(env: any, session: { cookie: string }) {
  const response = await app.request(`${APP_URL}/api/v1/auth/me`, { headers: { Cookie: session.cookie } }, env)
  return { response, body: (await response.json()) as any }
}

async function getJson(env: any, path: string, session: { cookie: string }) {
  const response = await app.request(`${APP_URL}${path}`, { headers: { Cookie: session.cookie } }, env)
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

async function ownerSetup(user: { id: number; login: string; email: string }) {
  const env = createAppEnv(createTestDb())
  const session = await signIn(env, {
    id: user.id,
    login: user.login,
    name: user.login,
    email: user.email,
  })
  const info = await me(env, session)
  const workspaceId = info.body.workspace.id as string
  const userId = info.body.user.id as string
  return { env, session, workspaceId, userId }
}

async function linkOrgInstallation(env: any, session: { cookie: string }, workspaceId: string) {
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, workspaceId)
  const setup = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
}

function repoId(env: any, workspaceId: string, githubId: number): string {
  const row = sqliteOf(env)
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = ?')
    .get(workspaceId, githubId) as any
  return row.id as string
}

// Real history rows: one pull request, one review, one open finding, and three
// fix attempts with passed, failed and pending verification.
function seedHistory(env: any, workspaceId: string, repoRowId: string) {
  const sqlite = sqliteOf(env)
  sqlite
    .query(
      'INSERT INTO pull_requests (id, workspace_id, repository_id, number, title, head_sha, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run('pr-1', workspaceId, repoRowId, 42, 'Add checkout flow', 'abc123', 'open')
  sqlite
    .query('INSERT INTO reviews (id, workspace_id, pull_request_id, head_sha, status, summary) VALUES (?, ?, ?, ?, ?, ?)')
    .run('review-1', workspaceId, 'pr-1', 'abc123', 'completed', 'One high finding found.')
  sqlite
    .query(
      'INSERT INTO findings (id, workspace_id, review_id, path, line, severity, confidence, title, rationale) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('finding-1', workspaceId, 'review-1', 'src/checkout.ts', 18, 'high', 0.92, 'Missing null check', 'Cart can be empty.')
  for (const [id, number, status] of [
    ['fix-1', 1, 'applied'],
    ['fix-2', 2, 'applied'],
    ['fix-3', 3, 'proposed'],
  ] as const) {
    sqlite
      .query('INSERT INTO fix_attempts (id, workspace_id, review_id, attempt_number, status) VALUES (?, ?, ?, ?, ?)')
      .run(id, workspaceId, 'review-1', number, status)
  }
  sqlite
    .query(
      "INSERT INTO verification_runs (id, workspace_id, fix_attempt_id, kind, command, exit_code, status) VALUES (?, ?, ?, 'independent', ?, ?, ?)",
    )
    .run('verify-1', workspaceId, 'fix-1', 'independent verification', 0, 'passed')
  sqlite
    .query(
      "INSERT INTO verification_runs (id, workspace_id, fix_attempt_id, kind, command, exit_code, status) VALUES (?, ?, ?, 'independent', ?, ?, ?)",
    )
    .run('verify-2', workspaceId, 'fix-2', 'independent verification', 1, 'failed')
}

test('session persists across refreshes and logout clears the session and cookie', async () => {
  const env = createAppEnv(createTestDb())
  const session = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  expect(session.cookie).toStartWith('dg_session=')

  const first = await me(env, session)
  expect(first.response.status).toBe(200)
  const second = await me(env, session)
  expect(second.response.status).toBe(200)
  expect(second.body.user.githubLogin).toBe('alice')
  expect(second.body.workspace.id).toBe(first.body.workspace.id)

  const logout = await postJson(env, '/api/v1/auth/logout', session)
  expect(logout.response.status).toBe(200)
  expect(logout.body).toEqual({ ok: true })
  const cleared = logout.response.headers.get('set-cookie') ?? ''
  expect(cleared).toContain('dg_session=')
  expect(cleared).toContain('Max-Age=0')

  const afterLogout = await me(env, session)
  expect(afterLogout.response.status).toBe(401)
})

test('empty workspace reports no repositories, installations or fabricated activity', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })

  const repos = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(repos.response.status).toBe(200)
  expect(repos.body).toEqual({ repositories: [] })

  const installation = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(installation.response.status).toBe(200)
  expect(installation.body.appConfigured).toBe(true)
  expect(installation.body.webhookConfigured).toBe(true)
  expect(installation.body.installations).toEqual([])

  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.response.status).toBe(200)
  expect(overview.body.stats).toEqual({
    connectedRepositories: 0,
    activeInstallations: 0,
    totalReviews: 0,
    openFindings: 0,
    verification: { verified: 0, failed: 0, unavailable: 0, pending: 0 },
  })
  expect(overview.body.repositories).toEqual([])
  expect(overview.body.recentReviews).toEqual([])
  expect(overview.body.github.installations).toEqual([])
})

test('overview reports real repository health, review timeline and verification state', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  await linkOrgInstallation(env, session, workspaceId)
  seedHistory(env, workspaceId, repoId(env, workspaceId, 1001))

  const installation = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(installation.body.installations).toHaveLength(1)
  const org = installation.body.installations[0]
  expect(org.installationId).toBe(777)
  expect(org.accountLogin).toBe('acme-org')
  expect(org.accountType).toBe('Organization')
  expect(org.status).toBe('active')
  expect(org.repositories.map((repo: any) => repo.name)).toEqual(['api', 'web'])
  expect(JSON.stringify(installation.body)).not.toContain('ghs_test_installation_token')

  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.response.status).toBe(200)
  expect(overview.body.stats).toEqual({
    connectedRepositories: 2,
    activeInstallations: 1,
    totalReviews: 1,
    openFindings: 1,
    verification: { verified: 1, failed: 1, unavailable: 0, pending: 1 },
  })
  expect(overview.body.recentReviews).toHaveLength(1)
  expect(overview.body.recentReviews[0]).toMatchObject({
    id: 'review-1',
    status: 'completed',
    summary: 'One high finding found.',
    pullRequest: { number: 42, title: 'Add checkout flow' },
    repository: { owner: 'acme-org', name: 'api' },
  })
  expect(overview.body.repositories.map((repo: any) => repo.name)).toEqual(['api', 'web'])

  // Another user cannot read this overview or the workspace lists.
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const bobOverview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, bob)
  expect(bobOverview.response.status).toBe(404)
  expect(JSON.stringify(bobOverview.body)).not.toContain('Add checkout flow')

  const bobOwn = await getJson(env, `/api/v1/workspaces/${bobMe.body.workspace.id}/overview`, bob)
  expect(bobOwn.response.status).toBe(200)
  expect(bobOwn.body.stats.connectedRepositories).toBe(0)
  expect(bobOwn.body.stats.totalReviews).toBe(0)
  expect(bobOwn.body.recentReviews).toEqual([])
})

test('disconnecting repositories hides them immediately, keeps history, and removal reflects in overview', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  await linkOrgInstallation(env, session, workspaceId)
  const sqlite = sqliteOf(env)
  const apiRepo = repoId(env, workspaceId, 1001)
  const webRepo = repoId(env, workspaceId, 1002)
  seedHistory(env, workspaceId, apiRepo)

  // Duplicate clicks cannot change history or create extra rows.
  const first = await postJson(env, `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo}/disconnect`, session)
  expect(first.response.status).toBe(200)
  expect(first.body.repository.status).toBe('disconnected')
  const second = await postJson(env, `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo}/disconnect`, session)
  expect(second.response.status).toBe(200)
  expect(second.body.repository.status).toBe('disconnected')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories').get() as any).n).toBe(2)
  expect((sqlite.query('SELECT status FROM repositories WHERE id = ?').get(apiRepo) as any).status).toBe('disconnected')

  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(list.body.installations[0].repositories.map((repo: any) => repo.name)).toEqual(['web'])
  const legacy = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(legacy.body.repositories.map((repo: any) => repo.name)).toEqual(['web'])
  expect(legacy.body.repositories[0].id).toBe(webRepo)

  // Review, finding and verification history are untouched.
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM verification_runs').get() as any).n).toBe(2)

  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.body.stats.connectedRepositories).toBe(1)
  expect(overview.body.recentReviews).toHaveLength(1)

  // Disconnect the last connected repository: the connected list becomes empty.
  const last = await postJson(env, `/api/v1/workspaces/${workspaceId}/repositories/${webRepo}/disconnect`, session)
  expect(last.response.status).toBe(200)
  const emptyList = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(emptyList.body).toEqual({ repositories: [] })
  const emptyInstallation = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(emptyInstallation.body.installations[0].repositories).toEqual([])
})

test('disconnecting the installation requires workspace permission and preserves all history', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  await linkOrgInstallation(env, session, workspaceId)
  const sqlite = sqliteOf(env)
  seedHistory(env, workspaceId, repoId(env, workspaceId, 1001))
  const installationRowId = (sqlite.query('SELECT id FROM github_installations').get() as any).id as string

  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const path = `/api/v1/workspaces/${workspaceId}/installations/${installationRowId}/disconnect`

  const outsider = await postJson(env, path, bob)
  expect(outsider.response.status).toBe(404)
  expect((sqlite.query('SELECT status FROM github_installations').get() as any).status).toBe('active')

  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(workspaceId, bobMe.body.user.id, 'member')
  const member = await postJson(env, path, bob)
  expect(member.response.status).toBe(403)
  const bobSync = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${installationRowId}/sync`,
    bob,
  )
  expect(bobSync.response.status).toBe(403)

  const disconnected = await postJson(env, path, session)
  expect(disconnected.response.status).toBe(200)
  expect(disconnected.body).toEqual({ ok: true })
  // Repeating the request is safe.
  const repeat = await postJson(env, path, session)
  expect(repeat.response.status).toBe(200)

  const installation = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(installation.body.installations).toEqual([])
  const repos = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(repos.body).toEqual({ repositories: [] })
  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.body.stats.connectedRepositories).toBe(0)
  expect(overview.body.stats.activeInstallations).toBe(0)
  expect(overview.body.stats.totalReviews).toBe(1)
  expect(overview.body.stats.openFindings).toBe(1)
  expect(overview.body.repositories).toEqual([])
  expect(overview.body.recentReviews).toHaveLength(1)

  // The workspace link is removed locally. GitHub access status and repository
  // records are kept in D1 so the history stays readable.
  const installationRow = sqlite
    .query('SELECT status, workspace_linked FROM github_installations WHERE id = ?')
    .get(installationRowId) as any
  expect(installationRow.status).toBe('active')
  expect(installationRow.workspace_linked).toBe(0)
  expect(
    (sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ? AND status = 'active'").get(workspaceId) as any).n,
  ).toBe(2)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM pull_requests').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM fix_attempts').get() as any).n).toBe(3)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM verification_runs').get() as any).n).toBe(2)
})

test('installation uninstall webhook updates status, hides repositories and keeps history', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  await linkOrgInstallation(env, session, workspaceId)
  const sqlite = sqliteOf(env)
  seedHistory(env, workspaceId, repoId(env, workspaceId, 1001))
  const installationRowId = (sqlite.query('SELECT id FROM github_installations').get() as any).id as string

  const uninstall = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'uninstall-1',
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
  expect(await uninstall.json()).toEqual({ ok: true, ignored: false })

  // The dashboard APIs reflect the uninstall without any fake state.
  const installation = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(installation.response.status).toBe(200)
  expect(installation.body.installations).toEqual([])
  const repos = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(repos.body).toEqual({ repositories: [] })
  const overview = await getJson(env, `/api/v1/workspaces/${workspaceId}/overview`, session)
  expect(overview.body.stats.connectedRepositories).toBe(0)
  expect(overview.body.stats.activeInstallations).toBe(0)
  expect(overview.body.github.installations).toEqual([])
  expect(overview.body.recentReviews).toHaveLength(1)

  expect((sqlite.query('SELECT status FROM github_installations WHERE id = ?').get(installationRowId) as any).status).toBe(
    'removed',
  )
  expect(
    (sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ? AND status = 'removed'").get(workspaceId) as any).n,
  ).toBe(2)
  // Historical records survive the uninstall.
  expect((sqlite.query('SELECT COUNT(*) AS n FROM reviews').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM findings').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM verification_runs').get() as any).n).toBe(2)
  expect(
    (sqlite.query("SELECT processed_at FROM webhook_deliveries WHERE delivery_id = 'uninstall-1'").get() as any)
      .processed_at,
  ).not.toBeNull()
})

test('a disconnected installation can be linked again on a personal account and repositories return', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 182695833,
    login: 'Oussamagrimida',
    email: 'oussama@example.test',
  })
  const installation = {
    id: 196363349,
    account: { id: 182695833, login: 'Oussamagrimida', type: 'User' },
    repository_selection: 'selected' as const,
    suspended_at: null,
  }
  useMockApp({
    installations: [
      {
        installation,
        repositories: [
          {
            id: 3001,
            name: 'ShopSphere',
            full_name: 'Oussamagrimida/ShopSphere',
            owner: { login: 'Oussamagrimida' },
            default_branch: 'master',
            private: false,
          },
        ],
      },
    ],
  })

  const linked = await startInstall(env, session, workspaceId)
  expect(linked.location).toBe('/dashboard/repositories?github_app=installed')
  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  const row = list.body.installations[0]
  expect(row.installationId).toBe(196363349)
  expect(row.accountLogin).toBe('Oussamagrimida')
  expect(row.repositories.map((repo: any) => repo.name)).toEqual(['ShopSphere'])

  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${row.id}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  const empty = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(empty.body.installations).toEqual([])

  const relinked = await startInstall(env, session, workspaceId)
  expect(relinked.location).toBe('/dashboard/repositories?github_app=installed')
  const back = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(back.body.installations).toHaveLength(1)
  expect(back.body.installations[0].status).toBe('active')
  expect(back.body.installations[0].repositories.map((repo: any) => repo.name)).toEqual(['ShopSphere'])
})

test('protected dashboard endpoints return 401 without a session and do not leak data', async () => {
  const { env, workspaceId, session } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  await linkOrgInstallation(env, session, workspaceId)
  const paths = [
    `/api/v1/workspaces/${workspaceId}/overview`,
    `/api/v1/workspaces/${workspaceId}/repositories`,
    `/api/v1/workspaces/${workspaceId}/github/installation`,
  ]
  for (const path of paths) {
    const response = await app.request(`${APP_URL}${path}`, undefined, env)
    expect(response.status).toBe(401)
    const body = await response.json()
    expect(JSON.stringify(body)).not.toContain('acme-org')
  }
  const anonDisconnect = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/repositories/anything/disconnect`,
    { method: 'POST' },
    env,
  )
  expect(anonDisconnect.status).toBe(401)
  const anonInstall = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/installations/anything/disconnect`,
    { method: 'POST' },
    env,
  )
  expect(anonInstall.status).toBe(401)
})
