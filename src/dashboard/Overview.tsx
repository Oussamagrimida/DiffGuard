import {
  AlertCircle,
  ArrowRight,
  FolderGit2,
  GitPullRequest,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { EmptyState } from '../components/ui/EmptyState'
import { Metric, MetricStrip } from '../components/ui/Metric'
import { Panel, PanelHeader } from '../components/ui/Panel'
import { Table, TableHead, TableRow } from '../components/ui/Table'
import { dashboard } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { toneForStatus } from '../lib/status'
import type { ApiRepository } from './Repositories'

type RecentReview = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  summary: string | null
  errorMessage: string | null
  createdAt: string
  pullRequest: { number: number; title: string; state?: string; url?: string }
  repository: { owner: string; name: string }
  findingsCount: number
}

type OverviewInstallation = {
  id: string
  installationId: number
  status: 'active' | 'suspended' | 'removed'
  accountLogin: string | null
  accountType: string | null
  repositories: ApiRepository[]
}

type ActivityBucket = {
  reviewsStarted: number
  reviewsCompleted: number
  reviewsFailed: number
  reviewsActive: number
  autofixAttempts: number
  fixesSucceeded: number
  fixesFailed: number
  fixesUnverified: number
  fixesRolledBack: number
  fixesRunning: number
  independentVerificationPassed: number
  independentVerificationFailed: number
  independentVerificationUnavailable: number
  testRunsPassed: number
  testRunsFailed: number
  testRunsError: number
}

type OverviewActivity = {
  range: { days: number; from: string; to: string }
  last30Days: ActivityBucket
  allTime: ActivityBucket
  currentlyConnectedRepositories: number
  activeActionCredentials: number
}

type SeverityCounts = { critical: number; high: number; medium: number; low: number; info: number }

type AttentionItem = {
  id: string
  kind: 'review' | 'autofix' | 'verification'
  title: string
  detail: string
  status: string
  href: string
  repository: { owner: string; name: string }
  pullRequest: { number: number; title: string }
  createdAt: string
}

type OverviewResponse = {
  stats: {
    connectedRepositories: number
    activeInstallations: number
    totalReviews: number
    openFindings: number
    verification: { verified: number; failed: number; unavailable: number; pending: number }
  }
  findingsBySeverity?: SeverityCounts
  openFindingsBySeverity?: SeverityCounts
  autofixOutcomes?: {
    total: number
    succeeded: number
    unverified: number
    failed: number
    rolledBack: number
    running: number
  }
  pullRequests?: { open: number; closed: number; merged: number; total: number }
  attention?: AttentionItem[]
  repositories: ApiRepository[]
  recentReviews: RecentReview[]
  activity?: OverviewActivity
  github: {
    appConfigured: boolean
    webhookConfigured: boolean
    installations: OverviewInstallation[]
  }
}

const copy = dashboard.overview
const appCopy = dashboard.githubApp
const verificationCopy = dashboard.pages.verification

export type OverviewLoadFailure = { message: string; status: number | null }

export function toOverviewLoadFailure(error: unknown): OverviewLoadFailure {
  if (error instanceof ApiError) return { message: error.message, status: error.status }
  if (error instanceof Error && error.message) return { message: error.message, status: null }
  return { message: 'Unknown request error.', status: null }
}

export function formatOverviewLoadFailure(
  failure: OverviewLoadFailure,
  workspaceId: string,
): string {
  const status = failure.status === null ? '' : ` (HTTP ${failure.status})`
  return `GET /api/v1/workspaces/${workspaceId}/overview failed: ${failure.message}${status}`
}

export function OverviewLoadError({
  workspaceId,
  failure,
  onRetry,
}: {
  workspaceId: string
  failure: OverviewLoadFailure | null
  onRetry: () => void
}) {
  return (
    <div className="depth relative mt-8 rounded-card bg-surface p-6 shadow-glow" role="alert">
      <p className="text-[14px] text-muted">{copy.loadError}</p>
      {failure ? (
        <p className="mt-2 break-words text-[13px] leading-relaxed text-muted">
          {formatOverviewLoadFailure(failure, workspaceId)}
        </p>
      ) : null}
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
      >
        <RefreshCw className="size-3.5" />
        {copy.retry}
      </button>
    </div>
  )
}

function OverviewSkeleton() {
  return (
    <div className="mt-8 flex flex-col gap-5" role="status" aria-label={copy.loadingLabel}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="depth relative h-[112px] motion-safe:animate-pulse rounded-card-sm bg-surface shadow-glow" />
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]" aria-hidden>
        <div className="depth relative h-56 motion-safe:animate-pulse rounded-card bg-surface shadow-glow" />
        <div className="depth relative h-56 motion-safe:animate-pulse rounded-card bg-surface shadow-glow" />
      </div>
    </div>
  )
}

export function OverviewPage({ workspaceId, role }: { workspaceId: string; role: string }) {
  const canManage = role === 'owner' || role === 'admin'
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [data, setData] = useState<OverviewResponse | null>(null)
  const [loadError, setLoadError] = useState<OverviewLoadFailure | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const busyRef = useRef(false)

  const load = useCallback(
    async (initial = false) => {
      if (initial) {
        setStatus('loading')
        setLoadError(null)
      }
      try {
        const result = await apiRequest<OverviewResponse>(`/workspaces/${workspaceId}/overview`)
        setData(result)
        setLoadError(null)
        setStatus('ready')
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return
        }
        setLoadError(toOverviewLoadFailure(error))
        if (initial) setStatus('error')
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    void load(true)
  }, [load])

  useEffect(() => {
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible' && !busyRef.current) void load(false)
    }
    window.addEventListener('focus', refreshIfVisible)
    document.addEventListener('visibilitychange', refreshIfVisible)
    const timer = window.setInterval(refreshIfVisible, 30_000)
    return () => {
      window.removeEventListener('focus', refreshIfVisible)
      document.removeEventListener('visibilitychange', refreshIfVisible)
      window.clearInterval(timer)
    }
  }, [load])

  async function syncInstallation(installationId: string) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(installationId)
    setActionError(null)
    try {
      await apiPost(`/workspaces/${workspaceId}/installations/${installationId}/sync`, {})
      await load(false)
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : appCopy.actionFailed)
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }

  if (status === 'loading') return <OverviewSkeleton />

  if (status === 'error' || !data) {
    return <OverviewLoadError workspaceId={workspaceId} failure={loadError} onRetry={() => void load(true)} />
  }

  const { stats, recentReviews, github } = data
  const hasInstallation = github.installations.length > 0
  const severity = data.findingsBySeverity ?? { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  const attention = data.attention ?? []
  const totalFindings = severity.critical + severity.high + severity.medium + severity.low + severity.info
  const waitingForFirstReview = stats.totalReviews === 0 && stats.connectedRepositories > 0
  const firstRepo = data.repositories[0]
  const firstRepoPulls =
    firstRepo?.links?.pulls ?? (firstRepo ? `https://github.com/${firstRepo.owner}/${firstRepo.name}/pulls` : null)

  return (
    <div className="mt-6 space-y-6">
      {loadError ? (
        <Banner
          tone="danger"
          title="Could not refresh workspace overview"
          actions={
            <Button size="sm" variant="secondary" onClick={() => void load(true)}>
              <RefreshCw />
              {copy.retry}
            </Button>
          }
        >
          {formatOverviewLoadFailure(loadError, workspaceId)}
        </Banner>
      ) : null}

      {actionError ? <Banner tone="danger">{actionError}</Banner> : null}

      {waitingForFirstReview ? (
        <Banner
          tone="info"
          title={copy.waitingTitle}
          actions={
            <>
              {firstRepoPulls ? (
                <Button href={firstRepoPulls} target="_blank" rel="noreferrer" size="sm">
                  {copy.waitingCta}
                  <ArrowRight />
                </Button>
              ) : null}
              <Button href="/dashboard/onboarding" variant="secondary" size="sm">
                {copy.waitingOnboarding}
              </Button>
            </>
          }
        >
          {copy.waitingText}
        </Banner>
      ) : null}

      <MetricStrip>
        <Metric
          label={copy.connectedRepositories}
          value={stats.connectedRepositories}
          icon={<FolderGit2 />}
        />
        <Metric
          label={copy.totalReviews}
          value={stats.totalReviews}
          icon={<GitPullRequest />}
        />
        <Metric
          label={copy.openFindings}
          value={stats.openFindings}
          hint={copy.findingsOpenNote(stats.openFindings, totalFindings)}
          icon={<AlertCircle />}
        />
        <Metric
          label={copy.verified}
          value={stats.verification.verified}
          hint={`${stats.verification.failed} failed · ${stats.verification.pending} pending`}
          icon={<ShieldCheck />}
        />
      </MetricStrip>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        <div className="space-y-6 lg:col-span-8">
          <Panel padding="none" className="overflow-hidden">
            <div className="border-b border-line px-4 py-4 sm:px-5">
              <PanelHeader
                title={copy.activityTitle}
                description={copy.activityText}
                actions={
                  <div className="flex items-center gap-2">
                    {recentReviews.length > 0 ? (
                      <Button href="/dashboard/first-review" variant="ghost" size="sm">
                        {copy.firstReviewLink}
                      </Button>
                    ) : null}
                    <Button href="/dashboard/reviews" variant="secondary" size="sm">
                      {dashboard.nav[2].label}
                      <ArrowRight />
                    </Button>
                  </div>
                }
              />
            </div>

            {recentReviews.length === 0 ? (
              <EmptyState
                className="m-4"
                icon={<GitPullRequest />}
                title={copy.activityEmptyTitle}
                description={copy.activityEmptyText}
                action={
                  <Button href="/dashboard/repositories" variant="secondary" size="sm">
                    {copy.viewRepositories}
                    <ArrowRight />
                  </Button>
                }
              />
            ) : (
              <>
                <div className="hidden md:block">
                  <Table className="rounded-none border-0">
                    <TableHead>
                      <tr>
                        <th className="px-5 py-3 font-medium">Pull request</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium">Findings</th>
                        <th className="px-4 py-3 font-medium">Created</th>
                        <th className="px-5 py-3 text-right font-medium">Action</th>
                      </tr>
                    </TableHead>
                    <tbody>
                      {recentReviews.map((review) => (
                        <TableRow key={review.id}>
                          <td className="px-5 py-3.5">
                            <p className="font-mono text-[12px] text-muted">
                              {review.repository.owner}/{review.repository.name} #{review.pullRequest.number}
                            </p>
                            <p className="mt-0.5 max-w-md truncate text-[13px] font-medium text-fg">
                              {review.pullRequest.title}
                            </p>
                          </td>
                          <td className="px-4 py-3.5">
                            <Badge tone={toneForStatus(review.status)} dot>
                              {copy.reviewStatus[review.status] ?? review.status}
                            </Badge>
                          </td>
                          <td className="px-4 py-3.5 tabular-nums text-[13px] text-muted">
                            {review.findingsCount}
                          </td>
                          <td className="px-4 py-3.5 text-[12px] text-faint whitespace-nowrap">
                            {formatDateTime(review.createdAt)}
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <a
                              href={`/dashboard/reviews/${review.id}`}
                              className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
                            >
                              {copy.viewReview}
                              <ArrowRight className="size-3.5" aria-hidden />
                            </a>
                          </td>
                        </TableRow>
                      ))}
                    </tbody>
                  </Table>
                </div>

                <ul className="divide-y divide-border-subtle md:hidden">
                  {recentReviews.map((review) => (
                    <li key={review.id} className="px-4 py-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono text-[12px] text-muted">
                            {review.repository.owner}/{review.repository.name} #{review.pullRequest.number}
                          </p>
                          <p className="mt-0.5 truncate text-[14px] font-medium text-fg">
                            {review.pullRequest.title}
                          </p>
                        </div>
                        <Badge tone={toneForStatus(review.status)} dot>
                          {copy.reviewStatus[review.status] ?? review.status}
                        </Badge>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2 text-[12px]">
                        <span className="text-faint">
                          {copy.findingsCount(review.findingsCount)} · {formatDateTime(review.createdAt)}
                        </span>
                        <a
                          href={`/dashboard/reviews/${review.id}`}
                          className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                        >
                          {copy.viewReview}
                          <ArrowRight className="size-3.5" aria-hidden />
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          {data.repositories.length > 0 ? (
            <Panel padding="none" className="overflow-hidden">
              <div className="border-b border-line px-4 py-4 sm:px-5">
                <PanelHeader
                  title={copy.repositoryActivityTitle}
                  description={copy.repositoryActivityText}
                  actions={
                    <Button href="/dashboard/repositories" variant="ghost" size="sm">
                      {copy.viewRepositories}
                      <ArrowRight />
                    </Button>
                  }
                />
              </div>
              <ul className="divide-y divide-border-subtle">
                {data.repositories.map((repo) => (
                  <li key={repo.id} className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-[13px] font-medium text-fg">
                        {repo.owner}/{repo.name}
                      </p>
                      <p className="mt-0.5 text-[12px] text-muted">
                        {copy.repositoryRuns(repo.setup?.workflowRunCount ?? 0)} ·{' '}
                        {copy.repositoryReviews(repo.setup?.reviewCount ?? 0)}
                      </p>
                    </div>
                    <Badge tone="success" dot>
                      {appCopy.repoConnected}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>

        <div className="space-y-6 lg:col-span-4">
          <Panel>
            <PanelHeader
              title={copy.attentionTitle}
              actions={
                attention.length > 0 ? <Badge tone="warning">{attention.length}</Badge> : undefined
              }
            />
            {attention.length === 0 ? (
              <p className="mt-3 text-[13px] leading-relaxed text-muted">{copy.attentionEmpty}</p>
            ) : (
              <ul className="mt-4 divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset">
                {attention.slice(0, 6).map((item) => (
                  <li key={item.id} className="px-3.5 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone="neutral">
                        {item.kind === 'review'
                          ? copy.attentionKindReview
                          : item.kind === 'autofix'
                            ? copy.attentionKindAutofix
                            : copy.attentionKindVerification}
                      </Badge>
                      <a
                        href={item.href}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
                      >
                        {copy.attentionView}
                        <ArrowRight className="size-3" aria-hidden />
                      </a>
                    </div>
                    <p className="mt-1.5 truncate text-[13px] font-medium text-fg">{item.title}</p>
                    <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{item.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel>
            <PanelHeader title={copy.verificationTitle} description={copy.verificationText} />
            <dl className="mt-4 divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset text-[13px]">
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <dt className="text-muted">{copy.verified}</dt>
                <dd className="font-semibold tabular-nums text-ok">{stats.verification.verified}</dd>
              </div>
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <dt className="text-muted">{copy.failed}</dt>
                <dd className="font-semibold tabular-nums text-danger">{stats.verification.failed}</dd>
              </div>
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <dt className="text-muted">Unavailable</dt>
                <dd className="font-semibold tabular-nums text-warning">{stats.verification.unavailable}</dd>
              </div>
              <div className="flex items-center justify-between px-3.5 py-2.5">
                <dt className="text-muted">{copy.pending}</dt>
                <dd className="font-semibold tabular-nums text-fg">{stats.verification.pending}</dd>
              </div>
            </dl>
            {stats.verification.verified +
              stats.verification.failed +
              stats.verification.unavailable +
              stats.verification.pending ===
            0 ? (
              <p className="mt-3 text-[12px] text-faint">{verificationCopy.empty}</p>
            ) : null}
          </Panel>

          <Panel>
            <PanelHeader title={copy.githubTitle} />
            {hasInstallation ? (
              <div className="mt-4 space-y-3">
                {github.installations.map((installation) => (
                  <div
                    key={installation.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-fg">
                        {installation.accountLogin ?? appCopy.unknownAccount}
                      </p>
                      <p className="mt-0.5 text-[12px] text-muted">
                        {installation.status === 'active'
                          ? appCopy.statusActive
                          : installation.status === 'suspended'
                            ? appCopy.statusSuspended
                            : appCopy.statusRemoved}{' '}
                        · {appCopy.repositoryCount(installation.repositories.length)}
                      </p>
                    </div>
                    {canManage && installation.status === 'active' && github.appConfigured ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void syncInstallation(installation.id)}
                        loading={busy === installation.id}
                        loadingLabel={appCopy.syncing}
                        disabled={busy !== null}
                      >
                        <RefreshCw />
                        {appCopy.syncCta}
                      </Button>
                    ) : null}
                  </div>
                ))}
                <Button href="/dashboard/repositories" variant="ghost" size="sm" className="w-full justify-between">
                  {copy.githubManageCta}
                  <ArrowRight />
                </Button>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                <p className="text-[13px] leading-relaxed text-muted">{copy.githubNotInstalled}</p>
                {canManage && github.appConfigured ? (
                  <Button href={`/api/v1/workspaces/${workspaceId}/github/install/start`} size="sm">
                    {copy.githubConnectCta}
                    <ArrowRight />
                  </Button>
                ) : null}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  )
}
