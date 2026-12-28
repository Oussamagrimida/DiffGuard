// Worker bindings and request context types. Secrets are optional: a route
// that needs a missing secret returns a clear error or redirect instead of
// crashing.

export type Env = {
  ASSETS: Fetcher
  DB: D1Database
  // GitHub OAuth app (sign-in). Separate from the GitHub App below.
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  // Optional override for the OAuth callback URL. Defaults to the request
  // origin plus /api/v1/auth/github/callback.
  GITHUB_OAUTH_REDIRECT_URI?: string
  // GitHub App (installations, repository sync, webhooks). Separate from the
  // OAuth app above. All values stay server-side.
  GITHUB_APP_ID?: string
  GITHUB_APP_PRIVATE_KEY?: string
  // App slug from the GitHub App settings; used to build the install URL.
  GITHUB_APP_SLUG?: string
  GITHUB_WEBHOOK_SECRET?: string
  // Shared secret for the AI Code Reviewer GitHub Action ingestion route.
  // Used as the HMAC key and never sent to the browser.
  ACTION_RESULT_TOKEN?: string
  // Cloudflare Workers native Rate Limiting bindings (approximate, per-PoP).
  RL_WEBHOOK_INVALID?: RateLimit
  RL_ACTION_ABUSE?: RateLimit
  RL_ACTION_VERIFIED?: RateLimit
  RL_INVITE_TOKEN?: RateLimit
  RL_SENSITIVE_MUTATION?: RateLimit
}

export type SessionUser = {
  id: string
  githubLogin: string
  name: string
  email: string | null
  avatarUrl: string | null
}

export type WorkspaceRole = 'owner' | 'admin' | 'member'

export type WorkspaceMembership = {
  id: string
  name: string
  type: 'personal' | 'organization'
  role: WorkspaceRole
}

export type SessionContext = {
  tokenHash: string
  createdAt: string
  user: SessionUser
  workspace: WorkspaceMembership
}

export type AppEnv = {
  Bindings: Env
  Variables: { session: SessionContext }
}
