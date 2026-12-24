import { expect, test } from 'bun:test'

import app from '../src/worker/index'
import { createEnv, createTestDb, signIn, sqliteOf } from './helpers'

const appUrl = 'https://app.test'

type Session = Awaited<ReturnType<typeof signIn>>

async function me(env: any, session: Session) {
  const response = await app.request(`${appUrl}/api/v1/auth/me`, { headers: { Cookie: session.cookie } }, env)
  return (await response.json()) as any
}

function get(env: any, path: string, session?: Session) {
  return app.request(`${appUrl}${path}`, session ? { headers: { Cookie: session.cookie } } : undefined, env)
}

function seedWorkspaceRecords(env: any, workspaceId: string, suffix: string, githubId: number) {
  const sqlite = sqliteOf(env)
  sqlite
    .query('INSERT INTO github_installations (id, workspace_id, installation_id, status) VALUES (?, ?, ?, ?)')
    .run(`inst-${suffix}`, workspaceId, githubId, 'active')
  sqlite
    .query(
      'INSERT INTO repositories (id, workspace_id, installation_id, github_id, owner, name, default_branch) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(`repo-${suffix}`, workspaceId, `inst-${suffix}`, githubId, 'acme', `repo-${suffix}`, 'main')
  sqlite
    .query(
      'INSERT INTO pull_requests (id, workspace_id, repository_id, number, title, head_sha, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(`pr-${suffix}`, workspaceId, `repo-${suffix}`, 1, 'Test PR', 'abc123', 'open')
  sqlite
    .query('INSERT INTO reviews (id, workspace_id, pull_request_id, head_sha, status) VALUES (?, ?, ?, ?, ?)')
    .run(`review-${suffix}`, workspaceId, `pr-${suffix}`, 'abc123', 'completed')
  sqlite
    .query(
      'INSERT INTO findings (id, workspace_id, review_id, path, line, severity, confidence, title, rationale) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(`finding-${suffix}`, workspaceId, `review-${suffix}`, 'src/app.ts', 10, 'high', 0.9, `Finding ${suffix}`, 'Reason')
}

async function setup() {
  const env = createEnv(createTestDb())
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice A', email: 'alice@example.test' })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob B', email: 'bob@example.test' })
  const aliceMe = await me(env, alice)
  const bobMe = await me(env, bob)
  const aliceWorkspace = aliceMe.workspace.id as string
  const bobWorkspace = bobMe.workspace.id as string

  seedWorkspaceRecords(env, aliceWorkspace, 'a1', 9001)
  seedWorkspaceRecords(env, aliceWorkspace, 'a2', 9002)
  seedWorkspaceRecords(env, bobWorkspace, 'b1', 9003)

  return { env, alice, bob, aliceWorkspace, bobWorkspace }
}

test('unauthenticated users cannot access protected endpoints', async () => {
  const { env, aliceWorkspace } = await setup()
  const paths = [
    '/api/v1/auth/me',
    '/api/v1/workspaces',
    `/api/v1/workspaces/${aliceWorkspace}`,
    `/api/v1/workspaces/${aliceWorkspace}/repositories`,
    `/api/v1/workspaces/${aliceWorkspace}/findings`,
  ]
  for (const path of paths) {
    const response = await get(env, path)
    expect(response.status).toBe(401)
    const body = await response.json()
    expect(body.error).toBeString()
    expect(JSON.stringify(body)).not.toContain('repo-a1')
    expect(JSON.stringify(body)).not.toContain('Finding a1')
  }
})

test('users can access their own workspace and see only their own records', async () => {
  const { env, alice, aliceWorkspace } = await setup()

  const workspaceResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, alice)
  expect(workspaceResponse.status).toBe(200)
  const workspaceBody = await workspaceResponse.json()
  expect(workspaceBody.workspace.id).toBe(aliceWorkspace)
  expect(workspaceBody.workspace.role).toBe('owner')

  const listResponse = await get(env, '/api/v1/workspaces', alice)
  expect(listResponse.status).toBe(200)
  const listBody = await listResponse.json()
  expect(listBody.workspaces.map((item: any) => item.id)).toEqual([aliceWorkspace])

  const reposResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, alice)
  expect(reposResponse.status).toBe(200)
  const reposBody = await reposResponse.json()
  expect(reposBody.repositories.map((item: any) => item.id).sort()).toEqual(['repo-a1', 'repo-a2'])

  const findingsResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}/findings`, alice)
  expect(findingsResponse.status).toBe(200)
  const findingsBody = await findingsResponse.json()
  expect(findingsBody.findings.map((item: any) => item.id).sort()).toEqual(['finding-a1', 'finding-a2'])
})

test('users cannot access another user workspace, repositories or findings', async () => {
  const { env, bob, bobWorkspace, aliceWorkspace } = await setup()

  const workspaceResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, bob)
  expect(workspaceResponse.status).toBe(404)
  expect((await workspaceResponse.json()).error).toBeString()

  const reposResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, bob)
  expect(reposResponse.status).toBe(404)
  const reposBody = await reposResponse.json()
  expect(reposBody.error).toBeString()
  expect(JSON.stringify(reposBody)).not.toContain('repo-a1')

  const findingsResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}/findings`, bob)
  expect(findingsResponse.status).toBe(404)
  const findingsBody = await findingsResponse.json()
  expect(findingsBody.error).toBeString()
  expect(JSON.stringify(findingsBody)).not.toContain('finding-a1')

  const bobList = await (await get(env, '/api/v1/workspaces', bob)).json()
  expect(bobList.workspaces.map((item: any) => item.id)).toEqual([bobWorkspace])

  const bobRepos = await (await get(env, `/api/v1/workspaces/${bobWorkspace}/repositories`, bob)).json()
  expect(bobRepos.repositories.map((item: any) => item.id)).toEqual(['repo-b1'])
})

test('a membership, not workspace ownership, grants workspace access', async () => {
  const { env, bob, aliceWorkspace } = await setup()
  sqliteOf(env)
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(aliceWorkspace, (await me(env, bob)).user.id, 'member')

  const workspaceResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, bob)
  expect(workspaceResponse.status).toBe(200)
  expect((await workspaceResponse.json()).workspace.role).toBe('member')

  const reposResponse = await get(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, bob)
  expect(reposResponse.status).toBe(200)
  const reposBody = await reposResponse.json()
  expect(reposBody.repositories.map((item: any) => item.id).sort()).toEqual(['repo-a1', 'repo-a2'])
})

test('expired, revoked and unknown sessions are rejected on workspace routes', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const sqlite = sqliteOf(env)

  const unknown = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, {
    ...alice,
    cookie: 'dg_session=unknown-token',
  })
  expect(unknown.status).toBe(401)

  sqlite
    .query('UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE github_id = ?)')
    .run(new Date(Date.now() - 1000).toISOString(), 101)
  const expired = await get(env, `/api/v1/workspaces/${aliceWorkspace}/repositories`, alice)
  expect(expired.status).toBe(401)

  const fresh = await signIn(env, { id: 101, login: 'alice', name: 'Alice A', email: 'alice@example.test' })
  const before = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, fresh)
  expect(before.status).toBe(200)

  const logout = await app.request(
    `${appUrl}/api/v1/auth/logout`,
    { method: 'POST', headers: { Cookie: fresh.cookie } },
    env,
  )
  expect(logout.status).toBe(200)

  const revoked = await get(env, `/api/v1/workspaces/${aliceWorkspace}`, fresh)
  expect(revoked.status).toBe(401)
})
