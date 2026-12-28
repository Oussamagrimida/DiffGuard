import { afterEach, beforeEach, expect, test } from 'bun:test'

import app from '../src/worker/index'
import {
  GithubAppError,
  MAX_API_PAGES,
  listAppInstallations,
  listInstallationRepositories,
  nextLinkPage,
  resetInstallationTokenCache,
} from '../src/worker/githubApp'
import {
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

const BASE_INSTALLATION: MockAppInstallation = {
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

function makeRepo(id: number) {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme-org/repo-${id}`,
    owner: { login: 'acme-org' },
    default_branch: 'main',
    private: false,
  }
}

function makeInstallation(id: number) {
  return {
    id,
    account: { id: 8000 + id, login: `org-${id}`, type: 'Organization' },
    repository_selection: 'selected',
    suspended_at: null,
  }
}

test('nextLinkPage validates origin, scheme, credentials, port, and pathname while preserving query params', () => {
  expect(
    nextLinkPage(
      '<https://api.github.com/installation/repositories?per_page=100&after=cursor_abc&page=2>; rel="next", <https://api.github.com/installation/repositories?page=5>; rel="last"',
      '/installation/repositories',
    ),
  ).toBe('https://api.github.com/installation/repositories?per_page=100&after=cursor_abc&page=2')

  expect(nextLinkPage('malformed-header-without-angle-brackets', '/app/installations')).toBeNull()

  const badHeaders = [
    '<https://evil.example/app/installations?page=2>; rel="next"',
    '<http://api.github.com/app/installations?page=2>; rel="next"',
    '<https://user:pass@api.github.com/app/installations?page=2>; rel="next"',
    '<https://api.github.com:8443/app/installations?page=2>; rel="next"',
    '<https://api.github.com/user/repos?page=2>; rel="next"',
    '<https://api.github.com/app/installations/../users>; rel="next"',
    '<not a valid url>; rel="next"',
  ]
  for (const header of badHeaders) {
    expect(() => nextLinkPage(header, '/app/installations')).toThrow(GithubAppError)
  }
})

test('valid GitHub Link header pagination follows legitimate pages and preserves query params', async () => {
  const env = createAppEnv(createTestDb())
  const originalFetch = globalThis.fetch
  const seenUrls: string[] = []

  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.toString()
    seenUrls.push(url)
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (new URL(url).searchParams.get('page') === '1') {
      return Response.json(
        { total_count: 2, repositories: [makeRepo(1)] },
        {
          headers: {
            Link: '<https://api.github.com/installation/repositories?per_page=100&after=c1&page=2>; rel="next"',
          },
        },
      )
    }
    return Response.json({ total_count: 2, repositories: [makeRepo(2)] })
  }) as typeof fetch
  restores.push(() => {
    globalThis.fetch = originalFetch
  })

  const repos = await listInstallationRepositories(env, 777)
  expect(repos.map((r) => r.id)).toEqual([1, 2])
  expect(seenUrls).toContain('https://api.github.com/installation/repositories?per_page=100&after=c1&page=2')
})

test('multiple pages without a Link header paginate cleanly for installations and repositories', async () => {
  const env = createAppEnv(createTestDb())
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.toString()
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (url.includes('/app/installations?')) {
      if (new URL(url).searchParams.get('page') === '1') {
        return Response.json(Array.from({ length: 100 }, (_, i) => makeInstallation(i + 1)))
      }
      return Response.json([makeInstallation(101)])
    }
    if (url.includes('/installation/repositories?')) {
      if (new URL(url).searchParams.get('page') === '1') {
        return Response.json({ total_count: 101, repositories: Array.from({ length: 100 }, (_, i) => makeRepo(i + 1)) })
      }
      return Response.json({ total_count: 101, repositories: [makeRepo(101)] })
    }
    return Response.json({ message: 'Not Found' }, { status: 404 })
  }) as typeof fetch
  restores.push(() => {
    globalThis.fetch = originalFetch
  })

  const installations = await listAppInstallations(env)
  expect(installations.length).toBe(101)

  const repos = await listInstallationRepositories(env, 777)
  expect(repos.length).toBe(101)
})

test('untrusted pagination URLs and 3xx redirects never receive Authorization tokens', async () => {
  const env = createAppEnv(createTestDb())
  const originalFetch = globalThis.fetch
  const requested: Array<{ url: string; redirect?: RequestRedirect; auth: string | null }> = []

  const cases = [
    '<https://evil.example/installation/repositories?page=2>; rel="next"',
    '<http://api.github.com/installation/repositories?page=2>; rel="next"',
    '<https://api.github.com/orgs/acme/repos?page=2>; rel="next"',
    '<https://token@api.github.com/installation/repositories?page=2>; rel="next"',
  ]

  for (const linkHeader of cases) {
    resetInstallationTokenCache()
    requested.length = 0
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const headers = new Headers(init?.headers ?? {})
      requested.push({ url, redirect: init?.redirect, auth: headers.get('authorization') })
      if (url.endsWith('/access_tokens')) {
        return Response.json({ token: 'ghs_secret_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
      }
      return Response.json({ total_count: 200, repositories: [makeRepo(1)] }, { headers: { Link: linkHeader } })
    }) as typeof fetch

    await expect(listInstallationRepositories(env, 777)).rejects.toThrow(GithubAppError)
    expect(requested.every((call) => call.url.startsWith('https://api.github.com/'))).toBe(true)
    expect(requested.every((call) => call.redirect === 'manual')).toBe(true)
  }

  // Redirect response from api.github.com is not followed.
  resetInstallationTokenCache()
  requested.length = 0
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const headers = new Headers(init?.headers ?? {})
    requested.push({ url, redirect: init?.redirect, auth: headers.get('authorization') })
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_secret_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    }
    return new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } })
  }) as typeof fetch

  await expect(listInstallationRepositories(env, 777)).rejects.toThrow(GithubAppError)
  expect(requested.some((call) => call.url.includes('evil.example'))).toBe(false)
  globalThis.fetch = originalFetch
})

test('pagination cap exhaustion throws pagination_limit without returning partial results', async () => {
  const env = createAppEnv(createTestDb())
  const originalFetch = globalThis.fetch

  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.toString()
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    }
    if (url.includes('/app/installations?')) {
      const page = Number(new URL(url).searchParams.get('page') ?? '1')
      return Response.json(Array.from({ length: 100 }, (_, i) => makeInstallation((page - 1) * 100 + i + 1)))
    }
    if (url.includes('/installation/repositories?')) {
      const page = Number(new URL(url).searchParams.get('page') ?? '1')
      return Response.json({
        total_count: (MAX_API_PAGES + 1) * 100,
        repositories: Array.from({ length: 100 }, (_, i) => makeRepo((page - 1) * 100 + i + 1)),
      })
    }
    return Response.json({ message: 'Not Found' }, { status: 404 })
  }) as typeof fetch
  restores.push(() => {
    globalThis.fetch = originalFetch
  })

  try {
    await listAppInstallations(env)
    throw new Error('Expected pagination_limit')
  } catch (err) {
    expect(err).toBeInstanceOf(GithubAppError)
    expect((err as GithubAppError).code).toBe('pagination_limit')
  }

  try {
    await listInstallationRepositories(env, 777)
    throw new Error('Expected pagination_limit')
  } catch (err) {
    expect(err).toBeInstanceOf(GithubAppError)
    expect((err as GithubAppError).code).toBe('pagination_limit')
  }
})

test('incomplete sync records failed sync_state and preserves existing repositories without removing them', async () => {
  const env = createAppEnv(createTestDb())
  const alice = await signIn(env, { id: 101, login: 'alice', name: 'Alice', email: 'alice@example.test' })
  const meRes = await app.request(`${APP_URL}/api/v1/auth/me`, { headers: { Cookie: alice.cookie } }, env)
  const workspaceId = ((await meRes.json()) as any).workspace.id as string

  const mock = mockGithubApp({ installations: [BASE_INSTALLATION] })
  restores.push(mock.restore)
  const started = await startInstall(env, alice, workspaceId)
  await sendSetup(
    env,
    alice,
    { installation_id: '777', setup_action: 'install', state: started.state },
    { bindingCookie: started.bindingCookie },
  )

  const db = sqliteOf(env)
  const instBefore = db
    .query('SELECT id, last_synced_at, sync_state FROM github_installations WHERE workspace_id = ?')
    .get(workspaceId) as { id: string; last_synced_at: string; sync_state: string }
  expect(instBefore.sync_state).toBe('synced')

  // Simulate an incomplete sync (untrusted Link header on page 2).
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : input.toString()
    if (url.endsWith('/access_tokens')) {
      return Response.json({ token: 'ghs_tok', expires_at: new Date(Date.now() + 3600_000).toISOString() })
    }
    return Response.json(
      { total_count: 200, repositories: [BASE_INSTALLATION.repositories![0]] },
      { headers: { Link: '<https://evil.example/installation/repositories?page=2>; rel="next"' } },
    )
  }) as typeof fetch

  const syncRes = await app.request(
    `${APP_URL}/api/v1/workspaces/${workspaceId}/installations/${instBefore.id}/sync`,
    { method: 'POST', headers: { Cookie: alice.cookie } },
    env,
  )
  globalThis.fetch = originalFetch
  expect(syncRes.status).toBe(502)

  const instAfter = db
    .query('SELECT last_synced_at, sync_state, sync_error FROM github_installations WHERE id = ?')
    .get(instBefore.id) as { last_synced_at: string; sync_state: string; sync_error: string }
  expect(instAfter.sync_state).toBe('failed')
  expect(instAfter.last_synced_at).toBe(instBefore.last_synced_at)
  expect(instAfter.sync_error).toContain('Repository synchronization failed')

  const reposAfter = db
    .query('SELECT github_id, status, github_access FROM repositories WHERE installation_id = ? ORDER BY github_id')
    .all(instBefore.id) as Array<{ github_id: number; status: string; github_access: string }>
  expect(reposAfter).toEqual([
    { github_id: 1001, status: 'active', github_access: 'granted' },
    { github_id: 1002, status: 'active', github_access: 'granted' },
  ])
})
