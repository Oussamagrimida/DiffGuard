// Sessions, OAuth state and workspace authorization.
//
// Session model: the browser holds a random 256-bit token in an HttpOnly,
// SameSite=Lax cookie. D1 stores only the SHA-256 hash of that token. A cookie
// value that is not in D1 (or is expired or revoked) is rejected.
//
// OAuth state model: the state is a random 256-bit value stored hashed in D1
// with a short expiry and deleted on first use. The same row stores the hash
// of a second random value that lives only in an HttpOnly cookie, so a
// callback must come from the browser that started the flow. A callback with
// a missing, expired, replayed or mismatched state is rejected.

import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'

import type { AppEnv, SessionContext, WorkspaceMembership, WorkspaceRole } from './types'
import type { GithubProfile } from './github'

export const SESSION_COOKIE = 'dg_session'
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
export const SESSION_ROTATION_SECONDS = 60 * 60 * 24
export const OAUTH_STATE_TTL_SECONDS = 60 * 10
export const OAUTH_BINDING_COOKIE = 'dg_oauth_bind'
export const OAUTH_BINDING_PATH = '/api/v1/auth/github'
export const AUTH_RATE_LIMIT_WINDOW_SECONDS = 60 * 10
export const AUTH_RATE_LIMIT_MAX = { start: 20, callback: 40 } as const
export type AuthRateLimitScope = keyof typeof AUTH_RATE_LIMIT_MAX

export function randomToken(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function isSecureRequest(url: string): boolean {
  return new URL(url).protocol === 'https:'
}

export function sessionCookieOptions(url: string) {
  return {
    httpOnly: true,
    secure: isSecureRequest(url),
    sameSite: 'Lax' as const,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  }
}

export function oauthBindingCookieOptions(url: string) {
  return {
    httpOnly: true,
    secure: isSecureRequest(url),
    sameSite: 'Lax' as const,
    path: OAUTH_BINDING_PATH,
    maxAge: OAUTH_STATE_TTL_SECONDS,
  }
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }
  return diff === 0
}

// Cloudflare sets CF-Connecting-IP at the edge. The other headers are fallback
// inputs for local development and tests. The value is hashed before storage.
export function clientIdentifier(headers: Headers): string {
  const connecting = headers.get('cf-connecting-ip')?.trim()
  if (connecting) return connecting
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) return forwarded
  return 'unknown'
}

// Fixed-window counter in D1. Returns true when the request is allowed. A
// batch keeps the delete, increment and transaction together.
export async function checkAuthRateLimit(
  db: D1Database,
  scope: AuthRateLimitScope,
  identifier: string,
): Promise<boolean> {
  const limit = AUTH_RATE_LIMIT_MAX[scope]
  const windowMs = AUTH_RATE_LIMIT_WINDOW_SECONDS * 1000
  const now = Date.now()
  const bucket = Math.floor(now / windowMs)
  const expiresAt = new Date((bucket + 1) * windowMs).toISOString()
  const key = `${scope}:${await sha256Hex(identifier)}:${bucket}`
  await db.batch([
    db.prepare('DELETE FROM auth_rate_limits WHERE expires_at <= ?').bind(new Date(now).toISOString()),
    db
      .prepare(
        `INSERT INTO auth_rate_limits (limit_key, count, expires_at) VALUES (?, 1, ?)
         ON CONFLICT(limit_key) DO UPDATE SET count = count + 1`,
      )
      .bind(key, expiresAt),
  ])
  const row = await db.prepare('SELECT count FROM auth_rate_limits WHERE limit_key = ?').bind(key).first<{ count: number }>()
  return (row?.count ?? 0) <= limit
}

export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/dashboard'
  return value
}

export async function createSession(db: D1Database, userId: string) {
  const token = randomToken(32)
  const tokenHash = await sha256Hex(token)
  const now = new Date()
  const createdAt = now.toISOString()
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString()
  // Remove expired sessions while writing the new one.
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(createdAt),
    db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(tokenHash, userId, expiresAt, createdAt),
  ])
  return { token, tokenHash, expiresAt, createdAt }
}

export function sessionNeedsRotation(createdAt: string, now = Date.now()): boolean {
  // SQLite CURRENT_TIMESTAMP uses "YYYY-MM-DD HH:MM:SS" in UTC. Newer rows use
  // ISO strings. Normalize both before comparing.
  const normalized = createdAt.includes('T') ? createdAt : `${createdAt.replace(' ', 'T')}Z`
  const created = Date.parse(normalized)
  if (!Number.isFinite(created)) return true
  return now - created >= SESSION_ROTATION_SECONDS * 1000
}

// Mark one session as revoked. Used by logout and rotation.
export async function revokeSessionByHash(db: D1Database, tokenHash: string): Promise<void> {
  await db
    .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(new Date().toISOString(), tokenHash)
    .run()
}

// Revoke every active session of a user. Used by logout-all.
export async function revokeAllSessions(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
    .bind(new Date().toISOString(), userId)
    .run()
}

type SessionRow = {
  token_hash: string
  expires_at: string
  created_at: string
  revoked_at: string | null
  user_id: string
  github_login: string
  name: string
  email: string | null
  avatar_url: string | null
  selected_workspace_id: string | null
}

type WorkspaceRow = {
  id: string
  name: string
  type: 'personal' | 'organization'
  role: WorkspaceRole
}

export async function primaryWorkspace(db: D1Database, userId: string): Promise<WorkspaceMembership | null> {
  const row = await db
    .prepare(
      `SELECT w.id, w.name, w.type, m.role
       FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       WHERE m.user_id = ?
       ORDER BY CASE WHEN w.type = 'personal' THEN 0 ELSE 1 END, w.created_at ASC
       LIMIT 1`,
    )
    .bind(userId)
    .first<WorkspaceRow>()
  return row ?? null
}

export async function getSessionByToken(db: D1Database, token: string): Promise<SessionContext | null> {
  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `SELECT s.token_hash, s.expires_at, s.created_at, s.revoked_at, s.workspace_id AS selected_workspace_id,
              u.id AS user_id, u.github_login, u.name, u.email, u.avatar_url
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<SessionRow>()
  if (!row) return null
  if (row.revoked_at !== null) return null
  if (row.expires_at <= new Date().toISOString()) return null
  // The session remembers the workspace the user last selected. A stale or
  // revoked membership falls back to the primary workspace.
  const selected = row.selected_workspace_id
    ? await getWorkspaceMembership(db, row.selected_workspace_id, row.user_id)
    : null
  const workspace = selected ?? (await primaryWorkspace(db, row.user_id))
  if (!workspace) return null
  return {
    tokenHash: row.token_hash,
    createdAt: row.created_at,
    user: {
      id: row.user_id,
      githubLogin: row.github_login,
      name: row.name,
      email: row.email,
      avatarUrl: row.avatar_url,
    },
    workspace,
  }
}

export async function getSessionFromRequest(c: Context<AppEnv>): Promise<SessionContext | null> {
  const token = getCookie(c, SESSION_COOKIE)
  if (!token) return null
  return getSessionByToken(c.env.DB, token)
}

// Any protected route uses this middleware first. It sets c.var.session.
// Sessions older than SESSION_ROTATION_SECONDS get a fresh token: the old row
// is revoked and the new token is sent in the same secure cookie.
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await getSessionFromRequest(c)
  if (!session) return c.json({ error: 'Authentication required.' }, 401)
  let active = session
  if (sessionNeedsRotation(session.createdAt)) {
    const rotated = await createSession(c.env.DB, session.user.id)
    await revokeSessionByHash(c.env.DB, session.tokenHash)
    setCookie(c, SESSION_COOKIE, rotated.token, sessionCookieOptions(c.req.url))
    active = { ...session, tokenHash: rotated.tokenHash, createdAt: rotated.createdAt }
  }
  c.set('session', active)
  await next()
}

// Every workspace-owned query must resolve the workspace through a membership
// row for the authenticated user. A workspace the user does not belong to
// returns null, and the caller responds with 404 so workspace ids are not
// confirmed to outsiders.
export async function getWorkspaceMembership(
  db: D1Database,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceMembership | null> {
  const row = await db
    .prepare(
      `SELECT w.id, w.name, w.type, m.role
       FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       WHERE w.id = ? AND m.user_id = ?`,
    )
    .bind(workspaceId, userId)
    .first<WorkspaceRow>()
  return row ?? null
}

// Two GitHub accounts that share an email address must not be linked. The
// accounts are matched by github_id only, and an email collision is reported
// as a controlled error.
export class EmailConflictError extends Error {
  constructor() {
    super('Email address is already used by another account.')
    this.name = 'EmailConflictError'
  }
}

async function findEmailOwner(db: D1Database, email: string, excludeUserId?: string): Promise<string | null> {
  const row = excludeUserId
    ? await db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').bind(email, excludeUserId).first<{ id: string }>()
    : await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>()
  return row?.id ?? null
}

async function updateGithubProfile(db: D1Database, userId: string, profile: GithubProfile): Promise<void> {
  if (profile.email && (await findEmailOwner(db, profile.email, userId))) throw new EmailConflictError()
  try {
    await db
      .prepare('UPDATE users SET github_login = ?, name = ?, email = ?, avatar_url = ? WHERE id = ?')
      .bind(profile.login, profile.name, profile.email, profile.avatarUrl, userId)
      .run()
  } catch (error) {
    // Catch a concurrent write that took the email between the check and the
    // update. Never attach this GitHub account to the existing email owner.
    if (profile.email && (await findEmailOwner(db, profile.email, userId))) throw new EmailConflictError()
    throw error
  }
}

// Find the GitHub user by numeric id and update the profile fields. New users
// get a personal workspace and an Owner membership. Both writes are
// idempotent: the unique personal-workspace index and the membership primary
// key stop duplicate rows, and existing users keep their workspace.
export async function upsertGithubAccount(db: D1Database, profile: GithubProfile) {
  const existing = await db.prepare('SELECT id FROM users WHERE github_id = ?').bind(profile.id).first<{ id: string }>()
  let userId: string

  if (existing) {
    userId = existing.id
    await updateGithubProfile(db, userId, profile)
  } else {
    userId = crypto.randomUUID()
    try {
      await db
        .prepare('INSERT INTO users (id, github_id, github_login, email, name, avatar_url) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(userId, profile.id, profile.login, profile.email, profile.name, profile.avatarUrl)
        .run()
    } catch (error) {
      // A concurrent sign-in created the same GitHub user first. Use that row.
      const raced = await db.prepare('SELECT id FROM users WHERE github_id = ?').bind(profile.id).first<{ id: string }>()
      if (raced) {
        userId = raced.id
        await updateGithubProfile(db, userId, profile)
      } else {
        // Another GitHub account owns this email. Do not link the accounts.
        if (profile.email && (await findEmailOwner(db, profile.email))) throw new EmailConflictError()
        throw error
      }
    }
  }

  const workspaceId = crypto.randomUUID()
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO workspaces (id, name, type, owner_id) VALUES (?, 'Personal workspace', 'personal', ?)")
      .bind(workspaceId, userId),
    db.prepare(
      "INSERT OR IGNORE INTO memberships (workspace_id, user_id, role) SELECT id, ?, 'owner' FROM workspaces WHERE owner_id = ? AND type = 'personal'",
    )
      .bind(userId, userId),
  ])

  const workspace = await primaryWorkspace(db, userId)
  if (!workspace) throw new Error('Could not create a personal workspace.')
  return { userId, workspace }
}
