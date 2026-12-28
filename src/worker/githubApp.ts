// GitHub App authentication and REST calls.
//
// The app JWT and installation access tokens stay on the server. They are
// never written to D1, logged, or returned to the browser. Installation
// tokens are cached in Worker memory only until shortly before they expire.

import { timingSafeEqual } from './auth'
import type { Env } from './types'

const API = 'https://api.github.com'
const USER_AGENT = 'DiffGuard'
// Safety cap only. Pagination follows GitHub's Link header (or total_count)
// until no page remains, so repositories are not omitted on large accounts.
export const MAX_API_PAGES = 100
const PER_PAGE = 100

export type GithubPaginationPath = '/app/installations' | '/installation/repositories'

// Validate that a GitHub Link pagination target stays strictly on
// https://api.github.com with the expected API pathname and no credentials.
export function validateGithubPaginationUrl(rawUrl: string, expectedPath: GithubPaginationPath): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new GithubAppError('invalid_response', 502)
  }
  if (parsed.protocol !== 'https:') throw new GithubAppError('invalid_response', 502)
  if (parsed.username !== '' || parsed.password !== '') throw new GithubAppError('invalid_response', 502)
  if (parsed.port !== '') throw new GithubAppError('invalid_response', 502)
  if (parsed.origin !== API) throw new GithubAppError('invalid_response', 502)
  if (parsed.pathname !== expectedPath) throw new GithubAppError('invalid_response', 502)
  return parsed.toString()
}

// Parse a GitHub Link header and return the validated rel="next" URL when present.
export function nextLinkPage(linkHeader: string | null, expectedPath: GithubPaginationPath): string | null {
  if (!linkHeader) return null
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*[^,]*\brel="([^"]+)"/i.exec(part.trim())
    if (!match) continue
    const rels = match[2].toLowerCase().split(/\s+/)
    if (rels.includes('next')) {
      return validateGithubPaginationUrl(match[1].trim(), expectedPath)
    }
  }
  return null
}

export type GithubAppErrorCode =
  | 'not_found'
  | 'github_error'
  | 'invalid_response'
  | 'invalid_private_key'
  | 'missing_config'
  | 'pagination_limit'

export class GithubAppError extends Error {
  code: GithubAppErrorCode
  status: number

  constructor(code: GithubAppErrorCode, status: number) {
    super(`GitHub App request failed (${code}).`)
    this.name = 'GithubAppError'
    this.code = code
    this.status = status
  }
}

export type GithubInstallation = {
  id: number
  account: { id: number; login: string; type: string } | null
  repositorySelection: 'all' | 'selected'
  suspendedAt: string | null
}

export type GithubRepository = {
  id: number
  owner: string
  name: string
  defaultBranch: string | null
  private: boolean
}

export function githubAppDiagnostics(env: Env) {
  return {
    appIdPresent: Boolean(env.GITHUB_APP_ID),
    privateKeyPresent: Boolean(env.GITHUB_APP_PRIVATE_KEY),
    slugPresent: Boolean(env.GITHUB_APP_SLUG),
    webhookSecretPresent: Boolean(env.GITHUB_WEBHOOK_SECRET),
  }
}

export function githubAppConfigured(env: Env): boolean {
  return Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_SLUG)
}

function base64Url(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of arrays) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return new Uint8Array([length])
  const bytes: number[] = []
  let value = length
  while (value > 0) {
    bytes.unshift(value & 0xff)
    value >>= 8
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes])
}

// GitHub downloads App keys as PKCS#1 ("BEGIN RSA PRIVATE KEY") by default.
// WebCrypto imports PKCS#8 only, so wrap the PKCS#1 key in a PKCS#8 envelope.
function wrapPkcs1InPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00])
  const algorithm = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ])
  const octetString = concatBytes(new Uint8Array([0x04]), derLength(pkcs1.length), pkcs1)
  const inner = concatBytes(version, algorithm, octetString)
  return concatBytes(new Uint8Array([0x30]), derLength(inner.length), inner)
}

function privateKeyToPkcs8(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, '\n').trim()
  if (!normalized || normalized.includes('ENCRYPTED')) {
    throw new GithubAppError('invalid_private_key', 500)
  }
  const isPkcs1 = normalized.includes('BEGIN RSA PRIVATE KEY')
  const body = normalized
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
  if (!body) throw new GithubAppError('invalid_private_key', 500)
  let binary: string
  try {
    binary = atob(body)
  } catch {
    throw new GithubAppError('invalid_private_key', 500)
  }
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  return isPkcs1 ? wrapPkcs1InPkcs8(bytes) : bytes
}

// RS256 JWT that authenticates as the GitHub App itself. GitHub accepts an
// expiry of at most 10 minutes from now; iat is backdated 60 seconds for
// clock drift.
export async function createAppJwt(appId: string, privateKeyPem: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64Url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }))
  const signingInput = `${header}.${payload}`
  const keyBytes = privateKeyToPkcs8(privateKeyPem)
  const keyData = keyBytes.buffer.slice(
    keyBytes.byteOffset,
    keyBytes.byteOffset + keyBytes.byteLength,
  ) as ArrayBuffer
  let signature: ArrayBuffer
  try {
    const key = await crypto.subtle.importKey(
      'pkcs8',
      keyData,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput))
  } catch (error) {
    if (error instanceof GithubAppError) throw error
    throw new GithubAppError('invalid_private_key', 500)
  }
  return `${signingInput}.${base64Url(new Uint8Array(signature))}`
}

function appCredentials(env: Env): { appId: string; privateKey: string } {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new GithubAppError('missing_config', 503)
  return { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_APP_PRIVATE_KEY }
}

type CachedToken = { token: string; expiresAt: number }
const installationTokenCache = new Map<number, CachedToken>()

export function resetInstallationTokenCache(): void {
  installationTokenCache.clear()
}

async function installationAccessToken(env: Env, installationId: number, forceRefresh = false): Promise<string> {
  const cached = installationTokenCache.get(installationId)
  if (!forceRefresh && cached && cached.expiresAt - 60_000 > Date.now()) return cached.token

  const { appId, privateKey } = appCredentials(env)
  const jwt = await createAppJwt(appId, privateKey)
  const response = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
    },
  })
  if (response.status === 404) throw new GithubAppError('not_found', 404)
  if (!response.ok) throw new GithubAppError('github_error', response.status)
  const body = (await response.json().catch(() => null)) as { token?: unknown; expires_at?: unknown } | null
  if (!body || typeof body.token !== 'string' || body.token.length === 0) {
    throw new GithubAppError('invalid_response', 502)
  }
  const parsedExpiry = typeof body.expires_at === 'string' ? Date.parse(body.expires_at) : NaN
  const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + 50 * 60 * 1000
  installationTokenCache.set(installationId, { token: body.token, expiresAt })
  return body.token
}

function normalizeInstallationRecord(raw: unknown): GithubInstallation | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'number' || !Number.isInteger(record.id) || record.id <= 0) return null
  const accountRaw = record.account
  let account: GithubInstallation['account'] = null
  if (accountRaw && typeof accountRaw === 'object') {
    const accountRecord = accountRaw as Record<string, unknown>
    if (
      typeof accountRecord.id === 'number' &&
      Number.isInteger(accountRecord.id) &&
      typeof accountRecord.login === 'string' &&
      accountRecord.login.length > 0 &&
      typeof accountRecord.type === 'string' &&
      accountRecord.type.length > 0
    ) {
      account = { id: accountRecord.id, login: accountRecord.login, type: accountRecord.type }
    }
  }
  return {
    id: record.id,
    account,
    repositorySelection: record.repository_selection === 'all' ? 'all' : 'selected',
    suspendedAt: typeof record.suspended_at === 'string' ? record.suspended_at : null,
  }
}

// Validate an installation with GitHub. Callers must not trust an
// installation_id from a query string or webhook until this succeeds.
export async function fetchInstallation(env: Env, installationId: number): Promise<GithubInstallation> {
  const { appId, privateKey } = appCredentials(env)
  const jwt = await createAppJwt(appId, privateKey)
  const response = await fetch(`${API}/app/installations/${installationId}`, {
    redirect: 'manual',
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
    },
  })
  if (response.status === 404) throw new GithubAppError('not_found', 404)
  if (!response.ok) throw new GithubAppError('github_error', response.status)
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || body.id !== installationId) throw new GithubAppError('invalid_response', 502)
  const installation = normalizeInstallationRecord(body)
  if (!installation) throw new GithubAppError('invalid_response', 502)
  return installation
}

// List the installations of this GitHub App. Used only to find an installation
// that already exists on the signed-in user's own GitHub account, because
// GitHub's install page drops the state value for an existing installation.
export async function listAppInstallations(env: Env): Promise<GithubInstallation[]> {
  const { appId, privateKey } = appCredentials(env)
  const jwt = await createAppJwt(appId, privateKey)
  const installations: GithubInstallation[] = []
  let url: string | null = `${API}/app/installations?per_page=${PER_PAGE}&page=1`
  for (let page = 1; page <= MAX_API_PAGES && url; page += 1) {
    const response = await fetch(url, {
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
      },
    })
    if (!response.ok) throw new GithubAppError('github_error', response.status)
    const body = (await response.json().catch(() => null)) as unknown
    if (!Array.isArray(body)) throw new GithubAppError('invalid_response', 502)
    for (const item of body) {
      const installation = normalizeInstallationRecord(item)
      if (installation) installations.push(installation)
    }
    const linked = nextLinkPage(response.headers.get('link'), '/app/installations')
    if (linked) {
      url = linked
    } else if (body.length < PER_PAGE) {
      url = null
    } else {
      url = `${API}/app/installations?per_page=${PER_PAGE}&page=${page + 1}`
    }
  }
  if (url) {
    throw new GithubAppError('pagination_limit', 502)
  }
  return installations
}

function normalizeRepository(raw: unknown): GithubRepository | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.id !== 'number' || !Number.isInteger(record.id) || record.id <= 0) return null
  if (typeof record.name !== 'string' || record.name.length === 0) return null
  let owner: string | null = null
  if (record.owner && typeof record.owner === 'object') {
    const login = (record.owner as Record<string, unknown>).login
    if (typeof login === 'string' && login.length > 0) owner = login
  }
  if (!owner && typeof record.full_name === 'string' && record.full_name.includes('/')) {
    const prefix = record.full_name.split('/')[0]
    if (prefix) owner = prefix
  }
  if (!owner) return null
  return {
    id: record.id,
    owner,
    name: record.name,
    defaultBranch:
      typeof record.default_branch === 'string' && record.default_branch.length > 0 ? record.default_branch : null,
    private: record.private === true,
  }
}

// The installation token only exposes the repositories selected for this
// installation, so this list respects the installation's repository selection.
export async function listInstallationRepositories(env: Env, installationId: number): Promise<GithubRepository[]> {
  const repositories: GithubRepository[] = []
  let token = await installationAccessToken(env, installationId)
  let url: string | null = `${API}/installation/repositories?per_page=${PER_PAGE}&page=1`
  let seenItems = 0

  for (let page = 1; page <= MAX_API_PAGES && url; page += 1) {
    let response = await fetch(url, {
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
      },
    })
    if (response.status === 401) {
      // An expired or revoked cached token: fetch a fresh one once.
      installationTokenCache.delete(installationId)
      token = await installationAccessToken(env, installationId, true)
      response = await fetch(url, {
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': USER_AGENT,
        },
      })
    }
    if (response.status === 404) throw new GithubAppError('not_found', 404)
    if (!response.ok) throw new GithubAppError('github_error', response.status)
    const body = (await response.json().catch(() => null)) as
      | { total_count?: unknown; repositories?: unknown }
      | null
    if (!body || !Array.isArray(body.repositories)) throw new GithubAppError('invalid_response', 502)
    for (const item of body.repositories) {
      const normalized = normalizeRepository(item)
      if (normalized) repositories.push(normalized)
    }
    seenItems += body.repositories.length
    const total = typeof body.total_count === 'number' ? body.total_count : null
    const linked = nextLinkPage(response.headers.get('link'), '/installation/repositories')
    if (linked) {
      url = linked
    } else if (body.repositories.length < PER_PAGE) {
      url = null
    } else if (total !== null && seenItems >= total) {
      url = null
    } else {
      url = `${API}/installation/repositories?per_page=${PER_PAGE}&page=${page + 1}`
    }
  }
  if (url) {
    throw new GithubAppError('pagination_limit', 502)
  }
  return repositories
}

// HMAC-SHA256 check over the raw request body with a constant-time compare.
export async function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | undefined,
): Promise<boolean> {
  if (!signatureHeader) return false
  const match = /^sha256=([0-9a-f]{64})$/.exec(signatureHeader.trim().toLowerCase())
  if (!match) return false
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody))
  const computed = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return timingSafeEqual(computed, match[1])
}
