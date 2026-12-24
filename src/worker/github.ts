// GitHub OAuth (sign-in only). This file never talks to the GitHub App API.
// The client secret and the GitHub access token stay on the server: the token
// is used for the two GitHub API calls below and is never stored or returned.

export type GithubProfile = {
  id: number
  login: string
  name: string
  email: string | null
  avatarUrl: string | null
}

const USER_AGENT = 'DiffGuard'

export async function exchangeCodeForToken(params: {
  code: string
  clientId: string
  clientSecret: string
  redirectUri: string
}): Promise<string> {
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      redirect_uri: params.redirectUri,
    }),
  })
  const body = (await response.json().catch(() => null)) as { access_token?: unknown; error?: unknown } | null
  if (!response.ok || typeof body?.access_token !== 'string' || body.access_token.length === 0 || body.error) {
    throw new Error('GitHub token exchange failed.')
  }
  return body.access_token
}

async function fetchPrimaryEmail(accessToken: string): Promise<string | null> {
  try {
    const response = await fetch('https://api.github.com/user/emails', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': USER_AGENT,
      },
    })
    if (!response.ok) return null
    const emails = (await response.json()) as Array<{ email?: unknown; primary?: unknown; verified?: unknown }>
    if (!Array.isArray(emails)) return null
    const verified = emails.filter((item) => item.verified === true && typeof item.email === 'string')
    const primary = verified.find((item) => item.primary === true) ?? verified[0]
    return primary && typeof primary.email === 'string' ? primary.email : null
  } catch {
    return null
  }
}

export async function fetchGithubProfile(accessToken: string): Promise<GithubProfile> {
  const response = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': USER_AGENT,
    },
  })
  if (!response.ok) throw new Error('GitHub user request failed.')
  const user = (await response.json().catch(() => null)) as {
    id?: unknown
    login?: unknown
    name?: unknown
    email?: unknown
    avatar_url?: unknown
  } | null
  if (!user || typeof user.id !== 'number' || typeof user.login !== 'string' || user.login.length === 0) {
    throw new Error('GitHub user response is invalid.')
  }

  let email = typeof user.email === 'string' && user.email.length > 0 ? user.email : null
  if (!email) email = await fetchPrimaryEmail(accessToken)

  const name = typeof user.name === 'string' && user.name.trim().length > 0 ? user.name.trim() : user.login
  const avatarUrl = typeof user.avatar_url === 'string' && user.avatar_url.length > 0 ? user.avatar_url : null

  return { id: user.id, login: user.login, name, email, avatarUrl }
}
