import { afterEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import { AUTH_RATE_LIMIT_MAX, OAUTH_BINDING_COOKIE, sha256Hex } from '../src/worker/auth'
import {
  DEFAULT_USER,
  createEnv,
  createTestDb,
  mockGithub,
  sendCallback,
  sessionFrom,
  setCookieHeaders,
  signIn,
  sqliteOf,
  startLogin,
} from './helpers'

const restores: Array<() => void> = []

afterEach(() => {
  while (restores.length > 0) restores.pop()!()
})

function track<T extends { restore: () => void }>(mock: T): T {
  restores.push(mock.restore)
  return mock
}

test('start redirects to GitHub with a hashed state and a browser-binding cookie', async () => {
  const env = createEnv(createTestDb())
  const { response, location, state, bindingToken, bindingCookie } = await startLogin(env)

  expect(response.status).toBe(302)
  const url = new URL(location)
  expect(url.origin).toBe('https://github.com')
  expect(url.pathname).toBe('/login/oauth/authorize')
  expect(url.searchParams.get('client_id')).toBe('test-client-id')
  expect(url.searchParams.get('redirect_uri')).toBe('https://app.test/api/v1/auth/github/callback')
  expect(url.searchParams.get('scope')).toBe('read:user user:email')
  expect(state.length).toBeGreaterThanOrEqual(40)
  expect(bindingToken.length).toBeGreaterThanOrEqual(40)
  expect(location).not.toContain('test-client-secret')
  expect(location).not.toContain(bindingToken)

  const bindingHeader = setCookieHeaders(response).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`)) ?? ''
  expect(bindingHeader).toContain('HttpOnly')
  expect(bindingHeader).toContain('Secure')
  expect(bindingHeader).toContain('SameSite=Lax')
  expect(bindingHeader).toContain('Path=/api/v1/auth/github')
  expect(bindingHeader).toContain('Max-Age=600')

  const rows = sqliteOf(env).query('SELECT state_hash, browser_hash, next_path, expires_at FROM oauth_states').all() as any[]
  expect(rows.length).toBe(1)
  expect(rows[0].state_hash).toBe(await sha256Hex(state))
  expect(rows[0].state_hash).not.toBe(state)
  expect(rows[0].browser_hash).toBe(await sha256Hex(bindingToken))
  expect(rows[0].browser_hash).not.toBe(bindingToken)
  expect(JSON.stringify(rows)).not.toContain(bindingToken)
  expect(rows[0].next_path).toBe('/dashboard')
  expect(rows[0].expires_at).toBeString()
  expect(new Date(rows[0].expires_at).getTime()).toBeGreaterThan(Date.now())
})

test('start redirects to a login error and logs only presence flags when GitHub OAuth is not configured', async () => {
  const env = createEnv(createTestDb(), {
    GITHUB_CLIENT_ID: '',
    GITHUB_CLIENT_SECRET: 'do-not-log-this-secret',
    GITHUB_OAUTH_REDIRECT_URI: 'http://127.0.0.1:5173/api/v1/auth/github/callback',
  })
  const logged: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
  }
  let response: Response
  let location = ''
  try {
    const started = await startLogin(env)
    response = started.response
    location = started.location
  } finally {
    console.warn = originalWarn
  }
  expect(response!.status).toBe(302)
  expect(location).toBe('/login?error=not_configured')
  // The browser sees only the generic error code, not configuration details.
  expect(location).not.toContain('do-not-log-this-secret')
  expect(response!.headers.get('set-cookie')).toBeNull()

  const output = logged.join('\n')
  expect(output).toContain('"clientIdPresent":false')
  expect(output).toContain('"clientSecretPresent":true')
  expect(output).toContain('"redirectUriPresent":true')
  expect(output).not.toContain('do-not-log-this-secret')
  expect(output).not.toContain('127.0.0.1:5173')
})

test('callback handles cancellation without calling GitHub', async () => {
  const env = createEnv(createTestDb())
  const mock = track(mockGithub())

  const response = await sendCallback(env, { error: 'access_denied' })
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toBe('/login?error=access_denied')
  const cleared = setCookieHeaders(response).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`)) ?? ''
  expect(cleared).toContain('Max-Age=0')
  expect(cleared).toContain('HttpOnly')
  expect(mock.calls.length).toBe(0)
  expect((sqliteOf(env).query('SELECT COUNT(*) AS n FROM users').get() as any).n).toBe(0)
})

test('callback rejects missing, invalid and expired state before calling GitHub', async () => {
  const env = createEnv(createTestDb())
  const mock = track(mockGithub())
  const sqlite = sqliteOf(env)

  const missing = await sendCallback(env, { code: 'test-code' })
  expect(missing.headers.get('location')).toBe('/login?error=oauth_failed')

  const invalid = await sendCallback(env, { code: 'test-code', state: 'unknown-state' })
  expect(invalid.headers.get('location')).toBe('/login?error=invalid_state')

  const expiredState = 'expired-state-value'
  const expiredBinding = 'expired-binding-value'
  sqlite
    .query('INSERT INTO oauth_states (state_hash, browser_hash, next_path, expires_at) VALUES (?, ?, ?, ?)')
    .run(
      await sha256Hex(expiredState),
      await sha256Hex(expiredBinding),
      '/dashboard',
      new Date(Date.now() - 1000).toISOString(),
    )
  const expired = await sendCallback(
    env,
    { code: 'test-code', state: expiredState },
    { cookie: `${OAUTH_BINDING_COOKIE}=${expiredBinding}` },
  )
  expect(expired.headers.get('location')).toBe('/login?error=invalid_state')

  expect(mock.calls.length).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM users').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(0)
})

test('callback handles a failed token exchange and a failed GitHub user request', async () => {
  const env = createEnv(createTestDb())
  const tokenMock = track(mockGithub({ tokenError: true }))
  const { state, bindingCookie } = await startLogin(env)
  const failedToken = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
  expect(failedToken.headers.get('location')).toBe('/login?error=oauth_failed')
  tokenMock.restore()

  const userMock = track(mockGithub({ user: null }))
  const second = await startLogin(env)
  const failedUser = await sendCallback(
    env,
    { code: 'test-code', state: second.state },
    { cookie: second.bindingCookie },
  )
  expect(failedUser.headers.get('location')).toBe('/login?error=oauth_failed')
  expect(userMock.calls.length).toBe(2)
  expect((sqliteOf(env).query('SELECT COUNT(*) AS n FROM users').get() as any).n).toBe(0)
})

test('callback creates the user, personal workspace, owner membership and a hashed session cookie', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const mock = track(mockGithub())

  const { state, location, bindingCookie } = await startLogin(env)
  expect(location).not.toContain('test-client-secret')

  const response = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toBe('/dashboard')
  const clearedBinding = setCookieHeaders(response).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`)) ?? ''
  expect(clearedBinding).toContain('Max-Age=0')
  expect(clearedBinding).toContain('HttpOnly')
  expect(clearedBinding).toContain('Path=/api/v1/auth/github')

  const { setCookie, token, cookie } = sessionFrom(response)
  expect(token.length).toBeGreaterThanOrEqual(40)
  expect(setCookie).toContain('HttpOnly')
  expect(setCookie).toContain('Secure')
  expect(setCookie).toContain('SameSite=Lax')
  expect(setCookie).toContain('Path=/')
  expect(setCookie).toContain('Max-Age=2592000')
  expect(setCookie).not.toContain('test-client-secret')
  expect(response.headers.get('location')).not.toContain('gho_secret_access_token')

  const user = sqlite.query('SELECT * FROM users').get() as any
  expect(user.github_id).toBe(DEFAULT_USER.id)
  expect(user.github_login).toBe('octocat')
  expect(user.name).toBe('Mona Octocat')
  expect(user.email).toBe('mona@example.test')
  expect(user.avatar_url).toBe(DEFAULT_USER.avatar_url)

  const workspace = sqlite.query('SELECT * FROM workspaces').get() as any
  expect(workspace.owner_id).toBe(user.id)
  expect(workspace.type).toBe('personal')

  const membership = sqlite.query('SELECT * FROM memberships').get() as any
  expect(membership.user_id).toBe(user.id)
  expect(membership.workspace_id).toBe(workspace.id)
  expect(membership.role).toBe('owner')

  const sessions = sqlite.query('SELECT * FROM sessions').all() as any[]
  expect(sessions.length).toBe(1)
  expect(sessions[0].token_hash).toBe(await sha256Hex(token))
  expect(sessions[0].token_hash).not.toBe(token)
  expect(sessions[0].revoked_at).toBeNull()

  // The GitHub access token is never stored.
  const dump = JSON.stringify(sqlite.query('SELECT * FROM users').all()) + JSON.stringify(sessions)
  expect(dump).not.toContain('gho_secret_access_token')

  // The client secret is sent only in the server-to-GitHub POST body.
  const tokenCall = mock.calls.find((call) => call.url === 'https://github.com/login/oauth/access_token')
  expect(tokenCall?.method).toBe('POST')
  expect(tokenCall?.url).not.toContain('test-client-secret')
  expect(JSON.parse(tokenCall!.body).client_secret).toBe('test-client-secret')

  const me = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: cookie } }, env)
  expect(me.status).toBe(200)
  const body = await me.json()
  expect(body.user.githubLogin).toBe('octocat')
  expect(body.workspace.id).toBe(workspace.id)
  expect(body.workspace.role).toBe('owner')
  expect(JSON.stringify(body)).not.toContain(token)
  expect(JSON.stringify(body)).not.toContain('gho_secret_access_token')
})

test('state is single-use and replay returns invalid_state', async () => {
  const env = createEnv(createTestDb())
  const mock = track(mockGithub())
  const { state, bindingCookie } = await startLogin(env)

  const first = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
  expect(first.headers.get('location')).toBe('/dashboard')
  // One token exchange call and one GitHub user call.
  expect(mock.calls.length).toBe(2)

  const replay = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
  expect(replay.headers.get('location')).toBe('/login?error=invalid_state')
  expect(mock.calls.length).toBe(2)
  expect((sqliteOf(env).query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(1)
})

test('existing GitHub users sign in again without duplicate users or workspaces', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)

  const first = await signIn(env, DEFAULT_USER)
  const firstMe = await (await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: first.cookie } }, env)).json()

  const second = await signIn(env, {
    ...DEFAULT_USER,
    login: 'octocat-renamed',
    name: 'Mona L. Octocat',
    email: 'new-email@example.test',
  })
  expect(second.response.headers.get('location')).toBe('/dashboard')

  const users = sqlite.query('SELECT * FROM users').all() as any[]
  expect(users.length).toBe(1)
  expect(users[0].github_login).toBe('octocat-renamed')
  expect(users[0].name).toBe('Mona L. Octocat')
  expect(users[0].email).toBe('new-email@example.test')

  const workspaces = sqlite.query('SELECT * FROM workspaces').all() as any[]
  expect(workspaces.length).toBe(1)
  expect(workspaces[0].id).toBe(firstMe.workspace.id)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM memberships').get() as any).n).toBe(1)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(2)

  const secondMe = await (await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: second.cookie } }, env)).json()
  expect(secondMe.user.id).toBe(firstMe.user.id)
  expect(secondMe.workspace.id).toBe(firstMe.workspace.id)
})

test('a new user with a private email uses the verified primary email from GitHub', async () => {
  const env = createEnv(createTestDb())
  const mock = track(
    mockGithub({
      user: { id: 2002, login: 'private-dev', name: null, email: null, avatar_url: null },
      emails: [
        { email: 'secondary@example.test', primary: false, verified: true },
        { email: 'primary@example.test', primary: true, verified: true },
        { email: 'hidden@example.test', primary: false, verified: false },
      ],
    }),
  )

  const { state, bindingCookie } = await startLogin(env)
  const response = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
  expect(response.headers.get('location')).toBe('/dashboard')
  expect(mock.calls.some((call) => call.url === 'https://api.github.com/user/emails')).toBe(true)

  const user = sqliteOf(env).query('SELECT * FROM users').get() as any
  expect(user.github_login).toBe('private-dev')
  expect(user.name).toBe('private-dev')
  expect(user.email).toBe('primary@example.test')
  expect(user.avatar_url).toBeNull()
})

test('invalid, tampered and expired sessions are rejected with 401', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const { cookie, token } = await signIn(env)

  const noCookie = await app.request('https://app.test/api/v1/auth/me', undefined, env)
  expect(noCookie.status).toBe(401)
  expect((await noCookie.json()).error).toBeString()

  const unknown = await app.request(
    'https://app.test/api/v1/auth/me',
    { headers: { Cookie: 'dg_session=not-a-real-session-token' } },
    env,
  )
  expect(unknown.status).toBe(401)

  const tampered = await app.request(
    'https://app.test/api/v1/auth/me',
    { headers: { Cookie: `${cookie}x` } },
    env,
  )
  expect(tampered.status).toBe(401)

  const hash = await sha256Hex(token)
  sqlite.query("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(new Date(Date.now() - 1000).toISOString(), hash)
  const expired = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: cookie } }, env)
  expect(expired.status).toBe(401)

  // A sign-in cleans up expired session rows.
  const fresh = await signIn(env, {
    ...DEFAULT_USER,
    id: 3003,
    login: 'cleanup-user',
    email: 'cleanup@example.test',
  })
  expect(fresh.response.headers.get('location')).toBe('/dashboard')
  const remaining = sqlite.query('SELECT * FROM sessions WHERE token_hash = ?').all(hash)
  expect(remaining.length).toBe(0)
})

test('logout revokes the current session, clears the cookie and leaves other sessions alive', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const first = await signIn(env)
  const second = await signIn(env)

  const logout = await app.request(
    'https://app.test/api/v1/auth/logout',
    { method: 'POST', headers: { Cookie: first.cookie } },
    env,
  )
  expect(logout.status).toBe(200)
  expect(await logout.json()).toEqual({ ok: true })
  const cleared = logout.headers.get('set-cookie') ?? ''
  expect(cleared).toContain('dg_session=')
  expect(cleared).toContain('Max-Age=0')
  expect(cleared).toContain('HttpOnly')

  const revokedRow = sqlite.query('SELECT * FROM sessions WHERE token_hash = ?').get(await sha256Hex(first.token)) as any
  expect(revokedRow.revoked_at).not.toBeNull()

  const oldSession = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: first.cookie } }, env)
  expect(oldSession.status).toBe(401)

  const otherSession = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: second.cookie } }, env)
  expect(otherSession.status).toBe(200)

  const noCookie = await app.request('https://app.test/api/v1/auth/logout', { method: 'POST' }, env)
  expect(noCookie.status).toBe(200)
})

test('logout on a local http origin clears the cookie without the Secure flag', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  // Simulate the local dev server on http://127.0.0.1. The callback URL is the
  // request origin, so point the redirect at the same http origin.
  const localEnv = { ...env, GITHUB_OAUTH_REDIRECT_URI: 'http://127.0.0.1:5173/api/v1/auth/github/callback' }
  const mock = track(mockGithub())
  const start = await app.request('http://127.0.0.1:5173/api/v1/auth/github/start', undefined, localEnv)
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!
  const bindingHeader = setCookieHeaders(start).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`)) ?? ''
  expect(bindingHeader).toContain('HttpOnly')
  expect(bindingHeader).not.toContain('Secure')
  const bindingCookie = bindingHeader.split(';')[0]
  const callback = await app.request(
    `http://127.0.0.1:5173/api/v1/auth/github/callback?code=test-code&state=${encodeURIComponent(state)}`,
    { headers: { Cookie: bindingCookie } },
    localEnv,
  )
  expect(callback.headers.get('location')).toBe('/dashboard')
  const localSession = sessionFrom(callback)
  expect(localSession.setCookie).toContain('HttpOnly')
  expect(localSession.setCookie).not.toContain('Secure')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM users').get() as any).n).toBe(1)
  expect(mock.calls.length).toBe(2)
})

test('callback rejects missing and mismatched browser binding and consumes the state', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const mock = track(mockGithub())

  const first = await startLogin(env)
  const missing = await sendCallback(env, { code: 'test-code', state: first.state })
  expect(missing.headers.get('location')).toBe('/login?error=invalid_state')
  const cleared = setCookieHeaders(missing).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`)) ?? ''
  expect(cleared).toContain('Max-Age=0')
  expect(cleared).toContain('HttpOnly')

  // The state row is consumed on first presentation, so the right cookie cannot replay it.
  const replay = await sendCallback(env, { code: 'test-code', state: first.state }, { cookie: first.bindingCookie })
  expect(replay.headers.get('location')).toBe('/login?error=invalid_state')

  const second = await startLogin(env)
  const wrong = await sendCallback(
    env,
    { code: 'test-code', state: second.state },
    { cookie: `${OAUTH_BINDING_COOKIE}=wrong-browser-binding-value` },
  )
  expect(wrong.headers.get('location')).toBe('/login?error=invalid_state')

  expect(mock.calls.length).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM users').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(0)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM oauth_states').get() as any).n).toBe(0)
})

test('OAuth start and callback are rate limited per client and store hashed keys', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const startHeaders = { 'CF-Connecting-IP': '203.0.113.50' }
  const startUrl = 'https://app.test/api/v1/auth/github/start'

  for (let index = 0; index < AUTH_RATE_LIMIT_MAX.start; index += 1) {
    const response = await app.request(startUrl, { headers: startHeaders }, env)
    expect(response.headers.get('location')).toContain('https://github.com/login/oauth/authorize')
  }
  const blockedStart = await app.request(startUrl, { headers: startHeaders }, env)
  expect(blockedStart.headers.get('location')).toBe('/login?error=rate_limited')

  const otherClient = await app.request(
    startUrl,
    { headers: { 'CF-Connecting-IP': '203.0.113.51' } },
    env,
  )
  expect(otherClient.headers.get('location')).toContain('https://github.com/login/oauth/authorize')

  const storedKeys = sqlite.query('SELECT limit_key FROM auth_rate_limits').all() as any[]
  expect(storedKeys.length).toBeGreaterThan(0)
  for (const row of storedKeys) {
    expect(row.limit_key).not.toContain('203.0.113.50')
    expect(row.limit_key).not.toContain('203.0.113.51')
  }

  const callbackHeaders = { 'CF-Connecting-IP': '203.0.113.52' }
  for (let index = 0; index < AUTH_RATE_LIMIT_MAX.callback; index += 1) {
    const response = await sendCallback(env, { code: 'test-code', state: 'unknown-state' }, { headers: callbackHeaders })
    expect(response.headers.get('location')).toBe('/login?error=invalid_state')
  }
  const blockedCallback = await sendCallback(
    env,
    { code: 'test-code', state: 'unknown-state' },
    { headers: callbackHeaders },
  )
  expect(blockedCallback.headers.get('location')).toBe('/login?error=rate_limited')
})

test('a second GitHub account with the same email is rejected without linking', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)

  const first = await signIn(env, DEFAULT_USER)
  expect(first.response.headers.get('location')).toBe('/dashboard')

  const conflict = await signIn(env, {
    id: 2002,
    login: 'second-account',
    name: 'Second Account',
    email: DEFAULT_USER.email,
  })
  expect(conflict.response.headers.get('location')).toBe('/login?error=email_conflict')
  const cleared = setCookieHeaders(conflict.response).find((cookie) =>
    cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`),
  ) ?? ''
  expect(cleared).toContain('Max-Age=0')

  const users = sqlite.query('SELECT * FROM users').all() as any[]
  expect(users.length).toBe(1)
  expect(users[0].github_id).toBe(DEFAULT_USER.id)
  expect(users[0].github_login).toBe('octocat')
  expect((sqlite.query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(1)
  const second = sqlite.query('SELECT COUNT(*) AS n FROM users WHERE github_id = ?').get(2002) as any
  expect(second.n).toBe(0)
})

test('an existing user cannot take an email already owned by another account', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)

  await signIn(env, DEFAULT_USER)
  const other = await signIn(env, {
    id: 3003,
    login: 'other-dev',
    name: 'Other Dev',
    email: 'other@example.test',
  })
  expect(other.response.headers.get('location')).toBe('/dashboard')

  const conflict = await signIn(env, {
    id: 3003,
    login: 'other-dev',
    name: 'Other Dev',
    email: DEFAULT_USER.email,
  })
  expect(conflict.response.headers.get('location')).toBe('/login?error=email_conflict')

  const row = sqlite.query('SELECT email FROM users WHERE github_id = ?').get(3003) as any
  expect(row.email).toBe('other@example.test')
  const count = sqlite.query('SELECT COUNT(*) AS n FROM users').get() as any
  expect(count.n).toBe(2)
  expect((sqlite.query('SELECT COUNT(*) AS n FROM sessions').get() as any).n).toBe(2)
})

test('OAuth callback returns to a safe next path and rejects external redirects', async () => {
  const env = createEnv(createTestDb())
  const mock = track(mockGithub())

  const safe = await startLogin(env, '/dashboard/repositories')
  const first = await sendCallback(
    env,
    { code: 'test-code', state: safe.state },
    { cookie: safe.bindingCookie },
  )
  expect(first.headers.get('location')).toBe('/dashboard/repositories')

  const external = await startLogin(env, 'https://evil.test/steal')
  const second = await sendCallback(
    env,
    { code: 'test-code', state: external.state },
    { cookie: external.bindingCookie },
  )
  expect(second.headers.get('location')).toBe('/dashboard')

  const protocolRelative = await startLogin(env, '//evil.test/steal')
  const third = await sendCallback(
    env,
    { code: 'test-code', state: protocolRelative.state },
    { cookie: protocolRelative.bindingCookie },
  )
  expect(third.headers.get('location')).toBe('/dashboard')
  expect(first.headers.get('location')).not.toContain('evil.test')
  expect(mock.calls.length).toBe(6)
})

test('a protected request rotates an old session token and revokes the old row', async () => {
  const env = createEnv(createTestDb())
  const sqlite = sqliteOf(env)
  const session = await signIn(env)
  const oldHash = await sha256Hex(session.token)

  sqlite
    .query('UPDATE sessions SET created_at = ? WHERE token_hash = ?')
    .run(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), oldHash)

  const rotatedResponse = await app.request(
    'https://app.test/api/v1/auth/me',
    { headers: { Cookie: session.cookie } },
    env,
  )
  expect(rotatedResponse.status).toBe(200)
  const rotated = sessionFrom(rotatedResponse)
  expect(rotated.token.length).toBeGreaterThanOrEqual(40)
  expect(rotated.token).not.toBe(session.token)
  expect(rotated.setCookie).toContain('HttpOnly')
  expect(rotated.setCookie).toContain('Secure')
  expect(rotated.setCookie).toContain('SameSite=Lax')
  expect(rotated.setCookie).toContain('Path=/')
  expect(rotated.setCookie).toContain('Max-Age=2592000')

  const body = await rotatedResponse.json()
  expect(JSON.stringify(body)).not.toContain(rotated.token)

  const oldSession = await app.request(
    'https://app.test/api/v1/auth/me',
    { headers: { Cookie: session.cookie } },
    env,
  )
  expect(oldSession.status).toBe(401)

  const newSession = await app.request(
    'https://app.test/api/v1/auth/me',
    { headers: { Cookie: rotated.cookie } },
    env,
  )
  expect(newSession.status).toBe(200)
  expect(setCookieHeaders(newSession).length).toBe(0)

  const rows = sqlite.query('SELECT token_hash, revoked_at FROM sessions').all() as any[]
  const oldRow = rows.find((row) => row.token_hash === oldHash)
  expect(oldRow.revoked_at).not.toBeNull()
  const newHash = await sha256Hex(rotated.token)
  const newRow = rows.find((row) => row.token_hash === newHash)
  expect(newRow).toBeDefined()
  expect(newRow.revoked_at).toBeNull()
})

test('logout-all revokes every session of the current user and leaves other users alone', async () => {
  const env = createEnv(createTestDb())
  const first = await signIn(env)
  const second = await signIn(env)
  const other = await signIn(env, {
    id: 4004,
    login: 'other-user',
    name: 'Other User',
    email: 'other-user@example.test',
  })

  const logoutAll = await app.request(
    'https://app.test/api/v1/auth/logout-all',
    { method: 'POST', headers: { Cookie: first.cookie } },
    env,
  )
  expect(logoutAll.status).toBe(200)
  expect(await logoutAll.json()).toEqual({ ok: true })
  const cleared = logoutAll.headers.get('set-cookie') ?? ''
  expect(cleared).toContain('dg_session=')
  expect(cleared).toContain('Max-Age=0')
  expect(cleared).toContain('HttpOnly')

  const firstMe = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: first.cookie } }, env)
  expect(firstMe.status).toBe(401)
  const secondMe = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: second.cookie } }, env)
  expect(secondMe.status).toBe(401)
  const otherMe = await app.request('https://app.test/api/v1/auth/me', { headers: { Cookie: other.cookie } }, env)
  expect(otherMe.status).toBe(200)

  const anonymous = await app.request('https://app.test/api/v1/auth/logout-all', { method: 'POST' }, env)
  expect(anonymous.status).toBe(401)
})
