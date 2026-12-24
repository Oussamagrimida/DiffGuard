import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { sha256Hex } from '../src/worker/auth'
import { resetInstallationTokenCache } from '../src/worker/githubApp'
import {
  createAppEnv,
  createTestDb,
  mockGithubApp,
  sendSetup,
  sendWebhook,
  setCookieHeaders,
  signIn,
  signWebhookBody,
  sqliteOf,
  startInstall,
  testAppPrivateKey,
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

const PERSONAL_INSTALLATION: MockAppInstallation = {
  installation: {
    id: 888,
    account: { id: 6001, login: 'alice-dev', type: 'User' },
    repository_selection: 'all',
    suspended_at: null,
  },
  repositories: [
    {
      id: 2001,
      name: 'notes',
      full_name: 'alice-dev/notes',
      owner: { login: 'alice-dev' },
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
  return { env, session, workspaceId: info.workspace.id as string, userId: info.user.id as string }
}

function installationPayload(overrides: Record<string, unknown> = {}) {
  return {
    installation: {
      id: 777,
      account: { id: 5001, login: 'acme-org', type: 'Organization' },
      repository_selection: 'selected',
      suspended_at: null,
    },
    ...overrides,
  }
}

test('install start requires a session, workspace role and creates a browser-bound single-use state', async () => {
  const { env, session, workspaceId, userId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const sqlite = sqliteOf(env)
  useMockApp({ installations: [] })

  const anonymous = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/github/install/start`,
    undefined,
    env,
  )
  expect(anonymous.status).toBe(302)
  expect(anonymous.headers.get('location')).toBe('/login?next=%2Fdashboard%2Frepositories')

  const outsider = await startInstall(env, bob, workspaceId)
  expect(outsider.response.status).toBe(302)
  expect(outsider.location).toBe('/dashboard/repositories?github_app=forbidden')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM github_install_states').get() as any).n).toBe(0)

  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(workspaceId, bobMe.user.id, 'member')
  const member = await startInstall(env, bob, workspaceId)
  expect(member.location).toBe('/dashboard/repositories?github_app=owner_required')

  const started = await startInstall(env, session, workspaceId)
  expect(started.response.status).toBe(302)
  const installUrl = new URL(started.location)
  expect(installUrl.origin).toBe('https://github.com')
  expect(installUrl.pathname).toBe('/apps/diffguard-test/installations/new')
  expect(installUrl.searchParams.get('state')).toBe(started.state)
  expect(started.state.length).toBeGreaterThanOrEqual(40)

  expect(started.bindingHeader).toContain('HttpOnly')
  expect(started.bindingHeader).toContain('Secure')
  expect(started.bindingHeader).toContain('SameSite=Lax')
  expect(started.bindingHeader).toContain('Path=/api/v1/github')
  expect(started.bindingHeader).toContain('Max-Age=600')
  expect(started.bindingToken.length).toBeGreaterThanOrEqual(40)

  const rows = sqlite.query('SELECT * FROM github_install_states').all() as any[]
  expect(rows.length).toBe(1)
  expect(rows[0].state_hash).toBe(await sha256Hex(started.state))
  expect(rows[0].state_hash).not.toBe(started.state)
  expect(rows[0].browser_hash).toBe(await sha256Hex(started.bindingToken))
  expect(rows[0].browser_hash).not.toBe(started.bindingToken)
  expect(rows[0].workspace_id).toBe(workspaceId)
  expect(rows[0].user_id).toBe(userId)
  expect(new Date(rows[0].expires_at).getTime()).toBeGreaterThan(Date.now())
  expect(JSON.stringify(rows)).not.toContain(started.bindingToken)
})

test('setup validates with GitHub and associates organization and personal installations with the workspace', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  const mock = useMockApp({ installations: [ORG_INSTALLATION, PERSONAL_INSTALLATION] })

  const started = await startInstall(env, session, workspaceId)
  const setup = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setup.status).toBe(302)
  expect(setup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  const cleared =
    setCookieHeaders(setup).find((cookie) => cookie.startsWith('dg_install_bind=')) ?? ''
  expect(cleared).toContain('Max-Age=0')
  expect(cleared).toContain('Path=/api/v1/github')
  expect(cleared).toContain('HttpOnly')

  const installations = sqlite.query('SELECT * FROM github_installations').all() as any[]
  expect(installations.length).toBe(1)
  const org = installations[0]
  expect(org.workspace_id).toBe(workspaceId)
  expect(org.installation_id).toBe(777)
  expect(org.status).toBe('active')
  expect(org.account_id).toBe(5001)
  expect(org.account_login).toBe('acme-org')
  expect(org.account_type).toBe('Organization')
  expect(org.repository_selection).toBe('selected')
  expect(org.last_synced_at).toBeString()

  const repos = sqlite
    .query('SELECT * FROM repositories WHERE workspace_id = ? ORDER BY github_id')
    .all(workspaceId) as any[]
  expect(repos.map((repo) => [repo.github_id, repo.owner, repo.name, repo.status])).toEqual([
    [1001, 'acme-org', 'api', 'active'],
    [1002, 'acme-org', 'web', 'active'],
  ])
  expect(repos[0].installation_id).toBe(org.id)
  expect(repos[0].private).toBe(1)
  expect(repos[1].private).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM github_install_states').get() as any).n).toBe(0)

  // The installation was validated with the App API before it was stored.
  const jwtCall = mock.calls.find(
    (call) => call.method === 'GET' && call.url === 'https://api.github.com/app/installations/777',
  )
  expect(jwtCall).toBeDefined()
  const authorization = jwtCall!.headers.get('authorization') ?? ''
  expect(authorization.startsWith('Bearer ')).toBe(true)
  const jwt = authorization.slice('Bearer '.length)
  const parts = jwt.split('.')
  expect(parts.length).toBe(3)
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  expect(claims.iss).toBe('4242')
  expect(claims.exp - claims.iat).toBe(600)

  const tokenCall = mock.calls.find(
    (call) =>
      call.method === 'POST' && call.url === 'https://api.github.com/app/installations/777/access_tokens',
  )
  expect(tokenCall).toBeDefined()
  expect(tokenCall!.headers.get('authorization')?.startsWith('Bearer ')).toBe(true)
  expect(tokenCall!.body).toBe('')

  const repoCall = mock.calls.find((call) => call.url.startsWith('https://api.github.com/installation/repositories'))
  expect(repoCall).toBeDefined()
  expect(repoCall!.headers.get('authorization')).toBe('Bearer ghs_test_installation_token_777')

  // Secrets, private keys and tokens are never echoed or stored.
  const dump = JSON.stringify(installations) + JSON.stringify(repos)
  expect(dump).not.toContain('ghs_test_installation_token')
  expect(dump).not.toContain('BEGIN')
  expect(setup.headers.get('location')).not.toContain('ghs_test_installation_token')
  expect(JSON.stringify([...setup.headers.entries()])).not.toContain('BEGIN')

  // A second install on a personal account is added to the same workspace.
  const secondStart = await startInstall(env, session, workspaceId)
  const secondSetup = await sendSetup(
    env,
    session,
    { installation_id: '888', setup_action: 'install', state: secondStart.state },
    { bindingCookie: secondStart.bindingCookie },
  )
  expect(secondSetup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')

  const allInstallations = sqlite.query('SELECT * FROM github_installations ORDER BY installation_id').all() as any[]
  expect(allInstallations.map((row) => row.installation_id)).toEqual([777, 888])
  const personal = allInstallations[1]
  expect(personal.workspace_id).toBe(workspaceId)
  expect(personal.account_login).toBe('alice-dev')
  expect(personal.account_type).toBe('User')
  expect(personal.repository_selection).toBe('all')
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(workspaceId) as any).n,
  ).toBe(3)
})

test('setup rejects missing state, bad binding, wrong user and unknown installations before storing anything', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const sqlite = sqliteOf(env)
  const mock = useMockApp({ installations: [ORG_INSTALLATION] })
  const count = (table: string) =>
    (sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number

  const missingState = await sendSetup(env, session, { installation_id: '777', setup_action: 'install' })
  expect(missingState.headers.get('location')).toBe('/dashboard/repositories?github_app=invalid_state')
  expect(count('github_install_states')).toBe(0)

  const wrongBindingStart = await startInstall(env, session, workspaceId)
  const wrongBinding = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: wrongBindingStart.state },
    { bindingCookie: 'dg_install_bind=wrong-browser-binding' },
  )
  expect(wrongBinding.headers.get('location')).toBe('/dashboard/repositories?github_app=invalid_state')
  // The state is consumed on first presentation, so it cannot be replayed.
  expect(count('github_install_states')).toBe(0)

  const unknownStart = await startInstall(env, session, workspaceId)
  const unknown = await sendSetup(
    env,
    session,
    { installation_id: '999', setup_action: 'install', state: unknownStart.state },
    { bindingCookie: unknownStart.bindingCookie },
  )
  expect(unknown.headers.get('location')).toBe('/dashboard/repositories?github_app=invalid_installation')
  expect(count('github_installations')).toBe(0)
  expect(count('repositories')).toBe(0)
  expect(mock.calls.some((call) => call.url === 'https://api.github.com/app/installations/999')).toBe(true)

  const wrongUserStart = await startInstall(env, session, workspaceId)
  const wrongUser = await sendSetup(
    env,
    bob,
    { installation_id: '777', setup_action: 'install', state: wrongUserStart.state },
    { bindingCookie: wrongUserStart.bindingCookie },
  )
  expect(wrongUser.headers.get('location')).toBe('/dashboard/repositories?github_app=forbidden')
  expect(count('github_installations')).toBe(0)

  const badIdStart = await startInstall(env, session, workspaceId)
  const badId = await sendSetup(
    env,
    session,
    { installation_id: 'not-a-number', setup_action: 'install', state: badIdStart.state },
    { bindingCookie: badIdStart.bindingCookie },
  )
  expect(badId.headers.get('location')).toBe('/dashboard/repositories?github_app=invalid_installation')
  expect(mock.calls.some((call) => call.url.includes('not-a-number'))).toBe(false)

  const requestStart = await startInstall(env, session, workspaceId)
  const request = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'request', state: requestStart.state },
    { bindingCookie: requestStart.bindingCookie },
  )
  expect(request.headers.get('location')).toBe('/dashboard/repositories?github_app=request_pending')
  expect(count('github_installations')).toBe(0)

  // Link 777 to Alice. Bob cannot claim the same installation for his workspace.
  const linkStart = await startInstall(env, session, workspaceId)
  const linked = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: linkStart.state },
    { bindingCookie: linkStart.bindingCookie },
  )
  expect(linked.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  expect(count('github_installations')).toBe(1)

  const bobStart = await startInstall(env, bob, bobMe.workspace.id)
  const conflict = await sendSetup(
    env,
    bob,
    { installation_id: '777', setup_action: 'install', state: bobStart.state },
    { bindingCookie: bobStart.bindingCookie },
  )
  expect(conflict.headers.get('location')).toBe('/dashboard/repositories?github_app=already_linked')
  const installations = sqlite.query('SELECT workspace_id FROM github_installations').all() as any[]
  expect(installations.length).toBe(1)
  expect(installations[0].workspace_id).toBe(workspaceId)
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(bobMe.workspace.id) as any).n,
  ).toBe(0)
})

test('repository sync upserts without duplicates, keeps disconnects and removes unselected repositories', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  const options = {
    installations: [
      { installation: ORG_INSTALLATION.installation, repositories: [...(ORG_INSTALLATION.repositories ?? [])] },
    ],
  }
  const mock = useMockApp(options)

  const started = await startInstall(env, session, workspaceId)
  await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )

  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(list.response.status).toBe(200)
  expect(list.body.appConfigured).toBe(true)
  expect(list.body.installations.length).toBe(1)
  const installation = list.body.installations[0]
  expect(installation.accountLogin).toBe('acme-org')
  expect(installation.accountType).toBe('Organization')
  expect(installation.repositories.map((repo: any) => repo.name)).toEqual(['api', 'web'])
  expect(JSON.stringify(list.body)).not.toContain('ghs_test_installation_token')

  const apiRepo = installation.repositories.find((repo: any) => repo.name === 'api')
  const webRepo = installation.repositories.find((repo: any) => repo.name === 'web')

  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo.id}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  expect(disconnected.body.repository.status).toBe('disconnected')

  // Disconnected repositories disappear from both connected lists at once.
  const legacy = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(legacy.body.repositories.map((repo: any) => [repo.name, repo.status])).toEqual([
    ['web', 'active'],
  ])
  const afterDisconnect = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/github/installation`,
    session,
  )
  expect(
    afterDisconnect.body.installations[0].repositories.map((repo: any) => repo.name),
  ).toEqual(['web'])
  expect(
    (sqlite.query('SELECT status FROM repositories WHERE id = ?').get(apiRepo.id) as any).status,
  ).toBe('disconnected')

  // GitHub now exposes api and docs; web is no longer selected.
  options.installations[0].repositories = [
    ORG_INSTALLATION.repositories![0],
    {
      id: 1003,
      name: 'docs',
      full_name: 'acme-org/docs',
      owner: { login: 'acme-org' },
      default_branch: 'main',
      private: false,
    },
  ] as any

  const synced = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${installation.id}/sync`,
    session,
  )
  expect(synced.response.status).toBe(200)
  expect(synced.body.sync).toEqual({ total: 2, active: 1, disconnected: 1, removed: 1, skipped: 0 })

  const rows = sqlite
    .query('SELECT github_id, status, private FROM repositories WHERE workspace_id = ? ORDER BY github_id')
    .all(workspaceId) as any[]
  expect(rows.map((row) => [row.github_id, row.status])).toEqual([
    [1001, 'disconnected'],
    [1002, 'removed'],
    [1003, 'active'],
  ])

  // Disconnected and removed repositories are hidden from the connected list.
  const installationAfter = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/github/installation`,
    session,
  )
  expect(
    installationAfter.body.installations[0].repositories.map((repo: any) => repo.name),
  ).toEqual(['docs'])

  // Reconnect is allowed for a disconnected repository that is still selected.
  const reconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${apiRepo.id}/connect`,
    session,
  )
  expect(reconnected.response.status).toBe(200)
  expect(reconnected.body.repository.status).toBe('active')
  const afterReconnect = await getJson(
    env,
    `/api/v1/workspaces/${workspaceId}/github/installation`,
    session,
  )
  expect(
    afterReconnect.body.installations[0].repositories.map((repo: any) => repo.name),
  ).toEqual(['api', 'docs'])

  // A repository that GitHub no longer exposes cannot be connected.
  const removedConnect = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${webRepo.id}/connect`,
    session,
  )
  expect(removedConnect.response.status).toBe(409)
  expect(removedConnect.body.error).toBeString()

  // Sync again with the same list: no duplicate rows and user choices hold.
  const again = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/installations/${installation.id}/sync`,
    session,
  )
  expect(again.response.status).toBe(200)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories').get() as any).n).toBe(3)
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE github_id = 1001').get() as any).n,
  ).toBe(1)
  expect(mock.calls.filter((call) => call.url.includes('/installation/repositories')).length).toBeGreaterThanOrEqual(3)
})

test('workspace isolation covers installations, repository actions and webhook updates', async () => {
  const alice = await ownerSetup({ id: 101, login: 'alice', email: 'alice@example.test' })
  const env = alice.env
  const sqlite = sqliteOf(env)
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const bobWorkspaceId = bobMe.workspace.id as string
  const mock = useMockApp({ installations: [ORG_INSTALLATION] })

  const started = await startInstall(env, alice.session, alice.workspaceId)
  await sendSetup(
    env,
    alice.session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  const aliceList = await getJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/github/installation`,
    alice.session,
  )
  const installation = aliceList.body.installations[0]
  const aliceRepo = installation.repositories[0]

  const bobOwn = await getJson(env, `/api/v1/workspaces/${bobWorkspaceId}/github/installation`, bob)
  expect(bobOwn.response.status).toBe(200)
  expect(bobOwn.body.installations).toEqual([])

  const bobView = await getJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/github/installation`,
    bob,
  )
  expect(bobView.response.status).toBe(404)
  expect(JSON.stringify(bobView.body)).not.toContain('acme-org')

  const bobSync = await postJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/installations/${installation.id}/sync`,
    bob,
  )
  expect(bobSync.response.status).toBe(404)

  const bobDisconnect = await postJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/repositories/${aliceRepo.id}/disconnect`,
    bob,
  )
  expect(bobDisconnect.response.status).toBe(404)
  expect(
    (sqlite.query('SELECT status FROM repositories WHERE id = ?').get(aliceRepo.id) as any).status,
  ).toBe('active')

  // A member can read the installation state but cannot manage it.
  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(alice.workspaceId, bobMe.user.id, 'member')
  const memberView = await getJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/github/installation`,
    bob,
  )
  expect(memberView.response.status).toBe(200)
  expect(memberView.body.installations.length).toBe(1)
  const memberSync = await postJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/installations/${installation.id}/sync`,
    bob,
  )
  expect(memberSync.response.status).toBe(403)
  const memberDisconnect = await postJson(
    env,
    `/api/v1/workspaces/${alice.workspaceId}/repositories/${aliceRepo.id}/disconnect`,
    bob,
  )
  expect(memberDisconnect.response.status).toBe(403)

  // A webhook for Alice's installation cannot take Bob's repository record.
  sqlite
    .query('INSERT INTO github_installations (id, workspace_id, installation_id, status) VALUES (?, ?, ?, ?)')
    .run('inst-bob', bobWorkspaceId, 4242, 'active')
  sqlite
    .query(
      'INSERT INTO repositories (id, workspace_id, installation_id, github_id, owner, name, default_branch, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('repo-bob', bobWorkspaceId, 'inst-bob', 9009, 'bob-dev', 'secret', 'main', 'active')

  const added = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-isolation',
    body: {
      action: 'added',
      repository_selection: 'selected',
      installation: installationPayload().installation,
      repositories_added: [
        { id: 9009, name: 'secret', full_name: 'bob-dev/secret', owner: { login: 'bob-dev' }, private: true },
      ],
    },
  })
  expect(added.status).toBe(200)
  const bobRepo = sqlite.query('SELECT * FROM repositories WHERE github_id = 9009').all() as any[]
  expect(bobRepo.length).toBe(1)
  expect(bobRepo[0].workspace_id).toBe(bobWorkspaceId)
  expect(bobRepo[0].installation_id).toBe('inst-bob')
  expect(mock.calls.length).toBeGreaterThan(0)
})

test('webhook rejects invalid signatures before parsing or writing anything', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, workspaceId)
  await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )

  const payload = JSON.stringify({ action: 'deleted', ...installationPayload() })
  const counts = () => ({
    deliveries: (sqlite.query('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as any).n as number,
    activeRepos: (
      sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE status = 'active'").get() as any
    ).n as number,
  })

  const missing = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-missing',
    body: payload,
    includeSignature: false,
  })
  expect(missing.status).toBe(401)
  const wrong = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-wrong',
    body: payload,
    signature: `sha256=${'0'.repeat(64)}`,
  })
  expect(wrong.status).toBe(401)
  const wrongSecret = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-secret',
    body: payload,
    secret: 'not-the-webhook-secret',
  })
  expect(wrongSecret.status).toBe(401)
  const wrongBody = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-body',
    body: payload,
    signature: signWebhookBody('test-webhook-secret', `${payload} `),
  })
  expect(wrongBody.status).toBe(401)

  // An invalid signature on malformed JSON is still rejected as a signature error.
  const invalidJson = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-json',
    body: 'not-json',
    signature: `sha256=${'f'.repeat(64)}`,
  })
  expect(invalidJson.status).toBe(401)

  expect(counts()).toEqual({ deliveries: 0, activeRepos: 2 })
  expect((sqlite.query("SELECT status FROM github_installations WHERE installation_id = 777").get() as any).status).toBe(
    'active',
  )
  expect(await missing.text()).not.toContain('test-webhook-secret')
  expect(await wrong.text()).not.toContain('test-webhook-secret')

  // A valid signature over the exact raw body (including whitespace) is accepted.
  const pretty = JSON.stringify({ action: 'deleted', ...installationPayload() }, null, 2)
  const accepted = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'd-valid',
    body: pretty,
  })
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toEqual({ ok: true, ignored: false })
  expect((sqlite.query('SELECT status FROM github_installations WHERE installation_id = 777').get() as any).status).toBe(
    'removed',
  )
  expect(
    (sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE status = 'removed'").get() as any).n,
  ).toBe(2)
  const delivery = sqlite.query("SELECT * FROM webhook_deliveries WHERE delivery_id = 'd-valid'").get() as any
  expect(delivery.event).toBe('installation')
  expect(delivery.processed_at).not.toBeNull()
})

test('duplicate webhook deliveries are ignored and repository events update state idempotently', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, workspaceId)
  await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(workspaceId) as any).n,
  ).toBe(2)
  const installation = sqlite.query('SELECT * FROM github_installations').get() as any
  const repoStatus = (githubId: number) =>
    (sqlite.query('SELECT status FROM repositories WHERE github_id = ?').get(githubId) as any)?.status

  const removedBody = {
    action: 'removed',
    repository_selection: 'selected',
    installation: installationPayload().installation,
    repositories_removed: [
      { id: 1002, name: 'web', full_name: 'acme-org/web', owner: { login: 'acme-org' }, private: false },
    ],
  }
  const first = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-1',
    body: removedBody,
  })
  expect(first.status).toBe(200)
  expect(await first.json()).toEqual({ ok: true, ignored: false })
  expect(repoStatus(1002)).toBe('removed')
  expect(repoStatus(1001)).toBe('active')

  const duplicate = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-1',
    body: removedBody,
  })
  expect(duplicate.status).toBe(200)
  expect(await duplicate.json()).toEqual({ ok: true, duplicate: true })
  expect((sqlite.query('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as any).n).toBe(1)

  // A new delivery with the same effect is still idempotent.
  const replay = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-2',
    body: removedBody,
  })
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual({ ok: true, ignored: false })
  expect(repoStatus(1002)).toBe('removed')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE github_id = 1002').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as any).n).toBe(2)
  expect((sqlite.query('SELECT repository_selection FROM github_installations').get() as any).repository_selection).toBe(
    'selected',
  )

  const added = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-3',
    body: {
      action: 'added',
      repository_selection: 'all',
      installation: installationPayload().installation,
      repositories_added: [
        { id: 1002, name: 'web', full_name: 'acme-org/web', owner: { login: 'acme-org' }, private: true, default_branch: 'trunk' },
        { id: 1003, name: 'docs', full_name: 'acme-org/docs', owner: { login: 'acme-org' }, private: false, default_branch: 'main' },
        { id: 1003, name: 'docs', full_name: 'acme-org/docs', owner: { login: 'acme-org' }, private: false, default_branch: 'main' },
      ],
    },
  })
  expect(added.status).toBe(200)
  expect(repoStatus(1002)).toBe('active')
  expect(repoStatus(1003)).toBe('active')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE github_id = 1003').get() as any).n).toBe(1)
  const updatedRepo = sqlite.query('SELECT * FROM repositories WHERE github_id = 1002').get() as any
  expect(updatedRepo.private).toBe(1)
  expect(updatedRepo.default_branch).toBe('trunk')
  expect((sqlite.query('SELECT repository_selection FROM github_installations').get() as any).repository_selection).toBe(
    'all',
  )
  expect((sqlite.query('SELECT last_synced_at FROM github_installations').get() as any).last_synced_at).not.toBeNull()

  const suspended = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'delivery-4',
    body: { action: 'suspend', ...installationPayload({ installation: { ...installationPayload().installation, suspended_at: '2026-12-22T00:00:00Z' } }) },
  })
  expect(suspended.status).toBe(200)
  expect((sqlite.query('SELECT status FROM github_installations').get() as any).status).toBe('suspended')

  const unsuspended = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'delivery-5',
    body: { action: 'unsuspend', ...installationPayload() },
  })
  expect(unsuspended.status).toBe(200)
  expect((sqlite.query('SELECT status FROM github_installations').get() as any).status).toBe('active')

  // Unknown installations are not associated from a webhook.
  const unknown = await sendWebhook(env, {
    event: 'installation',
    deliveryId: 'delivery-6',
    body: {
      action: 'created',
      installation: { id: 9999, account: { id: 1, login: 'unknown', type: 'Organization' } },
    },
  })
  expect(unknown.status).toBe(200)
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM github_installations WHERE installation_id = 9999').get() as any).n,
  ).toBe(0)

  // Other events are acknowledged and ignored, and ping succeeds.
  const ignored = await sendWebhook(env, {
    event: 'push',
    deliveryId: 'delivery-7',
    body: { ref: 'refs/heads/main' },
  })
  expect(ignored.status).toBe(200)
  expect(await ignored.json()).toEqual({ ok: true, ignored: true })
  const ping = await sendWebhook(env, {
    event: 'ping',
    deliveryId: 'delivery-8',
    body: { zen: 'Keep it logically awesome.' },
  })
  expect(ping.status).toBe(200)
  expect(await ping.json()).toEqual({ ok: true, ignored: false })
  expect(
    (sqlite.query("SELECT processed_at FROM webhook_deliveries WHERE delivery_id = 'delivery-7'").get() as any)
      .processed_at,
  ).not.toBeNull()
  expect(installation.installation_id).toBe(777)
})

test('installation_repositories added keeps a user disconnect and an existing default branch', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, workspaceId)
  await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  const repoRow = (githubId: number) =>
    sqlite.query('SELECT * FROM repositories WHERE github_id = ?').get(githubId) as any
  const api = repoRow(1001)
  expect(api.status).toBe('active')
  expect(api.default_branch).toBe('main')

  // The user disconnects api in DiffGuard while it stays selected in GitHub.
  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${api.id}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  expect(repoRow(1001).status).toBe('disconnected')

  // GitHub removes web from the installation.
  const removed = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'preserve-1',
    body: {
      action: 'removed',
      repository_selection: 'selected',
      installation: installationPayload().installation,
      repositories_removed: [
        { id: 1002, name: 'web', full_name: 'acme-org/web', owner: { login: 'acme-org' }, private: false },
      ],
    },
  })
  expect(removed.status).toBe(200)
  expect(repoRow(1002).status).toBe('removed')
  expect(repoRow(1002).default_branch).toBe('develop')

  // GitHub adds both back. The real payload often has no default_branch.
  const added = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'preserve-2',
    body: {
      action: 'added',
      repository_selection: 'selected',
      installation: installationPayload().installation,
      repositories_added: [
        { id: 1001, name: 'api', full_name: 'acme-org/api', private: true },
        { id: 1002, name: 'web', full_name: 'acme-org/web', private: false },
      ],
    },
  })
  expect(added.status).toBe(200)
  expect(await added.json()).toEqual({ ok: true, ignored: false })

  // The user's disconnect and the stored branch survive the webhook.
  expect(repoRow(1001).status).toBe('disconnected')
  expect(repoRow(1001).default_branch).toBe('main')
  expect(repoRow(1002).status).toBe('active')
  expect(repoRow(1002).default_branch).toBe('develop')

  // The dashboard shows only the connected repository.
  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(list.response.status).toBe(200)
  expect(list.body.installations[0].repositories.map((repo: any) => repo.name)).toEqual(['web'])
})

test('webhook is unavailable without a secret and logs presence flags only', async () => {
  const env = createAppEnv(createTestDb(), { GITHUB_WEBHOOK_SECRET: '' })
  const logged: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
  }
  let response: Response
  try {
    response = await sendWebhook(env, { event: 'ping', deliveryId: 'd-none', body: { zen: 'x' } })
  } finally {
    console.warn = originalWarn
  }
  expect(response!.status).toBe(503)
  expect((await response!.json()).error).toBeString()
  expect((sqliteOf(env).query('SELECT COUNT(*) AS n FROM webhook_deliveries').get() as any).n).toBe(0)
  const output = logged.join('\n')
  expect(output).toContain('"appIdPresent":true')
  expect(output).toContain('"privateKeyPresent":true')
  expect(output).toContain('"slugPresent":true')
  expect(output).toContain('"webhookSecretPresent":false')
  expect(output).not.toContain('BEGIN')
  expect(output).not.toContain(testAppPrivateKey())
})

test('install start reports a missing GitHub App configuration with presence flags only', async () => {
  const env = createAppEnv(createTestDb(), { GITHUB_APP_ID: '' })
  const session = await signIn(env)
  const info = await me(env, session)
  const logged: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
  }
  let started: Awaited<ReturnType<typeof startInstall>>
  try {
    started = await startInstall(env, session, info.workspace.id)
  } finally {
    console.warn = originalWarn
  }
  expect(started!.response.status).toBe(302)
  expect(started!.location).toBe('/dashboard/repositories?github_app=not_configured')
  expect(started!.response.headers.get('set-cookie')).toBeNull()
  expect((sqliteOf(env).query('SELECT COUNT(*) AS n FROM github_install_states').get() as any).n).toBe(0)
  const output = logged.join('\n')
  expect(output).toContain('"appIdPresent":false')
  expect(output).toContain('"privateKeyPresent":true')
  expect(output).toContain('"slugPresent":true')
  expect(output).toContain('"webhookSecretPresent":true')
  expect(output).not.toContain('BEGIN')
})

test('setup accepts a GitHub PKCS#1 private key', async () => {
  const env = createAppEnv(createTestDb(), { GITHUB_APP_PRIVATE_KEY: testAppPrivateKey('pkcs1') })
  const session = await signIn(env)
  const info = await me(env, session)
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, info.workspace.id)
  const setup = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setup.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  expect(
    (sqliteOf(env).query('SELECT COUNT(*) AS n FROM github_installations').get() as any).n,
  ).toBe(1)
})

test('existing GitHub App installation is linked on install start and webhook-added repositories are visible', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 182695833,
    login: 'Oussamagrimida',
    email: 'oussamagrimida1970@gmail.com',
  })
  const sqlite = sqliteOf(env)
  const repos = Array.from({ length: 13 }, (_, index) => {
    const name = `repo-${index + 1}`
    return {
      id: 3001 + index,
      name,
      full_name: `Oussamagrimida/${name}`,
      owner: { login: 'Oussamagrimida' },
      default_branch: 'main',
      private: index % 2 === 0,
    }
  })
  const installation = {
    id: 196363349,
    account: { id: 182695833, login: 'Oussamagrimida', type: 'User' },
    repository_selection: 'all' as const,
    suspended_at: null,
  }
  const mock = useMockApp({ installations: [{ installation, repositories: repos }] })

  // This is the real webhook that arrived while no installation was linked.
  const webhookBody = {
    action: 'added',
    repository_selection: 'all',
    installation,
    repositories_added: repos,
  }
  const early = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-196363349-1',
    body: webhookBody,
  })
  expect(early.status).toBe(200)
  expect(await early.json()).toEqual({ ok: true, ignored: false })
  // Without an association, the handler must not guess a workspace.
  expect((sqlite.query('SELECT COUNT(*) AS n FROM github_installations').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories').get() as any).n).toBe(0)

  // The install button now finds the existing personal installation on GitHub
  // and links it, instead of sending the user to GitHub's install page.
  const started = await startInstall(env, session, workspaceId)
  expect(started.response.status).toBe(302)
  expect(started.location).toBe('/dashboard/repositories?github_app=installed')
  expect(started.bindingHeader).toBe('')
  expect(
    mock.calls.some((call) => call.method === 'GET' && call.url.startsWith('https://api.github.com/app/installations?')),
  ).toBe(true)

  const linked = sqlite.query('SELECT * FROM github_installations').all() as any[]
  expect(linked.length).toBe(1)
  expect(linked[0].workspace_id).toBe(workspaceId)
  expect(linked[0].installation_id).toBe(196363349)
  expect(linked[0].status).toBe('active')
  expect(linked[0].account_login).toBe('Oussamagrimida')
  expect(linked[0].repository_selection).toBe('all')
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(workspaceId) as any).n,
  ).toBe(13)

  // The dashboard API shows the installation with all 13 active repositories.
  const list = await getJson(env, `/api/v1/workspaces/${workspaceId}/github/installation`, session)
  expect(list.response.status).toBe(200)
  expect(list.body.installations).toHaveLength(1)
  const visible = list.body.installations[0]
  expect(visible.installationId).toBe(196363349)
  expect(visible.repositories.map((repo: any) => repo.name).sort()).toEqual(
    repos.map((repo) => repo.name).sort(),
  )
  expect(visible.repositories.every((repo: any) => repo.status === 'active')).toBe(true)
  expect(JSON.stringify(list.body)).not.toContain('ghs_test_installation_token')

  // The existing workspace repositories endpoint also shows the same rows.
  const legacy = await getJson(env, `/api/v1/workspaces/${workspaceId}/repositories`, session)
  expect(legacy.response.status).toBe(200)
  expect(legacy.body.repositories.map((repo: any) => repo.name).sort()).toEqual(
    repos.map((repo) => repo.name).sort(),
  )

  // A later installation_repositories delivery is processed without duplicates.
  const after = await sendWebhook(env, {
    event: 'installation_repositories',
    deliveryId: 'delivery-196363349-2',
    body: { ...webhookBody, action: 'added' },
  })
  expect(after.status).toBe(200)
  expect(await after.json()).toEqual({ ok: true, ignored: false })
  expect(
    (sqlite.query('SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ?').get(workspaceId) as any).n,
  ).toBe(13)
  expect(
    (sqlite.query("SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ? AND status = 'active'").get(workspaceId) as any).n,
  ).toBe(13)
})

test('install start never links an installation that belongs to another GitHub account', async () => {
  const { env, session, workspaceId } = await ownerSetup({
    id: 101,
    login: 'alice',
    email: 'alice@example.test',
  })
  const sqlite = sqliteOf(env)
  useMockApp({
    installations: [
      {
        installation: {
          id: 555,
          account: { id: 9001, login: 'other-user', type: 'User' },
          repository_selection: 'all',
        },
        repositories: [
          {
            id: 5001,
            name: 'private-repo',
            full_name: 'other-user/private-repo',
            owner: { login: 'other-user' },
            default_branch: 'main',
            private: true,
          },
        ],
      },
    ],
  })

  const started = await startInstall(env, session, workspaceId)
  expect(started.response.status).toBe(302)
  const url = new URL(started.location)
  expect(url.origin).toBe('https://github.com')
  expect(url.pathname).toBe('/apps/diffguard-test/installations/new')
  expect(started.state.length).toBeGreaterThanOrEqual(40)
  expect(started.bindingHeader).toContain('HttpOnly')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM github_installations').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM repositories').get() as any).n).toBe(0)
})
