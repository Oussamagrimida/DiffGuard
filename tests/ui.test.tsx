import { expect, test } from 'bun:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AccountMenu } from '../src/components/AccountMenu'
import { RepositoriesEmptyState } from '../src/dashboard/Repositories'
import {
  ReviewCard,
  ReviewDetailView,
  ReviewsEmptyState,
  ReviewsPage,
} from '../src/dashboard/Reviews'
import { SessionContext, type Me, type SessionValue } from '../src/lib/session'
import { Hero } from '../src/sections/Hero'
import { Nav } from '../src/sections/Nav'

const alice: Me = {
  user: {
    id: 'user-1',
    githubLogin: 'alice',
    name: 'Alice Dev',
    email: 'alice@example.test',
    avatarUrl: null,
  },
  workspace: { id: 'ws-1', name: 'Personal workspace', type: 'personal', role: 'owner' },
}

function withSession(status: SessionValue['status'], me: Me | null, node: ReactNode): string {
  const value: SessionValue = {
    status,
    me,
    signOut: async () => {},
    refresh: async () => {},
    switchWorkspace: async () => {},
    createWorkspace: async () => {},
  }
  return renderToStaticMarkup(<SessionContext.Provider value={value}>{node}</SessionContext.Provider>)
}

test('landing navigation shows signed-out actions only when signed out', () => {
  const signedOut = withSession('signedOut', null, <Nav />)
  expect(signedOut).toContain('Sign in')
  expect(signedOut).toContain('Start for free')
  expect(signedOut).not.toContain('Open dashboard')

  const signedIn = withSession('ready', alice, <Nav />)
  expect(signedIn).toContain('Dashboard')
  expect(signedIn).toContain('Account menu for Alice Dev')
  expect(signedIn).toContain('href="/dashboard"')
  expect(signedIn).not.toContain('Sign in')
  expect(signedIn).not.toContain('Start for free')

  // While the session loads, no signed-out buttons flash in the navigation.
  const loading = withSession('loading', null, <Nav />)
  expect(loading).not.toContain('Sign in')
  expect(loading).not.toContain('Start for free')
  expect(loading).not.toContain('Dashboard')
})

test('landing hero and account menu follow the authenticated session', () => {
  const signedOutHero = withSession('signedOut', null, <Hero />)
  expect(signedOutHero).toContain('Start for free')
  expect(signedOutHero).toContain('href="/signup"')
  expect(signedOutHero).not.toContain('Open dashboard')

  const signedInHero = withSession('ready', alice, <Hero />)
  expect(signedInHero).toContain('Open dashboard')
  expect(signedInHero).toContain('href="/dashboard"')
  expect(signedInHero).not.toContain('Start for free')

  const loadingHero = withSession('loading', null, <Hero />)
  expect(loadingHero).not.toContain('Start for free')
  expect(loadingHero).not.toContain('Open dashboard')

  // The account menu contains real profile data, workspace settings, GitHub
  // integration management and sign out.
  const menu = renderToStaticMarkup(
    <AccountMenu me={alice} onSignOut={async () => {}} defaultOpen />,
  )
  expect(menu).toContain('Alice Dev')
  expect(menu).toContain('@alice')
  expect(menu).toContain('alice@example.test')
  expect(menu).toContain('Personal workspace')
  expect(menu).toContain('Dashboard')
  expect(menu).toContain('GitHub integration')
  expect(menu).toContain('Workspace settings')
  expect(menu).toContain('href="/dashboard/repositories"')
  expect(menu).toContain('href="/dashboard/settings"')
  expect(menu).toContain('Sign out')
})

test('navigation and hero stay neutral when the session check fails', () => {
  const navError = withSession('error', null, <Nav />)
  expect(navError).not.toContain('Sign in')
  expect(navError).not.toContain('Start for free')
  expect(navError).not.toContain('Open dashboard')

  const heroError = withSession('error', null, <Hero />)
  expect(heroError).not.toContain('Start for free')
  expect(heroError).not.toContain('Open dashboard')
})

const reviewBase = {
  id: 'review-1',
  state: 'completed' as const,
  headSha: 'a'.repeat(40),
  summary: 'One high finding found in the checkout flow.',
  errorMessage: null,
  createdAt: '2026-12-23T10:00:00.000Z',
  updatedAt: '2026-12-23T10:02:00.000Z',
  pullRequest: {
    id: 'pr-1',
    number: 42,
    title: 'Add checkout flow',
    state: 'open',
    url: 'https://github.com/acme-org/api/pull/42',
  },
  repository: { id: 'repo-1', owner: 'acme-org', name: 'api' },
  workflowRun: {
    id: 'run-row-1',
    runId: 9001,
    attempt: 1,
    name: 'AI Review',
    status: 'completed',
    conclusion: 'success',
    url: 'https://github.com/acme-org/api/actions/runs/9001',
  },
  findingsCount: 1,
  severityCounts: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
}

const reviewFinding = {
  id: 'finding-1',
  path: 'src/checkout.ts',
  line: 18,
  category: 'correctness',
  severity: 'high',
  confidence: 0.92,
  title: 'Cart can be empty when the total is calculated.',
  rationale: 'Cart can be empty when the total is calculated.',
  impact: 'The request crashes for an empty cart.',
  remediation: 'Check the cart length before calculating totals.',
  status: 'open',
  createdAt: '2026-12-23T10:02:00.000Z',
}

test('reviews page shows a loading state and an honest empty state', () => {
  const loading = renderToStaticMarkup(<ReviewsPage workspaceId="ws-1" />)
  expect(loading).toContain('Loading reviews')
  expect(loading).not.toContain('No reviews recorded yet')

  const empty = renderToStaticMarkup(<ReviewsEmptyState />)
  expect(empty).toContain('No reviews recorded yet')
  expect(empty).toContain('Connect a repository and run the workflow on a pull request to start.')
  expect(empty).toContain('href="/dashboard/repositories"')
  expect(empty).not.toContain('ShopSphere')
  expect(empty).not.toContain('finding-1')
})

test('review list card shows real review data and links', () => {
  const html = renderToStaticMarkup(<ReviewCard review={reviewBase} />)
  expect(html).toContain('acme-org/api')
  expect(html).toContain('#42')
  expect(html).toContain('Add checkout flow')
  expect(html).toContain('One high finding found in the checkout flow.')
  expect(html).toContain('Completed')
  expect(html).toContain('1 finding')
  expect(html).toContain('1 high')
  expect(html).toContain('href="/dashboard/reviews/review-1"')
  expect(html).toContain('href="https://github.com/acme-org/api/pull/42"')
  expect(html).toContain('href="https://github.com/acme-org/api/pull/42"')
})

test('review detail shows status, workflow evidence, summary and grouped findings', () => {
  const detail = { ...reviewBase, findings: [reviewFinding] }
  const html = renderToStaticMarkup(
    <ReviewDetailView workspaceId="ws-1" reviewId="review-1" initialReview={detail} />,
  )
  expect(html).toContain('acme-org/api')
  expect(html).toContain('Add checkout flow')
  expect(html).toContain('Completed')
  expect(html).toContain('#9001')
  expect(html).toContain('success')
  expect(html).toContain('One high finding found in the checkout flow.')
  expect(html).toContain('Findings')
  expect(html).toContain('High')
  expect(html).toContain('src/checkout.ts:18')
  expect(html).toContain('Cart can be empty when the total is calculated.')
  expect(html).toContain('The request crashes for an empty cart.')
  expect(html).toContain('Check the cart length before calculating totals.')
  expect(html).toContain('92% confidence')
  expect(html).toContain('href="https://github.com/acme-org/api/pull/42"')
  expect(html).toContain('href="https://github.com/acme-org/api/actions/runs/9001"')
  expect(html).toContain('href="/dashboard/reviews"')
})

test('review detail failure and pending states do not show invented findings', () => {
  const failed = {
    ...reviewBase,
    state: 'failed' as const,
    summary: null,
    errorMessage: 'timeout: NVIDIA API request timed out after retries.',
    findingsCount: 0,
    severityCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    findings: [],
  }
  const failedHtml = renderToStaticMarkup(
    <ReviewDetailView workspaceId="ws-1" reviewId="review-1" initialReview={failed} />,
  )
  expect(failedHtml).toContain('Review did not complete')
  expect(failedHtml).toContain('timeout: NVIDIA API request timed out after retries.')
  expect(failedHtml).toContain('No findings were reported for this review.')

  const running = { ...failed, state: 'running' as const, errorMessage: null }
  const runningHtml = renderToStaticMarkup(
    <ReviewDetailView workspaceId="ws-1" reviewId="review-1" initialReview={running} />,
  )
  expect(runningHtml).toContain('Running')
  expect(runningHtml).toContain('Findings appear after the review completes.')
  expect(runningHtml).not.toContain('Review did not complete')
})

const autofixFinding = {
  key: 'finding-0123456789abcdef',
  path: 'src/checkout.ts',
  line: 18,
  category: 'correctness',
  severity: 'high',
  confidence: 0.92,
  reason: null,
}

const autofixExcluded = {
  key: null,
  path: 'src/util.ts',
  line: null,
  category: null,
  severity: 'low',
  confidence: 0.3,
  reason: 'low_confidence',
}

function autofixDetail(autofix: Record<string, unknown>) {
  return {
    ...reviewBase,
    findings: [reviewFinding],
    autofix: {
      enabled: true,
      status: 'succeeded',
      maxAttempts: 2,
      eligibleCount: 1,
      excludedCount: 1,
      exclusionReasons: { low_confidence: 1 },
      eligibleFindings: [autofixFinding],
      excludedFindings: [autofixExcluded],
      attempts: [],
      startedAt: '2026-12-23T10:00:00.000Z',
      completedAt: '2026-12-23T10:02:00.000Z',
      failureReason: null,
      summary: {
        committed: false,
        commitSha: null,
        commitUrl: null,
        testsPassed: false,
        independentVerification: 'not_performed',
        verified: false,
        strongestEvidence: 'none',
      },
      ...autofix,
    },
  }
}

function renderAutofix(autofix: Record<string, unknown>) {
  return renderToStaticMarkup(
    <ReviewDetailView
      workspaceId="ws-1"
      reviewId="review-1"
      initialReview={autofixDetail(autofix) as any}
    />,
  )
}

test('review detail shows eligible and excluded findings and a verified Auto-Fix attempt', () => {
  const html = renderAutofix({
    status: 'succeeded',
    attempts: [
      {
        attemptNumber: 1,
        status: 'succeeded',
        findingKeys: ['finding-0123456789abcdef'],
        changedFiles: ['src/checkout.ts'],
        commitSha: 'b'.repeat(40),
        commitUrl: `https://github.com/acme-org/api/commit/${'b'.repeat(40)}`,
        startedAt: '2026-12-23T10:01:00.000Z',
        completedAt: '2026-12-23T10:02:00.000Z',
        failureReason: null,
        rollbackStatus: null,
        test: {
          kind: 'test',
          command: 'pytest -q',
          status: 'passed',
          exitCode: 0,
          timedOut: false,
          output: '1 passed',
          failureReason: null,
        },
        verification: { status: 'passed', verified: true, failureReason: null },
      },
    ],
    summary: {
      committed: true,
      commitSha: 'b'.repeat(40),
      commitUrl: `https://github.com/acme-org/api/commit/${'b'.repeat(40)}`,
      testsPassed: true,
      independentVerification: 'passed',
      verified: true,
      strongestEvidence: 'independent_verification',
    },
  })
  expect(html).toContain('Auto-Fix')
  expect(html).toContain('Succeeded')
  expect(html).toContain('Eligible findings')
  expect(html).toContain('src/checkout.ts:18')
  expect(html).toContain('finding-0123456789abcdef')
  expect(html).toContain('Excluded findings')
  expect(html).toContain('src/util.ts')
  expect(html).toContain('low confidence: 1')
  expect(html).toContain('Attempt 1')
  expect(html).toContain('src/checkout.ts')
  expect(html).toContain(`https://github.com/acme-org/api/commit/${'b'.repeat(40)}`)
  expect(html).toContain('pytest -q')
  expect(html).toContain('Exit code')
  expect(html).toContain('Independent verification')
  expect(html).toContain('Independent verification passed')
  expect(html).toContain('Strongest evidence available')
  expect(html).toContain('A patch or commit alone is not a verified fix.')
})

test('review detail shows a committed but unverified fix without claiming independent verification', () => {
  const html = renderAutofix({
    status: 'unverified',
    attempts: [
      {
        attemptNumber: 1,
        status: 'unverified',
        findingKeys: [],
        changedFiles: ['src/checkout.ts'],
        commitSha: 'c'.repeat(40),
        commitUrl: `https://github.com/acme-org/api/commit/${'c'.repeat(40)}`,
        startedAt: '2026-12-23T10:01:00.000Z',
        completedAt: '2026-12-23T10:02:00.000Z',
        failureReason: null,
        rollbackStatus: null,
        test: {
          kind: 'basic_validation',
          command: null,
          status: 'passed',
          exitCode: 0,
          timedOut: false,
          output: 'syntax ok',
          failureReason: null,
        },
        verification: { status: 'not_performed', verified: null, failureReason: null },
      },
    ],
    summary: {
      committed: true,
      commitSha: 'c'.repeat(40),
      commitUrl: `https://github.com/acme-org/api/commit/${'c'.repeat(40)}`,
      testsPassed: true,
      independentVerification: 'not_performed',
      verified: false,
      strongestEvidence: 'tests_passed',
    },
  })
  expect(html).toContain('Unverified')
  expect(html).toContain('Committed but not independently verified.')
  expect(html).toContain('Basic validation')
  expect(html).toContain('Tests passed, independent verification not performed')
  expect(html).toContain('Verification not performed')
  expect(html).toContain('A patch or commit alone is not a verified fix.')
})

test('review detail shows multiple attempts, test failures, rollbacks and failed verification', () => {
  const rolledBack = {
    attemptNumber: 1,
    status: 'rolled_back',
    findingKeys: ['finding-0123456789abcdef'],
    changedFiles: ['src/checkout.ts'],
    commitSha: null,
    commitUrl: null,
    startedAt: '2026-12-23T10:01:00.000Z',
    completedAt: '2026-12-23T10:02:00.000Z',
    failureReason: 'test_validation_failed',
    rollbackStatus: 'verified',
    test: {
      kind: 'test',
      command: 'pytest -q',
      status: 'failed',
      exitCode: 1,
      timedOut: false,
      output: 'Failed test output',
      failureReason: 'test_command_exit_code_1',
    },
    verification: {
      status: 'failed',
      verified: false,
      failureReason: 'independent_verification_not_confirmed',
    },
  }
  const html = renderAutofix({
    status: 'rolled_back',
    maxAttempts: 2,
    failureReason: 'independent_verification_failed',
    attempts: [rolledBack, { ...rolledBack, attemptNumber: 2, failureReason: 'independent_verification_failed' }],
    summary: {
      committed: false,
      commitSha: null,
      commitUrl: null,
      testsPassed: false,
      independentVerification: 'failed',
      verified: false,
      strongestEvidence: 'verification_failed',
    },
  })
  expect(html).toContain('Rolled back')
  expect(html).toContain('Attempt 1')
  expect(html).toContain('Attempt 2')
  expect(html).toContain('Up to 2 attempts')
  expect(html).toContain('Rollback')
  expect(html).toContain('Verified')
  expect(html).toContain('test validation failed')
  expect(html).toContain('Failed test output')
  expect(html).toContain('independent verification not confirmed')
  expect(html).toContain('Independent verification failed or unavailable')
  expect(html).toContain('Verification failed')
})

test('review detail shows disabled, not eligible, skipped and missing Auto-Fix reports honestly', () => {
  const notEligible = renderAutofix({
    status: 'not_eligible',
    eligibleCount: 0,
    eligibleFindings: [],
    attempts: [],
    failureReason: 'no_eligible_findings',
    summary: {
      committed: false,
      commitSha: null,
      commitUrl: null,
      testsPassed: false,
      independentVerification: 'not_performed',
      verified: false,
      strongestEvidence: 'none',
    },
  })
  expect(notEligible).toContain('Not eligible')
  expect(notEligible).toContain('No findings were eligible for Auto-Fix.')
  expect(notEligible).toContain('No fix attempts were recorded.')
  expect(notEligible).toContain('No fix evidence recorded')
  expect(notEligible).toContain('No independent verification was recorded.')

  const skipped = renderAutofix({
    status: 'skipped',
    failureReason: 'working_tree_not_clean',
    attempts: [],
    summary: {
      committed: false,
      commitSha: null,
      commitUrl: null,
      testsPassed: false,
      independentVerification: 'not_performed',
      verified: false,
      strongestEvidence: 'none',
    },
  })
  expect(skipped).toContain('Skipped')
  expect(skipped).toContain('working tree not clean')
  expect(skipped).toContain('Fix attempted')

  const running = renderAutofix({
    status: 'running',
    completedAt: null,
    failureReason: null,
    attempts: [
      {
        attemptNumber: 1,
        status: 'running',
        findingKeys: [],
        changedFiles: [],
        commitSha: null,
        commitUrl: null,
        startedAt: '2026-12-23T10:01:00.000Z',
        completedAt: null,
        failureReason: null,
        rollbackStatus: null,
        test: null,
        verification: null,
      },
    ],
    summary: {
      committed: false,
      commitSha: null,
      commitUrl: null,
      testsPassed: false,
      independentVerification: 'not_performed',
      verified: false,
      strongestEvidence: 'fix_attempted',
    },
  })
  expect(running).toContain('Running')
  expect(running).toContain('No changed files were recorded for this attempt.')
  expect(running).toContain('Not run')
  expect(running).toContain('Fix attempted only')

  const noAutofix = renderToStaticMarkup(
    <ReviewDetailView workspaceId="ws-1" reviewId="review-1" initialReview={{ ...reviewBase, findings: [] }} />,
  )
  expect(noAutofix).toContain('No Auto-Fix lifecycle data was reported for this review.')
})

test('empty repository state has the required content and real install flow link', () => {
  const html = renderToStaticMarkup(
    <RepositoriesEmptyState workspaceId="ws-1" canManage appConfigured />,
  )
  expect(html).toContain('Connect your first repository')
  expect(html).toContain(
    'Connecting a repository lets DiffGuard track code reviews, findings, fix attempts and verification activity in this workspace.',
  )
  expect(html).toContain('Connect repository')
  expect(html).toContain('href="/api/v1/workspaces/ws-1/github/install/start"')
  expect(html).toContain('Learn how it works')
  expect(html).toContain('href="/how-it-works"')
  // No fake repositories or metrics.
  expect(html).not.toContain('example/repo')
  expect(html).not.toContain('ShopSphere')

  // Members cannot start the install flow and see the permission note instead.
  const member = renderToStaticMarkup(
    <RepositoriesEmptyState workspaceId="ws-1" canManage={false} appConfigured />,
  )
  expect(member).not.toContain('Connect repository')
  expect(member).toContain('Ask a workspace owner or admin')
})
