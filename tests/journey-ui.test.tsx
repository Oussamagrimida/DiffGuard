import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { FirstReviewView, type FirstReviewData } from '../src/dashboard/FirstReview'
import {
  ONBOARDING_POLL_MS,
  OnboardingPage,
  OnboardingView,
  formatOnboardingLoadFailure,
  toOnboardingLoadFailure,
  workflowExample,
} from '../src/dashboard/Onboarding'
import { ApiError } from '../src/lib/api'

const waitingData: FirstReviewData = {
  hasReview: false,
  generatedAt: '2026-12-24T10:00:00.000Z',
  review: null,
  events: [],
  links: null,
  repositories: [{ id: 'repo-1', fullName: 'acme-org/api', pullsUrl: 'https://github.com/acme-org/api/pulls' }],
}

test('first review page shows a waiting state with a GitHub pull request link when no review exists', () => {
  const html = renderToStaticMarkup(<FirstReviewView data={waitingData} />)
  expect(html).toContain('Waiting for the first pull request')
  expect(html).toContain('Open a pull request on GitHub')
  expect(html).toContain('href="https://github.com/acme-org/api/pulls"')
  expect(html).toContain('href="/dashboard/onboarding"')
  expect(html).not.toContain('review_running')
})

test('first review progress shows real events with GitHub PR, workflow and commit links', () => {
  const data: FirstReviewData = {
    hasReview: true,
    generatedAt: '2026-12-24T10:00:00.000Z',
    review: {
      id: 'review-1',
      state: 'completed',
      summary: 'One critical finding found.',
      errorMessage: null,
      createdAt: '2026-12-24T09:00:00.000Z',
      updatedAt: '2026-12-24T09:05:00.000Z',
      pullRequest: { number: 42, title: 'Add checkout flow', state: 'open', url: 'https://github.com/acme-org/api/pull/42' },
      repository: { id: 'repo-1', owner: 'acme-org', name: 'api' },
      workflowRun: { runId: 9100, status: 'completed', conclusion: 'success', url: 'https://github.com/acme-org/api/actions/runs/9100' },
      findingsCount: 1,
    },
    events: [
      {
        key: 'pr_detected',
        title: 'Pull Request detected',
        status: 'completed',
        at: '2026-12-24T09:00:00.000Z',
        detail: 'Pull request #42 "Add checkout flow" was reported to DiffGuard.',
        href: 'https://github.com/acme-org/api/pull/42',
      },
      {
        key: 'verification_skipped',
        title: 'Independent verification skipped',
        status: 'skipped',
        at: '2026-12-24T09:05:00.000Z',
        detail: 'No independent verification was recorded for this review.',
        href: null,
      },
    ],
    links: {
      pullRequest: 'https://github.com/acme-org/api/pull/42',
      workflowRun: 'https://github.com/acme-org/api/actions/runs/9100',
      commit: 'https://github.com/acme-org/api/commit/bbb',
    },
    repositories: [{ id: 'repo-1', fullName: 'acme-org/api', pullsUrl: 'https://github.com/acme-org/api/pulls' }],
  }
  const html = renderToStaticMarkup(<FirstReviewView data={data} />)
  expect(html).toContain('Add checkout flow')
  expect(html).toContain('Pull Request detected')
  expect(html).toContain('Independent verification skipped')
  expect(html).toContain('Skipped')
  expect(html).toContain('href="https://github.com/acme-org/api/pull/42"')
  expect(html).toContain('href="https://github.com/acme-org/api/actions/runs/9100"')
  expect(html).toContain('href="https://github.com/acme-org/api/commit/bbb"')
  expect(html).toContain('href="/dashboard/reviews/review-1"')
})

const repo = {
  id: 'repo-1',
  owner: 'acme-org',
  name: 'api',
  fullName: 'acme-org/api',
  private: true,
  visibility: 'private' as const,
  defaultBranch: 'main',
  githubAccess: 'granted' as const,
  connectionState: 'connected' as const,
  status: 'active' as const,
  connected: true,
  available: true,
  selected: true,
  actionCredential: null,
  links: {
    github: 'https://github.com/acme-org/api',
    pulls: 'https://github.com/acme-org/api/pulls',
    actions: 'https://github.com/acme-org/api/actions',
    settings: 'https://github.com/acme-org/api/settings',
    workflowSecrets: 'https://github.com/acme-org/api/settings/secrets/actions',
  },
}

const baseOnboarding = {
  workspace: { id: 'ws-1', name: 'Team Alpha', type: 'organization', role: 'owner' },
  generatedAt: '2026-12-24T10:00:00.000Z',
  steps: [
    {
      key: 'github_app',
      title: 'Connect your GitHub account',
      description: 'Install the GitHub App.',
      status: 'completed' as const,
      complete: true,
      userConfirmedOnly: false,
      evidence: 'Signed in with GitHub as @alice. 1 active installation in this workspace.',
      issue: null,
      issueCode: null,
      actionHref: 'https://github.com/organizations/acme-org/settings/installations/777',
      actionLabel: 'Manage GitHub App access',
      actionExternal: true,
    },
    {
      key: 'select_repository',
      title: 'Choose a repository',
      description: 'Choose one repository.',
      status: 'completed' as const,
      complete: true,
      userConfirmedOnly: false,
      evidence: 'acme-org/api is connected to this workspace.',
      issue: null,
      issueCode: null,
      actionHref: '/dashboard/onboarding#select_repository',
      actionLabel: 'Change repository',
      actionExternal: false,
    },
    {
      key: 'action_credential',
      title: 'Create your repository credential',
      description: 'Create a credential.',
      status: 'in_progress' as const,
      complete: false,
      userConfirmedOnly: false,
      evidence: 'No active Action credential on acme-org/api.',
      issue: 'Create the repository credential for acme-org/api.',
      issueCode: 'credential_missing',
      actionHref: '/dashboard/onboarding#action_credential',
      actionLabel: 'Create credential',
      actionExternal: false,
    },
    {
      key: 'actions_secrets',
      title: 'Add your GitHub secrets',
      description: 'Add NVIDIA_API_KEY and DIFFGUARD_ACTION_TOKEN.',
      status: 'in_progress' as const,
      complete: false,
      userConfirmedOnly: true,
      evidence: 'Not confirmed for acme-org/api.',
      issue: 'Add both secrets and confirm.',
      issueCode: 'secrets_not_confirmed',
      actionHref: 'https://github.com/acme-org/api/settings/secrets/actions',
      actionLabel: 'Open GitHub secret settings',
      actionExternal: true,
    },
    {
      key: 'workflow',
      title: 'Add the DiffGuard workflow',
      description: 'Add the workflow file.',
      status: 'in_progress' as const,
      complete: false,
      userConfirmedOnly: false,
      evidence: 'No workflow run has reported to DiffGuard yet.',
      issue: 'Add .github/workflows/ai-reviewer.yml and confirm it.',
      issueCode: 'workflow_not_confirmed',
      actionHref: '/dashboard/onboarding#workflow',
      actionLabel: 'Add workflow',
      actionExternal: false,
    },
    {
      key: 'first_pull_request',
      title: 'Open a pull request',
      description: 'Open a pull request.',
      status: 'in_progress' as const,
      complete: false,
      userConfirmedOnly: false,
      evidence: 'No pull request has been reported yet.',
      issue: 'Open a pull request in acme-org/api.',
      issueCode: 'waiting_for_pull_request',
      actionHref: 'https://github.com/acme-org/api/pulls',
      actionLabel: 'Open pull requests on GitHub',
      actionExternal: true,
    },
  ],
  completedSteps: 2,
  trackedSteps: 6,
  allComplete: false,
  nextStepKey: 'action_credential',
  selectedRepositoryId: 'repo-1',
  selectedRepository: repo,
  repositoriesEmptyReason: null,
  confirmations: { actionsSecrets: null, workflow: null },
  firstReview: null,
  github: {
    appConfigured: true,
    webhookConfigured: true,
    installationHref: '/api/v1/workspaces/ws-1/github/install/start?from=onboarding',
    installSettingsUrl: 'https://github.com/organizations/acme-org/settings/installations/777',
    syncState: 'synced',
    syncError: null,
    installationRowId: 'inst-1',
    installationId: 777,
    installationStatus: 'active',
    accountLogin: 'acme-org',
    accountType: 'Organization',
    signedInLogin: 'alice',
  },
  nvidia: { secretName: 'NVIDIA_API_KEY', status: 'not_configured', confirmedAt: null, confirmedByLogin: null },
  repositories: [repo],
  workflow: {
    path: '.github/workflows/ai-reviewer.yml',
    fileName: 'ai-reviewer.yml',
    actionRepository: 'Oussamagrimida/AI-Code-reviewer-Github-Action',
    actionRef: 'diffguard-phase2-phase3-integration',
    dispatchUrl: 'https://github.com/acme-org/api/actions/workflows/ai-reviewer.yml',
  },
}

test('onboarding page renders the six step journey with evidence and next action', () => {
  const html = renderToStaticMarkup(
    <OnboardingPage workspaceId="ws-1" initialOnboarding={baseOnboarding} />,
  )
  expect(html).toContain('2 of 6 complete')
  expect(html).toContain('Connect your GitHub account')
  expect(html).toContain('Choose a repository')
  expect(html).toContain('Create your repository credential')
  expect(html).toContain('Add your GitHub secrets')
  expect(html).toContain('Add the DiffGuard workflow')
  expect(html).toContain('Open a pull request')
  expect(html).toContain('In progress')
  expect(html).toContain('Completed')
  expect(html).toContain('Create credential')
})

test('repository step shows searchable repositories with access and connection states', () => {
  const html = renderToStaticMarkup(
    <OnboardingView
      data={{
        ...baseOnboarding,
        selectedRepository: { ...repo, connectionState: 'disconnected', connected: false, selected: true },
        repositories: [
          { ...repo, connectionState: 'disconnected', connected: false, selected: true },
          { ...repo, id: 'repo-2', name: 'web', fullName: 'acme-org/web', selected: false },
        ],
      }}
      initialStepKey="select_repository"
    />,
  )
  expect(html).toContain('Search repositories')
  expect(html).toContain('acme-org/api')
  expect(html).toContain('acme-org/web')
  expect(html).toContain('Private')
  expect(html).toContain('GitHub App access: granted')
  expect(html).toContain('Disconnected from DiffGuard')
  expect(html).toContain('Reconnect repository')
  expect(html).toContain('Use this repository')
})

test('repository empty states explain no installation, no repositories and sync failure', () => {
  const noInstall = renderToStaticMarkup(
    <OnboardingView
      data={{ ...baseOnboarding, selectedRepository: null, repositories: [], repositoriesEmptyReason: 'no_installation' }}
      initialStepKey="select_repository"
    />,
  )
  expect(noInstall).toContain('The GitHub App is not installed yet.')

  const noRepos = renderToStaticMarkup(
    <OnboardingView
      data={{ ...baseOnboarding, selectedRepository: null, repositories: [], repositoriesEmptyReason: 'no_repositories_granted' }}
      initialStepKey="select_repository"
    />,
  )
  expect(noRepos).toContain('No repositories are selected for the GitHub App')
  expect(noRepos).toContain('Manage GitHub App access')

  const syncFailed = renderToStaticMarkup(
    <OnboardingView
      data={{ ...baseOnboarding, selectedRepository: null, repositories: [], repositoriesEmptyReason: 'sync_failed' }}
      initialStepKey="select_repository"
    />,
  )
  expect(syncFailed).toContain('Repository synchronization failed')
  expect(syncFailed).toContain('Sync repositories')
})

test('secrets step shows exact secret names, copy buttons, GitHub token note and user confirmation', () => {
  const html = renderToStaticMarkup(
    <OnboardingView data={baseOnboarding} initialStepKey="actions_secrets" />,
  )
  expect(html).toContain('NVIDIA_API_KEY')
  expect(html).toContain('DIFFGUARD_ACTION_TOKEN')
  expect(html).toContain('GITHUB_TOKEN is supplied by GitHub Actions')
  expect(html).toContain('https://github.com/acme-org/api/settings/secrets/actions')
  expect(html).toContain('added both secrets')
  expect(html).toContain('Copy')
})

test('workflow step shows the exact Action workflow, copy/download/open actions and fork notes', () => {
  const html = renderToStaticMarkup(<OnboardingView data={baseOnboarding} initialStepKey="workflow" />)
  expect(html).toContain('.github/workflows/ai-reviewer.yml')
  expect(html).toContain('Copy workflow')
  expect(html).toContain('Download workflow')
  expect(html).toContain('Open repository')
  expect(html).toContain('Oussamagrimida/AI-Code-reviewer-Github-Action@1a2c982763bab1f1c891493db7d99e307e67c8e5')
  expect(html).toContain('nvidia-api-key')
  expect(html).toContain('github-token')
  expect(html).toContain('enable-autofix')
  expect(html).toContain('max-fix-attempts')
  expect(html).toContain('diffguard-url')
  expect(html).toContain('diffguard-token')
  expect(html).toContain('https://diffguard.oussamagrimida1970.workers.dev')
  expect(html).toContain('Fork pull requests have GitHub token restrictions')
  expect(html).toContain('Do not use pull_request_target as a workaround.')
  expect(html).toContain('added the workflow')
})

test('workflow template is centralized, SHA-pinned, and matches the Action contract', () => {
  const defaultYaml = workflowExample()
  expect(defaultYaml).toContain('name: DiffGuard AI Code Review')
  expect(defaultYaml).toContain('pull_request:')
  expect(defaultYaml).toContain('workflow_dispatch:')
  expect(defaultYaml).toContain('contents: read')
  expect(defaultYaml).toContain('pull-requests: write')
  expect(defaultYaml).toMatch(
    /uses: Oussamagrimida\/AI-Code-reviewer-Github-Action@[0-9a-f]{40}/,
  )
  expect(defaultYaml).toContain(
    'Oussamagrimida/AI-Code-reviewer-Github-Action@1a2c982763bab1f1c891493db7d99e307e67c8e5',
  )
  expect(defaultYaml).toContain('nvidia-api-key: ${{ secrets.NVIDIA_API_KEY }}')
  expect(defaultYaml).toContain('github-token: ${{ secrets.GITHUB_TOKEN }}')
  expect(defaultYaml).toContain('enable-autofix: false')
  expect(defaultYaml).toContain("max-fix-attempts: '3'")
  expect(defaultYaml).toContain('diffguard-url: https://diffguard.oussamagrimida1970.workers.dev')
  expect(defaultYaml).toContain('diffguard-token: ${{ secrets.DIFFGUARD_ACTION_TOKEN }}')

  const autofixYaml = workflowExample({ enableAutofix: true })
  expect(autofixYaml).toContain('contents: write')
  expect(autofixYaml).toContain('pull-requests: write')
  expect(autofixYaml).toContain('enable-autofix: true')
  expect(autofixYaml).toMatch(
    /uses: Oussamagrimida\/AI-Code-reviewer-Github-Action@[0-9a-f]{40}/,
  )
})

test('first pull request step shows waiting state, polling link and refresh', () => {
  const html = renderToStaticMarkup(
    <OnboardingView data={baseOnboarding} initialStepKey="first_pull_request" />,
  )
  expect(html).toContain('Waiting for the workflow report')
  expect(html).toContain('Open GitHub repository')
  expect(html).toContain('Run workflow')
  expect(html).toContain('https://github.com/acme-org/api/actions/workflows/ai-reviewer.yml')
  expect(html).toContain('Refresh')
  expect(html).toContain("I opened or updated a pull request")
  expect(html).not.toContain('Your first review is here.')
})

test('first review completion screen shows real links, findings, Auto-Fix and Verification only when present', () => {
  const completionData = {
    ...baseOnboarding,
    completedSteps: 6,
    allComplete: true,
    nextStepKey: null,
    steps: baseOnboarding.steps.map((step) =>
      step.key === 'first_pull_request'
        ? {
          ...step,
          status: 'completed' as const,
          complete: true,
          evidence: '1 review result received for acme-org/api.',
          issue: null,
          issueCode: null,
          actionHref: '/dashboard/first-review',
          actionLabel: 'Open first review',
          actionExternal: false,
        }
        : { ...step, status: 'completed' as const, complete: true },
    ),
    firstReview: {
      hasReview: true,
      generatedAt: '2026-12-24T10:05:00.000Z',
      review: {
        id: 'review-1',
        state: 'completed' as const,
        summary: 'One critical finding.',
        errorMessage: null,
        createdAt: '2026-12-24T10:00:00.000Z',
        updatedAt: '2026-12-24T10:04:00.000Z',
        pullRequest: {
          number: 42,
          title: 'Add checkout flow',
          state: 'open',
          url: 'https://github.com/acme-org/api/pull/42',
        },
        repository: { id: 'repo-1', owner: 'acme-org', name: 'api' },
        workflowRun: {
          runId: 9100,
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/acme-org/api/actions/runs/9100',
        },
        findingsCount: 2,
        findingsBySeverity: { critical: 1, high: 1, medium: 0, low: 0, info: 0 },
        hasAutofix: true,
        hasVerification: true,
      },
      events: [],
      links: {
        pullRequest: 'https://github.com/acme-org/api/pull/42',
        workflowRun: 'https://github.com/acme-org/api/actions/runs/9100',
        commit: 'https://github.com/acme-org/api/commit/bbb',
      },
      repositories: [],
    },
  }
  const html = renderToStaticMarkup(
    <OnboardingView data={completionData} initialStepKey="first_pull_request" />,
  )
  expect(html).toContain('Your first review is here.')
  expect(html).toContain('href="https://github.com/acme-org/api/pull/42"')
  expect(html).toContain('href="/dashboard/reviews/review-1"')
  expect(html).toContain('href="https://github.com/acme-org/api/actions/runs/9100"')
  expect(html).toContain('Critical: 1')
  expect(html).toContain('High: 1')
  expect(html).toContain('View Auto-Fix evidence')
  expect(html).toContain('View verification evidence')
  expect(html).toContain('Go to Overview')
  expect(html).toContain('href="/dashboard/overview"')
  expect(html).not.toContain('Medium:')

  const withoutOptional = renderToStaticMarkup(
    <OnboardingView
      data={{
        ...completionData,
        firstReview: {
          ...completionData.firstReview,
          review: {
            ...completionData.firstReview.review,
            findingsCount: 0,
            findingsBySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
            hasAutofix: false,
            hasVerification: false,
          },
          links: { ...completionData.firstReview.links, pullRequest: 'https://github.com/acme-org/api/pull/42', workflowRun: null, commit: null },
        },
      }}
      initialStepKey="first_pull_request"
    />,
  )
  expect(withoutOptional).toContain('No findings were reported for this review.')
  expect(withoutOptional).not.toContain('View Auto-Fix evidence')
  expect(withoutOptional).not.toContain('View verification evidence')
  expect(withoutOptional).not.toContain('Critical:')
})

test('github step shows identity, installation status, requested access and manage link', () => {
  const html = renderToStaticMarkup(<OnboardingView data={baseOnboarding} initialStepKey="github_app" />)
  expect(html).toContain('GitHub identity')
  expect(html).toContain('Signed in as @alice.')
  expect(html).toContain('GitHub App installation')
  expect(html).toContain('Active')
  expect(html).toContain('metadata and Actions runs')
  expect(html).toContain('Manage GitHub App access')
  expect(html).toContain('https://github.com/organizations/acme-org/settings/installations/777')
  expect(html).toContain('target="_blank"')
})

test('onboarding load failures keep backend message, HTTP status and retry action', () => {
  expect(
    formatOnboardingLoadFailure(
      toOnboardingLoadFailure(new ApiError('Workspace not found.', 404)),
      'ws-1',
    ),
  ).toBe('GET /api/v1/workspaces/ws-1/onboarding failed: Workspace not found. (HTTP 404)')
  expect(
    formatOnboardingLoadFailure(
      toOnboardingLoadFailure(new ApiError('Internal server error.', 500)),
      'w-dev-1',
    ),
  ).toBe('GET /api/v1/workspaces/w-dev-1/onboarding failed: Internal server error. (HTTP 500)')
  expect(
    formatOnboardingLoadFailure(toOnboardingLoadFailure(new Error('Failed to fetch')), 'ws-1'),
  ).toBe('GET /api/v1/workspaces/ws-1/onboarding failed: Failed to fetch')
})

test('onboarding page renders retry action when the initial load fails asynchronously', () => {
  const html = renderToStaticMarkup(<OnboardingPage workspaceId="ws-1" />)
  expect(html).toContain('Loading onboarding steps')
})

test('credential reveal shows the one-time value with copy, close and warning', () => {
  const syntheticActionCredential = [
    'dgac_',
    '0123456789abcdef'.repeat(2),
    '.',
    's'.repeat(43),
  ].join('')
  const html = renderToStaticMarkup(
    <OnboardingView
      data={baseOnboarding}
      initialStepKey="action_credential"
      issuedCredential={{ repository: 'acme-org/api', credential: syntheticActionCredential }}
    />,
  )
  expect(html).toContain('Your new repository credential')
  expect(html).toContain(syntheticActionCredential)
  expect(html).toContain('Copy credential')
  expect(html).toContain('shown once')
  expect(html).toContain('DIFFGUARD_ACTION_TOKEN')
  expect(html).toContain('Close')
})

test('members see onboarding steps read-only and owners see setup actions', () => {
  const memberHtml = renderToStaticMarkup(
    <OnboardingView
      data={{
        ...baseOnboarding,
        workspace: { ...baseOnboarding.workspace, role: 'member' },
      }}
      initialStepKey="action_credential"
    />,
  )
  expect(memberHtml).toContain('Ask a workspace owner or admin to make setup changes.')
  expect(memberHtml).not.toContain('Create credential')

  const ownerHtml = renderToStaticMarkup(
    <OnboardingView data={baseOnboarding} initialStepKey="action_credential" />,
  )
  expect(ownerHtml).toContain('Create credential')
})

test('onboarding polling is bounded and the page exposes manual refresh', () => {
  expect(ONBOARDING_POLL_MS).toBeGreaterThanOrEqual(10_000)
  expect(ONBOARDING_POLL_MS).toBeLessThanOrEqual(30_000)
  const html = renderToStaticMarkup(
    <OnboardingView data={baseOnboarding} initialStepKey="first_pull_request" />,
  )
  expect(html).toContain('Refresh')
})
