// BYOK provider key metadata. DiffGuard never receives, stores or returns the
// NVIDIA API key value. The key stays in the repository's GitHub Actions
// secrets as NVIDIA_API_KEY. These functions store only the confirmation
// metadata: provider, secret name, status, who confirmed it and when.
//
// Automated secret creation is not implemented: the GitHub App requests only
// Metadata (read) and Actions (read), which cannot write repository secrets.

export const NVIDIA_PROVIDER = 'nvidia'
export const NVIDIA_SECRET_NAME = 'NVIDIA_API_KEY'

export type ProviderStatus = 'not_configured' | 'active' | 'removed'

export type ProviderCredentialView = {
  provider: 'nvidia'
  label: string
  secretName: string
  status: ProviderStatus
  confirmedAt: string | null
  confirmedBy: string | null
  confirmedByLogin: string | null
  // True only when the user confirmed they added the secret. DiffGuard cannot
  // read repository secrets, so this is never independent verification.
  userConfirmed: boolean
  verificationNote: string
}

type ProviderRow = {
  id: string
  workspace_id: string
  provider: string
  secret_ref: string
  secret_name: string | null
  status: string
  confirmed_by: string | null
  confirmed_at: string | null
  created_at: string
  updated_at: string
}

const VERIFICATION_NOTE =
  'Confirmed by a workspace member. DiffGuard cannot read your GitHub secrets, so this confirmation is not independently verified.'

async function latestRow(db: D1Database, workspaceId: string): Promise<ProviderRow | null> {
  return (await db
    .prepare(
      `SELECT * FROM provider_credentials
       WHERE workspace_id = ? AND provider = ? AND secret_ref = ?
       ORDER BY updated_at DESC, created_at DESC LIMIT 1`,
    )
    .bind(workspaceId, NVIDIA_PROVIDER, NVIDIA_SECRET_NAME)
    .first<ProviderRow>()) ?? null
}

async function mapRow(db: D1Database, row: ProviderRow | null): Promise<ProviderCredentialView> {
  if (!row) {
    return {
      provider: 'nvidia',
      label: 'NVIDIA API key',
      secretName: NVIDIA_SECRET_NAME,
      status: 'not_configured',
      confirmedAt: null,
      confirmedBy: null,
      confirmedByLogin: null,
      userConfirmed: false,
      verificationNote: VERIFICATION_NOTE,
    }
  }
  const status: ProviderStatus =
    row.status === 'active' ? 'active' : row.status === 'removed' ? 'removed' : 'not_configured'
  let login: string | null = null
  if (row.confirmed_by) {
    const user = await db
      .prepare('SELECT github_login FROM users WHERE id = ?')
      .bind(row.confirmed_by)
      .first<{ github_login: string }>()
    login = user?.github_login ?? null
  }
  return {
    provider: 'nvidia',
    label: 'NVIDIA API key',
    secretName: row.secret_name ?? NVIDIA_SECRET_NAME,
    status,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    confirmedByLogin: login,
    userConfirmed: status === 'active' && row.confirmed_at !== null,
    verificationNote: VERIFICATION_NOTE,
  }
}

export async function getNvidiaProviderView(db: D1Database, workspaceId: string): Promise<ProviderCredentialView> {
  return mapRow(db, await latestRow(db, workspaceId))
}

// Create or replace the confirmation. The request never carries a key value.
export async function confirmNvidiaSetup(
  db: D1Database,
  params: { workspaceId: string; userId: string },
): Promise<ProviderCredentialView> {
  const now = new Date().toISOString()
  const existing = await latestRow(db, params.workspaceId)
  if (existing) {
    await db
      .prepare(
        `UPDATE provider_credentials
         SET status = 'active', secret_name = ?, secret_ref = ?, confirmed_by = ?, confirmed_at = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(NVIDIA_SECRET_NAME, NVIDIA_SECRET_NAME, params.userId, now, now, existing.id, params.workspaceId)
      .run()
  } else {
    await db
      .prepare(
        `INSERT INTO provider_credentials
           (id, workspace_id, provider, secret_ref, secret_name, status, confirmed_by, confirmed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        params.workspaceId,
        NVIDIA_PROVIDER,
        NVIDIA_SECRET_NAME,
        NVIDIA_SECRET_NAME,
        params.userId,
        now,
        now,
        now,
      )
      .run()
  }
  return getNvidiaProviderView(db, params.workspaceId)
}

export async function removeNvidiaSetup(db: D1Database, workspaceId: string): Promise<ProviderCredentialView> {
  const now = new Date().toISOString()
  const existing = await latestRow(db, workspaceId)
  if (existing) {
    await db
      .prepare("UPDATE provider_credentials SET status = 'removed', updated_at = ? WHERE id = ? AND workspace_id = ?")
      .bind(now, existing.id, workspaceId)
      .run()
  }
  return getNvidiaProviderView(db, workspaceId)
}
