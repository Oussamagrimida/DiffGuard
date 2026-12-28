// Guided first-review onboarding state derived from real workspace records.
//
// Onboarding is a separate journey from the Overview dashboard. Step statuses
// are recomputed from D1 on every request. `completed` requires real backend
// evidence. `user_confirmed` is used only for steps DiffGuard cannot verify
// itself (repository secrets and, until a workflow run exists, the workflow).
// Confirmations store who confirmed, when and for which repository. No secret
// values are ever accepted, stored or logged.

import {
  ACTION_REF,
  ACTION_REPOSITORY,
  WORKFLOW_FILE_NAME,
  WORKFLOW_PATH,
} from '../lib/workflowTemplate'
import { getActiveCredentialMetadataForRepositories, type ActionCredentialMetadata } from './actionCredentials'
import { getWorkspaceFirstReview, type FirstReviewState } from './firstReview'
import {
  listWorkspaceInstallations,
  type ApiRepository,
  type InstallationRow,
} from './installations'
import { getNvidiaProviderView, NVIDIA_SECRET_NAME } from './providerCredentials'

export type OnboardingStepKey =
  | 'github_app'
  | 'select_repository'
  | 'action_credential'
  | 'actions_secrets'
  | 'workflow'
  | 'first_pull_request'

export type OnboardingStepStatus = 'not_started' | 'in_progress' | 'user_confirmed' | 'completed' | 'blocked'

export type OnboardingStep = {
  key: OnboardingStepKey
  title: string
  description: string
  status: OnboardingStepStatus
  // Kept for existing panels and tests: true only for backend-verified or
  // user-confirmed completion. Check status to tell the two apart.
  complete: boolean
  // True when this step relies on a user confirmation rather than a value
  // DiffGuard can verify itself.
  userConfirmedOnly: boolean
  evidence: string
  updatedAt: string | null
  // Actionable explanation when the step still needs work or is blocked.
  issue: string | null
  issueCode: string | null
  actionHref: string | null
  actionLabel: string | null
  actionExternal: boolean
}

export type OnboardingGuidanceItem = {
  key: 'open_review' | 'understand_results'
  title: string
  description: string
  href: string | null
}

export type OnboardingRepository = {
  id: string
  owner: string
  name: string
  fullName: string
  private: boolean
  visibility: 'private' | 'public'
  defaultBranch: string | null
  githubAccess: 'granted' | 'removed'
  connectionState: 'connected' | 'disconnected'
  status: 'active' | 'disconnected' | 'removed'
  connected: boolean
  available: boolean
  selected: boolean
  actionCredential: ActionCredentialMetadata | null
  links: {
    github: string
    pulls: string
    actions: string
    settings: string
    workflowSecrets: string
  }
}

export type OnboardingConfirmation = {
  repositoryId: string
  confirmedAt: string
  confirmedByLogin: string | null
}

export type OnboardingState = {
  workspace: { id: string; name: string; type: string; role: string }
  generatedAt: string
  steps: OnboardingStep[]
  completedSteps: number
  trackedSteps: number
  allComplete: boolean
  nextStepKey: OnboardingStepKey | null
  firstReviewAvailable: boolean
  selectedRepositoryId: string | null
  selectedRepository: OnboardingRepository | null
  repositoriesEmptyReason: 'no_installation' | 'sync_failed' | 'no_repositories_granted' | null
  confirmations: {
    actionsSecrets: OnboardingConfirmation | null
    workflow: OnboardingConfirmation | null
  }
  firstReview: FirstReviewState | null
  guidance: OnboardingGuidanceItem[]
  github: {
    appConfigured: boolean
    webhookConfigured: boolean
    installationHref: string
    installSettingsUrl: string | null
    syncState: string | null
    syncError: string | null
    installationRowId: string | null
    installationId: number | null
    installationStatus: string | null
    accountLogin: string | null
    accountType: string | null
    signedInLogin: string | null
  }
  nvidia: {
    secretName: string
    status: string
    confirmedAt: string | null
    confirmedByLogin: string | null
  }
  repositories: OnboardingRepository[]
  workflow: {
    path: string
    fileName: string
    actionRepository: string
    actionRef: string
    dispatchUrl: string | null
  }
}

export function githubInstallationSettingsUrl(
  row: { installation_id: number; account_login: string | null; account_type: string | null } | null,
): string | null {
  if (!row || !Number.isSafeInteger(row.installation_id) || row.installation_id <= 0) return null
  if (row.account_type === 'Organization' && row.account_login) {
    return `https://github.com/organizations/${encodeURIComponent(row.account_login)}/settings/installations/${row.installation_id}`
  }
  return `https://github.com/settings/installations/${row.installation_id}`
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : word + 's'}`
}

function parseTime(value: string | null | undefined): number {
  if (!value) return Number.NaN
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  return date.getTime()
}

function isAfterOrEqual(value: string, other: string): boolean {
  const a = parseTime(value)
  const b = parseTime(other)
  if (Number.isFinite(a) && Number.isFinite(b)) return a >= b
  return value >= other
}

function confirmationLabel(confirmedAt: string, login: string | null): string {
  const who = login ? `@${login}` : 'a workspace member'
  return `${who} on ${confirmedAt.slice(0, 10)}`
}

type Dependency = {
  status: OnboardingStepStatus
  issue: string
  issueCode: string
  actionHref: string | null
  actionLabel: string | null
  actionExternal: boolean
}

type RepoRow = {
  id: string
  workspace_id: string
  installation_id: string
  github_access: string | null
  connection_state: string | null
  status: string
  installation_status: string
  installation_linked: number
}

export type OnboardingMutationErrorCode =
  | 'not_found'
  | 'installation_removed'
  | 'installation_unlinked'
  | 'installation_inactive'
  | 'repository_not_selected'
  | 'repository_disconnected'
  | 'credential_missing'
  | 'invalid_step'

export type OnboardingMutationResult =
  | { ok: true }
  | { ok: false; code: OnboardingMutationErrorCode; message: string }

async function loadRepositoryForMutation(
  db: D1Database,
  workspaceId: string,
  repositoryId: string,
): Promise<
  | { ok: true; row: RepoRow }
  | { ok: false; code: OnboardingMutationErrorCode; message: string }
> {
  const row = await db
    .prepare(
      `SELECT r.id, r.workspace_id, r.installation_id, r.github_access, r.connection_state, r.status,
              i.status AS installation_status, i.workspace_linked AS installation_linked
       FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.id = ? AND r.workspace_id = ?`,
    )
    .bind(repositoryId, workspaceId)
    .first<RepoRow>()
  if (!row) return { ok: false, code: 'not_found', message: 'Repository not found.' }
  if (row.installation_status === 'removed') {
    return { ok: false, code: 'installation_removed', message: 'This installation was removed in GitHub.' }
  }
  if (row.installation_linked !== 1) {
    return {
      ok: false,
      code: 'installation_unlinked',
      message: 'This installation is disconnected from this workspace. Link it again first.',
    }
  }
  if (row.installation_status !== 'active') {
    return { ok: false, code: 'installation_inactive', message: 'This installation is suspended in GitHub.' }
  }
  const access = row.github_access === 'removed' || row.status === 'removed' ? 'removed' : 'granted'
  if (access !== 'granted') {
    return {
      ok: false,
      code: 'repository_not_selected',
      message: 'Select this repository in the GitHub App installation first, then sync.',
    }
  }
  return { ok: true, row }
}

export async function selectOnboardingRepository(
  db: D1Database,
  params: { workspaceId: string; repositoryId: string; userId: string },
): Promise<OnboardingMutationResult> {
  const loaded = await loadRepositoryForMutation(db, params.workspaceId, params.repositoryId)
  if (!loaded.ok) return loaded
  const now = new Date().toISOString()
  await db
    .prepare(
      `INSERT INTO workspace_onboarding_selections (workspace_id, repository_id, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         repository_id = excluded.repository_id,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(params.workspaceId, params.repositoryId, params.userId, now)
    .run()
  return { ok: true }
}

export async function setOnboardingConfirmation(
  db: D1Database,
  params: {
    workspaceId: string
    repositoryId: string
    stepKey: string
    confirmed: boolean
    userId: string
  },
): Promise<OnboardingMutationResult> {
  if (params.stepKey !== 'actions_secrets' && params.stepKey !== 'workflow') {
    return {
      ok: false,
      code: 'invalid_step',
      message: 'This onboarding step cannot be confirmed by the user.',
    }
  }
  const loaded = await loadRepositoryForMutation(db, params.workspaceId, params.repositoryId)
  if (!loaded.ok) return loaded
  const connection =
    loaded.row.connection_state === 'connected' ||
    (!loaded.row.connection_state && loaded.row.status === 'active')
      ? 'connected'
      : 'disconnected'
  if (connection !== 'connected' || loaded.row.status !== 'active') {
    return {
      ok: false,
      code: 'repository_disconnected',
      message: 'Connect this repository to DiffGuard before confirming this step.',
    }
  }
  if (params.stepKey === 'actions_secrets') {
    const credential = await db
      .prepare(
        `SELECT id FROM action_credentials
         WHERE workspace_id = ? AND repository_id = ? AND status = 'active'
         LIMIT 1`,
      )
      .bind(params.workspaceId, params.repositoryId)
      .first<{ id: string }>()
    if (!credential) {
      return {
        ok: false,
        code: 'credential_missing',
        message: 'Create the repository credential first, then confirm the GitHub secrets.',
      }
    }
  }
  if (!params.confirmed) {
    await db
      .prepare(
        `DELETE FROM onboarding_confirmations
         WHERE workspace_id = ? AND repository_id = ? AND step_key = ?`,
      )
      .bind(params.workspaceId, params.repositoryId, params.stepKey)
      .run()
    return { ok: true }
  }
  const now = new Date().toISOString()
  await db
    .prepare(
      `INSERT INTO onboarding_confirmations
         (id, workspace_id, repository_id, step_key, confirmed_by, confirmed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, repository_id, step_key) DO UPDATE SET
         confirmed_by = excluded.confirmed_by,
         confirmed_at = excluded.confirmed_at,
         updated_at = excluded.updated_at`,
    )
    .bind(crypto.randomUUID(), params.workspaceId, params.repositoryId, params.stepKey, params.userId, now, now)
    .run()
  return { ok: true }
}

type ConfirmationRow = {
  repository_id: string
  step_key: string
  confirmed_at: string
  confirmed_by: string | null
  github_login: string | null
}

export async function getWorkspaceOnboarding(
  db: D1Database,
  workspace: { id: string; name: string; type: string; role: string },
  env: { GITHUB_APP_SLUG?: string; GITHUB_APP_ID?: string; GITHUB_APP_PRIVATE_KEY?: string; GITHUB_WEBHOOK_SECRET?: string },
  actor?: { id?: string; githubLogin?: string },
): Promise<OnboardingState> {
  const [installations, nvidia, selectionRow, confirmationRows, lastInstallation] = await Promise.all([
    listWorkspaceInstallations(db, workspace.id),
    getNvidiaProviderView(db, workspace.id),
    db
      .prepare('SELECT repository_id FROM workspace_onboarding_selections WHERE workspace_id = ?')
      .bind(workspace.id)
      .first<{ repository_id: string }>(),
    db
      .prepare(
        `SELECT c.repository_id, c.step_key, c.confirmed_at, c.confirmed_by, u.github_login
         FROM onboarding_confirmations c
         LEFT JOIN users u ON u.id = c.confirmed_by
         WHERE c.workspace_id = ?`,
      )
      .bind(workspace.id)
      .all<ConfirmationRow>(),
    db
      .prepare(
        `SELECT * FROM github_installations
         WHERE workspace_id = ?
         ORDER BY updated_at DESC, created_at DESC LIMIT 1`,
      )
      .bind(workspace.id)
      .first<InstallationRow>(),
  ])

  const appConfigured = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_SLUG)
  const webhookConfigured = Boolean(env.GITHUB_WEBHOOK_SECRET)
  const installHref = `/api/v1/workspaces/${workspace.id}/github/install/start?from=onboarding`

  const installation = installations.find((item) => item.status === 'active') ?? installations[0] ?? null
  const installationActive = installation?.status === 'active'
  const activeInstallations = installations.filter((item) => item.status === 'active').length
  const installSettingsUrl = installation
    ? githubInstallationSettingsUrl({
        installation_id: installation.installationId,
        account_login: installation.accountLogin,
        account_type: installation.accountType,
      })
    : null

  const rawRepositories: ApiRepository[] = installations.flatMap((item) => [
    ...item.repositories,
    ...(item.inactiveRepositories ?? []),
  ])
  rawRepositories.sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`))

  const storedSelectionId =
    selectionRow && rawRepositories.some((repo) => repo.id === selectionRow.repository_id)
      ? selectionRow.repository_id
      : null
  const defaultSelection =
    rawRepositories.find((repo) => repo.githubAccess === 'granted' && repo.connectionState === 'connected') ??
    rawRepositories.find((repo) => repo.githubAccess === 'granted') ??
    null
  const selectedRepositoryId = storedSelectionId ?? defaultSelection?.id ?? null

  const repositories: OnboardingRepository[] = rawRepositories.map((repo) => ({
    id: repo.id,
    owner: repo.owner,
    name: repo.name,
    fullName: `${repo.owner}/${repo.name}`,
    private: repo.private,
    visibility: repo.private ? 'private' : 'public',
    defaultBranch: repo.defaultBranch,
    githubAccess: repo.githubAccess,
    connectionState: repo.connectionState,
    status: repo.status,
    connected: repo.githubAccess === 'granted' && repo.connectionState === 'connected' && repo.status === 'active',
    available: repo.githubAccess === 'granted',
    selected: repo.id === selectedRepositoryId,
    actionCredential: repo.actionCredential,
    links: {
      github: repo.links.github,
      pulls: repo.links.pulls,
      actions: repo.links.actions,
      settings: repo.links.settings,
      workflowSecrets: repo.links.workflowSecrets,
    },
  }))
  const selectedRepository = repositories.find((repo) => repo.id === selectedRepositoryId) ?? null

  const confirmationsByKey = new Map<string, ConfirmationRow>()
  for (const row of confirmationRows.results ?? []) {
    confirmationsByKey.set(`${row.repository_id}:${row.step_key}`, row)
  }
  const secretsConfirmationRow = selectedRepository
    ? confirmationsByKey.get(`${selectedRepository.id}:actions_secrets`) ?? null
    : null
  const workflowConfirmationRow = selectedRepository
    ? confirmationsByKey.get(`${selectedRepository.id}:workflow`) ?? null
    : null

  const credential = selectedRepository?.actionCredential ?? null
  const credentialActive = Boolean(credential && credential.status === 'active')
  const secretsConfirmationValid = Boolean(
    secretsConfirmationRow &&
      credential &&
      isAfterOrEqual(secretsConfirmationRow.confirmed_at, credential.createdAt),
  )

  let workflowRunCount = 0
  let latestWorkflowRunAt: string | null = null
  let pullRequestCount = 0
  let totalReviews = 0
  let reviewResultCount = 0
  let latestReviewResultAt: string | null = null

  if (selectedRepository) {
    const [workflowStats, reviewStats, prStats] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS n, MAX(wr.created_at) AS latest
           FROM workflow_runs wr
           JOIN pull_requests pr ON pr.id = wr.pull_request_id
           WHERE wr.workspace_id = ? AND pr.repository_id = ?`,
        )
        .bind(workspace.id, selectedRepository.id)
        .first<{ n: number | string; latest: string | null }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  COALESCE(SUM(CASE WHEN r.status IN ('completed', 'failed') THEN 1 ELSE 0 END), 0) AS results,
                  MAX(CASE WHEN r.status IN ('completed', 'failed') THEN COALESCE(r.updated_at, r.created_at) END) AS latest
           FROM reviews r
           JOIN pull_requests pr ON pr.id = r.pull_request_id
           WHERE r.workspace_id = ? AND pr.repository_id = ?`,
        )
        .bind(workspace.id, selectedRepository.id)
        .first<{ total: number | string; results: number | string; latest: string | null }>(),
      db
        .prepare('SELECT COUNT(*) AS n FROM pull_requests WHERE workspace_id = ? AND repository_id = ?')
        .bind(workspace.id, selectedRepository.id)
        .first<{ n: number | string }>(),
    ])
    workflowRunCount = Number(workflowStats?.n ?? 0) || 0
    latestWorkflowRunAt = workflowStats?.latest ?? null
    totalReviews = Number(reviewStats?.total ?? 0) || 0
    reviewResultCount = Number(reviewStats?.results ?? 0) || 0
    latestReviewResultAt = reviewStats?.latest ?? null
    pullRequestCount = Number(prStats?.n ?? 0) || 0
  }

  let firstReview: FirstReviewState | null = null
  if (selectedRepository && totalReviews > 0) {
    firstReview = await getWorkspaceFirstReview(db, workspace.id, { repositoryId: selectedRepository.id })
  }

  let repositoriesEmptyReason: OnboardingState['repositoriesEmptyReason'] = null
  if (!installation || !installationActive) {
    repositoriesEmptyReason = 'no_installation'
  } else if (installation.syncState === 'failed') {
    repositoriesEmptyReason = 'sync_failed'
  } else if (rawRepositories.length === 0) {
    repositoriesEmptyReason = 'no_repositories_granted'
  }

  // --- Step 1: GitHub App installation --------------------------------------
  let githubStatus: OnboardingStepStatus
  let githubIssue: string | null = null
  let githubIssueCode: string | null = null
  let githubEvidence: string
  let githubActionHref: string | null
  let githubActionLabel: string | null
  let githubActionExternal = false

  const identity = actor?.githubLogin ? `Signed in with GitHub as @${actor.githubLogin}.` : ''
  if (!appConfigured) {
    githubStatus = 'blocked'
    githubIssueCode = 'github_app_not_configured'
    githubIssue = 'The GitHub App is not set up on this server yet. Ask the DiffGuard administrator to configure it.'
    githubEvidence = `${identity} No active GitHub App installation in this workspace.`.trim()
    githubActionHref = '/dashboard/repositories'
    githubActionLabel = 'Open Repositories'
  } else if (installation && installationActive && installation.syncState === 'failed') {
    githubStatus = 'blocked'
    githubIssueCode = 'installation_sync_failed'
    githubIssue = 'The installation is active, but repository synchronization failed. Select Sync repositories to try again.'
    githubEvidence = `${identity} Active installation in this workspace, but the last synchronization failed.`.trim()
    githubActionHref = '/dashboard/repositories'
    githubActionLabel = 'Sync repositories'
  } else if (installation && installationActive) {
    githubStatus = 'completed'
    const account = installation.accountLogin ? ` on ${installation.accountLogin}` : ''
    githubEvidence = `${identity} ${plural(activeInstallations, 'active installation')}${account} in this workspace.`.trim()
    githubActionHref = installSettingsUrl ?? '/dashboard/repositories'
    githubActionLabel = 'Manage GitHub App access'
    githubActionExternal = Boolean(installSettingsUrl)
  } else if (installation && installation.status === 'suspended') {
    githubStatus = 'blocked'
    githubIssueCode = 'installation_suspended'
    githubIssue = 'The GitHub App installation is suspended in GitHub. Unsuspend it in GitHub to continue.'
    githubEvidence = `${identity} The GitHub App installation is suspended in GitHub.`.trim()
    githubActionHref = installSettingsUrl
    githubActionLabel = 'Manage GitHub App access'
    githubActionExternal = Boolean(installSettingsUrl)
  } else if (lastInstallation && lastInstallation.status === 'removed') {
    githubStatus = 'blocked'
    githubIssueCode = 'github_app_access_revoked'
    githubIssue = 'The GitHub App installation was removed or uninstalled in GitHub. Install the GitHub App again to restore access.'
    githubEvidence = `${identity} The previous GitHub App installation was removed in GitHub.`.trim()
    githubActionHref = installHref
    githubActionLabel = 'Install GitHub App'
  } else if (lastInstallation && lastInstallation.workspace_linked === 0) {
    githubStatus = 'not_started'
    githubIssueCode = 'installation_disconnected'
    githubIssue = 'The GitHub App installation is disconnected from this workspace. Reconnect it to restore access.'
    githubEvidence = `${identity} No GitHub App installation is linked to this workspace.`.trim()
    githubActionHref = installHref
    githubActionLabel = 'Reconnect GitHub App'
  } else {
    githubStatus = 'not_started'
    githubIssueCode = 'github_app_not_installed'
    githubIssue = 'Install the DiffGuard GitHub App in GitHub, then return here.'
    githubEvidence = `${identity} No active GitHub App installation in this workspace.`.trim()
    githubActionHref = installHref
    githubActionLabel = 'Install GitHub App'
  }

  const githubStep: OnboardingStep = {
    key: 'github_app',
    title: 'Connect your GitHub account',
    description:
      'Allow DiffGuard to discover the repositories you choose and receive installation events. DiffGuard requests read access to metadata and Actions runs.',
    status: githubStatus,
    complete: githubStatus === 'completed',
    userConfirmedOnly: false,
    evidence: githubEvidence,
    updatedAt: installation?.updatedAt ?? lastInstallation?.updated_at ?? null,
    issue: githubIssue,
    issueCode: githubIssueCode,
    actionHref: githubActionHref,
    actionLabel: githubActionLabel,
    actionExternal: githubActionExternal,
  }

  // --- Step 2: Select and connect one repository ---------------------------
  let selectStatus: OnboardingStepStatus
  let selectIssue: string | null = null
  let selectIssueCode: string | null = null
  let selectEvidence: string
  let selectActionHref: string | null
  let selectActionLabel: string | null
  let selectActionExternal = false

  if (githubStatus !== 'completed') {
    selectStatus = githubStatus === 'blocked' ? 'blocked' : 'not_started'
    selectIssueCode = 'requires_github_app'
    selectIssue =
      githubStatus === 'blocked'
        ? 'Resolve the GitHub App step first, then choose a repository.'
        : 'Install the DiffGuard GitHub App first.'
    selectEvidence = 'No repository is connected yet.'
    selectActionHref = githubActionHref
    selectActionLabel = githubActionLabel
    selectActionExternal = githubActionExternal
  } else if (rawRepositories.length === 0) {
    selectStatus = 'blocked'
    selectIssueCode = 'no_repositories_granted'
    selectIssue =
      'No repositories are selected for the DiffGuard GitHub App. In GitHub App settings, choose repositories, then synchronize.'
    selectEvidence = 'No repositories are available through the GitHub App installation.'
    selectActionHref = installSettingsUrl ?? '/dashboard/repositories'
    selectActionLabel = installSettingsUrl ? 'Manage GitHub App access' : 'Open Repositories'
    selectActionExternal = Boolean(installSettingsUrl)
  } else if (!selectedRepository) {
    selectStatus = 'blocked'
    selectIssueCode = 'no_repository_access'
    selectIssue =
      'No repository has GitHub App access. Select repositories in GitHub App settings, then synchronize.'
    selectEvidence = `${plural(rawRepositories.length, 'repository record')} exist, but GitHub App access is removed.`
    selectActionHref = installSettingsUrl ?? '/dashboard/repositories'
    selectActionLabel = installSettingsUrl ? 'Manage GitHub App access' : 'Open Repositories'
    selectActionExternal = Boolean(installSettingsUrl)
  } else if (selectedRepository.githubAccess === 'removed') {
    selectStatus = 'blocked'
    selectIssueCode = 'repository_access_removed'
    selectIssue = `${selectedRepository.fullName} is no longer selected in the GitHub App installation. Select it in GitHub or choose another repository.`
    selectEvidence = `${selectedRepository.fullName} is removed from GitHub App access.`
    selectActionHref = installSettingsUrl ?? '/dashboard/repositories'
    selectActionLabel = installSettingsUrl ? 'Manage GitHub App access' : 'Open Repositories'
    selectActionExternal = Boolean(installSettingsUrl)
  } else if (selectedRepository.connectionState !== 'connected') {
    selectStatus = 'in_progress'
    selectIssueCode = 'repository_disconnected'
    selectIssue = `${selectedRepository.fullName} is disconnected from DiffGuard. Reconnect it or choose another repository.`
    selectEvidence = `${selectedRepository.fullName} is available in GitHub but disconnected from DiffGuard.`
    selectActionHref = '/dashboard/onboarding#select_repository'
    selectActionLabel = 'Reconnect repository'
  } else {
    selectStatus = 'completed'
    selectEvidence = `${selectedRepository.fullName} is connected to this workspace. GitHub App access is granted.`
    selectActionHref = '/dashboard/onboarding#select_repository'
    selectActionLabel = 'Change repository'
  }

  const selectStep: OnboardingStep = {
    key: 'select_repository',
    title: 'Choose a repository',
    description:
      'Select exactly one repository to configure first. GitHub App access and DiffGuard workspace connection are separate states.',
    status: selectStatus,
    complete: selectStatus === 'completed',
    userConfirmedOnly: false,
    evidence: selectEvidence,
    updatedAt: installation?.updatedAt ?? null,
    issue: selectIssue,
    issueCode: selectIssueCode,
    actionHref: selectActionHref,
    actionLabel: selectActionLabel,
    actionExternal: selectActionExternal,
  }

  const repositoryDependency = (): Dependency | null => {
    if (selectStatus === 'completed') return null
    if (selectedRepository && selectedRepository.githubAccess === 'removed') {
      return {
        status: 'blocked',
        issue: `${selectedRepository.fullName} is no longer selected in the GitHub App installation. Restore access in GitHub or choose another repository.`,
        issueCode: 'repository_access_removed',
        actionHref: selectActionHref,
        actionLabel: selectActionLabel,
        actionExternal: selectActionExternal,
      }
    }
    if (selectedRepository && selectedRepository.connectionState !== 'connected') {
      return {
        status: 'blocked',
        issue: `${selectedRepository.fullName} is disconnected from DiffGuard. Reconnect it on the repository step first.`,
        issueCode: 'repository_disconnected',
        actionHref: selectActionHref,
        actionLabel: selectActionLabel,
        actionExternal: selectActionExternal,
      }
    }
    if (selectStatus === 'blocked') {
      return {
        status: 'blocked',
        issue: selectIssue ?? 'Resolve the repository step first.',
        issueCode: selectIssueCode ?? 'requires_repository',
        actionHref: selectActionHref,
        actionLabel: selectActionLabel,
        actionExternal: selectActionExternal,
      }
    }
    return {
      status: 'not_started',
      issue: 'Choose and connect a repository first.',
      issueCode: 'requires_repository',
      actionHref: '/dashboard/onboarding#select_repository',
      actionLabel: 'Choose repository',
      actionExternal: false,
    }
  }

  // --- Step 3: Repository Action credential --------------------------------
  let credentialStatus: OnboardingStepStatus
  let credentialIssue: string | null = null
  let credentialIssueCode: string | null = null
  let credentialEvidence: string
  let credentialActionHref: string
  let credentialActionLabel: string

  const repoDependency = repositoryDependency()
  if (repoDependency) {
    credentialStatus = repoDependency.status
    credentialIssue = repoDependency.issue
    credentialIssueCode = repoDependency.issueCode
    credentialEvidence = 'No active Action credential on a connected repository.'
    credentialActionHref = repoDependency.actionHref ?? '/dashboard/onboarding#select_repository'
    credentialActionLabel = repoDependency.actionLabel ?? 'Choose repository'
  } else if (selectedRepository && credentialActive && credential) {
    credentialStatus = 'completed'
    credentialEvidence = `Active credential ${credential.credentialId} created on ${selectedRepository.fullName}.`
    credentialActionHref = '/dashboard/onboarding#action_credential'
    credentialActionLabel = 'Rotate credential'
  } else {
    credentialStatus = 'in_progress'
    credentialIssueCode = 'credential_missing'
    credentialIssue = `Create the repository credential for ${selectedRepository?.fullName ?? 'the selected repository'}, then copy it into the DIFFGUARD_ACTION_TOKEN GitHub secret. The value is shown only once.`
    credentialEvidence = `No active Action credential on ${selectedRepository?.fullName ?? 'the selected repository'}.`
    credentialActionHref = '/dashboard/onboarding#action_credential'
    credentialActionLabel = 'Create credential'
  }

  const credentialStep: OnboardingStep = {
    key: 'action_credential',
    title: 'Create your repository credential',
    description:
      'Authenticate signed Action result reports sent to DiffGuard. The secret is shown once and never returned again.',
    status: credentialStatus,
    complete: credentialStatus === 'completed',
    userConfirmedOnly: false,
    evidence: credentialEvidence,
    updatedAt: credential?.createdAt ?? null,
    issue: credentialIssue,
    issueCode: credentialIssueCode,
    actionHref: credentialActionHref,
    actionLabel: credentialActionLabel,
    actionExternal: false,
  }

  // --- Step 4: GitHub Actions secrets (user confirmed) ---------------------
  let secretsStatus: OnboardingStepStatus
  let secretsIssue: string | null = null
  let secretsIssueCode: string | null = null
  let secretsEvidence: string
  let secretsActionHref: string | null
  let secretsActionLabel: string | null
  let secretsActionExternal = false

  if (repoDependency || credentialStatus !== 'completed') {
    const dependency = repoDependency
    secretsStatus = dependency?.status ?? 'not_started'
    secretsIssueCode = dependency?.issueCode ?? 'requires_credential'
    secretsIssue =
      dependency?.issue ??
      'Create the repository credential first. Then add NVIDIA_API_KEY and DIFFGUARD_ACTION_TOKEN in GitHub and confirm the secret setup.'
    secretsEvidence = `Not confirmed for ${selectedRepository?.fullName ?? 'the selected repository'}. DiffGuard cannot read repository secrets, so this is user-reported only.`
    secretsActionHref = dependency?.actionHref ?? '/dashboard/onboarding#action_credential'
    secretsActionLabel = dependency?.actionLabel ?? 'Create credential'
    secretsActionExternal = dependency?.actionExternal ?? false
  } else if (selectedRepository && secretsConfirmationValid && secretsConfirmationRow) {
    secretsStatus = 'user_confirmed'
    secretsEvidence = `Secret setup for ${selectedRepository.fullName} confirmed by ${confirmationLabel(
      secretsConfirmationRow.confirmed_at,
      secretsConfirmationRow.github_login,
    )}. DiffGuard cannot read repository secrets, so this is user-confirmed and not independently verified.`
    secretsActionHref = selectedRepository.links.workflowSecrets
    secretsActionLabel = 'Open GitHub secret settings'
    secretsActionExternal = true
  } else if (secretsConfirmationRow && !secretsConfirmationValid) {
    secretsStatus = 'in_progress'
    secretsIssueCode = 'secrets_reconfirmation_required'
    secretsIssue =
      'The repository credential changed after you confirmed the secrets. Update DIFFGUARD_ACTION_TOKEN in GitHub, then confirm the secret setup again.'
    secretsEvidence = `Previous confirmation for ${selectedRepository?.fullName ?? 'the selected repository'} is out of date.`
    secretsActionHref = '/dashboard/onboarding#actions_secrets'
    secretsActionLabel = 'Confirm secret setup'
  } else {
    secretsStatus = 'in_progress'
    secretsIssueCode = 'secrets_not_confirmed'
    secretsIssue =
      'Add NVIDIA_API_KEY and DIFFGUARD_ACTION_TOKEN in GitHub, then confirm you added both secrets. DiffGuard cannot read repository secrets.'
    secretsEvidence = `Not confirmed for ${selectedRepository?.fullName ?? 'the selected repository'}. DiffGuard cannot read repository secrets, so this step needs your confirmation.`
    secretsActionHref = selectedRepository?.links.workflowSecrets ?? null
    secretsActionLabel = 'Open GitHub secret settings'
    secretsActionExternal = Boolean(selectedRepository?.links.workflowSecrets)
  }

  const secretsStep: OnboardingStep = {
    key: 'actions_secrets',
    title: 'Add your GitHub secrets',
    description:
      'Add NVIDIA_API_KEY and DIFFGUARD_ACTION_TOKEN as repository secrets. DiffGuard cannot read secret values, so this step is user confirmed.',
    status: secretsStatus,
    complete: secretsStatus === 'user_confirmed',
    userConfirmedOnly: true,
    evidence: secretsEvidence,
    updatedAt: secretsConfirmationValid ? secretsConfirmationRow?.confirmed_at ?? null : null,
    issue: secretsIssue,
    issueCode: secretsIssueCode,
    actionHref: secretsActionHref,
    actionLabel: secretsActionLabel,
    actionExternal: secretsActionExternal,
  }

  // --- Step 5: Workflow file ------------------------------------------------
  let workflowStatus: OnboardingStepStatus
  let workflowIssue: string | null = null
  let workflowIssueCode: string | null = null
  let workflowEvidence: string
  let workflowActionHref: string | null
  let workflowActionLabel: string | null
  let workflowActionExternal = false

  if (repoDependency) {
    workflowStatus = repoDependency.status
    workflowIssue = repoDependency.issue
    workflowIssueCode = repoDependency.issueCode
    workflowEvidence = 'No workflow run has reported to DiffGuard yet.'
    workflowActionHref = repoDependency.actionHref
    workflowActionLabel = repoDependency.actionLabel
    workflowActionExternal = repoDependency.actionExternal
  } else if (selectedRepository && workflowRunCount > 0) {
    workflowStatus = 'completed'
    workflowEvidence = `${plural(workflowRunCount, 'workflow run')} reported by the Action for ${selectedRepository.fullName}.`
    workflowActionHref = selectedRepository.links.actions
    workflowActionLabel = 'Open Actions runs'
    workflowActionExternal = true
  } else if (selectedRepository && workflowConfirmationRow) {
    workflowStatus = 'user_confirmed'
    workflowEvidence = `Workflow setup for ${selectedRepository.fullName} confirmed by ${confirmationLabel(
      workflowConfirmationRow.confirmed_at,
      workflowConfirmationRow.github_login,
    )}. No workflow run has been reported yet, so this is user-confirmed and not independently verified.`
    workflowActionHref = '/dashboard/onboarding#workflow'
    workflowActionLabel = 'View workflow'
  } else {
    workflowStatus = 'in_progress'
    workflowIssueCode = 'workflow_not_confirmed'
    workflowIssue = `Add ${WORKFLOW_PATH} to ${selectedRepository?.fullName ?? 'the repository'} and commit it. Then confirm the workflow is added.`
    workflowEvidence = 'No workflow run has reported to DiffGuard yet.'
    workflowActionHref = '/dashboard/onboarding#workflow'
    workflowActionLabel = 'Add workflow'
  }

  const workflowStep: OnboardingStep = {
    key: 'workflow',
    title: 'Add the DiffGuard workflow',
    description:
      'Run the existing AI Code Reviewer Action on pull-request events and send its report to DiffGuard.',
    status: workflowStatus,
    complete: workflowStatus === 'completed' || workflowStatus === 'user_confirmed',
    userConfirmedOnly: workflowStatus === 'user_confirmed',
    evidence: workflowEvidence,
    updatedAt:
      workflowRunCount > 0 ? latestWorkflowRunAt : workflowConfirmationRow?.confirmed_at ?? null,
    issue: workflowIssue,
    issueCode: workflowIssueCode,
    actionHref: workflowActionHref,
    actionLabel: workflowActionLabel,
    actionExternal: workflowActionExternal,
  }

  // --- Step 6: First pull-request review -----------------------------------
  let firstPrStatus: OnboardingStepStatus
  let firstPrIssue: string | null = null
  let firstPrIssueCode: string | null = null
  let firstPrEvidence: string
  let firstPrActionHref: string | null
  let firstPrActionLabel: string | null
  let firstPrActionExternal = false

  const workflowStepDone = workflowStatus === 'completed' || workflowStatus === 'user_confirmed'
  if (repoDependency) {
    firstPrStatus = repoDependency.status
    firstPrIssue = repoDependency.issue
    firstPrIssueCode = repoDependency.issueCode
    firstPrEvidence = 'No pull request has been recorded yet.'
    firstPrActionHref = repoDependency.actionHref
    firstPrActionLabel = repoDependency.actionLabel
    firstPrActionExternal = repoDependency.actionExternal
  } else if (selectedRepository && reviewResultCount > 0) {
    firstPrStatus = 'completed'
    firstPrEvidence = `${plural(reviewResultCount, 'review result')} received for ${selectedRepository.fullName}.`
    firstPrActionHref = '/dashboard/first-review'
    firstPrActionLabel = 'Open first review'
  } else if (!workflowStepDone) {
    firstPrStatus = 'not_started'
    firstPrIssueCode = 'requires_workflow'
    firstPrIssue = 'Add and confirm the DiffGuard workflow before opening a pull request.'
    firstPrEvidence = 'No pull request has been recorded yet.'
    firstPrActionHref = workflowActionHref
    firstPrActionLabel = workflowActionLabel
    firstPrActionExternal = workflowActionExternal
  } else if (pullRequestCount > 0 || workflowRunCount > 0 || totalReviews > 0) {
    firstPrStatus = 'in_progress'
    firstPrIssueCode = 'review_pending'
    firstPrIssue =
      'The pull request or workflow was detected. DiffGuard is waiting for the review report. Keep this page open or select Refresh.'
    firstPrEvidence = `${plural(pullRequestCount, 'pull request')} and ${plural(
      workflowRunCount,
      'workflow run',
    )} detected for ${selectedRepository?.fullName ?? 'the selected repository'}; no review result yet.`
    firstPrActionHref = '/dashboard/first-review'
    firstPrActionLabel = 'View first review progress'
  } else {
    firstPrStatus = 'in_progress'
    firstPrIssueCode = 'waiting_for_pull_request'
    firstPrIssue = `Open a pull request or push a new commit to an existing pull request in ${selectedRepository?.fullName ?? 'the selected repository'}.`
    firstPrEvidence = 'No pull request has been reported yet.'
    firstPrActionHref = selectedRepository?.links.pulls ?? null
    firstPrActionLabel = 'Open pull requests on GitHub'
    firstPrActionExternal = Boolean(selectedRepository?.links.pulls)
  }

  const firstPrStep: OnboardingStep = {
    key: 'first_pull_request',
    title: 'Open a pull request',
    description:
      'Open a pull request or push a new commit to an existing pull request. DiffGuard marks this step complete only after a real review report arrives.',
    status: firstPrStatus,
    complete: firstPrStatus === 'completed',
    userConfirmedOnly: false,
    evidence: firstPrEvidence,
    updatedAt: latestReviewResultAt,
    issue: firstPrIssue,
    issueCode: firstPrIssueCode,
    actionHref: firstPrActionHref,
    actionLabel: firstPrActionLabel,
    actionExternal: firstPrActionExternal,
  }

  const steps = [githubStep, selectStep, credentialStep, secretsStep, workflowStep, firstPrStep]
  const completedSteps = steps.filter(
    (step) => step.status === 'completed' || step.status === 'user_confirmed',
  ).length
  const nextStep =
    steps.find((step) => step.status !== 'completed' && step.status !== 'user_confirmed') ?? null
  const allComplete = steps.every(
    (step) => step.status === 'completed' || step.status === 'user_confirmed',
  )

  const workflowDispatchUrl =
    selectedRepository && selectedRepository.defaultBranch
      ? `https://github.com/${selectedRepository.owner}/${selectedRepository.name}/actions/workflows/${WORKFLOW_FILE_NAME}`
      : null

  return {
    workspace: { id: workspace.id, name: workspace.name, type: workspace.type, role: workspace.role },
    generatedAt: new Date().toISOString(),
    steps,
    completedSteps,
    trackedSteps: steps.length,
    allComplete,
    nextStepKey: nextStep?.key ?? null,
    firstReviewAvailable: Boolean(selectedRepository && (pullRequestCount > 0 || workflowRunCount > 0 || totalReviews > 0)),
    selectedRepositoryId,
    selectedRepository,
    repositoriesEmptyReason,
    confirmations: {
      actionsSecrets: secretsConfirmationRow
        ? {
            repositoryId: secretsConfirmationRow.repository_id,
            confirmedAt: secretsConfirmationRow.confirmed_at,
            confirmedByLogin: secretsConfirmationRow.github_login,
          }
        : null,
      workflow: workflowConfirmationRow
        ? {
            repositoryId: workflowConfirmationRow.repository_id,
            confirmedAt: workflowConfirmationRow.confirmed_at,
            confirmedByLogin: workflowConfirmationRow.github_login,
          }
        : null,
    },
    firstReview,
    guidance: [
      {
        key: 'open_review',
        title: 'Open the resulting review',
        description:
          'Open Reviews, choose the pull request, then open the review detail to see findings grouped by severity, workflow links and the Auto-Fix evidence.',
        href: '/dashboard/reviews',
      },
      {
        key: 'understand_results',
        title: 'Understand Auto-Fix and independent verification',
        description:
          'A fix attempt is not a verified fix. Tests and independent verification are separate records. A commit without independent verification is labelled Unverified. Only a passed independent verification shows as verified.',
        href: '/dashboard/verification',
      },
    ],
    github: {
      appConfigured,
      webhookConfigured,
      installationHref: installHref,
      installSettingsUrl,
      syncState: installation?.syncState ?? lastInstallation?.sync_state ?? null,
      syncError: installation?.syncError ?? lastInstallation?.sync_error ?? null,
      installationRowId: installation?.id ?? null,
      installationId: installation?.installationId ?? null,
      installationStatus: installation?.status ?? lastInstallation?.status ?? null,
      accountLogin: installation?.accountLogin ?? lastInstallation?.account_login ?? null,
      accountType: installation?.accountType ?? lastInstallation?.account_type ?? null,
      signedInLogin: actor?.githubLogin ?? null,
    },
    nvidia: {
      secretName: NVIDIA_SECRET_NAME,
      status: nvidia.status,
      confirmedAt: nvidia.confirmedAt,
      confirmedByLogin: nvidia.confirmedByLogin,
    },
    repositories,
    workflow: {
      path: WORKFLOW_PATH,
      fileName: WORKFLOW_FILE_NAME,
      actionRepository: ACTION_REPOSITORY,
      actionRef: ACTION_REF,
      dispatchUrl: workflowDispatchUrl,
    },
  }
}

// Referenced by the onboarding route and tests: active credential metadata is
// already embedded in repositories through listWorkspaceInstallations.
export async function getOnboardingCredentialMetadata(
  db: D1Database,
  workspaceId: string,
): Promise<Map<string, ActionCredentialMetadata>> {
  return getActiveCredentialMetadataForRepositories(db, workspaceId)
}
