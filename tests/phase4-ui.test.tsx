import { expect, test } from 'bun:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  AutofixListView,
  FindingsListView,
  VerificationListView,
} from '../src/dashboard/ActivityLists'
import { ProvidersView } from '../src/dashboard/AIProviders'
import { OnboardingPage } from '../src/dashboard/Onboarding'
import { SettingsView } from '../src/dashboard/Settings'
import { TeamViewForTest } from '../src/dashboard/Team'
import { WorkspaceSwitcher } from '../src/dashboard/WorkspaceSwitcher'
import { Pricing } from '../src/sections/Pricing'
import { Cta } from '../src/sections/Cta'
import { SessionContext, type Me, type SessionValue } from '../src/lib/session'

const me: Me = {
  user: {
    id: 'user-1',
    githubLogin: 'alice',
    name: 'Alice Dev',
    email: 'alice@example.test',
    avatarUrl: null,
  },
  workspace: { id: 'ws-1', name: 'Team Alpha', type: 'organization', role: 'owner' },
  workspaces: [
    { id: 'ws-1', name: 'Team Alpha', type: 'organization', role: 'owner' },
    { id: 'ws-2', name: 'Personal workspace', type: 'personal', role: 'owner' },
  ],
}

function withSession(node: ReactNode, status: SessionValue['status'] = 'ready', sessionMe: Me | null = me): string {
  const value: SessionValue = {
    status,
    me: sessionMe,
    signOut: async () => {},
    refresh: async () => {},
    switchWorkspace: async () => {},
    createWorkspace: async () => {},
  }
  return renderToStaticMarkup(<SessionContext.Provider value={value}>{node}</SessionContext.Provider>)
}

test('closing call to action offers free signup instead of a waitlist demo form', () => {
  const html = withSession(<Cta />, 'signedOut', null)
  expect(html).toContain('Make every code review easier to trust.')
  expect(html).toContain('Open DiffGuard')
  expect(html).toContain('href="/signup"')
  expect(html).toContain('href="/login"')
  expect(html).toContain('Free to use. Works with your existing GitHub workflow.')
  expect(html).not.toContain('early access')
  expect(html).not.toContain('Demo form')
  expect(html).not.toContain('type="email"')
})

test('pricing page shows a free product with no paid tiers or billing wording', () => {
  const html = renderToStaticMarkup(<Pricing />)
  expect(html).toContain('Free for now. No plans. No card.')
  expect(html).toContain('for now, for everyone')
  expect(html).toContain('no subscription plans, paid tiers, billing or payment-based limits')
  expect(html).toContain('Get started')
  // No old paid plan names, prices or checkout wording.
  expect(html).not.toContain('Solo')
  expect(html).not.toContain('Business')
  expect(html).not.toContain('$15')
  expect(html).not.toContain('$30')
  expect(html).not.toContain('Checkout')
  expect(html).not.toContain('Popular')
})

const onboardingRepo = {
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

const onboardingData = {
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
      updatedAt: '2026-12-24T09:00:00.000Z',
      issue: null,
      issueCode: null,
      actionHref: 'https://github.com/settings/installations/777',
      actionLabel: 'Manage GitHub App access',
      actionExternal: true,
    },
    {
      key: 'select_repository',
      title: 'Choose a repository',
      description: 'Select one repository.',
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
      description: 'Create a one-time credential.',
      status: 'in_progress' as const,
      complete: false,
      userConfirmedOnly: false,
      evidence: 'No active Action credential on acme-org/api.',
      issue: 'Create the repository credential.',
      issueCode: 'credential_missing',
      actionHref: '/dashboard/onboarding#action_credential',
      actionLabel: 'Create credential',
      actionExternal: false,
    },
    {
      key: 'actions_secrets',
      title: 'Add your GitHub secrets',
      description: 'Add both repository secrets.',
      status: 'user_confirmed' as const,
      complete: true,
      userConfirmedOnly: true,
      evidence: 'Confirmed by @alice. DiffGuard cannot read repository secrets, so this is user-confirmed and not independently verified.',
      issue: null,
      issueCode: null,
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
      status: 'not_started' as const,
      complete: false,
      userConfirmedOnly: false,
      evidence: 'No pull request has been reported yet.',
      issue: 'Add and confirm the DiffGuard workflow first.',
      issueCode: 'requires_workflow',
      actionHref: '/dashboard/onboarding#workflow',
      actionLabel: 'Add workflow',
      actionExternal: false,
    },
  ],
  completedSteps: 3,
  trackedSteps: 6,
  allComplete: false,
  nextStepKey: 'action_credential',
  selectedRepositoryId: 'repo-1',
  selectedRepository: onboardingRepo,
  repositoriesEmptyReason: null,
  confirmations: {
    actionsSecrets: { repositoryId: 'repo-1', confirmedAt: '2026-12-24T10:00:00.000Z', confirmedByLogin: 'alice' },
    workflow: null,
  },
  firstReview: null,
  github: {
    appConfigured: true,
    webhookConfigured: true,
    installationHref: '/api/v1/workspaces/ws-1/github/install/start?from=onboarding',
    installSettingsUrl: 'https://github.com/settings/installations/777',
    syncState: 'synced',
    syncError: null,
    installationRowId: 'inst-1',
    installationId: 777,
    installationStatus: 'active',
    accountLogin: 'acme-org',
    accountType: 'Organization',
    signedInLogin: 'alice',
  },
  nvidia: { secretName: 'NVIDIA_API_KEY', status: 'active', confirmedAt: '2026-12-24T10:00:00.000Z', confirmedByLogin: 'alice' },
  repositories: [onboardingRepo],
  workflow: {
    path: '.github/workflows/ai-reviewer.yml',
    fileName: 'ai-reviewer.yml',
    actionRepository: 'Oussamagrimida/AI-Code-reviewer-Github-Action',
    actionRef: 'diffguard-phase2-phase3-integration',
    dispatchUrl: 'https://github.com/acme-org/api/actions/workflows/ai-reviewer.yml',
  },
}

test('onboarding page shows progress, checklist, current step and help link', () => {
  const html = renderToStaticMarkup(<OnboardingPage workspaceId="ws-1" initialOnboarding={onboardingData} />)
  expect(html).toContain('Setup progress')
  expect(html).toContain('3 of 6 complete')
  expect(html).toContain('Team Alpha')
  expect(html).toContain('Create your repository credential')
  expect(html).toContain('No active Action credential on acme-org/api.')
  expect(html).toContain('User confirmed')
  expect(html).toContain('not independently verified')
  expect(html).toContain('Create credential')
  expect(html).toContain('Need help? Read the setup guide')
  expect(html).toContain('href="/docs"')
  expect(html).not.toContain('nvapi-')
  expect(/dgac_[0-9a-f]{32}\./.test(html)).toBe(false)
})

test('onboarding page does not invent completion when no steps are complete', () => {
  const html = renderToStaticMarkup(
    <OnboardingPage
      workspaceId="ws-1"
      initialOnboarding={{
        ...onboardingData,
        completedSteps: 0,
        allComplete: false,
        selectedRepositoryId: null,
        selectedRepository: null,
        repositories: [],
        steps: onboardingData.steps.map((step) => ({
          ...step,
          status: 'not_started' as const,
          complete: false,
          userConfirmedOnly: false,
          evidence: 'No real record yet.',
          issue: 'Start here.',
        })),
      }}
    />,
  )
  expect(html).toContain('0 of 6 complete')
  expect(html).not.toContain('Setup is complete')
  expect(html).toContain('Not started')
  expect(html).toContain('No real record yet.')
})

const members = [
  {
    userId: 'user-1',
    githubLogin: 'alice',
    name: 'Alice Dev',
    email: 'alice@example.test',
    avatarUrl: null,
    role: 'owner' as const,
    joinedAt: '2026-12-01T10:00:00.000Z',
  },
  {
    userId: 'user-2',
    githubLogin: 'bob',
    name: 'Bob Builder',
    email: 'bob@example.test',
    avatarUrl: null,
    role: 'member' as const,
    joinedAt: '2026-12-02T10:00:00.000Z',
  },
]

test('team view shows members, roles, invite form and pending invitation state without email delivery claims', () => {
  const html = renderToStaticMarkup(
    <TeamViewForTest
      workspaceId="ws-1"
      members={members}
      invitations={[
        {
          id: 'inv-1',
          email: 'carol@example.test',
          role: 'member',
          status: 'pending',
          createdAt: '2026-12-23T10:00:00.000Z',
          expiresAt: '2026-12-30T10:00:00.000Z',
        },
      ]}
      currentUserId="user-1"
      role="owner"
      initialInvitePath="/invite/one-time-token"
    />,
  )
  expect(html).toContain('Members')
  expect(html).toContain('Alice Dev')
  expect(html).toContain('Bob Builder')
  expect(html).toContain('Owner')
  expect(html).toContain('Member')
  expect(html).toContain('Invite a member')
  expect(html).toContain('DiffGuard does not send email')
  expect(html).toContain('No email was sent. Email delivery needs an external email provider.')
  expect(html).toContain('/invite/one-time-token')
  expect(html).toContain('Invitation link ready')
  expect(html).toContain('Pending invitations')
  expect(html).toContain('carol@example.test')
  expect(html).toContain('Revoke')
  expect(html).toContain('Change role: bob')
  expect(html).toContain('Remove')
})

test('team view hides management controls from plain members and protects the owner row', () => {
  const html = renderToStaticMarkup(
    <TeamViewForTest
      workspaceId="ws-1"
      members={members}
      invitations={[]}
      currentUserId="user-2"
      role="member"
    />,
  )
  expect(html).toContain('Members')
  expect(html).not.toContain('Invite a member')
  expect(html).not.toContain('Change role')
  // Only the owner has a persisted-management note; no fake completed state.
  expect(html).toContain('The workspace owner cannot be removed or changed.')
})

const providerCredential = {
  provider: 'nvidia' as const,
  label: 'NVIDIA API key',
  secretName: 'NVIDIA_API_KEY',
  status: 'active' as const,
  confirmedAt: '2026-12-24T10:00:00.000Z',
  confirmedBy: 'user-1',
  confirmedByLogin: 'alice',
  userConfirmed: true,
  verificationNote:
    'Confirmed by a workspace member. DiffGuard cannot read your GitHub secrets, so this confirmation is not independently verified.',
}

const providerRepos = [
  {
    id: 'repo-1',
    githubId: 1001,
    owner: 'acme-org',
    name: 'api',
    defaultBranch: 'main',
    private: true,
    status: 'active' as const,
    autofixEnabled: false,
    actionCredential: null,
    links: {
      github: 'https://github.com/acme-org/api',
      actions: 'https://github.com/acme-org/api/actions',
      settings: 'https://github.com/acme-org/api/settings',
      workflowSecrets: 'https://github.com/acme-org/api/settings/secrets/actions',
    },
  },
]

test('NVIDIA provider view explains manual setup, never asks for the key and labels user confirmation', () => {
  const html = renderToStaticMarkup(
    <ProvidersView
      workspaceId="ws-1"
      role="owner"
      credential={providerCredential}
      repositories={providerRepos}
    />,
  )
  expect(html).toContain('NVIDIA API key')
  expect(html).toContain('NVIDIA_API_KEY')
  expect(html).toContain('Confirmed by you')
  expect(html).toContain('not independent verification')
  expect(html).toContain('DiffGuard never stores the NVIDIA API key value.')
  expect(html).toContain('Automated secret creation is not available')
  expect(html).toContain('Metadata (read) and Actions (read)')
  expect(html).toContain('Re-confirm after replacing the key')
  expect(html).toContain('Remove confirmation')
  expect(html).toContain('Open GitHub secret settings')
  expect(html).toContain('https://github.com/acme-org/api/settings/secrets/actions')
  // No input for a key value exists in the page.
  expect(html).not.toContain('type="password"')
  expect(html).not.toContain('nvapi-')

  const unconfigured = renderToStaticMarkup(
    <ProvidersView
      workspaceId="ws-1"
      role="owner"
      credential={{
        ...providerCredential,
        status: 'not_configured',
        confirmedAt: null,
        confirmedBy: null,
        confirmedByLogin: null,
        userConfirmed: false,
      }}
      repositories={[]}
    />,
  )
  expect(unconfigured).toContain('Not confirmed')
  expect(unconfigured).toContain('I added NVIDIA_API_KEY to my repository secrets')
  expect(unconfigured).toContain('Connect a repository first')

  const memberView = renderToStaticMarkup(
    <ProvidersView workspaceId="ws-1" role="member" credential={providerCredential} repositories={providerRepos} />,
  )
  expect(memberView).toContain('Only workspace owners and admins can confirm or remove provider setup.')
  expect(memberView).not.toContain('Re-confirm after replacing the key')
})

test('workspace settings show free notice, editable name for owners and read-only values for members', () => {
  const ownerHtml = withSession(<SettingsView me={me} />)
  expect(ownerHtml).toContain('Team Alpha')
  expect(ownerHtml).toContain('DiffGuard is free for now. There are no plans, subscriptions or payment features.')
  expect(ownerHtml).toContain('Save name')
  expect(ownerHtml).toContain('Alice Dev')
  expect(ownerHtml).toContain('@alice')
  expect(ownerHtml).toContain('Sign out of all sessions')
  expect(ownerHtml).not.toContain('Plan')

  const memberHtml = withSession(
    <SettingsView me={{ ...me, workspace: { ...me.workspace, role: 'member' } }} />,
  )
  expect(memberHtml).toContain('Only workspace owners and admins can rename the workspace.')
  expect(memberHtml).not.toContain('Save name')
})

test('workspace switcher lists workspaces and offers a new workspace form', () => {
  const html = withSession(<WorkspaceSwitcherForTest />)
  expect(html).toContain('Switch workspace')
  expect(html).toContain('Team Alpha')
  expect(html).toContain('Personal workspace')
  expect(html).toContain('New workspace')
})

function WorkspaceSwitcherForTest() {
  return <WorkspaceSwitcher me={me} />
}

const finding = {
  id: 'finding-1',
  reviewId: 'review-1',
  path: 'src/checkout.ts',
  line: 18,
  severity: 'high',
  confidence: 0.92,
  title: 'Cart can be empty',
  rationale: 'Cart can be empty when totals are summed.',
  status: 'open',
}

test('findings list shows real findings and an honest empty state', () => {
  const html = renderToStaticMarkup(<FindingsListView findings={[finding]} />)
  expect(html).toContain('src/checkout.ts:18')
  expect(html).toContain('Cart can be empty')
  expect(html).toContain('High')
  expect(html).toContain('92% confidence')
  expect(html).toContain('href="/dashboard/reviews/review-1"')

  const empty = renderToStaticMarkup(<FindingsListView findings={[]} />)
  expect(empty).toContain('No findings recorded yet')
  expect(empty).not.toContain('src/checkout.ts')
})

const attempt = {
  reviewId: 'review-1',
  reviewStatus: 'unverified',
  attemptNumber: 1,
  status: 'unverified',
  commitSha: 'b'.repeat(40),
  commitUrl: `https://github.com/acme-org/api/commit/${'b'.repeat(40)}`,
  changedFiles: ['src/checkout.ts'],
  rollbackStatus: null,
  failureReason: null,
  createdAt: '2026-12-23T10:00:00.000Z',
  pullRequest: { number: 42, title: 'Add checkout flow' },
  repository: { owner: 'acme-org', name: 'api' },
}

test('Auto-Fix list labels an unverified commit honestly and has an empty state', () => {
  const html = renderToStaticMarkup(<AutofixListView attempts={[attempt]} />)
  expect(html).toContain('Attempt 1')
  expect(html).toContain('Unverified')
  expect(html).toContain('Committed but not independently verified.')
  expect(html).toContain('src/checkout.ts')
  expect(html).toContain('href="/dashboard/reviews/review-1"')

  const empty = renderToStaticMarkup(<AutofixListView attempts={[]} />)
  expect(empty).toContain('No fix attempts yet')
})

test('verification list keeps tests and independent verification in separate sections', () => {
  const independent = {
    id: 'run-1',
    kind: 'independent' as const,
    status: 'failed',
    command: 'independent verification',
    exitCode: 1,
    timedOut: false,
    verified: false,
    failureReason: 'independent_verification_failed',
    createdAt: '2026-12-23T10:00:00.000Z',
    reviewId: 'review-1',
    attemptNumber: 1,
    pullRequest: { number: 42, title: 'Add checkout flow' },
    repository: { owner: 'acme-org', name: 'api' },
  }
  const testRun = {
    ...independent,
    id: 'run-2',
    kind: 'test' as const,
    status: 'passed',
    command: 'pytest -q',
    exitCode: 0,
    verified: null,
    failureReason: null,
  }
  const html = renderToStaticMarkup(<VerificationListView runs={[independent, testRun]} />)
  expect(html).toContain('Independent verification')
  expect(html).toContain('Independent verification runs are separate from test commands.')
  expect(html).toContain('Tests and basic validation')
  expect(html).toContain('Passed tests alone are not independent verification.')
  expect(html).toContain('independent verification')
  expect(html).toContain('pytest -q')
  expect(html).toContain('Failed')
  expect(html).toContain('Passed')
  // The independent section appears before the tests section.
  expect(html.indexOf('Independent verification runs are separate')).toBeLessThan(
    html.indexOf('Passed tests alone are not independent verification.'),
  )

  const onlyTests = renderToStaticMarkup(<VerificationListView runs={[testRun]} />)
  expect(onlyTests).toContain('No independent verification runs recorded.')
  expect(onlyTests).not.toContain('Independent verification passed')

  const empty = renderToStaticMarkup(<VerificationListView runs={[]} />)
  expect(empty).toContain('No verification runs yet')
})

