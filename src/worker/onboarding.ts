// Guided onboarding state derived from real workspace records.
//
// Every completed step has concrete evidence in D1. Steps that DiffGuard cannot
// observe (the NVIDIA secret value, opening a review, understanding results)
// stay informational or clearly labeled as user-confirmed.

import { getNvidiaProviderView, NVIDIA_SECRET_NAME } from './providerCredentials'

export type OnboardingStepKey =
  | 'workspace'
  | 'github_app'
  | 'repository'
  | 'action_credential'
  | 'nvidia_key'
  | 'workflow'
  | 'first_review'

export type OnboardingStep = {
  key: OnboardingStepKey
  title: string
  description: string
  complete: boolean
  // True when the step depends on a user confirmation rather than a value
  // DiffGuard can verify itself.
  userConfirmedOnly: boolean
  evidence: string
  actionHref: string | null
  actionLabel: string | null
}

export type OnboardingGuidanceItem = {
  key: 'open_review' | 'understand_results'
  title: string
  description: string
  href: string | null
}

export type OnboardingState = {
  workspace: { id: string; name: string; type: string; role: string }
  steps: OnboardingStep[]
  completedSteps: number
  trackedSteps: number
  allComplete: boolean
  nextStepKey: OnboardingStepKey | null
  guidance: OnboardingGuidanceItem[]
  github: {
    appConfigured: boolean
    webhookConfigured: boolean
    installationHref: string
  }
  nvidia: {
    secretName: string
    status: string
    confirmedAt: string | null
    confirmedByLogin: string | null
  }
  repositories: Array<{
    id: string
    fullName: string
    workflowSecretsUrl: string
    actionsUrl: string
  }>
}

type Counts = {
  activeInstallations: number
  activeRepositories: number
  activeCredentials: number
  workflowRuns: number
  completedReviews: number
  failedReviews: number
  totalReviews: number
}

async function getCounts(db: D1Database, workspaceId: string): Promise<Counts> {
  const one = async (sql: string, ...params: unknown[]): Promise<number> => {
    const row = await db
      .prepare(sql)
      .bind(...params)
      .first<{ n: number | string }>()
    return Number(row?.n ?? 0) || 0
  }
  const [
    activeInstallations,
    activeRepositories,
    activeCredentials,
    workflowRuns,
    completedReviews,
    failedReviews,
    totalReviews,
  ] = await Promise.all([
    one("SELECT COUNT(*) AS n FROM github_installations WHERE workspace_id = ? AND status = 'active'", workspaceId),
    one("SELECT COUNT(*) AS n FROM repositories WHERE workspace_id = ? AND status = 'active'", workspaceId),
    one(
      `SELECT COUNT(*) AS n FROM action_credentials c
       JOIN repositories r ON r.id = c.repository_id
       WHERE c.workspace_id = ? AND c.status = 'active' AND r.workspace_id = ? AND r.status = 'active'`,
      workspaceId,
      workspaceId,
    ),
    one('SELECT COUNT(*) AS n FROM workflow_runs WHERE workspace_id = ?', workspaceId),
    one("SELECT COUNT(*) AS n FROM reviews WHERE workspace_id = ? AND status = 'completed'", workspaceId),
    one("SELECT COUNT(*) AS n FROM reviews WHERE workspace_id = ? AND status = 'failed'", workspaceId),
    one('SELECT COUNT(*) AS n FROM reviews WHERE workspace_id = ?', workspaceId),
  ])
  return {
    activeInstallations,
    activeRepositories,
    activeCredentials,
    workflowRuns,
    completedReviews,
    failedReviews,
    totalReviews,
  }
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : word + 's'}`
}

export async function getWorkspaceOnboarding(
  db: D1Database,
  workspace: { id: string; name: string; type: string; role: string },
  env: { GITHUB_APP_SLUG?: string; GITHUB_APP_ID?: string; GITHUB_APP_PRIVATE_KEY?: string; GITHUB_WEBHOOK_SECRET?: string },
): Promise<OnboardingState> {
  const [counts, nvidia, repoRows] = await Promise.all([
    getCounts(db, workspace.id),
    getNvidiaProviderView(db, workspace.id),
    db
      .prepare(
        `SELECT id, owner, name FROM repositories
         WHERE workspace_id = ? AND status = 'active'
         ORDER BY owner, name LIMIT 20`,
      )
      .bind(workspace.id)
      .all<{ id: string; owner: string; name: string }>(),
  ])

  const appConfigured = Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY && env.GITHUB_APP_SLUG)
  const webhookConfigured = Boolean(env.GITHUB_WEBHOOK_SECRET)
  const appDone = counts.activeInstallations > 0
  const repoDone = counts.activeRepositories > 0
  const credentialDone = counts.activeCredentials > 0
  const nvidiaDone = nvidia.status === 'active' && nvidia.userConfirmed
  const workflowDone = counts.workflowRuns > 0
  const reviewDone = counts.completedReviews > 0

  const steps: OnboardingStep[] = [
    {
      key: 'workspace',
      title: 'Create or select a workspace',
      description: 'Workspaces keep repositories, reviews and credentials separate.',
      complete: true,
      userConfirmedOnly: false,
      evidence: `Active workspace "${workspace.name}" (${workspace.role}).`,
      actionHref: '/dashboard/settings',
      actionLabel: 'Workspace settings',
    },
    {
      key: 'github_app',
      title: 'Install the DiffGuard GitHub App',
      description: 'Install the App on a personal account or organization and select repositories.',
      complete: appDone,
      userConfirmedOnly: false,
      evidence: appDone
        ? `${plural(counts.activeInstallations, 'active installation')} in this workspace.`
        : 'No active GitHub App installation in this workspace.',
      actionHref: '/dashboard/repositories',
      actionLabel: appDone ? 'Manage installations' : 'Install GitHub App',
    },
    {
      key: 'repository',
      title: 'Connect a GitHub repository',
      description: 'Connected repositories can send review results to this workspace.',
      complete: repoDone,
      userConfirmedOnly: false,
      evidence: repoDone
        ? `${plural(counts.activeRepositories, 'connected repository')}.`
        : 'No connected repository yet.',
      actionHref: '/dashboard/repositories',
      actionLabel: 'Repository settings',
    },
    {
      key: 'action_credential',
      title: 'Create a repository Action credential',
      description: 'The credential in DIFFGUARD_ACTION_TOKEN signs review and Auto-Fix reports.',
      complete: credentialDone,
      userConfirmedOnly: false,
      evidence: credentialDone
        ? `${plural(counts.activeCredentials, 'active credential')} on connected repositories.`
        : 'No active Action credential on a connected repository.',
      actionHref: '/dashboard/repositories',
      actionLabel: 'Manage credentials',
    },
    {
      key: 'nvidia_key',
      title: 'Configure the NVIDIA API key',
      description: 'Add NVIDIA_API_KEY as a GitHub Actions repository secret for each repository.',
      complete: nvidiaDone,
      userConfirmedOnly: nvidiaDone,
      evidence: nvidiaDone
        ? `Confirmed by ${nvidia.confirmedByLogin ? '@' + nvidia.confirmedByLogin : 'a workspace member'}${nvidia.confirmedAt ? ' on ' + nvidia.confirmedAt.slice(0, 10) : ''}. DiffGuard cannot read repository secrets, so this is not independently verified.`
        : 'Not confirmed. DiffGuard cannot read repository secrets.',
      actionHref: '/dashboard/ai-providers',
      actionLabel: 'NVIDIA key setup',
    },
    {
      key: 'workflow',
      title: 'Add the GitHub Actions workflow',
      description: 'Add a workflow that runs the AI Code Reviewer Action on pull requests.',
      complete: workflowDone,
      userConfirmedOnly: false,
      evidence: workflowDone
        ? `${plural(counts.workflowRuns, 'workflow run')} reported by the Action.`
        : 'No workflow run has reported to DiffGuard yet. Copy the workflow example in onboarding or repositories.',
      actionHref: '/dashboard/onboarding',
      actionLabel: 'Workflow example',
    },
    {
      key: 'first_review',
      title: 'Run the first pull-request review',
      description: 'Open a pull request so the workflow reviews it and reports a final result.',
      complete: reviewDone,
      userConfirmedOnly: false,
      evidence: reviewDone
        ? `${plural(counts.completedReviews, 'completed review')} in this workspace.`
        : counts.failedReviews > 0
          ? `${plural(counts.failedReviews, 'failed review')} and no completed review yet. Check the workflow logs and the review failure reason.`
          : counts.totalReviews > 0
            ? `${plural(counts.totalReviews, 'review')} recorded, none completed yet.`
            : 'No review has been recorded yet.',
      actionHref: reviewDone ? '/dashboard/reviews' : '/dashboard/repositories',
      actionLabel: reviewDone ? 'Open reviews' : 'Check repository setup',
    },
  ]

  const completedSteps = steps.filter((step) => step.complete).length
  const nextStep = steps.find((step) => !step.complete) ?? null
  const repositories = (repoRows.results ?? []).map((row) => ({
    id: row.id,
    fullName: `${row.owner}/${row.name}`,
    workflowSecretsUrl: `https://github.com/${row.owner}/${row.name}/settings/secrets/actions`,
    actionsUrl: `https://github.com/${row.owner}/${row.name}/actions`,
  }))

  return {
    workspace: { id: workspace.id, name: workspace.name, type: workspace.type, role: workspace.role },
    steps,
    completedSteps,
    trackedSteps: steps.length,
    allComplete: completedSteps === steps.length,
    nextStepKey: nextStep?.key ?? null,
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
      installationHref: `/api/v1/workspaces/${workspace.id}/github/install/start`,
    },
    nvidia: {
      secretName: NVIDIA_SECRET_NAME,
      status: nvidia.status,
      confirmedAt: nvidia.confirmedAt,
      confirmedByLogin: nvidia.confirmedByLogin,
    },
    repositories,
  }
}
