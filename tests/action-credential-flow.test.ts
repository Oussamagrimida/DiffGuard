import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { resetInstallationTokenCache } from '../src/worker/githubApp'
import {
  TEST_ACTION_TOKEN,
  createAppEnv,
  createTestDb,
  mockGithubApp,
  sendSetup,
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
  ],
}
const SECRET_A = 'a'.repeat(43)
const SECRET_B = 'b'.repeat(43)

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

async function postJson(env: any, path: string, session: { cookie: string } | null, body: unknown = {}) {
  const response = await app.request(
    `${APP_URL}${path}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(session ? { Cookie: session.cookie } : {}),
      },
      body: JSON.stringify(body),
    },
    env,
  )
  return { response, body: (await response.json()) as any }
}

async function setupWorkspace(actionToken = TEST_ACTION_TOKEN) {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: actionToken })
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
  return { env, session: alice, workspaceId, repositoryId: repoTarget.id }
}

test('successful creation returns metadata once, stores ciphertext only and keeps one active credential on duplicate requests', async () => {
  const { env, session, workspaceId, repositoryId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const endpoint = `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`

  const first = await postJson(env, endpoint, session, { secret: SECRET_A })
  expect(first.response.status).toBe(201)
  expect(first.body.ok).toBe(true)
  expect(first.body.credential.credentialId).toMatch(/^dgac_[a-f0-9]{32}$/)
  expect(first.body.credential.status).toBe('active')
  expect(first.body.credential.repositoryId).toBe(repositoryId)
  expect(first.body.revokedCount).toBe(0)
  // The response never contains the secret or the server master key.
  expect(JSON.stringify(first.body)).not.toContain(SECRET_A)
  expect(JSON.stringify(first.body)).not.toContain(TEST_ACTION_TOKEN)
  const firstId = first.body.credential.credentialId as string

  // D1 stores ciphertext only.
  const stored = sqlite.query('SELECT * FROM action_credentials WHERE id = ?').get(firstId) as any
  expect(stored.status).toBe('active')
  expect(stored.secret_ciphertext).toBeString()
  expect(stored.secret_iv).toBeString()
  expect(JSON.stringify(stored)).not.toContain(SECRET_A)
  expect(JSON.stringify(stored)).not.toContain(TEST_ACTION_TOKEN)

  // A duplicate create request (for example a retry or a double click) rotates
  // the credential instead of failing or creating two active rows.
  const duplicate = await postJson(env, endpoint, session, { secret: SECRET_A })
  expect(duplicate.response.status).toBe(201)
  expect(duplicate.body.credential.credentialId).not.toBe(firstId)
  expect(duplicate.body.revokedCount).toBe(1)
  expect(JSON.stringify(duplicate.body)).not.toContain(SECRET_A)

  const third = await postJson(env, endpoint, session, { secret: SECRET_B })
  expect(third.response.status).toBe(201)
  expect(third.body.revokedCount).toBe(2)
  expect(JSON.stringify(third.body)).not.toContain(SECRET_B)

  const rows = sqlite
    .query('SELECT id, status, secret_ciphertext FROM action_credentials WHERE repository_id = ?')
    .all(repositoryId) as any[]
  expect(rows).toHaveLength(3)
  expect(rows.filter((row) => row.status === 'active')).toHaveLength(1)
  expect(rows.find((row) => row.status === 'active')?.id).toBe(third.body.credential.credentialId)
  expect(JSON.stringify(rows)).not.toContain(SECRET_A)
  expect(JSON.stringify(rows)).not.toContain(SECRET_B)

  // Later reads return metadata only, never the secret.
  const read = await getJson(env, endpoint, session)
  expect(read.response.status).toBe(200)
  expect(read.body.credential.credentialId).toBe(third.body.credential.credentialId)
  expect(read.body.revokedCount).toBe(2)
  expect(JSON.stringify(read.body)).not.toContain(SECRET_A)
  expect(JSON.stringify(read.body)).not.toContain(SECRET_B)
})

test('credential creation rejects unauthenticated, foreign workspace, member and inactive repository requests', async () => {
  const { env, session, workspaceId, repositoryId } = await setupWorkspace()
  const sqlite = sqliteOf(env)
  const endpoint = `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`

  // No session cookie.
  const anonymous = await postJson(env, endpoint, null, { secret: SECRET_A })
  expect(anonymous.response.status).toBe(401)
  const anonymousRead = await getJson(env, endpoint)
  expect(anonymousRead.response.status).toBe(401)

  // Another workspace cannot see or create a credential for this repository.
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const bobMe = await me(env, bob)
  const foreign = await postJson(env, endpoint, bob, { secret: SECRET_A })
  expect(foreign.response.status).toBe(404)
  const foreignRead = await getJson(env, endpoint, bob)
  expect(foreignRead.response.status).toBe(404)

  // A workspace member can read metadata but cannot create or rotate.
  sqlite
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(workspaceId, bobMe.user.id, 'member')
  const memberCreate = await postJson(env, endpoint, bob, { secret: SECRET_A })
  expect(memberCreate.response.status).toBe(403)
  const memberRead = await getJson(env, endpoint, bob)
  expect(memberRead.response.status).toBe(200)
  expect(memberRead.body.credential).toBeNull()

  // Invalid secrets are rejected without writing a row.
  const invalid = await postJson(env, endpoint, session, { secret: 'too-short' })
  expect(invalid.response.status).toBe(400)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM action_credentials').get() as any).n).toBe(0)

  // A disconnected repository cannot receive a credential.
  const disconnected = await postJson(
    env,
    `/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/disconnect`,
    session,
  )
  expect(disconnected.response.status).toBe(200)
  const inactive = await postJson(env, endpoint, session, { secret: SECRET_A })
  expect(inactive.response.status).toBe(409)
  expect(JSON.stringify(inactive.body)).not.toContain(SECRET_A)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM action_credentials').get() as any).n).toBe(0)
})

test('backend failures return useful errors without creating credentials or leaking secrets', async () => {
  // Missing server master key: the endpoint reports that ingestion is not configured.
  const unconfigured = await setupWorkspace('')
  const unconfiguredEndpoint = `/api/v1/workspaces/${unconfigured.workspaceId}/repositories/${unconfigured.repositoryId}/action-credential`
  const notConfigured = await postJson(unconfigured.env, unconfiguredEndpoint, unconfigured.session, {
    secret: SECRET_A,
  })
  expect(notConfigured.response.status).toBe(503)
  expect(notConfigured.body.error).toBeString()
  expect(JSON.stringify(notConfigured.body)).not.toContain(SECRET_A)
  expect(
    (sqliteOf(unconfigured.env).query('SELECT COUNT(*) AS n FROM action_credentials').get() as any).n,
  ).toBe(0)

  // Storage failure: generic 500 JSON, no internal details and no partial row.
  const failing = await setupWorkspace()
  const failingEndpoint = `/api/v1/workspaces/${failing.workspaceId}/repositories/${failing.repositoryId}/action-credential`
  const sqlite = sqliteOf(failing.env)
  const originalBatch = failing.env.DB.batch
  failing.env.DB.batch = async () => {
    throw new Error('D1 storage is unavailable')
  }
  const failed = await postJson(failing.env, failingEndpoint, failing.session, { secret: SECRET_A })
  expect(failed.response.status).toBe(500)
  expect(failed.body).toEqual({ error: 'Internal server error.' })
  expect(JSON.stringify(failed.body)).not.toContain(SECRET_A)
  expect(JSON.stringify(failed.body)).not.toContain('D1 storage')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM action_credentials').get() as any).n).toBe(0)

  // The endpoint recovers when storage works again.
  failing.env.DB.batch = originalBatch
  const recovered = await postJson(failing.env, failingEndpoint, failing.session, { secret: SECRET_A })
  expect(recovered.response.status).toBe(201)
  expect(recovered.body.credential.status).toBe('active')
})
