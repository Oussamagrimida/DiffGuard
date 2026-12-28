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
  signIn,
  sqliteOf,
  startInstall,
  type MockAppInstallation,
} from './helpers'

const APP_URL = 'https://app.test'
const SHA = 'a'.repeat(40)
const COMMIT_SHA = 'b'.repeat(40)
const FINDING_KEY = 'finding-0123456789abcdef'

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

async function me(env: any, session: { cookie: string }) {
  const result = await request(env, '/api/v1/auth/me', { cookie: session.cookie })
  return result.body
}

async function setup() {
  const env = createAppEnv(createTestDb(), { ACTION_RESULT_TOKEN: TEST_ACTION_TOKEN })
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const bob = await signIn(env, { id: 202, login: 'bob', name: 'Bob', email: 'bob@example.test' })
  const carol = await signIn(env, { id: 303, login: 'carol', name: 'Carol', email: 'carol@example.test' })
  const aliceMe = await me(env, alice)
  const bobMe = await me(env, bob)
  return {
    env,
    alice,
    bob,
    carol,
    aliceId: aliceMe.user.id as string,
    bobId: bobMe.user.id as string,
    aliceWorkspace: aliceMe.workspace.id as string,
    bobWorkspace: bobMe.workspace.id as string,
  }
}

function useMockApp(options: Parameters<typeof mockGithubApp>[0]) {
  const mock = mockGithubApp(options)
  restores.push(mock.restore)
  return mock
}

async function connectOrgRepository(env: any, session: { cookie: string }, workspaceId: string) {
  useMockApp({ installations: [ORG_INSTALLATION] })
  const started = await startInstall(env, session, workspaceId)
  const setupResponse = await sendSetup(
    env,
    session,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )
  expect(setupResponse.headers.get('location')).toBe('/dashboard/repositories?github_app=installed')
  const sqlite = sqliteOf(env)
  const repo = sqlite
    .query('SELECT id FROM repositories WHERE workspace_id = ? AND github_id = 1001')
    .get(workspaceId) as { id: string }
  return repo.id
}

function reviewPayload(runId: number, status: 'running' | 'completed' | 'failed', extra: Record<string, unknown> = {}) {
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
    summary: status === 'running' ? null : status === 'failed' ? null : 'One high finding found.',
    findings: [],
    error: status === 'failed' ? { code: 'review_error', message: 'NVIDIA API request failed.' } : null,
    ...extra,
  }
}

// --- 1. Workspace switching, creation and settings --------------------------

test('users create workspaces, switch sessions between them and cannot reach other workspaces', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()

  const initial = await request(env, '/api/v1/workspaces', { cookie: alice.cookie })
  expect(initial.response.status).toBe(200)
  expect(initial.body.workspaces.map((item: any) => item.id)).toEqual([aliceWorkspace])

  const created = await request(env, '/api/v1/workspaces', {
    cookie: alice.cookie,
    method: 'POST',
    body: { name: '  Team Alpha  ' },
  })
  expect(created.response.status).toBe(201)
  expect(created.body.workspace.name).toBe('Team Alpha')
  expect(created.body.workspace.type).toBe('organization')
  const teamId = created.body.workspace.id as string
  expect(teamId).not.toBe(aliceWorkspace)

  // Creating a workspace switches the current session to it and keeps the old one.
  const afterCreate = await me(env, alice)
  expect(afterCreate.workspace.id).toBe(teamId)
  expect(afterCreate.workspaces.map((item: any) => item.id).sort()).toEqual([aliceWorkspace, teamId].sort())

  // Switch back to the personal workspace.
  const switched = await request(env, `/api/v1/workspaces/${aliceWorkspace}/switch`, {
    cookie: alice.cookie,
    method: 'POST',
  })
  expect(switched.response.status).toBe(200)
  expect((await me(env, alice)).workspace.id).toBe(aliceWorkspace)

  // Bob cannot switch to Alice's workspace or read her workspace.
  const bobSwitch = await request(env, `/api/v1/workspaces/${teamId}/switch`, {
    cookie: bob.cookie,
    method: 'POST',
  })
  expect(bobSwitch.response.status).toBe(404)
  expect((await me(env, bob)).workspace.id).toBe(bobWorkspace)
  const bobRead = await request(env, `/api/v1/workspaces/${teamId}`, { cookie: bob.cookie })
  expect(bobRead.response.status).toBe(404)
  expect(JSON.stringify(bobRead.body)).not.toContain('Team Alpha')

  const anon = await request(env, '/api/v1/workspaces', { method: 'POST', body: { name: 'Anon' } })
  expect(anon.response.status).toBe(401)

  // Invalid names are rejected without creating a row.
  for (const name of ['', '   ', 'x'.repeat(81), 'bad\u0000name']) {
    const bad = await request(env, '/api/v1/workspaces', { cookie: alice.cookie, method: 'POST', body: { name } })
    expect(bad.response.status).toBe(400)
  }

  // Rename works for owners and admins, not members or outsiders.
  const renamed = await request(env, `/api/v1/workspaces/${teamId}`, {
    cookie: alice.cookie,
    method: 'PATCH',
    body: { name: 'Team Alpha Renamed' },
  })
  expect(renamed.response.status).toBe(200)
  expect(renamed.body.workspace.name).toBe('Team Alpha Renamed')

  const bobRename = await request(env, `/api/v1/workspaces/${teamId}`, {
    cookie: bob.cookie,
    method: 'PATCH',
    body: { name: 'Stolen' },
  })
  expect(bobRename.response.status).toBe(404)

  sqliteOf(env)
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(teamId, (await me(env, bob)).user.id, 'member')
  const memberRename = await request(env, `/api/v1/workspaces/${teamId}`, {
    cookie: bob.cookie,
    method: 'PATCH',
    body: { name: 'Member edit' },
  })
  expect(memberRename.response.status).toBe(403)
})

// --- 2. Members, roles and invitations --------------------------------------

test('members list, roles and removals enforce server-side permissions', async () => {
  const { env, alice, bob, aliceId, bobId } = await setup()
  const created = await request(env, '/api/v1/workspaces', {
    cookie: alice.cookie,
    method: 'POST',
    body: { name: 'Team' },
  })
  const teamId = created.body.workspace.id as string

  sqliteOf(env)
    .query('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .run(teamId, bobId, 'member', new Date().toISOString())

  const members = await request(env, `/api/v1/workspaces/${teamId}/members`, { cookie: bob.cookie })
  expect(members.response.status).toBe(200)
  expect(members.body.currentUserId).toBe(bobId)
  expect(members.body.members.map((m: any) => [m.userId, m.role])).toEqual([
    [aliceId, 'owner'],
    [bobId, 'member'],
  ])
  expect(JSON.stringify(members.body)).not.toContain('token_hash')

  // Members cannot change roles or remove others.
  const memberPromote = await request(env, `/api/v1/workspaces/${teamId}/members/${bobId}`, {
    cookie: bob.cookie,
    method: 'PATCH',
    body: { role: 'admin' },
  })
  expect(memberPromote.response.status).toBe(403)
  const memberRemove = await request(env, `/api/v1/workspaces/${teamId}/members/${aliceId}`, {
    cookie: bob.cookie,
    method: 'DELETE',
  })
  expect(memberRemove.response.status).toBe(403)

  // Owner promotes Bob to admin.
  const promoted = await request(env, `/api/v1/workspaces/${teamId}/members/${bobId}`, {
    cookie: alice.cookie,
    method: 'PATCH',
    body: { role: 'admin' },
  })
  expect(promoted.response.status).toBe(200)
  expect(promoted.body.member.role).toBe('admin')

  // Admin cannot remove or demote the owner.
  const adminRemoveOwner = await request(env, `/api/v1/workspaces/${teamId}/members/${aliceId}`, {
    cookie: bob.cookie,
    method: 'DELETE',
  })
  expect(adminRemoveOwner.response.status).toBe(403)
  expect(adminRemoveOwner.body.code).toBe('forbidden')
  const adminDemoteOwner = await request(env, `/api/v1/workspaces/${teamId}/members/${aliceId}`, {
    cookie: bob.cookie,
    method: 'PATCH',
    body: { role: 'member' },
  })
  expect(adminDemoteOwner.response.status).toBe(403)

  // Owner cannot leave or be demoted; invalid roles are rejected.
  const ownerLeave = await request(env, `/api/v1/workspaces/${teamId}/members/${aliceId}`, {
    cookie: alice.cookie,
    method: 'DELETE',
  })
  expect(ownerLeave.response.status).toBe(409)
  const ownerDemote = await request(env, `/api/v1/workspaces/${teamId}/members/${aliceId}`, {
    cookie: alice.cookie,
    method: 'PATCH',
    body: { role: 'admin' },
  })
  expect(ownerDemote.response.status).toBe(409)
  const badRole = await request(env, `/api/v1/workspaces/${teamId}/members/${bobId}`, {
    cookie: alice.cookie,
    method: 'PATCH',
    body: { role: 'owner' },
  })
  expect(badRole.response.status).toBe(400)

  // Admin can remove a member, and a member can leave.
  sqliteOf(env)
    .query('INSERT INTO users (id, github_id, github_login, name, email) VALUES (?, ?, ?, ?, ?)')
    .run('user-dave', 404, 'dave', 'Dave', 'dave@example.test')
  sqliteOf(env)
    .query("INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, 'user-dave', 'member')")
    .run(teamId)
  const adminRemoveMember = await request(env, `/api/v1/workspaces/${teamId}/members/user-dave`, {
    cookie: bob.cookie,
    method: 'DELETE',
  })
  expect(adminRemoveMember.response.status).toBe(200)
  expect(
    (sqliteOf(env).query("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND user_id = 'user-dave'").get(teamId) as any).n,
  ).toBe(0)

  const bobLeave = await request(env, `/api/v1/workspaces/${teamId}/members/${bobId}`, {
    cookie: bob.cookie,
    method: 'DELETE',
  })
  expect(bobLeave.response.status).toBe(200)
  expect((await me(env, bob)).workspace.id).not.toBe(teamId)
})

test('invitations are hashed, expiring, single-use, email-bound and permission-checked', async () => {
  const { env, alice, bob, carol, bobId, aliceWorkspace } = await setup()
  const created = await request(env, '/api/v1/workspaces', {
    cookie: alice.cookie,
    method: 'POST',
    body: { name: 'Invite Team' },
  })
  const teamId = created.body.workspace.id as string

  // Only owners and admins can invite; invalid input is rejected.
  const memberInvite = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: bob.cookie,
    method: 'POST',
    body: { email: 'bob@example.test', role: 'member' },
  })
  expect(memberInvite.response.status).toBe(404)
  for (const payload of [{ email: 'not-an-email', role: 'member' }, { email: 'x@example.test', role: 'owner' }]) {
    const bad = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
      cookie: alice.cookie,
      method: 'POST',
      body: payload,
    })
    expect(bad.response.status).toBe(400)
  }

  const invited = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { email: 'Bob@Example.Test', role: 'member' },
  })
  expect(invited.response.status).toBe(201)
  expect(invited.body.emailSent).toBe(false)
  expect(invited.body.invitePath).toStartWith('/invite/')
  const token = invited.body.invitePath.slice('/invite/'.length) as string
  expect(token.length).toBeGreaterThan(20)
  expect(JSON.stringify(invited.body)).not.toContain('token_hash')
  expect(invited.body.invitation.email).toBe('bob@example.test')

  // D1 stores only the hash, never the raw token.
  const row = sqliteOf(env)
    .query('SELECT * FROM workspace_invitations WHERE workspace_id = ?')
    .get(teamId) as any
  expect(row.token_hash).toHaveLength(64)
  expect(row.token_hash).not.toBe(token)
  expect(JSON.stringify(row)).not.toContain(token)

  // The pending list hides the hash and the token.
  const list = await request(env, `/api/v1/workspaces/${teamId}/invitations`, { cookie: alice.cookie })
  expect(list.response.status).toBe(200)
  expect(list.body.invitations).toHaveLength(1)
  expect(JSON.stringify(list.body)).not.toContain(row.token_hash)
  expect(JSON.stringify(list.body)).not.toContain(token)

  // Email mismatch: Carol cannot accept Bob's invitation.
  const carolInspect = await request(env, `/api/v1/invitations/${token}`, { cookie: carol.cookie })
  expect(carolInspect.response.status).toBe(200)
  expect(carolInspect.body.invitation).toMatchObject({ valid: false, reason: 'email_mismatch' })
  const carolAccept = await request(env, `/api/v1/invitations/${token}/accept`, { cookie: carol.cookie, method: 'POST' })
  expect(carolAccept.response.status).toBe(409)
  expect(carolAccept.body.code).toBe('email_mismatch')

  // Bogus token is invalid; anonymous inspection is rejected.
  const bogus = await request(env, '/api/v1/invitations/not-a-real-token/accept', {
    cookie: bob.cookie,
    method: 'POST',
  })
  expect(bogus.response.status).toBe(404)
  const anon = await request(env, `/api/v1/invitations/${token}`)
  expect(anon.response.status).toBe(401)

  // Bob accepts once and is switched to the workspace.
  const accepted = await request(env, `/api/v1/invitations/${token}/accept`, { cookie: bob.cookie, method: 'POST' })
  expect(accepted.response.status).toBe(200)
  expect(accepted.body.workspace).toMatchObject({ id: teamId, name: 'Invite Team', role: 'member' })
  expect((await me(env, bob)).workspace.id).toBe(teamId)
  expect(
    (sqliteOf(env).query("SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?").get(teamId, bobId) as any).role,
  ).toBe('member')

  // Single use: a second accept fails.
  const again = await request(env, `/api/v1/invitations/${token}/accept`, { cookie: bob.cookie, method: 'POST' })
  expect(again.response.status).toBe(409)
  expect(again.body.code).toBe('used')

  // Already-member email cannot be invited again.
  const dup = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { email: 'bob@example.test', role: 'member' },
  })
  expect(dup.response.status).toBe(409)

  // Bob is now a member: cannot view invitations and cannot invite.
  const bobListInvites = await request(env, `/api/v1/workspaces/${teamId}/invitations`, { cookie: bob.cookie })
  expect(bobListInvites.response.status).toBe(403)
  const bobInvite = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: bob.cookie,
    method: 'POST',
    body: { email: 'new@example.test', role: 'member' },
  })
  expect(bobInvite.response.status).toBe(403)

  // Revoked invitation cannot be accepted.
  const revInvite = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { email: 'carol@example.test', role: 'member' },
  })
  const revToken = (revInvite.body.invitePath as string).slice('/invite/'.length)
  const revoked = await request(env, `/api/v1/workspaces/${teamId}/invitations/${revInvite.body.invitation.id}/revoke`, {
    cookie: alice.cookie,
    method: 'POST',
  })
  expect(revoked.response.status).toBe(200)
  const revokedAccept = await request(env, `/api/v1/invitations/${revToken}/accept`, {
    cookie: carol.cookie,
    method: 'POST',
  })
  expect(revokedAccept.response.status).toBe(404)
  expect(revokedAccept.body.code).toBe('revoked')

  // Expired invitation cannot be accepted.
  const expInvite = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { email: 'carol@example.test', role: 'member' },
  })
  const expToken = (expInvite.body.invitePath as string).slice('/invite/'.length)
  sqliteOf(env)
    .query('UPDATE workspace_invitations SET expires_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', expInvite.body.invitation.id)
  const expAccept = await request(env, `/api/v1/invitations/${expToken}/accept`, {
    cookie: carol.cookie,
    method: 'POST',
  })
  expect(expAccept.response.status).toBe(409)
  expect(expAccept.body.code).toBe('expired')
  const expInspect = await request(env, `/api/v1/invitations/${expToken}`, { cookie: carol.cookie })
  expect(expInspect.body.invitation).toMatchObject({ valid: false, reason: 'expired' })

  // Admins cannot invite admins or revoke admin invitations.
  const promote = await request(env, `/api/v1/workspaces/${teamId}/members/${bobId}`, {
    cookie: alice.cookie,
    method: 'PATCH',
    body: { role: 'admin' },
  })
  expect(promote.response.status).toBe(200)
  const adminInviteAdmin = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: bob.cookie,
    method: 'POST',
    body: { email: 'carol@example.test', role: 'admin' },
  })
  expect(adminInviteAdmin.response.status).toBe(403)
  const ownerInviteAdmin = await request(env, `/api/v1/workspaces/${teamId}/invitations`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { email: 'carol@example.test', role: 'admin' },
  })
  expect(ownerInviteAdmin.response.status).toBe(201)
  const adminRevokeAdmin = await request(
    env,
    `/api/v1/workspaces/${teamId}/invitations/${ownerInviteAdmin.body.invitation.id}/revoke`,
    { cookie: bob.cookie, method: 'POST' },
  )
  expect(adminRevokeAdmin.response.status).toBe(403)

  // Workspace isolation: Alice cannot inspect or revoke in Bob's personal workspace.
  const outsiderList = await request(env, `/api/v1/workspaces/${aliceWorkspace}/invitations`, { cookie: bob.cookie })
  expect(outsiderList.response.status).toBe(404)
})

// --- 3. NVIDIA BYOK setup (metadata only) -----------------------------------

test('NVIDIA key confirmation stores metadata only and enforces roles and isolation', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const created = await request(env, '/api/v1/workspaces', {
    cookie: alice.cookie,
    method: 'POST',
    body: { name: 'Provider Team' },
  })
  const teamId = created.body.workspace.id as string

  const initial = await request(env, `/api/v1/workspaces/${teamId}/ai-providers`, { cookie: alice.cookie })
  expect(initial.response.status).toBe(200)
  expect(initial.body.automationAvailable).toBe(false)
  expect(initial.body.credential).toMatchObject({
    provider: 'nvidia',
    secretName: 'NVIDIA_API_KEY',
    status: 'not_configured',
    userConfirmed: false,
  })
  expect(initial.body.credential.verificationNote).toContain('not independently verified')

  // The API never accepts a key value.
  const keyAttempt = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/confirm`, {
    cookie: alice.cookie,
    method: 'POST',
    body: { apiKey: 'nvapi-secret-value' },
  })
  expect(keyAttempt.response.status).toBe(400)
  expect(JSON.stringify(keyAttempt.body)).not.toContain('nvapi-secret-value')
  expect(
    (sqliteOf(env).query('SELECT COUNT(*) AS n FROM provider_credentials WHERE workspace_id = ?').get(teamId) as any).n,
  ).toBe(0)

  // Outsiders get 404; a plain member gets 403.
  const outsider = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/confirm`, {
    cookie: bob.cookie,
    method: 'POST',
    body: {},
  })
  expect(outsider.response.status).toBe(404)

  const bobId = (await me(env, bob)).user.id
  sqliteOf(env)
    .query('INSERT INTO memberships (workspace_id, user_id, role) VALUES (?, ?, ?)')
    .run(teamId, bobId, 'member')
  const member = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/confirm`, {
    cookie: bob.cookie,
    method: 'POST',
    body: {},
  })
  expect(member.response.status).toBe(403)
  const memberRead = await request(env, `/api/v1/workspaces/${teamId}/ai-providers`, { cookie: bob.cookie })
  expect(memberRead.response.status).toBe(200)

  // Owner confirms: metadata records who and when, never a secret.
  const confirmed = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/confirm`, {
    cookie: alice.cookie,
    method: 'POST',
    body: {},
  })
  expect(confirmed.response.status).toBe(200)
  expect(confirmed.body.credential).toMatchObject({
    status: 'active',
    secretName: 'NVIDIA_API_KEY',
    confirmedByLogin: 'alice',
    userConfirmed: true,
  })
  expect(confirmed.body.credential.confirmedAt).toBeString()
  const row = sqliteOf(env)
    .query('SELECT * FROM provider_credentials WHERE workspace_id = ?')
    .get(teamId) as any
  expect(row.provider).toBe('nvidia')
  expect(row.secret_ref).toBe('NVIDIA_API_KEY')
  expect(row.secret_name).toBe('NVIDIA_API_KEY')
  expect(row.status).toBe('active')
  expect(row.confirmed_by).toBeString()
  expect(Object.keys(row)).not.toContain('api_key')
  expect(Object.keys(row)).not.toContain('secret_value')
  expect(JSON.stringify(row)).not.toContain('nvapi')

  // Replace/re-confirm keeps one row and removes confirmation when asked.
  const reconfirmed = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/confirm`, {
    cookie: alice.cookie,
    method: 'POST',
    body: {},
  })
  expect(reconfirmed.response.status).toBe(200)
  expect(reconfirmed.body.credential.status).toBe('active')
  expect(
    (sqliteOf(env).query('SELECT COUNT(*) AS n FROM provider_credentials WHERE workspace_id = ?').get(teamId) as any).n,
  ).toBe(1)

  const removed = await request(env, `/api/v1/workspaces/${teamId}/ai-providers/nvidia/remove`, {
    cookie: alice.cookie,
    method: 'POST',
  })
  expect(removed.response.status).toBe(200)
  expect(removed.body.credential.status).toBe('removed')
  expect(removed.body.credential.userConfirmed).toBe(false)

  // Another workspace's provider state is isolated.
  const bobView = await request(env, `/api/v1/workspaces/${bobWorkspace}/ai-providers`, { cookie: bob.cookie })
  expect(bobView.body.credential.status).toBe('not_configured')
  const aliceOnBob = await request(env, `/api/v1/workspaces/${bobWorkspace}/ai-providers`, { cookie: alice.cookie })
  expect(aliceOnBob.response.status).toBe(404)
  const alicePersonal = await request(env, `/api/v1/workspaces/${aliceWorkspace}/ai-providers`, { cookie: alice.cookie })
  expect(alicePersonal.body.credential.status).toBe('not_configured')
})

// --- 4. Guided onboarding derived from real state ---------------------------

test('onboarding progress is derived from real records and never marks unverified steps complete', async () => {
  const { env, alice, bob, aliceWorkspace } = await setup()

  const empty = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  expect(empty.response.status).toBe(200)
  const emptySteps = empty.body.onboarding.steps as any[]
  expect(emptySteps.map((step: any) => [step.key, step.status, step.complete])).toEqual([
    ['github_app', 'not_started', false],
    ['select_repository', 'not_started', false],
    ['action_credential', 'not_started', false],
    ['actions_secrets', 'not_started', false],
    ['workflow', 'not_started', false],
    ['first_pull_request', 'not_started', false],
  ])
  expect(empty.body.onboarding.completedSteps).toBe(0)
  expect(empty.body.onboarding.trackedSteps).toBe(6)
  expect(empty.body.onboarding.allComplete).toBe(false)
  expect(empty.body.onboarding.nextStepKey).toBe('github_app')
  expect(emptySteps[0].evidence).toContain('No active GitHub App installation')
  expect(emptySteps[0].issue).toContain('Install the DiffGuard GitHub App')
  expect(emptySteps[0].actionHref).toContain(`/api/v1/workspaces/${aliceWorkspace}/github/install/start`)
  expect(emptySteps[3].userConfirmedOnly).toBe(true)
  expect(emptySteps[4].evidence).toContain('No workflow run')
  expect(empty.body.onboarding.repositoriesEmptyReason).toBe('no_installation')

  const outsider = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: bob.cookie })
  expect(outsider.response.status).toBe(404)

  // Install app + connect one repository.
  const repoId = await connectOrgRepository(env, alice, aliceWorkspace)
  const afterRepo = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  let steps = afterRepo.body.onboarding.steps as any[]
  expect(steps.find((s) => s.key === 'github_app')).toMatchObject({ status: 'completed', complete: true })
  expect(steps.find((s) => s.key === 'select_repository')).toMatchObject({ status: 'completed', complete: true })
  expect(steps.find((s) => s.key === 'action_credential')).toMatchObject({ status: 'in_progress', complete: false })
  expect(afterRepo.body.onboarding.completedSteps).toBe(2)
  expect(afterRepo.body.onboarding.nextStepKey).toBe('action_credential')
  expect(afterRepo.body.onboarding.selectedRepository.id).toBe(repoId)
  expect(afterRepo.body.onboarding.repositories.map((repo: any) => [repo.name, repo.selected])).toEqual([
    ['api', true],
    ['web', false],
  ])

  const credential = await createActionCredential(env, alice, aliceWorkspace, repoId)
  ;(env as any).__testActionCredential = credential
  const afterCredential = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  steps = afterCredential.body.onboarding.steps as any[]
  expect(steps.find((s) => s.key === 'action_credential').status).toBe('completed')
  expect(steps.find((s) => s.key === 'actions_secrets').status).toBe('in_progress')
  expect(steps.find((s) => s.key === 'workflow').status).toBe('in_progress')
  expect(afterCredential.body.onboarding.completedSteps).toBe(3)
  expect(afterCredential.body.onboarding.nextStepKey).toBe('actions_secrets')

  // Secrets are user confirmed, never independently verified.
  const confirmSecrets = await request(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/onboarding/steps/actions_secrets/confirm`,
    { cookie: alice.cookie, method: 'POST', body: { repositoryId: repoId } },
  )
  expect(confirmSecrets.response.status).toBe(200)
  let confirmedSteps = confirmSecrets.body.onboarding.steps as any[]
  const secretStep = confirmedSteps.find((s) => s.key === 'actions_secrets')
  expect(secretStep.status).toBe('user_confirmed')
  expect(secretStep.userConfirmedOnly).toBe(true)
  expect(secretStep.evidence).toContain('not independently verified')
  expect(secretStep.evidence).toContain('@alice')
  expect(confirmSecrets.body.onboarding.completedSteps).toBe(4)
  expect(confirmSecrets.body.onboarding.nextStepKey).toBe('workflow')
  expect(confirmedSteps.find((s) => s.key === 'first_pull_request').status).toBe('not_started')

  // Workflow confirmation is user confirmed until a real workflow run arrives.
  const confirmWorkflow = await request(
    env,
    `/api/v1/workspaces/${aliceWorkspace}/onboarding/steps/workflow/confirm`,
    { cookie: alice.cookie, method: 'POST', body: { repositoryId: repoId } },
  )
  expect(confirmWorkflow.response.status).toBe(200)
  steps = confirmWorkflow.body.onboarding.steps as any[]
  expect(steps.find((s) => s.key === 'workflow').status).toBe('user_confirmed')
  expect(steps.find((s) => s.key === 'first_pull_request')).toMatchObject({
    status: 'in_progress',
    issueCode: 'waiting_for_pull_request',
  })
  expect(confirmWorkflow.body.onboarding.completedSteps).toBe(5)
  expect(confirmWorkflow.body.onboarding.nextStepKey).toBe('first_pull_request')

  // Running report: workflow run is real evidence, but the first review is not complete yet.
  const running = await sendActionResult(env, {
    body: reviewPayload(9500, 'running'),
    deliveryId: 'phase4-onboarding-running',
  })
  expect(running.status).toBe(200)
  const afterRunning = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  steps = afterRunning.body.onboarding.steps as any[]
  expect(steps.find((s) => s.key === 'workflow').status).toBe('completed')
  expect(steps.find((s) => s.key === 'first_pull_request')).toMatchObject({
    status: 'in_progress',
    complete: false,
    issueCode: 'review_pending',
  })
  expect(afterRunning.body.onboarding.completedSteps).toBe(5)
  expect(afterRunning.body.onboarding.allComplete).toBe(false)
  expect(afterRunning.body.onboarding.nextStepKey).toBe('first_pull_request')
  expect(afterRunning.body.onboarding.firstReviewAvailable).toBe(true)

  // Completed report marks the first review complete with real evidence.
  const completed = await sendActionResult(env, {
    body: reviewPayload(9500, 'completed'),
    deliveryId: 'phase4-onboarding-completed',
  })
  expect(completed.status).toBe(200)
  const done = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  expect(done.body.onboarding.allComplete).toBe(true)
  expect(done.body.onboarding.completedSteps).toBe(6)
  expect(done.body.onboarding.nextStepKey).toBeNull()
  expect((done.body.onboarding.steps as any[]).find((s) => s.key === 'first_pull_request').evidence).toContain(
    '1 review result received',
  )
  expect(done.body.onboarding.firstReview.review.state).toBe('completed')
  expect(done.body.onboarding.firstReview.links.pullRequest).toBe('https://github.com/acme-org/api/pull/42')

  // Progress persists across repeated reads.
  const repeated = await request(env, `/api/v1/workspaces/${aliceWorkspace}/onboarding`, { cookie: alice.cookie })
  expect(repeated.body.onboarding.completedSteps).toBe(6)
  expect(repeated.body.onboarding.allComplete).toBe(true)

  // A failed review still records a real report. The unverified secrets step
  // must stay incomplete until a workspace member confirms it.
  const fresh = await setup()
  const freshRepo = await connectOrgRepository(fresh.env, fresh.alice, fresh.aliceWorkspace)
  const freshCredential = await createActionCredential(fresh.env, fresh.alice, fresh.aliceWorkspace, freshRepo)
  ;(fresh.env as any).__testActionCredential = freshCredential
  const failed = await sendActionResult(fresh.env, {
    body: reviewPayload(9600, 'failed'),
    deliveryId: 'phase4-onboarding-failed',
  })
  expect(failed.status).toBe(200)
  const freshState = await request(fresh.env, `/api/v1/workspaces/${fresh.aliceWorkspace}/onboarding`, {
    cookie: fresh.alice.cookie,
  })
  const freshSteps = freshState.body.onboarding.steps as any[]
  expect(freshSteps.find((s) => s.key === 'first_pull_request').status).toBe('completed')
  const freshSecrets = freshSteps.find((s) => s.key === 'actions_secrets')
  expect(freshSecrets.complete).toBe(false)
  expect(freshSecrets.evidence).toContain('Not confirmed')
  expect(freshState.body.onboarding.allComplete).toBe(false)

  await request(fresh.env, `/api/v1/workspaces/${fresh.aliceWorkspace}/onboarding/steps/actions_secrets/confirm`, {
    cookie: fresh.alice.cookie,
    method: 'POST',
    body: { repositoryId: freshRepo },
  })
  const freshConfirmed = await request(fresh.env, `/api/v1/workspaces/${fresh.aliceWorkspace}/onboarding`, {
    cookie: fresh.alice.cookie,
  })
  expect(freshConfirmed.body.onboarding.allComplete).toBe(true)
  const freshSecretStep = (freshConfirmed.body.onboarding.steps as any[]).find((s) => s.key === 'actions_secrets')
  expect(freshSecretStep.status).toBe('user_confirmed')
  expect(freshSecretStep.userConfirmedOnly).toBe(true)
  expect(freshSecretStep.evidence).toContain('not independently verified')
})

// --- 5. Repository setup states distinguish the four states -----------------

test('repository setup states distinguish connection, credential, workflow run and first review', async () => {
  const { env, alice, bob, aliceWorkspace } = await setup()
  const repoId = await connectOrgRepository(env, alice, aliceWorkspace)

  const before = await request(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, { cookie: alice.cookie })
  let repo = before.body.installations[0].repositories.find((item: any) => item.id === repoId)
  expect(repo.setup).toEqual({
    connected: true,
    credentialConfigured: false,
    workflowConfigured: false,
    firstReviewReceived: false,
    workflowRunCount: 0,
    reviewCount: 0,
    completedReviewCount: 0,
  })
  expect(repo.links).toEqual({
    github: 'https://github.com/acme-org/api',
    pulls: 'https://github.com/acme-org/api/pulls',
    actions: 'https://github.com/acme-org/api/actions',
    settings: 'https://github.com/acme-org/api/settings',
    workflowSecrets: 'https://github.com/acme-org/api/settings/secrets/actions',
  })

  const credential = await createActionCredential(env, alice, aliceWorkspace, repoId)
  ;(env as any).__testActionCredential = credential
  let list = await request(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, { cookie: alice.cookie })
  repo = list.body.installations[0].repositories.find((item: any) => item.id === repoId)
  expect(repo.setup).toMatchObject({ connected: true, credentialConfigured: true, workflowConfigured: false, firstReviewReceived: false })

  // Running report: workflow run recorded, review exists, not completed yet.
  await sendActionResult(env, { body: reviewPayload(9700, 'running'), deliveryId: 'phase4-states-running' })
  list = await request(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, { cookie: alice.cookie })
  repo = list.body.installations[0].repositories.find((item: any) => item.id === repoId)
  expect(repo.setup).toMatchObject({
    workflowConfigured: true,
    firstReviewReceived: true,
    workflowRunCount: 1,
    reviewCount: 1,
    completedReviewCount: 0,
  })

  await sendActionResult(env, { body: reviewPayload(9700, 'completed'), deliveryId: 'phase4-states-completed' })
  list = await request(env, `/api/v1/workspaces/${aliceWorkspace}/github/installation`, { cookie: alice.cookie })
  repo = list.body.installations[0].repositories.find((item: any) => item.id === repoId)
  expect(repo.setup.completedReviewCount).toBe(1)

  // Another workspace sees none of this.
  const bobList = await request(env, '/api/v1/workspaces', { cookie: bob.cookie })
  expect(bobList.response.status).toBe(200)
  const bobRepos = await request(env, `/api/v1/workspaces/${(await me(env, bob)).workspace.id}/repositories`, {
    cookie: bob.cookie,
  })
  expect(bobRepos.body.repositories).toEqual([])
})

// --- 6. Activity metrics and Phase 3 accuracy -------------------------------

function seedReview(env: any, params: { id: string; workspaceId: string; repoId: string; createdAt: string; status: string }) {
  const sqlite = sqliteOf(env)
  const prId = `pr-${params.id}`
  sqlite
    .query(
      'INSERT INTO pull_requests (id, workspace_id, repository_id, number, title, head_sha, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(prId, params.workspaceId, params.repoId, Math.floor(Math.random() * 100000), `PR ${params.id}`, SHA, 'open', params.createdAt, params.createdAt)
  sqlite
    .query(
      'INSERT INTO reviews (id, workspace_id, pull_request_id, head_sha, status, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(params.id, params.workspaceId, prId, SHA, params.status, params.status, 'Review summary', params.createdAt, params.createdAt)
}

function seedAttempt(
  env: any,
  params: { id: string; workspaceId: string; reviewId: string; attemptNumber: number; state: string; status: string; createdAt: string },
) {
  sqliteOf(env)
    .query(
      'INSERT INTO fix_attempts (id, workspace_id, review_id, attempt_number, state, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(params.id, params.workspaceId, params.reviewId, params.attemptNumber, params.state, params.status, params.createdAt)
}

function seedVerification(
  env: any,
  params: { id: string; workspaceId: string; attemptId: string; kind: string; status: string; createdAt: string },
) {
  sqliteOf(env)
    .query(
      'INSERT INTO verification_runs (id, workspace_id, fix_attempt_id, kind, command, status, verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      params.id,
      params.workspaceId,
      params.attemptId,
      params.kind,
      params.kind === 'independent' ? 'independent verification' : 'pytest -q',
      params.status,
      params.status === 'passed' ? 1 : params.status === 'failed' ? 0 : null,
      params.createdAt,
    )
}

function seedWorkspaceWithHistory(env: any, workspaceId: string, suffix: string, baseGithubId: number) {
  const sqlite = sqliteOf(env)
  sqlite
    .query('INSERT INTO github_installations (id, workspace_id, installation_id, status) VALUES (?, ?, ?, ?)')
    .run(`inst-${suffix}`, workspaceId, baseGithubId, 'active')
  const repoId = `repo-${suffix}`
  sqlite
    .query(
      'INSERT INTO repositories (id, workspace_id, installation_id, github_id, owner, name, default_branch) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(repoId, workspaceId, `inst-${suffix}`, baseGithubId + 1, 'acme-org', `repo-${suffix}`, 'main')
  return repoId
}

test('activity metrics use real workspace rows with accurate date ranges and separate verification kinds', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const recent = new Date().toISOString()
  const old = '2020-01-01 00:00:00'
  const repoId = seedWorkspaceWithHistory(env, aliceWorkspace, 'act', 7000)
  const bobRepoId = seedWorkspaceWithHistory(env, bobWorkspace, 'bobact', 8000)

  // Recent rows in Alice's workspace.
  seedReview(env, { id: 'act-r1', workspaceId: aliceWorkspace, repoId, createdAt: recent, status: 'completed' })
  seedReview(env, { id: 'act-r2', workspaceId: aliceWorkspace, repoId, createdAt: recent, status: 'failed' })
  seedReview(env, { id: 'act-r3', workspaceId: aliceWorkspace, repoId, createdAt: recent, status: 'pending' })
  // Old row outside the 30-day range.
  seedReview(env, { id: 'act-old', workspaceId: aliceWorkspace, repoId, createdAt: old, status: 'completed' })
  // Another workspace's row must not count for Alice.
  seedReview(env, { id: 'bob-r1', workspaceId: bobWorkspace, repoId: bobRepoId, createdAt: recent, status: 'completed' })

  seedAttempt(env, { id: 'act-f1', workspaceId: aliceWorkspace, reviewId: 'act-r1', attemptNumber: 1, state: 'succeeded', status: 'applied', createdAt: recent })
  seedAttempt(env, { id: 'act-f2', workspaceId: aliceWorkspace, reviewId: 'act-r1', attemptNumber: 2, state: 'failed', status: 'failed', createdAt: recent })
  seedAttempt(env, { id: 'act-f3', workspaceId: aliceWorkspace, reviewId: 'act-r1', attemptNumber: 3, state: 'rolled_back', status: 'rejected', createdAt: recent })
  seedAttempt(env, { id: 'act-f4', workspaceId: aliceWorkspace, reviewId: 'act-r1', attemptNumber: 4, state: 'unverified', status: 'applied', createdAt: recent })
  seedAttempt(env, { id: 'act-f5', workspaceId: aliceWorkspace, reviewId: 'act-r3', attemptNumber: 1, state: 'running', status: 'proposed', createdAt: recent })
  seedAttempt(env, { id: 'act-f6', workspaceId: aliceWorkspace, reviewId: 'act-r1', attemptNumber: 5, state: 'succeeded', status: 'applied', createdAt: old })
  seedAttempt(env, { id: 'bob-f1', workspaceId: bobWorkspace, reviewId: 'bob-r1', attemptNumber: 1, state: 'succeeded', status: 'applied', createdAt: recent })

  // Verification rows: tests and independent verification are separate.
  seedVerification(env, { id: 'act-iv1', workspaceId: aliceWorkspace, attemptId: 'act-f1', kind: 'independent', status: 'passed', createdAt: recent })
  seedVerification(env, { id: 'act-iv2', workspaceId: aliceWorkspace, attemptId: 'act-f2', kind: 'independent', status: 'failed', createdAt: recent })
  seedVerification(env, { id: 'act-iv3', workspaceId: aliceWorkspace, attemptId: 'act-f2', kind: 'independent', status: 'error', createdAt: recent })
  seedVerification(env, { id: 'act-t1', workspaceId: aliceWorkspace, attemptId: 'act-f1', kind: 'test', status: 'passed', createdAt: recent })
  seedVerification(env, { id: 'act-t2', workspaceId: aliceWorkspace, attemptId: 'act-f2', kind: 'test', status: 'failed', createdAt: recent })
  seedVerification(env, { id: 'act-t3', workspaceId: aliceWorkspace, attemptId: 'act-f3', kind: 'test', status: 'error', createdAt: old })
  seedVerification(env, { id: 'bob-iv1', workspaceId: bobWorkspace, attemptId: 'bob-f1', kind: 'independent', status: 'passed', createdAt: recent })

  const result = await request(env, `/api/v1/workspaces/${aliceWorkspace}/activity`, { cookie: alice.cookie })
  expect(result.response.status).toBe(200)
  const activity = result.body.activity
  expect(activity.range.days).toBe(30)
  expect(activity.last30Days).toEqual({
    reviewsStarted: 3,
    reviewsCompleted: 1,
    reviewsFailed: 1,
    reviewsActive: 1,
    autofixAttempts: 5,
    fixesSucceeded: 1,
    fixesFailed: 1,
    fixesUnverified: 1,
    fixesRolledBack: 1,
    fixesRunning: 1,
    independentVerificationPassed: 1,
    independentVerificationFailed: 1,
    independentVerificationUnavailable: 1,
    testRunsPassed: 1,
    testRunsFailed: 1,
    testRunsError: 0,
  })
  expect(activity.allTime).toMatchObject({
    reviewsStarted: 4,
    reviewsCompleted: 2,
    autofixAttempts: 6,
    fixesSucceeded: 2,
    testRunsError: 1,
  })
  expect(activity.currentlyConnectedRepositories).toBe(1)
  expect(activity.activeActionCredentials).toBe(0)

  // Bob sees only his own rows.
  const bobResult = await request(env, `/api/v1/workspaces/${bobWorkspace}/activity`, { cookie: bob.cookie })
  expect(bobResult.body.activity.last30Days.reviewsStarted).toBe(1)
  expect(bobResult.body.activity.last30Days.autofixAttempts).toBe(1)
  expect(bobResult.body.activity.last30Days.independentVerificationPassed).toBe(1)
  const bobOnAlice = await request(env, `/api/v1/workspaces/${aliceWorkspace}/activity`, { cookie: bob.cookie })
  expect(bobOnAlice.response.status).toBe(404)
})

test('overview verification statistics exclude terminal attempts from pending and distinguish unavailable', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const recent = new Date().toISOString()
  const repoId = seedWorkspaceWithHistory(env, aliceWorkspace, 'verify', 7500)
  seedReview(env, { id: 'v-r1', workspaceId: aliceWorkspace, repoId, createdAt: recent, status: 'completed' })

  // Running attempt without a final verification: genuinely pending.
  seedAttempt(env, { id: 'v-f1', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 1, state: 'running', status: 'proposed', createdAt: recent })
  // Terminal attempts without verification must NOT count as pending.
  seedAttempt(env, { id: 'v-f2', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 2, state: 'failed', status: 'failed', createdAt: recent })
  seedAttempt(env, { id: 'v-f3', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 3, state: 'rolled_back', status: 'rejected', createdAt: recent })
  seedAttempt(env, { id: 'v-f4', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 4, state: 'unverified', status: 'applied', createdAt: recent })
  seedAttempt(env, { id: 'v-f5', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 5, state: 'succeeded', status: 'applied', createdAt: recent })
  // Running attempt that already has a final verification is not pending.
  seedAttempt(env, { id: 'v-f6', workspaceId: aliceWorkspace, reviewId: 'v-r1', attemptNumber: 6, state: 'running', status: 'proposed', createdAt: recent })

  seedVerification(env, { id: 'v-iv1', workspaceId: aliceWorkspace, attemptId: 'v-f5', kind: 'independent', status: 'passed', createdAt: recent })
  seedVerification(env, { id: 'v-iv2', workspaceId: aliceWorkspace, attemptId: 'v-f2', kind: 'independent', status: 'failed', createdAt: recent })
  seedVerification(env, { id: 'v-iv3', workspaceId: aliceWorkspace, attemptId: 'v-f3', kind: 'independent', status: 'error', createdAt: recent })
  seedVerification(env, { id: 'v-iv4', workspaceId: aliceWorkspace, attemptId: 'v-f6', kind: 'independent', status: 'failed', createdAt: recent })
  // Test runs never count toward independent verification statistics.
  seedVerification(env, { id: 'v-t1', workspaceId: aliceWorkspace, attemptId: 'v-f4', kind: 'test', status: 'passed', createdAt: recent })

  const overview = await request(env, `/api/v1/workspaces/${aliceWorkspace}/overview`, { cookie: alice.cookie })
  expect(overview.response.status).toBe(200)
  expect(overview.body.stats.verification).toEqual({
    verified: 1,
    failed: 2,
    unavailable: 1,
    pending: 1,
  })

  // The review detail never shows the unverified attempt as verified.
  const review = await request(env, `/api/v1/workspaces/${aliceWorkspace}/reviews/v-r1`, { cookie: alice.cookie })
  expect(review.body.review.autofix).toBeNull()
})

test('autofix and verification list APIs are workspace-scoped and keep kinds separate', async () => {
  const { env, alice, bob, aliceWorkspace, bobWorkspace } = await setup()
  const recent = new Date().toISOString()
  const repoId = seedWorkspaceWithHistory(env, aliceWorkspace, 'lists', 7600)
  const bobRepoId = seedWorkspaceWithHistory(env, bobWorkspace, 'boblists', 8600)
  seedReview(env, { id: 'l-r1', workspaceId: aliceWorkspace, repoId, createdAt: recent, status: 'completed' })
  seedReview(env, { id: 'l-bob', workspaceId: bobWorkspace, repoId: bobRepoId, createdAt: recent, status: 'completed' })
  seedAttempt(env, { id: 'l-f1', workspaceId: aliceWorkspace, reviewId: 'l-r1', attemptNumber: 1, state: 'unverified', status: 'applied', createdAt: recent })
  seedAttempt(env, { id: 'l-bob-f1', workspaceId: bobWorkspace, reviewId: 'l-bob', attemptNumber: 1, state: 'succeeded', status: 'applied', createdAt: recent })
  seedVerification(env, { id: 'l-iv', workspaceId: aliceWorkspace, attemptId: 'l-f1', kind: 'independent', status: 'passed', createdAt: recent })
  seedVerification(env, { id: 'l-t', workspaceId: aliceWorkspace, attemptId: 'l-f1', kind: 'test', status: 'passed', createdAt: recent })
  seedVerification(env, { id: 'l-bob-iv', workspaceId: bobWorkspace, attemptId: 'l-bob-f1', kind: 'independent', status: 'passed', createdAt: recent })

  const attempts = await request(env, `/api/v1/workspaces/${aliceWorkspace}/autofix`, { cookie: alice.cookie })
  expect(attempts.response.status).toBe(200)
  expect(attempts.body.attempts).toHaveLength(1)
  expect(attempts.body.attempts[0]).toMatchObject({
    reviewId: 'l-r1',
    attemptNumber: 1,
    status: 'unverified',
    repository: { owner: 'acme-org', name: 'repo-lists' },
  })
  expect(JSON.stringify(attempts.body)).not.toContain('repo-boblists')

  const runs = await request(env, `/api/v1/workspaces/${aliceWorkspace}/verification`, { cookie: alice.cookie })
  expect(runs.response.status).toBe(200)
  expect(runs.body.runs).toHaveLength(2)
  expect(runs.body.runs.map((run: any) => run.kind).sort()).toEqual(['independent', 'test'])
  expect(JSON.stringify(runs.body)).not.toContain('repo-boblists')

  const outsiderAttempts = await request(env, `/api/v1/workspaces/${aliceWorkspace}/autofix`, { cookie: bob.cookie })
  expect(outsiderAttempts.response.status).toBe(404)
  const outsiderRuns = await request(env, `/api/v1/workspaces/${aliceWorkspace}/verification`, { cookie: bob.cookie })
  expect(outsiderRuns.response.status).toBe(404)
  const bobRuns = await request(env, `/api/v1/workspaces/${bobWorkspace}/verification`, { cookie: bob.cookie })
  expect(bobRuns.body.runs.map((run: any) => run.repository.name)).toEqual(['repo-boblists'])
})

test('autofix list reflects an API-reported unverified attempt without calling it verified', async () => {
  const { env, alice, aliceWorkspace } = await setup()
  const repoId = await connectOrgRepository(env, alice, aliceWorkspace)
  const credential = await createActionCredential(env, alice, aliceWorkspace, repoId)
  ;(env as any).__testActionCredential = credential
  await sendActionResult(env, { body: reviewPayload(9800, 'running'), deliveryId: 'phase4-list-running' })

  const baseAutofix = {
    enabled: true,
    status: 'unverified',
    maxAttempts: 2,
    eligibleCount: 1,
    excludedCount: 0,
    exclusionReasons: {},
    eligibleFindings: [
      { key: FINDING_KEY, path: 'src/a.ts', line: 1, category: 'correctness', severity: 'high', confidence: 0.9 },
    ],
    excludedFindings: [],
    attempts: [
      {
        attemptNumber: 1,
        status: 'unverified',
        findingKeys: [FINDING_KEY],
        changedFiles: ['src/a.ts'],
        commitSha: COMMIT_SHA,
        commitUrl: `https://github.com/acme-org/api/commit/${COMMIT_SHA}`,
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        failureReason: null,
        rollbackStatus: null,
        test: {
          kind: 'basic_validation',
          command: null,
          status: 'passed',
          exitCode: 0,
          timedOut: false,
          output: 'syntax ok',
          failureReason: null,
        },
        verification: { status: 'not_performed', failureReason: null, completedAt: null },
      },
    ],
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    failureReason: null,
  }
  const response = await sendAutofixResult(env, {
    body: {
      version: 1,
      repository: { fullName: 'acme-org/api', id: 1001 },
      pullRequest: { number: 42, headSha: SHA },
      workflowRun: { id: 9800 },
      autofix: baseAutofix,
    },
    deliveryId: 'phase4-list-autofix',
  })
  expect(response.status).toBe(200)

  const attempts = await request(env, `/api/v1/workspaces/${aliceWorkspace}/autofix`, { cookie: alice.cookie })
  expect(attempts.body.attempts[0]).toMatchObject({
    status: 'unverified',
    commitSha: COMMIT_SHA,
    changedFiles: ['src/a.ts'],
  })
  const review = await request(env, `/api/v1/workspaces/${aliceWorkspace}/reviews`, { cookie: alice.cookie })
  const reviewId = review.body.reviews[0].id as string
  const detail = await request(env, `/api/v1/workspaces/${aliceWorkspace}/reviews/${reviewId}`, { cookie: alice.cookie })
  expect(detail.body.review.autofix.summary).toMatchObject({ verified: false, independentVerification: 'not_performed' })
  const runs = await request(env, `/api/v1/workspaces/${aliceWorkspace}/verification`, { cookie: alice.cookie })
  // The independent verification row exists only as 'not_run'; it is never a pass.
  const independent = runs.body.runs.filter((run: any) => run.kind === 'independent')
  expect(independent).toHaveLength(1)
  expect(independent[0].status).toBe('not_run')
  expect(runs.body.runs.filter((run: any) => run.kind === 'basic_validation')).toHaveLength(1)
  const overview = await request(env, `/api/v1/workspaces/${aliceWorkspace}/overview`, { cookie: alice.cookie })
  expect(overview.body.stats.verification).toEqual({ verified: 0, failed: 0, unavailable: 0, pending: 0 })
})
