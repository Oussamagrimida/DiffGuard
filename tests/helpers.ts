// Test helpers: an in-memory D1-compatible database backed by bun:sqlite, a
// mock for the two GitHub OAuth endpoints, and small request helpers.
import { Database } from 'bun:sqlite'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

import app from '../src/worker/index'
import { OAUTH_BINDING_COOKIE } from '../src/worker/auth'

export type MockUser = {
  id: number
  login: string
  name?: string | null
  email?: string | null
  avatar_url?: string | null
}

export const DEFAULT_USER: MockUser = {
  id: 1001,
  login: 'octocat',
  name: 'Mona Octocat',
  email: 'mona@example.test',
  avatar_url: 'https://avatars.example.test/u/1001',
}

type SqliteStatement = {
  get: (...params: any[]) => Record<string, any> | null
  all: (...params: any[]) => Record<string, any>[]
  run: (...params: any[]) => { changes: number; lastInsertRowid: number | bigint }
}

export function createTestDb() {
  const sqlite = new Database(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON')
  const migrationsDir = new URL('../migrations/', import.meta.url)
  const migrationFiles = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
  for (const file of migrationFiles) {
    sqlite.exec(readFileSync(new URL(file, migrationsDir), 'utf8'))
  }

  function makeStatement(sql: string, params: any[] = []) {
    const query = sqlite.query(sql) as unknown as SqliteStatement
    const statement = {
      __sql: sql,
      __params: params,
      bind(...values: any[]) {
        return makeStatement(sql, values)
      },
      async first(column?: string) {
        const row = query.get(...params)
        if (!row) return null
        return column ? row[column] : row
      },
      async all() {
        return { success: true, results: query.all(...params), meta: { changes: 0, last_row_id: 0, duration: 0 } }
      },
      async run() {
        const result = query.run(...params)
        return {
          success: true,
          results: [],
          meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid), duration: 0 },
        }
      },
    }
    return statement
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql)
    },
    async batch(statements: Array<ReturnType<typeof makeStatement>>) {
      sqlite.exec('BEGIN')
      try {
        const results = statements.map((statement) => {
          const query = sqlite.query(statement.__sql) as unknown as SqliteStatement
          const result = query.run(...statement.__params)
          return {
            success: true,
            results: [],
            meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid), duration: 0 },
          }
        })
        sqlite.exec('COMMIT')
        return results
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
    async exec(sql: string) {
      sqlite.exec(sql)
      return { count: 0, duration: 0 }
    },
    sqlite,
  }
  return db
}

export type TestDb = ReturnType<typeof createTestDb>

export function createEnv(db: TestDb, overrides: Record<string, unknown> = {}) {
  return {
    ASSETS: { fetch: async () => new Response('asset') },
    DB: db,
    GITHUB_CLIENT_ID: 'test-client-id',
    GITHUB_CLIENT_SECRET: 'test-client-secret',
    ...overrides,
  } as any
}

export function sqliteOf(env: any) {
  return env.DB.sqlite as Database
}

export function mockGithub(
  options: {
    tokenError?: boolean
    user?: MockUser | null
    emails?: Array<{ email: string; primary: boolean; verified: boolean }>
  } = {},
) {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method: string; body: string; headers: Headers }> = []

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const body = typeof init?.body === 'string' ? init.body : ''
    const headers = new Headers(init?.headers ?? {})
    calls.push({ url, method: init?.method ?? 'GET', body, headers })

    if (url === 'https://github.com/login/oauth/access_token') {
      if (options.tokenError) {
        return Response.json({ error: 'bad_verification_code', error_description: 'The code is incorrect.' }, { status: 200 })
      }
      return Response.json({ access_token: 'gho_secret_access_token', token_type: 'bearer', scope: 'read:user,user:email' })
    }
    if (url === 'https://api.github.com/user') {
      if (options.user === null) return Response.json({ message: 'Bad credentials' }, { status: 401 })
      return Response.json(options.user ?? DEFAULT_USER)
    }
    if (url === 'https://api.github.com/user/emails') {
      return Response.json(options.emails ?? [])
    }
    return new Response(`unexpected fetch: ${url}`, { status: 500 })
  }) as typeof fetch

  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch
    },
  }
}

export function setCookieHeaders(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] }
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie()
  const raw = response.headers.get('set-cookie') ?? ''
  return raw ? raw.split(/,\s*(?=[A-Za-z0-9_-]+=)/).filter(Boolean) : []
}

export async function startLogin(env: any, next?: string, headers?: Record<string, string>) {
  const query = next ? `?next=${encodeURIComponent(next)}` : ''
  const init = headers ? { headers } : undefined
  const response = await app.request(`https://app.test/api/v1/auth/github/start${query}`, init, env)
  const location = response.headers.get('location') ?? ''
  let state = ''
  try {
    state = new URL(location).searchParams.get('state') ?? ''
  } catch {
    // Not a GitHub URL (for example a login error redirect).
  }
  const bindingHeader = setCookieHeaders(response).find((cookie) => cookie.startsWith(`${OAUTH_BINDING_COOKIE}=`))
  const bindingCookie = bindingHeader ? bindingHeader.split(';')[0] : ''
  const bindingToken = bindingCookie.includes('=') ? bindingCookie.slice(bindingCookie.indexOf('=') + 1) : ''
  return { response, location, state, bindingCookie, bindingToken }
}

export async function sendCallback(
  env: any,
  params: Record<string, string>,
  options: { cookie?: string; headers?: Record<string, string> } = {},
) {
  const query = new URLSearchParams(params).toString()
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.cookie) headers.Cookie = options.cookie
  const init = Object.keys(headers).length > 0 ? { headers } : undefined
  return app.request(`https://app.test/api/v1/auth/github/callback?${query}`, init, env)
}

export function sessionFrom(response: Response) {
  const setCookie = response.headers.get('set-cookie') ?? ''
  const match = /dg_session=([^;]+)/.exec(setCookie)
  const token = match ? match[1] : ''
  return { setCookie, token, cookie: token ? `dg_session=${token}` : '' }
}

export async function signIn(env: any, user: MockUser = DEFAULT_USER) {
  const mock = mockGithub({ user })
  try {
    const { state, bindingCookie } = await startLogin(env)
    const response = await sendCallback(env, { code: 'test-code', state }, { cookie: bindingCookie })
    const session = sessionFrom(response)
    return { response, ...session }
  } finally {
    mock.restore()
  }
}

// --- GitHub App test helpers ------------------------------------------------

let cachedAppKeys: { pkcs8: string; pkcs1: string } | null = null

// Test-only RSA key. It is generated per test run and never used anywhere real.
export function testAppPrivateKey(format: 'pkcs8' | 'pkcs1' = 'pkcs8'): string {
  if (!cachedAppKeys) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    cachedAppKeys = {
      pkcs8: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      pkcs1: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
    }
  }
  return cachedAppKeys[format]
}

export function createAppEnv(db: TestDb, overrides: Record<string, unknown> = {}) {
  return createEnv(db, {
    GITHUB_APP_ID: '4242',
    GITHUB_APP_PRIVATE_KEY: testAppPrivateKey(),
    GITHUB_APP_SLUG: 'diffguard-test',
    GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
    ...overrides,
  })
}

export type MockInstallation = {
  id: number
  account: { id: number; login: string; type: string }
  repository_selection?: 'all' | 'selected'
  suspended_at?: string | null
}

export type MockAppRepository = {
  id: number
  name: string
  full_name?: string
  owner?: { login: string }
  default_branch?: string | null
  private?: boolean
}

export type MockAppInstallation = {
  installation: MockInstallation
  repositories?: MockAppRepository[]
}

export function mockGithubApp(options: { installations?: MockAppInstallation[]; token?: string } = {}) {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; method: string; body: string; headers: Headers }> = []
  const tokenBase = options.token ?? 'ghs_test_installation_token'
  const tokenFor = (installationId: number) => `${tokenBase}_${installationId}`

  function findInstallation(id: number) {
    return options.installations?.find((item) => item.installation.id === id)
  }

  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers ?? {})
    const body = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, method, body, headers })
    const authorization = headers.get('authorization') ?? ''

    const parsedUrl = new URL(url)
    if (method === 'GET' && parsedUrl.origin === 'https://api.github.com' && parsedUrl.pathname === '/app/installations') {
      if (!/^Bearer [^.]+\.[^.]+\.[^.]+$/.test(authorization)) {
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      const all = options.installations ?? []
      const perPage = Number(parsedUrl.searchParams.get('per_page') ?? '100')
      const page = Number(parsedUrl.searchParams.get('page') ?? '1')
      const start = (page - 1) * perPage
      return Response.json(
        all.slice(start, start + perPage).map((item) => ({
          id: item.installation.id,
          account: item.installation.account,
          repository_selection: item.installation.repository_selection ?? 'selected',
          suspended_at: item.installation.suspended_at ?? null,
          permissions: { metadata: 'read' },
          events: ['installation', 'installation_repositories'],
        })),
      )
    }

    const installationMatch = /^https:\/\/api\.github\.com\/app\/installations\/(\d+)$/.exec(url)
    if (method === 'GET' && installationMatch) {
      if (!/^Bearer [^.]+\.[^.]+\.[^.]+$/.test(authorization)) {
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      const found = findInstallation(Number(installationMatch[1]))
      if (!found) return Response.json({ message: 'Not Found' }, { status: 404 })
      const installation = found.installation
      return Response.json({
        id: installation.id,
        account: installation.account,
        repository_selection: installation.repository_selection ?? 'selected',
        suspended_at: installation.suspended_at ?? null,
        permissions: { metadata: 'read' },
        events: ['installation', 'installation_repositories'],
      })
    }

    const tokenMatch = /^https:\/\/api\.github\.com\/app\/installations\/(\d+)\/access_tokens$/.exec(url)
    if (method === 'POST' && tokenMatch) {
      if (!/^Bearer [^.]+\.[^.]+\.[^.]+$/.test(authorization)) {
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      if (!findInstallation(Number(tokenMatch[1]))) {
        return Response.json({ message: 'Not Found' }, { status: 404 })
      }
      return Response.json({
        token: tokenFor(Number(tokenMatch[1])),
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      })
    }

    if (method === 'GET' && url.startsWith('https://api.github.com/installation/repositories')) {
      const tokenMatch = /^Bearer (.*)_(\d+)$/.exec(authorization)
      const tokenInstallation = tokenMatch ? findInstallation(Number(tokenMatch[2])) : undefined
      if (!tokenMatch || tokenMatch[1] !== tokenBase || !tokenInstallation) {
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      const parsed = new URL(url)
      const perPage = Number(parsed.searchParams.get('per_page') ?? '100')
      const page = Number(parsed.searchParams.get('page') ?? '1')
      const all = tokenInstallation.repositories ?? []
      const start = (page - 1) * perPage
      return Response.json({
        total_count: all.length,
        repositories: all.slice(start, start + perPage).map((repo) => ({
          id: repo.id,
          name: repo.name,
          full_name: repo.full_name ?? `${repo.owner?.login ?? 'acme'}/${repo.name}`,
          owner: repo.owner ?? { login: 'acme' },
          default_branch: repo.default_branch ?? 'main',
          private: repo.private ?? false,
        })),
      })
    }

    return new Response(`unexpected fetch: ${url}`, { status: 500 })
  }) as typeof fetch

  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch
    },
  }
}

export async function startInstall(env: any, session: { cookie: string }, workspaceId: string) {
  const response = await app.request(
    `https://app.test/api/v1/workspaces/${workspaceId}/github/install/start`,
    { headers: { Cookie: session.cookie } },
    env,
  )
  const location = response.headers.get('location') ?? ''
  let state = ''
  try {
    state = new URL(location).searchParams.get('state') ?? ''
  } catch {
    // Not a GitHub URL (for example a dashboard error redirect).
  }
  const bindingHeader =
    setCookieHeaders(response).find((cookie) => cookie.startsWith('dg_install_bind=')) ?? ''
  const bindingCookie = bindingHeader ? bindingHeader.split(';')[0] : ''
  const bindingToken = bindingCookie.includes('=') ? bindingCookie.slice(bindingCookie.indexOf('=') + 1) : ''
  return { response, location, state, bindingToken, bindingCookie, bindingHeader }
}

export async function sendSetup(
  env: any,
  session: { cookie: string },
  params: Record<string, string>,
  options: { bindingCookie?: string } = {},
) {
  const query = new URLSearchParams(params).toString()
  const cookies = [session.cookie, options.bindingCookie].filter(Boolean).join('; ')
  return app.request(`https://app.test/api/v1/github/setup?${query}`, { headers: { Cookie: cookies } }, env)
}

export function signWebhookBody(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`
}

// Server-only master key used to encrypt repository credential secrets at rest.
// It is never a credential that the Action sends.
export const TEST_ACTION_TOKEN = 'test-action-result-master-key'
export const TEST_ACTION_CREDENTIAL_SECRET = 's'.repeat(43)

export function signActionBody(secret: string, timestamp: string, deliveryId: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}\n${deliveryId}\n${rawBody}`)
    .digest('hex')}`
}

export type TestActionCredential = {
  credentialId: string
  secret: string
  credential: string
}

// Create a repository-scoped credential through the authenticated management
// API. The secret is generated by the caller, matching the browser flow; the
// API response must never contain it.
export async function createActionCredential(
  env: any,
  session: { cookie: string },
  workspaceId: string,
  repositoryId: string,
  secret = TEST_ACTION_CREDENTIAL_SECRET,
): Promise<TestActionCredential> {
  const response = await app.request(
    `https://app.test/api/v1/workspaces/${workspaceId}/repositories/${repositoryId}/action-credential`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: session.cookie },
      body: JSON.stringify({ secret }),
    },
    env,
  )
  const body = (await response.json()) as any
  if (response.status !== 201 || !body.credential?.credentialId) {
    throw new Error(`credential creation failed: ${response.status} ${JSON.stringify(body)}`)
  }
  if (JSON.stringify(body).includes(secret)) throw new Error('credential response leaked secret')
  return {
    credentialId: body.credential.credentialId as string,
    secret,
    credential: `${body.credential.credentialId}.${secret}`,
  }
}

async function sendSignedActionRequest(
  path: string,
  env: any,
  options: {
    body: unknown
    deliveryId?: string
    timestamp?: string
    keyId?: string
    secret?: string
    signature?: string
    includeSignature?: boolean
    includeTimestamp?: boolean
    includeDelivery?: boolean
    includeKeyId?: boolean
    headers?: Record<string, string>
  },
) {
  const rawBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000))
  const deliveryId = options.deliveryId ?? `delivery-${crypto.randomUUID()}`
  const defaultCredential = (env as any).__testActionCredential as
    | { credentialId: string; secret: string }
    | undefined
  const keyId = options.keyId ?? defaultCredential?.credentialId ?? ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  }
  if (options.includeTimestamp !== false) headers['X-DiffGuard-Timestamp'] = timestamp
  if (options.includeDelivery !== false) headers['X-DiffGuard-Delivery'] = deliveryId
  if (options.includeKeyId !== false && keyId) headers['X-DiffGuard-Key-Id'] = keyId
  if (options.includeSignature !== false) {
    const signingSecret = options.secret ?? defaultCredential?.secret ?? TEST_ACTION_CREDENTIAL_SECRET
    headers['X-DiffGuard-Signature'] =
      options.signature ?? signActionBody(signingSecret, timestamp, deliveryId, rawBody)
  }
  return app.request(
    `https://app.test${path}`,
    { method: 'POST', headers, body: rawBody },
    env,
  )
}

export function sendActionResult(
  env: any,
  options: Parameters<typeof sendSignedActionRequest>[2],
) {
  return sendSignedActionRequest('/api/v1/action/results', env, options)
}

export function sendAutofixResult(
  env: any,
  options: Parameters<typeof sendSignedActionRequest>[2],
) {
  return sendSignedActionRequest('/api/v1/action/autofix', env, options)
}

export async function sendWebhook(
  env: any,
  options: {
    event: string
    deliveryId?: string
    body: unknown
    secret?: string
    signature?: string
    includeSignature?: boolean
  },
) {
  const rawBody = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-GitHub-Event': options.event,
  }
  if (options.deliveryId) headers['X-GitHub-Delivery'] = options.deliveryId
  if (options.includeSignature !== false) {
    headers['X-Hub-Signature-256'] =
      options.signature ?? signWebhookBody(options.secret ?? 'test-webhook-secret', rawBody)
  }
  return app.request(
    'https://app.test/api/v1/webhooks/github',
    { method: 'POST', headers, body: rawBody },
    env,
  )
}

export function createMockRateLimiter(limit: number, options: { throwError?: boolean } = {}) {
  const counts = new Map<string, number>()
  const keys: string[] = []
  const limiter: RateLimit = {
    async limit({ key }: { key: string }) {
      keys.push(key)
      if (options.throwError) throw new Error('Simulated limiter outage')
      const next = (counts.get(key) ?? 0) + 1
      counts.set(key, next)
      return { success: next <= limit }
    },
  }
  return { limiter, counts, keys }
}
