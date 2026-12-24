// GitHub App installations, repository synchronization and webhook updates.
//
// Workspace association happens only through the setup callback: the state is
// single-use, bound to the signed-in user, the workspace and a browser cookie,
// and the installation is validated with GitHub's App API before any row is
// written. Webhooks are trusted after signature verification, but they only
// update installations that are already associated.

import {
  getActiveCredentialMetadataForRepositories,
  type ActionCredentialMetadata,
} from './actionCredentials'
import { isSecureRequest, randomToken, sha256Hex, timingSafeEqual } from './auth'
import {
  GithubAppError,
  fetchInstallation,
  listInstallationRepositories,
  type GithubInstallation,
} from './githubApp'
import type { Env } from './types'

export const INSTALL_BINDING_COOKIE = 'dg_install_bind'
export const INSTALL_BINDING_PATH = '/api/v1/github'
export const INSTALL_STATE_TTL_SECONDS = 60 * 10

export type InstallationStatus = 'active' | 'suspended' | 'removed'
export type RepositoryStatus = 'active' | 'disconnected' | 'removed'

export type InstallationRow = {
  id: string
  workspace_id: string
  installation_id: number
  status: InstallationStatus
  account_id: number | null
  account_login: string | null
  account_type: string | null
  repository_selection: string | null
  last_synced_at: string | null
  suspended_at: string | null
  created_at: string
  updated_at: string
}

export type RepositoryRow = {
  id: string
  workspace_id: string
  installation_id: string
  github_id: number
  owner: string
  name: string
  default_branch: string | null
  private: number
  status: RepositoryStatus
  autofix_enabled: number
  created_at: string
}

export type SyncSummary = {
  total: number
  active: number
  disconnected: number
  removed: number
  skipped: number
}

export type RepositorySetupState = {
  connected: boolean
  credentialConfigured: boolean
  // workflowConfigured means the Action has reported at least one workflow run
  // for this repository. DiffGuard does not read the workflow file itself.
  workflowConfigured: boolean
  firstReviewReceived: boolean
  workflowRunCount: number
  reviewCount: number
  completedReviewCount: number
}

export type RepositoryActivityCounts = {
  workflowRunCount: number
  reviewCount: number
  completedReviewCount: number
}

export type ApiRepository = {
  id: string
  githubId: number
  owner: string
  name: string
  defaultBranch: string | null
  private: boolean
  status: RepositoryStatus
  autofixEnabled: boolean
  actionCredential: ActionCredentialMetadata | null
  setup: RepositorySetupState
  links: {
    github: string
    actions: string
    settings: string
    workflowSecrets: string
  }
}

export type ApiInstallation = {
  id: string
  installationId: number
  status: InstallationStatus
  accountLogin: string | null
  accountType: string | null
  repositorySelection: string | null
  lastSyncedAt: string | null
  suspendedAt: string | null
  createdAt: string
  updatedAt: string
  repositories: ApiRepository[]
}

export function installBindingCookieOptions(url: string) {
  return {
    httpOnly: true,
    secure: isSecureRequest(url),
    sameSite: 'Lax' as const,
    path: INSTALL_BINDING_PATH,
    maxAge: INSTALL_STATE_TTL_SECONDS,
  }
}

export function canManageWorkspace(role: string): boolean {
  return role === 'owner' || role === 'admin'
}

export function mapRepository(
  row: RepositoryRow,
  actionCredential: ActionCredentialMetadata | null = null,
  counts: RepositoryActivityCounts | null = null,
): ApiRepository {
  const fullName = `${row.owner}/${row.name}`
  const workflowRunCount = counts?.workflowRunCount ?? 0
  const reviewCount = counts?.reviewCount ?? 0
  return {
    id: row.id,
    githubId: row.github_id,
    owner: row.owner,
    name: row.name,
    defaultBranch: row.default_branch,
    private: row.private === 1,
    status: row.status,
    autofixEnabled: row.autofix_enabled === 1,
    actionCredential,
    setup: {
      connected: row.status === 'active',
      credentialConfigured: actionCredential !== null,
      workflowConfigured: workflowRunCount > 0,
      firstReviewReceived: reviewCount > 0,
      workflowRunCount,
      reviewCount,
      completedReviewCount: counts?.completedReviewCount ?? 0,
    },
    links: {
      github: `https://github.com/${fullName}`,
      actions: `https://github.com/${fullName}/actions`,
      settings: `https://github.com/${fullName}/settings`,
      workflowSecrets: `https://github.com/${fullName}/settings/secrets/actions`,
    },
  }
}

// Counts of Action-reported workflow runs and reviews per repository. Used to
// show workflow and first-review states separately from connection state.
export async function getRepositoryActivityCounts(
  db: D1Database,
  workspaceId: string,
): Promise<Map<string, RepositoryActivityCounts>> {
  const map = new Map<string, RepositoryActivityCounts>()
  const reviewRows = await db
    .prepare(
      `SELECT pr.repository_id AS repository_id,
              COUNT(*) AS review_count,
              SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
       FROM reviews r
       JOIN pull_requests pr ON pr.id = r.pull_request_id
       WHERE r.workspace_id = ?
       GROUP BY pr.repository_id`,
    )
    .bind(workspaceId)
    .all<{ repository_id: string; review_count: number | string; completed_count: number | string }>()
  for (const row of reviewRows.results ?? []) {
    map.set(row.repository_id, {
      workflowRunCount: 0,
      reviewCount: Number(row.review_count) || 0,
      completedReviewCount: Number(row.completed_count) || 0,
    })
  }
  const runRows = await db
    .prepare(
      `SELECT pr.repository_id AS repository_id, COUNT(*) AS run_count
       FROM workflow_runs wr
       JOIN pull_requests pr ON pr.id = wr.pull_request_id
       WHERE wr.workspace_id = ?
       GROUP BY pr.repository_id`,
    )
    .bind(workspaceId)
    .all<{ repository_id: string; run_count: number | string }>()
  for (const row of runRows.results ?? []) {
    const existing = map.get(row.repository_id) ?? {
      workflowRunCount: 0,
      reviewCount: 0,
      completedReviewCount: 0,
    }
    existing.workflowRunCount = Number(row.run_count) || 0
    map.set(row.repository_id, existing)
  }
  return map
}

export async function createInstallState(
  db: D1Database,
  workspaceId: string,
  userId: string,
  bindingToken: string,
): Promise<string> {
  const state = randomToken(32)
  const stateHash = await sha256Hex(state)
  const browserHash = await sha256Hex(bindingToken)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + INSTALL_STATE_TTL_SECONDS * 1000).toISOString()
  await db.batch([
    db.prepare('DELETE FROM github_install_states WHERE expires_at <= ?').bind(now.toISOString()),
    db
      .prepare(
        'INSERT INTO github_install_states (state_hash, browser_hash, workspace_id, user_id, expires_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(stateHash, browserHash, workspaceId, userId, expiresAt),
  ])
  return state
}

export async function consumeInstallState(
  db: D1Database,
  state: string,
  bindingToken: string,
): Promise<{ workspaceId: string; userId: string } | null> {
  if (!state) return null
  const stateHash = await sha256Hex(state)
  const row = await db
    .prepare(
      'SELECT state_hash, browser_hash, workspace_id, user_id, expires_at FROM github_install_states WHERE state_hash = ?',
    )
    .bind(stateHash)
    .first<{
      state_hash: string
      browser_hash: string
      workspace_id: string
      user_id: string
      expires_at: string
    }>()
  // Single use: remove the state on first presentation, valid or not.
  await db.prepare('DELETE FROM github_install_states WHERE state_hash = ?').bind(stateHash).run()
  if (!row || !bindingToken) return null
  if (row.expires_at <= new Date().toISOString()) return null
  const browserHash = await sha256Hex(bindingToken)
  if (!timingSafeEqual(row.browser_hash, browserHash)) return null
  return { workspaceId: row.workspace_id, userId: row.user_id }
}

async function getInstallationById(db: D1Database, id: string): Promise<InstallationRow | null> {
  return (
    (await db.prepare('SELECT * FROM github_installations WHERE id = ?').bind(id).first<InstallationRow>()) ?? null
  )
}

export async function getWorkspaceInstallationRow(
  db: D1Database,
  workspaceId: string,
  installationRowId: string,
): Promise<InstallationRow | null> {
  const row = await db
    .prepare('SELECT * FROM github_installations WHERE id = ? AND workspace_id = ?')
    .bind(installationRowId, workspaceId)
    .first<InstallationRow>()
  return row ?? null
}

async function findRepositoriesByGithubIds(db: D1Database, ids: number[]): Promise<Map<number, RepositoryRow>> {
  const map = new Map<number, RepositoryRow>()
  for (let index = 0; index < ids.length; index += 40) {
    const chunk = ids.slice(index, index + 40)
    const placeholders = chunk.map(() => '?').join(', ')
    const rows = await db
      .prepare(`SELECT * FROM repositories WHERE github_id IN (${placeholders})`)
      .bind(...chunk)
      .all<RepositoryRow>()
    for (const row of rows.results ?? []) map.set(row.github_id, row)
  }
  return map
}

async function runStatements(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let index = 0; index < statements.length; index += 40) {
    await db.batch(statements.slice(index, index + 40))
  }
}

async function countRepositoryStatuses(
  db: D1Database,
  installationId: string,
): Promise<{ active: number; disconnected: number; removed: number }> {
  const rows = await db
    .prepare('SELECT status, COUNT(*) AS count FROM repositories WHERE installation_id = ? GROUP BY status')
    .bind(installationId)
    .all<{ status: string; count: number }>()
  const counts = { active: 0, disconnected: 0, removed: 0 }
  for (const row of rows.results ?? []) {
    if (row.status === 'active' || row.status === 'disconnected' || row.status === 'removed') {
      counts[row.status] = Number(row.count) || 0
    }
  }
  return counts
}

// Fetch the repositories that GitHub currently exposes to the installation
// and upsert them. Repositories owned by another workspace or installation
// are never reassigned. A user-disconnected repository stays disconnected on
// later syncs; repositories no longer selected become removed.
export async function syncInstallation(env: Env, installation: InstallationRow): Promise<SyncSummary> {
  const remoteRepositories = await listInstallationRepositories(env, installation.installation_id)
  const db = env.DB
  const ownRows = await db
    .prepare('SELECT * FROM repositories WHERE installation_id = ?')
    .bind(installation.id)
    .all<RepositoryRow>()
  const existingByGithub = await findRepositoriesByGithubIds(
    db,
    remoteRepositories.map((repo) => repo.id),
  )
  const statements: D1PreparedStatement[] = []
  const seen = new Set<number>()
  let skipped = 0

  for (const repo of remoteRepositories) {
    if (seen.has(repo.id)) continue
    seen.add(repo.id)
    const existing = existingByGithub.get(repo.id)
    if (
      existing &&
      (existing.installation_id !== installation.id || existing.workspace_id !== installation.workspace_id)
    ) {
      // Another workspace already owns this repository record. Do not move it.
      skipped += 1
      continue
    }
    if (existing) {
      const nextStatus: RepositoryStatus = existing.status === 'disconnected' ? 'disconnected' : 'active'
      statements.push(
        db
          .prepare(
            'UPDATE repositories SET owner = ?, name = ?, default_branch = ?, private = ?, status = ? WHERE id = ?',
          )
          .bind(repo.owner, repo.name, repo.defaultBranch, repo.private ? 1 : 0, nextStatus, existing.id),
      )
    } else {
      statements.push(
        db
          .prepare(
            `INSERT INTO repositories
               (id, workspace_id, installation_id, github_id, owner, name, default_branch, private, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
             ON CONFLICT(github_id) DO NOTHING`,
          )
          .bind(
            crypto.randomUUID(),
            installation.workspace_id,
            installation.id,
            repo.id,
            repo.owner,
            repo.name,
            repo.defaultBranch,
            repo.private ? 1 : 0,
          ),
      )
    }
  }

  for (const row of ownRows.results ?? []) {
    if (!seen.has(row.github_id) && row.status !== 'removed') {
      statements.push(db.prepare("UPDATE repositories SET status = 'removed' WHERE id = ?").bind(row.id))
    }
  }

  const now = new Date().toISOString()
  statements.push(
    db
      .prepare('UPDATE github_installations SET last_synced_at = ?, updated_at = ? WHERE id = ?')
      .bind(now, now, installation.id),
  )
  await runStatements(db, statements)

  const counts = await countRepositoryStatuses(db, installation.id)
  return {
    total: counts.active + counts.disconnected,
    active: counts.active,
    disconnected: counts.disconnected,
    removed: counts.removed,
    skipped,
  }
}

export type AssociateResult =
  | { ok: true; installation: InstallationRow; sync: SyncSummary }
  | {
      ok: false
      code: 'already_linked' | 'invalid_installation' | 'github_error' | 'sync_failed'
      installation?: InstallationRow
    }

export async function associateInstallation(
  env: Env,
  params: { workspaceId: string; installationId: number },
): Promise<AssociateResult> {
  const db = env.DB
  let remote: GithubInstallation
  try {
    remote = await fetchInstallation(env, params.installationId)
  } catch (error) {
    if (error instanceof GithubAppError && error.code === 'not_found') {
      return { ok: false, code: 'invalid_installation' }
    }
    return { ok: false, code: 'github_error' }
  }

  const existing = await db
    .prepare('SELECT * FROM github_installations WHERE installation_id = ?')
    .bind(params.installationId)
    .first<InstallationRow>()
  if (existing && existing.workspace_id !== params.workspaceId) {
    return { ok: false, code: 'already_linked' }
  }

  const now = new Date().toISOString()
  const status: InstallationStatus = remote.suspendedAt ? 'suspended' : 'active'
  const rowId = existing?.id ?? crypto.randomUUID()
  const accountId = remote.account?.id ?? null
  const accountLogin = remote.account?.login ?? null
  const accountType = remote.account?.type ?? null

  if (existing) {
    await db
      .prepare(
        `UPDATE github_installations
         SET status = ?, account_id = ?, account_login = ?, account_type = ?,
             repository_selection = ?, suspended_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        status,
        accountId,
        accountLogin,
        accountType,
        remote.repositorySelection,
        remote.suspendedAt,
        now,
        rowId,
      )
      .run()
  } else {
    await db
      .prepare(
        `INSERT INTO github_installations
           (id, workspace_id, installation_id, status, account_id, account_login, account_type,
            repository_selection, suspended_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        rowId,
        params.workspaceId,
        params.installationId,
        status,
        accountId,
        accountLogin,
        accountType,
        remote.repositorySelection,
        remote.suspendedAt,
        now,
        now,
      )
      .run()
  }

  const saved = await getInstallationById(db, rowId)
  if (!saved) return { ok: false, code: 'github_error' }

  try {
    const sync = await syncInstallation(env, saved)
    const refreshed = await getInstallationById(db, rowId)
    return { ok: true, installation: refreshed ?? saved, sync }
  } catch {
    return { ok: false, code: 'sync_failed', installation: saved }
  }
}

// Returns the installations that are still linked to the workspace. Removed
// installations (GitHub uninstall or a local disconnect) stay in D1 with their
// repositories and history, but are not shown as connected.
// Only active repositories are part of the connected repository list. A
// repository disconnected in DiffGuard stays in D1 as 'disconnected' and is
// hidden here until it is connected again.
export async function listWorkspaceInstallations(
  db: D1Database,
  workspaceId: string,
): Promise<ApiInstallation[]> {
  const installations = await db
    .prepare(
      `SELECT * FROM github_installations
       WHERE workspace_id = ? AND status <> 'removed'
       ORDER BY created_at ASC, installation_id ASC`,
    )
    .bind(workspaceId)
    .all<InstallationRow>()
  const result: ApiInstallation[] = []
  const [credentials, activityCounts] = await Promise.all([
    getActiveCredentialMetadataForRepositories(db, workspaceId),
    getRepositoryActivityCounts(db, workspaceId),
  ])
  for (const row of installations.results ?? []) {
    const repos = await db
      .prepare(
        `SELECT * FROM repositories
         WHERE workspace_id = ? AND installation_id = ? AND status = 'active'
         ORDER BY owner, name`,
      )
      .bind(workspaceId, row.id)
      .all<RepositoryRow>()
    result.push({
      id: row.id,
      installationId: row.installation_id,
      status: row.status,
      accountLogin: row.account_login,
      accountType: row.account_type,
      repositorySelection: row.repository_selection,
      lastSyncedAt: row.last_synced_at,
      suspendedAt: row.suspended_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      repositories: (repos.results ?? []).map((repo) =>
        mapRepository(repo, credentials.get(repo.id) ?? null, activityCounts.get(repo.id) ?? null),
      ),
    })
  }
  return result
}

export async function changeRepositoryConnection(
  env: Env,
  params: { workspaceId: string; repositoryId: string; action: 'connect' | 'disconnect' },
): Promise<
  | { ok: true; repository: ApiRepository }
  | { ok: false; code: 'not_found' | 'installation_removed' | 'installation_inactive' | 'not_selected' }
> {
  const db = env.DB
  const row = await db
    .prepare(
      `SELECT r.*, i.status AS installation_status
       FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.id = ? AND r.workspace_id = ?`,
    )
    .bind(params.repositoryId, params.workspaceId)
    .first<RepositoryRow & { installation_status: InstallationStatus }>()
  if (!row) return { ok: false, code: 'not_found' }
  if (row.installation_status === 'removed') return { ok: false, code: 'installation_removed' }
  if (row.status === 'removed') return { ok: false, code: 'not_selected' }

  if (params.action === 'connect') {
    if (row.installation_status !== 'active') return { ok: false, code: 'installation_inactive' }
    if (row.status !== 'active') {
      await db.prepare("UPDATE repositories SET status = 'active' WHERE id = ?").bind(row.id).run()
    }
  } else {
    if (row.installation_status !== 'active') return { ok: false, code: 'installation_inactive' }
    if (row.status !== 'disconnected') {
      await db.prepare("UPDATE repositories SET status = 'disconnected' WHERE id = ?").bind(row.id).run()
    }
  }
  const refreshed = await db.prepare('SELECT * FROM repositories WHERE id = ?').bind(row.id).first<RepositoryRow>()
  if (!refreshed) return { ok: false, code: 'not_found' }
  return { ok: true, repository: mapRepository(refreshed) }
}

// Disconnect the GitHub App installation from this workspace only. The GitHub
// App stays installed in GitHub until the user uninstalls it there. Rows are
// kept in D1 (status 'removed') so review and verification history is never
// deleted by a disconnect.
export async function disconnectInstallation(
  env: Env,
  params: { workspaceId: string; installationId: string },
): Promise<{ ok: true } | { ok: false; code: 'not_found' }> {
  const db = env.DB
  const row = await getWorkspaceInstallationRow(db, params.workspaceId, params.installationId)
  if (!row) return { ok: false, code: 'not_found' }
  if (row.status === 'removed') return { ok: true }
  const now = new Date().toISOString()
  await db.batch([
    db
      .prepare(
        "UPDATE github_installations SET status = 'removed', updated_at = ? WHERE id = ? AND workspace_id = ?",
      )
      .bind(now, row.id, params.workspaceId),
    db
      .prepare(
        "UPDATE repositories SET status = 'removed' WHERE installation_id = ? AND workspace_id = ? AND status <> 'removed'",
      )
      .bind(row.id, params.workspaceId),
  ])
  return { ok: true }
}

// --- Webhook event handlers -------------------------------------------------

type RecordLike = Record<string, unknown>

function asRecord(value: unknown): RecordLike | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordLike) : null
}

function parseWebhookInstallation(raw: unknown): {
  id: number
  accountId: number | null
  accountLogin: string | null
  accountType: string | null
  repositorySelection: string | null
  suspendedAt: string | null
} | null {
  const record = asRecord(raw)
  if (!record) return null
  const id = record.id
  if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null
  const account = asRecord(record.account)
  let accountId: number | null = null
  let accountLogin: string | null = null
  let accountType: string | null = null
  if (account) {
    if (typeof account.id === 'number' && Number.isInteger(account.id)) accountId = account.id
    if (typeof account.login === 'string' && account.login.length > 0) accountLogin = account.login
    if (typeof account.type === 'string' && account.type.length > 0) accountType = account.type
  }
  return {
    id,
    accountId,
    accountLogin,
    accountType,
    repositorySelection:
      record.repository_selection === 'all' || record.repository_selection === 'selected'
        ? record.repository_selection
        : null,
    suspendedAt:
      typeof record.suspended_at === 'string' && record.suspended_at.length > 0 ? record.suspended_at : null,
  }
}

function parseWebhookRepositories(
  raw: unknown,
): Array<{ id: number; owner: string; name: string; defaultBranch: string | null; private: boolean }> {
  if (!Array.isArray(raw)) return []
  const result: Array<{ id: number; owner: string; name: string; defaultBranch: string | null; private: boolean }> = []
  for (const item of raw) {
    const record = asRecord(item)
    if (!record) continue
    if (typeof record.id !== 'number' || !Number.isInteger(record.id) || record.id <= 0) continue
    if (typeof record.name !== 'string' || record.name.length === 0) continue
    let owner: string | null = null
    const ownerRecord = asRecord(record.owner)
    if (ownerRecord && typeof ownerRecord.login === 'string' && ownerRecord.login.length > 0) {
      owner = ownerRecord.login
    }
    if (!owner && typeof record.full_name === 'string' && record.full_name.includes('/')) {
      const prefix = record.full_name.split('/')[0]
      if (prefix) owner = prefix
    }
    if (!owner) continue
    result.push({
      id: record.id,
      owner,
      name: record.name,
      defaultBranch:
        typeof record.default_branch === 'string' && record.default_branch.length > 0
          ? record.default_branch
          : null,
      private: record.private === true,
    })
  }
  return result
}

function payloadRecord(payload: unknown): RecordLike {
  const record = asRecord(payload)
  if (!record) throw new Error('Invalid webhook payload.')
  return record
}

export async function handleInstallationEvent(db: D1Database, payload: unknown): Promise<void> {
  const body = payloadRecord(payload)
  const action = typeof body.action === 'string' ? body.action : ''
  const installation = parseWebhookInstallation(body.installation)
  if (!installation) throw new Error('Invalid installation payload.')

  const existing = await db
    .prepare('SELECT * FROM github_installations WHERE installation_id = ?')
    .bind(installation.id)
    .first<InstallationRow>()
  // Association happens only through the validated setup callback.
  if (!existing) return

  const now = new Date().toISOString()
  if (action === 'created' || action === 'updated' || action === 'new_permissions_accepted') {
    const nextStatus: InstallationStatus =
      existing.status === 'removed' ? 'removed' : installation.suspendedAt ? 'suspended' : 'active'
    await db
      .prepare(
        `UPDATE github_installations
         SET status = ?,
             account_id = COALESCE(?, account_id),
             account_login = COALESCE(?, account_login),
             account_type = COALESCE(?, account_type),
             repository_selection = COALESCE(?, repository_selection),
             suspended_at = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextStatus,
        installation.accountId,
        installation.accountLogin,
        installation.accountType,
        installation.repositorySelection,
        installation.suspendedAt,
        now,
        existing.id,
      )
      .run()
    return
  }

  if (action === 'suspend') {
    if (existing.status === 'removed') return
    await db
      .prepare(
        "UPDATE github_installations SET status = 'suspended', suspended_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(installation.suspendedAt ?? now, now, existing.id)
      .run()
    return
  }

  if (action === 'unsuspend') {
    if (existing.status !== 'suspended') return
    await db
      .prepare("UPDATE github_installations SET status = 'active', suspended_at = NULL, updated_at = ? WHERE id = ?")
      .bind(now, existing.id)
      .run()
    return
  }

  if (action === 'deleted') {
    await db.batch([
      db
        .prepare("UPDATE github_installations SET status = 'removed', updated_at = ? WHERE id = ?")
        .bind(now, existing.id),
      db
        .prepare("UPDATE repositories SET status = 'removed' WHERE installation_id = ? AND status <> 'removed'")
        .bind(existing.id),
    ])
  }
}

export async function handleInstallationRepositoriesEvent(db: D1Database, payload: unknown): Promise<void> {
  const body = payloadRecord(payload)
  const action = typeof body.action === 'string' ? body.action : ''
  const installation = parseWebhookInstallation(body.installation)
  if (!installation) throw new Error('Invalid installation payload.')
  const selection =
    body.repository_selection === 'all' || body.repository_selection === 'selected'
      ? body.repository_selection
      : null

  const existing = await db
    .prepare('SELECT * FROM github_installations WHERE installation_id = ?')
    .bind(installation.id)
    .first<InstallationRow>()
  if (!existing || existing.status === 'removed') return

  const now = new Date().toISOString()
  const statements: D1PreparedStatement[] = []

  if (action === 'added') {
    for (const repo of parseWebhookRepositories(body.repositories_added)) {
      const row = await db
        .prepare('SELECT * FROM repositories WHERE github_id = ?')
        .bind(repo.id)
        .first<RepositoryRow>()
      if (row && (row.workspace_id !== existing.workspace_id || row.installation_id !== existing.id)) {
        // Never move a repository that belongs to another workspace.
        continue
      }
      if (row) {
        // Keep a repository the user disconnected in DiffGuard disconnected.
        // The webhook payload often omits default_branch, so keep the stored
        // value when the new value is missing.
        const nextStatus: RepositoryStatus = row.status === 'disconnected' ? 'disconnected' : 'active'
        statements.push(
          db
            .prepare(
              `UPDATE repositories
               SET owner = ?, name = ?, default_branch = COALESCE(?, default_branch), private = ?, status = ?
               WHERE id = ?`,
            )
            .bind(repo.owner, repo.name, repo.defaultBranch, repo.private ? 1 : 0, nextStatus, row.id),
        )
      } else {
        statements.push(
          db
            .prepare(
              `INSERT INTO repositories
                 (id, workspace_id, installation_id, github_id, owner, name, default_branch, private, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
               ON CONFLICT(github_id) DO NOTHING`,
            )
            .bind(
              crypto.randomUUID(),
              existing.workspace_id,
              existing.id,
              repo.id,
              repo.owner,
              repo.name,
              repo.defaultBranch,
              repo.private ? 1 : 0,
            ),
        )
      }
    }
  } else if (action === 'removed') {
    for (const repo of parseWebhookRepositories(body.repositories_removed)) {
      statements.push(
        db
          .prepare(
            "UPDATE repositories SET status = 'removed' WHERE github_id = ? AND installation_id = ? AND workspace_id = ?",
          )
          .bind(repo.id, existing.id, existing.workspace_id),
      )
    }
  } else {
    return
  }

  statements.push(
    db
      .prepare(
        `UPDATE github_installations
         SET repository_selection = COALESCE(?, repository_selection), last_synced_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(selection, now, now, existing.id),
  )
  await runStatements(db, statements)
}
