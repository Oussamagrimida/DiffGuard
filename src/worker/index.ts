import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'

import {
  EmailConflictError,
  OAUTH_BINDING_COOKIE,
  OAUTH_STATE_TTL_SECONDS,
  SESSION_COOKIE,
  checkAuthRateLimit,
  clientIdentifier,
  createSession,
  getSessionFromRequest,
  getWorkspaceMembership,
  isSecureRequest,
  oauthBindingCookieOptions,
  randomToken,
  requireAuth,
  revokeAllSessions,
  revokeSessionByHash,
  safeNextPath,
  sessionCookieOptions,
  sha256Hex,
  timingSafeEqual,
  upsertGithubAccount,
} from './auth'
import { exchangeCodeForToken, fetchGithubProfile } from './github'
import {
  GithubAppError,
  githubAppConfigured,
  githubAppDiagnostics,
  listAppInstallations,
  verifyWebhookSignature,
} from './githubApp'
import {
  INSTALL_BINDING_COOKIE,
  INSTALL_BINDING_PATH,
  associateInstallation,
  canManageWorkspace,
  changeRepositoryConnection,
  consumeInstallState,
  createInstallState,
  disconnectInstallation,
  handleInstallationEvent,
  handleInstallationRepositoriesEvent,
  installBindingCookieOptions,
  listWorkspaceInstallations,
  mapRepository,
  markInstallationUnavailable,
  setInstallationSyncFailed,
  syncInstallation,
  type RepositoryRow,
} from './installations'
import { handleActionIngest, handleAutofixIngest } from './actionResults'
import {
  ActionCredentialError,
  createOrRotateActionCredential,
  getActionCredentialState,
  revokeActionCredential,
} from './actionCredentials'
import { getWorkspaceOverview } from './overview'
import { handleWorkflowRunEvent } from './reviewReconciliation'
import { getWorkspaceReview, listWorkspaceReviews } from './reviews'
import {
  getWorkspaceOnboarding,
  selectOnboardingRepository,
  setOnboardingConfirmation,
  type OnboardingMutationResult,
} from './onboarding'
import { getWorkspaceFirstReview } from './firstReview'
import {
  getWorkspaceActivity,
  listWorkspaceAutofixAttempts,
  listWorkspaceVerificationRuns,
} from './activity'
import {
  WorkspaceError,
  acceptInvitation,
  createInvitation,
  createWorkspace,
  inspectInvitation,
  listUserWorkspaces,
  listWorkspaceInvitations,
  listWorkspaceMembers,
  normalizeWorkspaceName,
  removeMember,
  revokeInvitation,
  setSessionWorkspace,
  updateMemberRole,
} from './workspaces'
import {
  confirmNvidiaSetup,
  getNvidiaProviderView,
  removeNvidiaSetup,
} from './providerCredentials'
import {
  RATE_LIMIT_PERIOD_SECONDS,
  checkRateLimit,
  hashedIpKey,
  hashedTokenKey,
  rateLimitResponse,
} from './rateLimit'
import type { AppEnv } from './types'

// The Worker in front of the static site. Product API routes live under
// /api/v1 (see src/lib/api.ts). Everything else falls through to the built
// assets (single-page-application mode).
//
// GitHub OAuth sign-in is one integration stage. GitHub App installation,
// repository synchronization and webhooks are a separate stage (milestone 3A).
// Review execution is not built yet.

const app = new Hono<AppEnv>()

export const DOCUMENT_CSP_REPORT_ONLY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src-elem 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: https://avatars.githubusercontent.com",
  "font-src 'self' https://fonts.gstatic.com",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://github.com",
  "frame-ancestors 'none'",
].join('; ')

export const API_CSP = "default-src 'none'; frame-ancestors 'none'"

// Security response headers for API responses and asset responses passed
// through the Worker. HSTS is sent only on HTTPS requests without unverified
// includeSubDomains.
app.use('*', async (c, next) => {
  await next()
  const response = c.res
  const headers = new Headers(response.headers)
  const isApi = c.req.path.startsWith('/api/')
  const contentType = headers.get('content-type')?.toLowerCase() ?? ''
  const isHtml = !isApi && contentType.includes('text/html')

  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')

  if (isApi) {
    headers.set('Content-Security-Policy', API_CSP)
  } else {
    headers.set('Content-Security-Policy', "frame-ancestors 'none'")
    if (isHtml) {
      headers.set('Content-Security-Policy-Report-Only', DOCUMENT_CSP_REPORT_ONLY)
      headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    }
  }

  if (isSecureRequest(c.req.url)) {
    headers.set('Strict-Transport-Security', 'max-age=31536000')
  }
  c.res = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
})

// Unhandled errors log on the server and return a generic message. Stack
// traces and error details are never sent to the client.
app.onError((error, c) => {
  console.error('[worker] unhandled error', error)
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Internal server error.' }, 500)
  return c.text('Internal server error.', 500)
})

const apiBodyLimit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'Request is too large.' }, 413) })
// GitHub webhook payloads (for example installation_repositories) can exceed
// the small JSON limit used by the product API.
const webhookBodyLimit = bodyLimit({
  maxSize: 2 * 1024 * 1024,
  onError: (c) => c.json({ error: 'Request is too large.' }, 413),
})
// Action results include validated findings, so the small product API limit
// does not fit. The cap stays bounded.
const actionBodyLimit = bodyLimit({
  maxSize: 1024 * 1024,
  onError: (c) => c.json({ error: 'Request is too large.' }, 413),
})
app.use('/api/*', (c, next) =>
  c.req.path === '/api/v1/webhooks/github'
    ? webhookBodyLimit(c, next)
    : c.req.path === '/api/v1/action/results' || c.req.path === '/api/v1/action/autofix'
      ? actionBodyLimit(c, next)
      : apiBodyLimit(c, next),
)

app.get('/api/v1/health', (c) => c.json({ ok: true }))

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Newsletter / waitlist capture. Wire this to your email provider or the
// database; it currently just acknowledges the address.
app.post('/api/v1/subscribe', async (c) => {
  const body = await c.req.json<{ email?: unknown }>().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim() : ''
  if (!emailPattern.test(email)) {
    return c.json({ error: 'Enter a valid email address.' }, 400)
  }
  return c.json({ ok: true, demo: true })
})

function githubConfigured(env: AppEnv['Bindings']): boolean {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
}

// Server-side diagnostic. It reports only whether each value is present, so
// an operator can see which binding is missing. It never logs the values.
function oauthConfigDiagnostics(env: AppEnv['Bindings']) {
  return {
    clientIdPresent: Boolean(env.GITHUB_CLIENT_ID),
    clientSecretPresent: Boolean(env.GITHUB_CLIENT_SECRET),
    redirectUriPresent: Boolean(env.GITHUB_OAUTH_REDIRECT_URI),
  }
}

function logMissingOAuthConfig(route: string, env: AppEnv['Bindings']): void {
  console.warn(`[auth] ${route}: GitHub OAuth is not configured`, oauthConfigDiagnostics(env))
}

function logMissingGithubApp(route: string, env: AppEnv['Bindings']): void {
  console.warn(`[github-app] ${route}: GitHub App is not configured`, githubAppDiagnostics(env))
}

function oauthRedirectUri(c: { env: AppEnv['Bindings']; req: { url: string } }): string {
  if (c.env.GITHUB_OAUTH_REDIRECT_URI) return c.env.GITHUB_OAUTH_REDIRECT_URI
  return new URL('/api/v1/auth/github/callback', c.req.url).toString()
}

function loginError(c: Context<AppEnv>, code: string): Response {
  return c.redirect(`/login?error=${encodeURIComponent(code)}`, 302)
}

function clearOAuthBindingCookie(c: Context<AppEnv>): void {
  deleteCookie(c, OAUTH_BINDING_COOKIE, {
    path: oauthBindingCookieOptions(c.req.url).path,
    httpOnly: true,
    secure: isSecureRequest(c.req.url),
    sameSite: 'Lax',
  })
}

// Step 1: rate limit, then create a single-use state value and a browser
// binding value. Only their hashes go to D1; the raw binding value goes in an
// HttpOnly cookie. The client secret is never sent to the browser.
app.get('/api/v1/auth/github/start', async (c) => {
  if (!githubConfigured(c.env)) {
    logMissingOAuthConfig('start', c.env)
    return loginError(c, 'not_configured')
  }
  if (!(await checkAuthRateLimit(c.env.DB, 'start', clientIdentifier(c.req.raw.headers)))) {
    return loginError(c, 'rate_limited')
  }

  const state = randomToken(32)
  const bindingToken = randomToken(32)
  const stateHash = await sha256Hex(state)
  const browserHash = await sha256Hex(bindingToken)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString()
  const nextPath = safeNextPath(c.req.query('next'))

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').bind(now.toISOString()),
    c.env.DB.prepare(
      'INSERT INTO oauth_states (state_hash, browser_hash, next_path, expires_at) VALUES (?, ?, ?, ?)',
    ).bind(stateHash, browserHash, nextPath, expiresAt),
  ])
  setCookie(c, OAUTH_BINDING_COOKIE, bindingToken, oauthBindingCookieOptions(c.req.url))

  const authorize = new URL('https://github.com/login/oauth/authorize')
  authorize.searchParams.set('client_id', c.env.GITHUB_CLIENT_ID!)
  authorize.searchParams.set('redirect_uri', oauthRedirectUri(c))
  authorize.searchParams.set('scope', 'read:user user:email')
  authorize.searchParams.set('state', state)
  authorize.searchParams.set('allow_signup', 'true')
  return c.redirect(authorize.toString(), 302)
})

// Step 2: GitHub sends the browser back with code and state (or error).
// Rate limit, validate state and browser binding, exchange the code on the
// server, then create or update the account and session. The temporary
// browser-binding cookie is cleared on every callback result.
app.get('/api/v1/auth/github/callback', async (c) => {
  const url = new URL(c.req.url)
  const fail = (code: string) => {
    clearOAuthBindingCookie(c)
    return loginError(c, code)
  }
  const oauthError = url.searchParams.get('error')
  if (oauthError) return fail(oauthError === 'access_denied' ? 'access_denied' : 'oauth_failed')
  if (!githubConfigured(c.env)) {
    logMissingOAuthConfig('callback', c.env)
    return fail('not_configured')
  }

  const code = url.searchParams.get('code') ?? ''
  const state = url.searchParams.get('state') ?? ''
  if (!code || !state) return fail('oauth_failed')
  if (!(await checkAuthRateLimit(c.env.DB, 'callback', clientIdentifier(c.req.raw.headers)))) {
    return fail('rate_limited')
  }

  const bindingToken = getCookie(c, OAUTH_BINDING_COOKIE) ?? ''
  const stateHash = await sha256Hex(state)
  const saved = await c.env.DB.prepare(
    'SELECT state_hash, browser_hash, next_path, expires_at FROM oauth_states WHERE state_hash = ?',
  )
    .bind(stateHash)
    .first<{ state_hash: string; browser_hash: string; next_path: string; expires_at: string }>()
  // Single use: remove the state on first presentation, valid or not.
  await c.env.DB.prepare('DELETE FROM oauth_states WHERE state_hash = ?').bind(stateHash).run()
  if (!saved || saved.expires_at <= new Date().toISOString() || !bindingToken) return fail('invalid_state')
  const browserHash = await sha256Hex(bindingToken)
  if (!timingSafeEqual(saved.browser_hash, browserHash)) return fail('invalid_state')

  try {
    const accessToken = await exchangeCodeForToken({
      code,
      clientId: c.env.GITHUB_CLIENT_ID!,
      clientSecret: c.env.GITHUB_CLIENT_SECRET!,
      redirectUri: oauthRedirectUri(c),
    })
    const profile = await fetchGithubProfile(accessToken)
    const account = await upsertGithubAccount(c.env.DB, profile)
    const session = await createSession(c.env.DB, account.userId)
    setCookie(c, SESSION_COOKIE, session.token, sessionCookieOptions(c.req.url))
    clearOAuthBindingCookie(c)
    return c.redirect(safeNextPath(saved.next_path), 302)
  } catch (error) {
    // Do not echo GitHub error details or secrets to the browser.
    if (error instanceof EmailConflictError) return fail('email_conflict')
    return fail('oauth_failed')
  }
})

// Revoke the current session and clear the cookie. Safe to call when the
// cookie is already missing or invalid.
app.post('/api/v1/auth/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE)
  if (token) {
    const tokenHash = await sha256Hex(token)
    await revokeSessionByHash(c.env.DB, tokenHash)
  }
  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    secure: isSecureRequest(c.req.url),
    sameSite: 'Lax',
  })
  return c.json({ ok: true })
})

// Revoke every session of the signed-in user and clear the cookie.
app.post('/api/v1/auth/logout-all', requireAuth, async (c) => {
  await revokeAllSessions(c.env.DB, c.var.session.user.id)
  deleteCookie(c, SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    secure: isSecureRequest(c.req.url),
    sameSite: 'Lax',
  })
  return c.json({ ok: true })
})

app.get('/api/v1/auth/me', requireAuth, async (c) => {
  const { user, workspace } = c.var.session
  const workspaces = await listUserWorkspaces(c.env.DB, user.id)
  return c.json({ user, workspace, workspaces })
})

// Workspace-scoped routes. requireAuth proves who the user is; the membership
// lookup proves the user belongs to the workspace in the URL.

function workspaceError(c: Context<AppEnv>, error: unknown) {
  if (error instanceof WorkspaceError) {
    return c.json({ error: error.message, code: error.code }, error.status as 400 | 403 | 404 | 409)
  }
  throw error
}

app.get('/api/v1/workspaces', requireAuth, async (c) => {
  const workspaces = await listUserWorkspaces(c.env.DB, c.var.session.user.id)
  return c.json({ workspaces })
})

// Create an organization workspace and make it the active workspace of this
// session. Existing workspaces, repositories and history are untouched.
app.post('/api/v1/workspaces', requireAuth, async (c) => {
  const body = await c.req.json<{ name?: unknown }>().catch(() => null)
  try {
    const workspace = await createWorkspace(c.env.DB, c.var.session.user.id, body?.name)
    await setSessionWorkspace(c.env.DB, c.var.session.tokenHash, workspace.id)
    return c.json({ ok: true, workspace }, 201)
  } catch (error) {
    return workspaceError(c, error)
  }
})

// Switch the active workspace of the current session. The user must be a
// member; another user's workspace returns 404.
app.post('/api/v1/workspaces/:workspaceId/switch', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  await setSessionWorkspace(c.env.DB, c.var.session.tokenHash, workspace.id)
  return c.json({ ok: true, workspace })
})

app.get('/api/v1/workspaces/:workspaceId', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  return c.json({ workspace })
})

// Workspace settings: rename. Owners and admins can rename; members cannot.
app.patch('/api/v1/workspaces/:workspaceId', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can rename the workspace.' }, 403)
  }
  const body = await c.req.json<{ name?: unknown }>().catch(() => null)
  try {
    const name = normalizeWorkspaceName(body?.name)
    await c.env.DB.prepare('UPDATE workspaces SET name = ? WHERE id = ?').bind(name, workspace.id).run()
    return c.json({ ok: true, workspace: { ...workspace, name } })
  } catch (error) {
    return workspaceError(c, error)
  }
})

// --- Members, roles and invitations ----------------------------------------

app.get('/api/v1/workspaces/:workspaceId/members', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const members = await listWorkspaceMembers(c.env.DB, workspace.id)
  return c.json({ members, currentUserId: c.var.session.user.id, role: workspace.role })
})

app.patch('/api/v1/workspaces/:workspaceId/members/:userId', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners can change member roles.' }, 403)
  }
  const body = await c.req.json<{ role?: unknown }>().catch(() => null)
  try {
    const member = await updateMemberRole(c.env.DB, {
      workspaceId: workspace.id,
      actorRole: workspace.role,
      targetUserId: c.req.param('userId') ?? '',
      role: body?.role,
    })
    return c.json({ ok: true, member })
  } catch (error) {
    return workspaceError(c, error)
  }
})

app.delete('/api/v1/workspaces/:workspaceId/members/:userId', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  try {
    await removeMember(c.env.DB, {
      workspaceId: workspace.id,
      actorUserId: c.var.session.user.id,
      actorRole: workspace.role,
      targetUserId: c.req.param('userId') ?? '',
    })
    // Removing yourself clears the selected workspace so the next request
    // falls back to the primary workspace.
    if (c.req.param('userId') === c.var.session.user.id) {
      await c.env.DB.prepare('UPDATE sessions SET workspace_id = NULL WHERE token_hash = ?')
        .bind(c.var.session.tokenHash)
        .run()
    }
    return c.json({ ok: true })
  } catch (error) {
    return workspaceError(c, error)
  }
})

app.get('/api/v1/workspaces/:workspaceId/invitations', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can view invitations.' }, 403)
  }
  const invitations = await listWorkspaceInvitations(c.env.DB, workspace.id)
  return c.json({ invitations, emailDeliveryAvailable: false })
})

app.post('/api/v1/workspaces/:workspaceId/invitations', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can invite members.' }, 403)
  }
  const rl = await checkRateLimit(
    c.env.RL_SENSITIVE_MUTATION,
    `inv-mgmt:${c.var.session.user.id}:${workspace.id}`,
    'RL_SENSITIVE_MUTATION',
  )
  if (!rl.allowed) return rateLimitResponse(c, 'Too many invitation requests. Try again shortly.')
  const body = await c.req.json<{ email?: unknown; role?: unknown }>().catch(() => null)
  try {
    const created = await createInvitation(c.env.DB, {
      workspaceId: workspace.id,
      actorUserId: c.var.session.user.id,
      actorRole: workspace.role,
      email: body?.email,
      role: body?.role ?? 'member',
    })
    // No email is sent. The one-time link is returned once to the inviter.
    return c.json(
      {
        ok: true,
        invitation: created.invitation,
        invitePath: `/invite/${created.token}`,
        expiresInSeconds: created.expiresInSeconds,
        emailSent: false,
      },
      201,
    )
  } catch (error) {
    return workspaceError(c, error)
  }
})

app.post('/api/v1/workspaces/:workspaceId/invitations/:invitationId/revoke', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can revoke invitations.' }, 403)
  }
  const rl = await checkRateLimit(
    c.env.RL_SENSITIVE_MUTATION,
    `inv-mgmt:${c.var.session.user.id}:${workspace.id}`,
    'RL_SENSITIVE_MUTATION',
  )
  if (!rl.allowed) return rateLimitResponse(c, 'Too many invitation requests. Try again shortly.')
  try {
    await revokeInvitation(c.env.DB, {
      workspaceId: workspace.id,
      actorRole: workspace.role,
      invitationId: c.req.param('invitationId') ?? '',
    })
    return c.json({ ok: true })
  } catch (error) {
    return workspaceError(c, error)
  }
})

// Invitation inspection and acceptance. The signed-in user's GitHub email must
// match the invited address. Accepting adds the membership, marks the token
// used once and switches the session to that workspace.
app.get('/api/v1/invitations/:token', requireAuth, async (c) => {
  const token = c.req.param('token') ?? ''
  const [actorRl, tokenRl] = await Promise.all([
    checkRateLimit(c.env.RL_INVITE_TOKEN, `inv-tok-actor:${c.var.session.user.id}`, 'RL_INVITE_TOKEN'),
    checkRateLimit(c.env.RL_INVITE_TOKEN, await hashedTokenKey('inv-tok-hash', token), 'RL_INVITE_TOKEN'),
  ])
  if (!actorRl.allowed || !tokenRl.allowed) {
    return rateLimitResponse(c, 'Too many invitation attempts. Try again shortly.')
  }
  const status = await inspectInvitation(
    c.env.DB,
    token,
    c.var.session.user.email,
  )
  return c.json({ invitation: status })
})

app.post('/api/v1/invitations/:token/accept', requireAuth, async (c) => {
  const token = c.req.param('token') ?? ''
  const [actorRl, tokenRl] = await Promise.all([
    checkRateLimit(c.env.RL_INVITE_TOKEN, `inv-tok-actor:${c.var.session.user.id}`, 'RL_INVITE_TOKEN'),
    checkRateLimit(c.env.RL_INVITE_TOKEN, await hashedTokenKey('inv-tok-hash', token), 'RL_INVITE_TOKEN'),
  ])
  if (!actorRl.allowed || !tokenRl.allowed) {
    return rateLimitResponse(c, 'Too many invitation attempts. Try again shortly.')
  }
  try {
    const accepted = await acceptInvitation(c.env.DB, {
      token,
      userId: c.var.session.user.id,
      userEmail: c.var.session.user.email,
    })
    await setSessionWorkspace(c.env.DB, c.var.session.tokenHash, accepted.workspaceId)
    return c.json({
      ok: true,
      workspace: { id: accepted.workspaceId, name: accepted.workspaceName, role: accepted.role },
    })
  } catch (error) {
    return workspaceError(c, error)
  }
})

// --- BYOK provider credentials (metadata only, never the key value) --------

app.get('/api/v1/workspaces/:workspaceId/ai-providers', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const credential = await getNvidiaProviderView(c.env.DB, workspace.id)
  return c.json({ credential, automationAvailable: false })
})

app.post('/api/v1/workspaces/:workspaceId/ai-providers/nvidia/confirm', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can manage provider setup.' }, 403)
  }
  const body = await c.req.json<Record<string, unknown>>().catch(() => null)
  // Never accept a provider key value. Only the confirmation action is valid.
  if (body && (typeof body.apiKey === 'string' || typeof body.key === 'string' || typeof body.secret === 'string')) {
    return c.json(
      { error: 'Do not send the API key to DiffGuard. Add it as a GitHub Actions secret instead.' },
      400,
    )
  }
  const credential = await confirmNvidiaSetup(c.env.DB, { workspaceId: workspace.id, userId: c.var.session.user.id })
  return c.json({ ok: true, credential })
})

app.post('/api/v1/workspaces/:workspaceId/ai-providers/nvidia/remove', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can manage provider setup.' }, 403)
  }
  const credential = await removeNvidiaSetup(c.env.DB, workspace.id)
  return c.json({ ok: true, credential })
})

app.get('/api/v1/workspaces/:workspaceId/repositories', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  // Connected repositories only. Disconnected and removed repositories stay in
  // D1 (with their review history) but are not part of the connected list.
  const rows = await c.env.DB.prepare(
    `SELECT r.*
     FROM repositories r
     JOIN github_installations i ON i.id = r.installation_id
     WHERE r.workspace_id = ? AND r.status = 'active'
       AND i.workspace_id = ? AND i.workspace_linked = 1 AND i.status <> 'removed'
     ORDER BY r.owner, r.name`,
  )
    .bind(workspace.id, workspace.id)
    .all<RepositoryRow>()
  const repositories = (rows.results ?? []).map((row) => mapRepository(row))
  return c.json({ repositories })
})

app.get('/api/v1/workspaces/:workspaceId/reviews', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const rawLimit = Number(c.req.query('limit') ?? '50')
  const reviews = await listWorkspaceReviews(c.env.DB, workspace.id, Number.isFinite(rawLimit) ? rawLimit : 50)
  return c.json({ reviews })
})

app.get('/api/v1/workspaces/:workspaceId/reviews/:reviewId', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const review = await getWorkspaceReview(c.env.DB, workspace.id, c.req.param('reviewId'))
  if (!review) return c.json({ error: 'Review not found.' }, 404)
  return c.json({ review })
})

app.get('/api/v1/workspaces/:workspaceId/overview', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const [overview, installations] = await Promise.all([
    getWorkspaceOverview(c.env.DB, workspace.id, { env: c.env, workspace }),
    listWorkspaceInstallations(c.env.DB, workspace.id),
  ])
  return c.json({
    ...overview,
    github: {
      appConfigured: githubAppConfigured(c.env),
      webhookConfigured: Boolean(c.env.GITHUB_WEBHOOK_SECRET),
      installations,
    },
  })
})

app.get('/api/v1/workspaces/:workspaceId/onboarding', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const onboarding = await getWorkspaceOnboarding(c.env.DB, workspace, c.env, c.var.session.user)
  return c.json({ onboarding })
})

function onboardingMutationError(c: Context<AppEnv>, result: Extract<OnboardingMutationResult, { ok: false }>) {
  if (result.code === 'not_found') return c.json({ error: result.message, code: result.code }, 404)
  if (result.code === 'invalid_step') return c.json({ error: result.message, code: result.code }, 400)
  return c.json({ error: result.message, code: result.code }, 409)
}

// Select the repository for the guided first-review journey. Only workspace
// owners and admins can change setup. The repository must belong to this
// workspace and still have GitHub App access.
app.post('/api/v1/workspaces/:workspaceId/onboarding/select-repository', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can change onboarding setup.' }, 403)
  }
  const body = await c.req.json<{ repositoryId?: unknown }>().catch(() => null)
  const repositoryId = typeof body?.repositoryId === 'string' ? body.repositoryId.trim() : ''
  if (!repositoryId) return c.json({ error: 'Choose a repository first.' }, 400)
  const result = await selectOnboardingRepository(c.env.DB, {
    workspaceId: workspace.id,
    repositoryId,
    userId: c.var.session.user.id,
  })
  if (!result.ok) return onboardingMutationError(c, result)
  const onboarding = await getWorkspaceOnboarding(c.env.DB, workspace, c.env, c.var.session.user)
  return c.json({ ok: true, onboarding })
})

// Confirm or revise a user-confirmed onboarding step (repository secrets or
// workflow). Never accept secret values: only the confirmation itself.
app.post('/api/v1/workspaces/:workspaceId/onboarding/steps/:stepKey/confirm', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can change onboarding setup.' }, 403)
  }
  const body = await c.req.json<Record<string, unknown>>().catch(() => null)
  if (
    body &&
    ['secret', 'apiKey', 'nvidiaApiKey', 'token', 'diffguardToken', 'value', 'key', 'password'].some(
      (key) => typeof body[key] === 'string',
    )
  ) {
    return c.json({ error: 'Do not send secret values to DiffGuard. Add them as GitHub Actions secrets instead.' }, 400)
  }
  const repositoryId = typeof body?.repositoryId === 'string' ? body.repositoryId.trim() : ''
  if (!repositoryId) return c.json({ error: 'Choose a repository first.' }, 400)
  const result = await setOnboardingConfirmation(c.env.DB, {
    workspaceId: workspace.id,
    repositoryId,
    stepKey: c.req.param('stepKey') ?? '',
    confirmed: body?.confirmed !== false,
    userId: c.var.session.user.id,
  })
  if (!result.ok) return onboardingMutationError(c, result)
  const onboarding = await getWorkspaceOnboarding(c.env.DB, workspace, c.env, c.var.session.user)
  return c.json({ ok: true, onboarding })
})

app.get('/api/v1/workspaces/:workspaceId/first-review', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const firstReview = await getWorkspaceFirstReview(c.env.DB, workspace.id)
  return c.json({ firstReview })
})

app.get('/api/v1/workspaces/:workspaceId/activity', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const activity = await getWorkspaceActivity(c.env.DB, workspace.id)
  return c.json({ activity })
})

app.get('/api/v1/workspaces/:workspaceId/autofix', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const rawLimit = Number(c.req.query('limit') ?? '50')
  const attempts = await listWorkspaceAutofixAttempts(
    c.env.DB,
    workspace.id,
    Number.isFinite(rawLimit) ? rawLimit : 50,
  )
  return c.json({ attempts })
})

app.get('/api/v1/workspaces/:workspaceId/verification', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const rawLimit = Number(c.req.query('limit') ?? '100')
  const runs = await listWorkspaceVerificationRuns(
    c.env.DB,
    workspace.id,
    Number.isFinite(rawLimit) ? rawLimit : 100,
  )
  return c.json({ runs })
})

app.get('/api/v1/workspaces/:workspaceId/findings', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const rows = await c.env.DB.prepare(
    `SELECT id, review_id, path, line, severity, confidence, title, rationale, status
     FROM findings
     WHERE workspace_id = ?
     ORDER BY created_at DESC`,
  )
    .bind(workspace.id)
    .all<{
      id: string
      review_id: string
      path: string
      line: number | null
      severity: string
      confidence: number
      title: string
      rationale: string
      status: string
    }>()
  const findings = (rows.results ?? []).map((row) => ({
    id: row.id,
    reviewId: row.review_id,
    path: row.path,
    line: row.line,
    severity: row.severity,
    confidence: row.confidence,
    title: row.title,
    rationale: row.rationale,
    status: row.status,
  }))
  return c.json({ findings })
})

// --- GitHub App installation, repository sync and webhooks -----------------

// Step 1: authenticated workspace owner or admin starts the install flow.
// The state is bound to the user, workspace and a browser cookie.
app.get('/api/v1/workspaces/:workspaceId/github/install/start', async (c) => {
  const returnTo = c.req.query('from') === 'onboarding' ? 'onboarding' : 'repositories'
  const returnPath = returnTo === 'onboarding' ? '/dashboard/onboarding' : '/dashboard/repositories'
  const session = await getSessionFromRequest(c)
  if (!session) {
    return c.redirect(`/login?next=${encodeURIComponent(returnPath)}`, 302)
  }
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), session.user.id)
  // 404 and 403 both redirect to the same generic error to avoid confirming
  // that a workspace exists to an outsider.
  if (!workspace) return c.redirect(`${returnPath}?github_app=forbidden`, 302)
  if (!canManageWorkspace(workspace.role)) {
    return c.redirect(`${returnPath}?github_app=owner_required`, 302)
  }
  const rl = await checkRateLimit(
    c.env.RL_SENSITIVE_MUTATION,
    `gh-inst:${session.user.id}`,
    'RL_SENSITIVE_MUTATION',
  )
  if (!rl.allowed) return rateLimitResponse(c, 'Too many GitHub installation requests. Try again shortly.')
  if (!githubAppConfigured(c.env)) {
    logMissingGithubApp('install start', c.env)
    return c.redirect(`${returnPath}?github_app=not_configured`, 302)
  }

  // GitHub's install page redirects to the configure page and drops the state
  // value when the App is already installed on the account. For a personal
  // workspace, check GitHub first and link the installation that belongs to
  // the signed-in user's own GitHub account. The installation is validated
  // with the GitHub App API before it is stored.
  if (workspace.type === 'personal' && workspace.role === 'owner') {
    let matchedInstallationId: number | null = null
    try {
      const login = session.user.githubLogin.toLowerCase()
      const installations = await listAppInstallations(c.env)
      const match = installations.find(
        (item) => item.account?.type === 'User' && item.account.login.toLowerCase() === login,
      )
      if (match) matchedInstallationId = match.id
    } catch {
      // Fall through to the normal GitHub install flow on any API error.
    }
    if (matchedInstallationId !== null) {
      const result = await associateInstallation(c.env, {
        workspaceId: workspace.id,
        installationId: matchedInstallationId,
      })
      if (result.ok) return c.redirect(`${returnPath}?github_app=installed`, 302)
      return c.redirect(`${returnPath}?github_app=${result.code}`, 302)
    }
  }

  const bindingToken = randomToken(32)
  const state = await createInstallState(c.env.DB, workspace.id, session.user.id, bindingToken, returnTo)
  setCookie(c, INSTALL_BINDING_COOKIE, bindingToken, installBindingCookieOptions(c.req.url))
  const installUrl = new URL(
    `https://github.com/apps/${encodeURIComponent(c.env.GITHUB_APP_SLUG!)}/installations/new`,
  )
  installUrl.searchParams.set('state', state)
  return c.redirect(installUrl.toString(), 302)
})

// Step 2: GitHub redirects back with installation_id, setup_action and state.
// Nothing from the query string is trusted until the state, the browser
// binding and the GitHub App API all confirm the installation.
app.get('/api/v1/github/setup', async (c) => {
  const clearBinding = () =>
    deleteCookie(c, INSTALL_BINDING_COOKIE, {
      path: INSTALL_BINDING_PATH,
      httpOnly: true,
      secure: isSecureRequest(c.req.url),
      sameSite: 'Lax',
    })
  const fail = (code: string, returnTo?: 'repositories' | 'onboarding') => {
    clearBinding()
    const base = returnTo === 'onboarding' ? '/dashboard/onboarding' : '/dashboard/repositories'
    return c.redirect(`${base}?github_app=${code}`, 302)
  }

  const session = await getSessionFromRequest(c)
  if (!session) {
    return c.redirect(`/login?next=${encodeURIComponent('/dashboard/repositories')}`, 302)
  }
  const rl = await checkRateLimit(
    c.env.RL_SENSITIVE_MUTATION,
    `gh-inst:${session.user.id}`,
    'RL_SENSITIVE_MUTATION',
  )
  if (!rl.allowed) return rateLimitResponse(c, 'Too many GitHub installation requests. Try again shortly.')
  if (!githubAppConfigured(c.env)) {
    logMissingGithubApp('setup', c.env)
    return fail('not_configured')
  }

  const url = new URL(c.req.url)
  const state = url.searchParams.get('state') ?? ''
  const bindingToken = getCookie(c, INSTALL_BINDING_COOKIE) ?? ''
  const saved = await consumeInstallState(c.env.DB, state, bindingToken)
  if (!saved) return fail('invalid_state')
  const returnTo = saved.returnTo
  if (saved.userId !== session.user.id) return fail('forbidden', returnTo)
  const workspace = await getWorkspaceMembership(c.env.DB, saved.workspaceId, session.user.id)
  if (!workspace || !canManageWorkspace(workspace.role)) return fail('forbidden', returnTo)

  const setupAction = url.searchParams.get('setup_action') ?? ''
  if (setupAction === 'request') return fail('request_pending', returnTo)
  if (setupAction !== 'install' && setupAction !== 'update') return fail('invalid_request', returnTo)

  const installationParam = url.searchParams.get('installation_id') ?? ''
  if (!/^[0-9]{1,15}$/.test(installationParam)) return fail('invalid_installation', returnTo)
  const installationId = Number(installationParam)
  if (!Number.isSafeInteger(installationId) || installationId <= 0) return fail('invalid_installation', returnTo)

  const result = await associateInstallation(c.env, { workspaceId: workspace.id, installationId })
  if (!result.ok) return fail(result.code, returnTo)
  clearBinding()
  const base = returnTo === 'onboarding' ? '/dashboard/onboarding' : '/dashboard/repositories'
  return c.redirect(`${base}?github_app=installed`, 302)
})

app.get('/api/v1/workspaces/:workspaceId/github/installation', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const installations = await listWorkspaceInstallations(c.env.DB, workspace.id)
  return c.json({
    appConfigured: githubAppConfigured(c.env),
    webhookConfigured: Boolean(c.env.GITHUB_WEBHOOK_SECRET),
    installations,
  })
})

app.post('/api/v1/workspaces/:workspaceId/installations/:installationId/sync', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can manage repositories.' }, 403)
  }
  if (!githubAppConfigured(c.env)) {
    logMissingGithubApp('sync', c.env)
    return c.json({ error: 'GitHub App is not set up on this server yet.' }, 503)
  }
  const installation = await c.env.DB.prepare(
    'SELECT * FROM github_installations WHERE id = ? AND workspace_id = ?',
  )
    .bind(c.req.param('installationId'), workspace.id)
    .first<import('./installations').InstallationRow>()
  if (!installation) return c.json({ error: 'Installation not found.' }, 404)
  if (installation.status === 'removed') {
    return c.json({ error: 'This installation was removed in GitHub.' }, 409)
  }
  if (installation.workspace_linked !== 1) {
    return c.json({ error: 'This installation is disconnected from this workspace. Link it again first.' }, 409)
  }
  if (installation.status === 'suspended') {
    return c.json({ error: 'This installation is suspended in GitHub.' }, 409)
  }
  try {
    const sync = await syncInstallation(c.env, installation)
    return c.json({ ok: true, sync })
  } catch (error) {
    if (error instanceof GithubAppError && error.code === 'not_found') {
      await markInstallationUnavailable(c.env.DB, workspace.id, installation.id)
      return c.json({ error: 'GitHub no longer has this installation.' }, 409)
    }
    await setInstallationSyncFailed(
      c.env.DB,
      installation.id,
      'Repository synchronization failed. Try again.',
    )
    return c.json({ error: 'Repository synchronization failed. Try again.' }, 502)
  }
})

// Disconnect the GitHub App from this workspace. This does not uninstall the
// App in GitHub. The GitHub App stays installed until the user uninstalls it
// on the installation settings page.
app.post('/api/v1/workspaces/:workspaceId/installations/:installationId/disconnect', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can manage repositories.' }, 403)
  }
  const result = await disconnectInstallation(c.env, {
    workspaceId: workspace.id,
    installationId: c.req.param('installationId'),
  })
  if (!result.ok) return c.json({ error: 'Installation not found.' }, 404)
  return c.json({ ok: true })
})

function repositoryConnectionHandler(action: 'connect' | 'disconnect') {
  return async (c: Context<AppEnv>) => {
    const workspaceId = c.req.param('workspaceId') ?? ''
    const repositoryId = c.req.param('repositoryId') ?? ''
    const workspace = await getWorkspaceMembership(c.env.DB, workspaceId, c.var.session.user.id)
    if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
    if (!canManageWorkspace(workspace.role)) {
      return c.json({ error: 'Only workspace owners and admins can manage repositories.' }, 403)
    }
    const result = await changeRepositoryConnection(c.env, {
      workspaceId: workspace.id,
      repositoryId,
      action,
    })
    if (!result.ok) {
      if (result.code === 'not_found') return c.json({ error: 'Repository not found.' }, 404)
      if (result.code === 'installation_removed') {
        return c.json({ error: 'This installation was removed in GitHub.' }, 409)
      }
      if (result.code === 'installation_unlinked') {
        return c.json({ error: 'This installation is disconnected from this workspace. Link it again first.' }, 409)
      }
      if (result.code === 'installation_inactive') {
        return c.json({ error: 'This installation is suspended in GitHub.' }, 409)
      }
      return c.json({ error: 'Select this repository in the GitHub App installation first, then sync.' }, 409)
    }
    return c.json({ ok: true, repository: result.repository })
  }
}

app.post(
  '/api/v1/workspaces/:workspaceId/repositories/:repositoryId/connect',
  requireAuth,
  repositoryConnectionHandler('connect'),
)
app.post(
  '/api/v1/workspaces/:workspaceId/repositories/:repositoryId/disconnect',
  requireAuth,
  repositoryConnectionHandler('disconnect'),
)

// Repository-scoped Action credential management. Only workspace owners and
// admins can create, rotate or revoke a credential. The secret is generated in
// the browser and sent once in the request; the server returns metadata only.
// No endpoint ever returns the plaintext credential.
app.get('/api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  const repositoryId = c.req.param('repositoryId')
  const repository = await c.env.DB.prepare('SELECT id FROM repositories WHERE id = ? AND workspace_id = ?')
    .bind(repositoryId, workspace.id)
    .first<{ id: string }>()
  if (!repository) return c.json({ error: 'Repository not found.' }, 404)
  const state = await getActionCredentialState(c.env.DB, workspace.id, repositoryId)
  return c.json({ credential: state.active, revokedCount: state.revokedCount })
})

app.post('/api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential', requireAuth, async (c) => {
  const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
  if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
  if (!canManageWorkspace(workspace.role)) {
    return c.json({ error: 'Only workspace owners and admins can manage Action credentials.' }, 403)
  }
  const rl = await checkRateLimit(
    c.env.RL_SENSITIVE_MUTATION,
    `cred:${c.var.session.user.id}:${workspace.id}`,
    'RL_SENSITIVE_MUTATION',
  )
  if (!rl.allowed) return rateLimitResponse(c, 'Too many credential requests. Try again shortly.')
  const body = await c.req.json<{ secret?: unknown }>().catch(() => null)
  const secret = typeof body?.secret === 'string' ? body.secret : ''
  try {
    const state = await createOrRotateActionCredential(c.env, {
      workspaceId: workspace.id,
      repositoryId: c.req.param('repositoryId'),
      userId: c.var.session.user.id,
      secret,
    })
    return c.json({ ok: true, credential: state.active, revokedCount: state.revokedCount }, 201)
  } catch (error) {
    if (error instanceof ActionCredentialError) {
      return c.json({ error: error.message }, error.status as 400 | 404 | 409 | 503)
    }
    throw error
  }
})

app.post(
  '/api/v1/workspaces/:workspaceId/repositories/:repositoryId/action-credential/revoke',
  requireAuth,
  async (c) => {
    const workspace = await getWorkspaceMembership(c.env.DB, c.req.param('workspaceId'), c.var.session.user.id)
    if (!workspace) return c.json({ error: 'Workspace not found.' }, 404)
    if (!canManageWorkspace(workspace.role)) {
      return c.json({ error: 'Only workspace owners and admins can manage Action credentials.' }, 403)
    }
    const rl = await checkRateLimit(
      c.env.RL_SENSITIVE_MUTATION,
      `cred:${c.var.session.user.id}:${workspace.id}`,
      'RL_SENSITIVE_MUTATION',
    )
    if (!rl.allowed) return rateLimitResponse(c, 'Too many credential requests. Try again shortly.')
    try {
      const state = await revokeActionCredential(c.env, {
        workspaceId: workspace.id,
        repositoryId: c.req.param('repositoryId'),
      })
      return c.json({ ok: true, credential: state.active, revokedCount: state.revokedCount })
    } catch (error) {
      if (error instanceof ActionCredentialError) {
        return c.json({ error: error.message }, error.status as 404)
      }
      throw error
    }
  },
)

// GitHub webhook endpoint. The signature is checked against the raw body
// before the payload is parsed. Deliveries are deduplicated by X-GitHub-Delivery.
app.post('/api/v1/webhooks/github', async (c) => {
  const webhookSecret = c.env.GITHUB_WEBHOOK_SECRET
  if (!webhookSecret) {
    console.warn('[github-app] webhook: GitHub App webhook is not configured', githubAppDiagnostics(c.env))
    return c.json({ error: 'Webhook is not configured.' }, 503)
  }
  const signatureHeader = c.req.header('x-hub-signature-256')
  const event = c.req.header('x-github-event') ?? ''
  const deliveryId = c.req.header('x-github-delivery') ?? ''
  const rawBody = await c.req.text()

  const valid = await verifyWebhookSignature(webhookSecret, rawBody, signatureHeader)
  if (!valid) {
    const rl = await checkRateLimit(
      c.env.RL_WEBHOOK_INVALID,
      await hashedIpKey('wh-bad', c.req.raw.headers),
      'RL_WEBHOOK_INVALID',
    )
    if (!rl.allowed) return rateLimitResponse(c, 'Too many invalid webhook requests.')
    return c.json({ error: 'Invalid signature.' }, 401)
  }
  if (!deliveryId || !event) return c.json({ error: 'Missing webhook headers.' }, 400)
  if (deliveryId.length > 200) return c.json({ error: 'Delivery id is too long.' }, 400)

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return c.json({ error: 'Invalid JSON payload.' }, 400)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return c.json({ error: 'Invalid JSON payload.' }, 400)
  }

  const receivedAt = new Date().toISOString()
  const inserted = await c.env.DB.prepare(
    'INSERT OR IGNORE INTO webhook_deliveries (delivery_id, event, received_at) VALUES (?, ?, ?)',
  )
    .bind(deliveryId, event, receivedAt)
    .run()
  if ((inserted.meta?.changes ?? 0) === 0) {
    return c.json({ ok: true, duplicate: true })
  }

  try {
    let ignored = false
    if (event === 'ping') {
      // Health check from GitHub. Nothing to update.
    } else if (event === 'installation') {
      await handleInstallationEvent(c.env.DB, payload)
    } else if (event === 'installation_repositories') {
      await handleInstallationRepositoriesEvent(c.env.DB, payload)
    } else if (event === 'workflow_run') {
      const result = await handleWorkflowRunEvent(c.env.DB, payload)
      ignored = result.ignored
    } else {
      ignored = true
    }
    await c.env.DB.prepare('UPDATE webhook_deliveries SET processed_at = ? WHERE delivery_id = ?')
      .bind(new Date().toISOString(), deliveryId)
      .run()
    return c.json({ ok: true, ignored })
  } catch {
    // Remove the delivery row so a GitHub retry can process the event again.
    await c.env.DB.prepare('DELETE FROM webhook_deliveries WHERE delivery_id = ?').bind(deliveryId).run().catch(() => {})
    return c.json({ error: 'Webhook could not be processed.' }, 500)
  }
})

// AI Code Reviewer Action result ingestion. The Action signs the raw body with
// its repository-scoped credential. No session cookie is used here.
app.post('/api/v1/action/results', async (c) => {
  const rawBody = await c.req.text()
  const result = await handleActionIngest(c.env, rawBody, c.req.raw.headers)
  if (result.status === 429) c.header('Retry-After', String(RATE_LIMIT_PERIOD_SECONDS))
  return c.json(result.body, result.status as 200 | 400 | 401 | 404 | 409 | 429 | 500 | 503)
})

// Signed Auto-Fix lifecycle reports. Same repository credential and HMAC
// authentication as review results. Reports attach to an existing review.
app.post('/api/v1/action/autofix', async (c) => {
  const rawBody = await c.req.text()
  const result = await handleAutofixIngest(c.env, rawBody, c.req.raw.headers)
  if (result.status === 429) c.header('Retry-After', String(RATE_LIMIT_PERIOD_SECONDS))
  return c.json(result.body, result.status as 200 | 400 | 401 | 404 | 409 | 429 | 500 | 503)
})

app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))

app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw))

export default app
