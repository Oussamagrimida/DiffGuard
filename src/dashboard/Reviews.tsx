import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCode,
  GitBranch,
  GitPullRequest,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { EmptyState } from '../components/ui/EmptyState'
import { Input } from '../components/ui/Field'
import { Panel } from '../components/ui/Panel'
import { Table, TableHead, TableRow } from '../components/ui/Table'
import { Tabs } from '../components/ui/Tabs'
import { dashboard } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { cx } from '../lib/cx'
import { toneForStatus } from '../lib/status'

type ReviewState = 'queued' | 'running' | 'completed' | 'failed'

type ReviewWorkflow = {
  id: string
  runId: number
  attempt: number
  name: string | null
  status: string
  conclusion: string | null
  url: string | null
}

type ReviewPullRequest = {
  id: string
  number: number
  title: string
  state: string
  url: string
}

type ReviewRepository = { id: string; owner: string; name: string }

type ReviewListItem = {
  id: string
  state: ReviewState
  headSha: string
  summary: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  pullRequest: ReviewPullRequest
  repository: ReviewRepository
  workflowRun: ReviewWorkflow | null
  findingsCount: number
  severityCounts: { critical: number; high: number; medium: number; low: number; info: number }
}

type ReviewFinding = {
  id: string
  path: string
  line: number | null
  category: string
  severity: string
  confidence: number
  title: string
  rationale: string
  impact: string | null
  remediation: string | null
  status: string
  createdAt: string
}

type ReviewAutofixFinding = {
  key: string | null
  path: string | null
  line: number | null
  category: string | null
  severity: string | null
  confidence: number | null
  reason: string | null
}

type ReviewAutofixTest = {
  kind: string
  command: string | null
  status: string
  exitCode: number | null
  timedOut: boolean
  output: string | null
  failureReason: string | null
}

type ReviewAutofixVerification = {
  status: 'not_performed' | 'passed' | 'failed' | 'unavailable'
  verified: boolean | null
  failureReason: string | null
}

type ReviewAutofixAttempt = {
  attemptNumber: number
  status: string
  findingKeys: string[]
  changedFiles: string[]
  commitSha: string | null
  commitUrl: string | null
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
  rollbackStatus: string | null
  test: ReviewAutofixTest | null
  verification: ReviewAutofixVerification | null
}

type ReviewAutofixSummary = {
  committed: boolean
  commitSha: string | null
  commitUrl: string | null
  testsPassed: boolean
  independentVerification: 'not_performed' | 'passed' | 'failed' | 'unavailable'
  verified: boolean
  strongestEvidence: string
}

type ReviewAutofix = {
  enabled: boolean
  status: string
  maxAttempts: number | null
  eligibleCount: number
  excludedCount: number
  exclusionReasons: Record<string, number>
  eligibleFindings: ReviewAutofixFinding[]
  excludedFindings: ReviewAutofixFinding[]
  attempts: ReviewAutofixAttempt[]
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
  summary: ReviewAutofixSummary
}

type ReviewDetail = ReviewListItem & {
  findings: ReviewFinding[]
  autofix?: ReviewAutofix | null
}

type LoadStatus = 'loading' | 'error' | 'not_found' | 'ready'

const copy = dashboard.reviews

function formatDateTime(value: string): string {
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  if (!Number.isFinite(date.getTime())) return value
  return date.toLocaleString()
}

function shortSha(value: string): string {
  return value.length > 10 ? value.slice(0, 10) : value
}

function statusTone(state: ReviewState): string {
  if (state === 'completed') return 'bg-ok/10 text-ok'
  if (state === 'failed') return 'bg-accent-3/10 text-accent-3'
  if (state === 'running') return 'bg-accent-2/10 text-accent-2'
  return 'bg-white/[0.06] text-muted'
}

function StatusBadge({ state }: { state: ReviewState }) {
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12px] font-medium',
        statusTone(state),
      )}
    >
      {state === 'completed' ? (
        <CheckCircle2 className="size-3.5" />
      ) : state === 'failed' ? (
        <AlertTriangle className="size-3.5" />
      ) : state === 'running' ? (
        <RefreshCw className="size-3.5 animate-spin" />
      ) : (
        <Clock className="size-3.5" />
      )}
      {copy.state[state] ?? state}
    </span>
  )
}

function severityTone(severity: string): string {
  if (severity === 'critical') return 'border-accent-3/40 bg-accent-3/10 text-accent-3'
  if (severity === 'high') return 'border-accent-2/40 bg-accent-2/10 text-accent-2'
  if (severity === 'medium') return 'border-accent/40 bg-accent/10 text-accent'
  if (severity === 'low') return 'border-white/[0.12] bg-white/[0.05] text-muted'
  return 'border-white/[0.08] bg-white/[0.03] text-faint'
}

function PageSkeleton({ label }: { label: string }) {
  return (
    <div className="mt-6 flex flex-col gap-4" role="status" aria-label={label}>
      {[0, 1, 2].map((item) => (
        <div key={item} className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6" aria-hidden>
          <div className="flex items-start justify-between gap-3">
            <div className="flex-1">
              <span className="block h-4 w-52 animate-pulse rounded bg-white/[0.06]" />
              <span className="mt-2 block h-3 w-72 max-w-full animate-pulse rounded bg-white/[0.04]" />
            </div>
            <span className="h-7 w-24 animate-pulse rounded-[8px] bg-white/[0.06]" />
          </div>
          <span className="mt-5 block h-14 animate-pulse rounded-control bg-white/[0.03]" />
        </div>
      ))}
    </div>
  )
}

export function ReviewCard({ review }: { review: ReviewListItem }) {
  return (
    <article className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-faint">
            <span className="inline-flex items-center gap-1.5">
              <GitBranch className="size-3.5" />
              {review.repository.owner}/{review.repository.name}
            </span>
            <span aria-hidden>·</span>
            <span>#{review.pullRequest.number}</span>
            <span aria-hidden>·</span>
            <span className="font-mono">{shortSha(review.headSha)}</span>
          </p>
          <h3 className="mt-1.5 truncate text-[16px] font-semibold tracking-[-0.015em]">
            {review.pullRequest.title}
          </h3>
        </div>
        <StatusBadge state={review.state} />
      </div>

      <p className="mt-3 text-[13px] leading-relaxed text-muted">
        {review.summary ?? (review.errorMessage || copy.noSummary)}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-control bg-white/[0.02] px-3.5 py-2.5 text-[12px] text-faint">
        <span>
          {dashboard.overview.findingsCount(review.findingsCount)}
          {review.severityCounts.critical > 0 ? ` · ${review.severityCounts.critical} critical` : ''}
          {review.severityCounts.high > 0 ? ` · ${review.severityCounts.high} high` : ''}
        </span>
        <span>
          {copy.updatedLabel}: {formatDateTime(review.updatedAt)}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <a
          href={`/dashboard/reviews/${review.id}`}
          className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          {dashboard.overview.viewReview}
          <ArrowRight className="size-3.5" />
        </a>
        <a
          href={review.pullRequest.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-10 items-center gap-1.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
        >
          {copy.githubPrCta}
          <ExternalLink className="size-3.5" />
        </a>
      </div>
    </article>
  )
}

function ReviewList({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [reviews, setReviews] = useState<ReviewListItem[]>([])
  const [errorText, setErrorText] = useState(copy.loadError)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | ReviewState>('all')
  const busyRef = useRef(false)

  const load = useCallback(
    async (initial = false): Promise<boolean> => {
      if (initial) setStatus('loading')
      try {
        const result = await apiRequest<{ reviews: ReviewListItem[] }>(`/workspaces/${workspaceId}/reviews`)
        setReviews(result.reviews)
        setStatus('ready')
        return true
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return false
        }
        setErrorText(error instanceof ApiError ? error.message : copy.loadError)
        if (initial) setStatus('error')
        return false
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

  if (status === 'loading') return <PageSkeleton label={copy.loadingLabel} />

  if (status === 'error') {
    return (
      <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="text-[14px] text-muted">{errorText}</p>
        <button
          type="button"
          onClick={() => void load(true)}
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          <RefreshCw className="size-3.5" />
          {copy.retry}
        </button>
      </div>
    )
  }

  if (reviews.length === 0) {
    return (
      <section className="depth relative mt-6 overflow-hidden rounded-card bg-surface px-6 py-14 text-center shadow-glow sm:px-10 sm:py-16">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-[radial-gradient(55%_70%_at_50%_0%,rgb(255_122_69/0.14),transparent)]"
        />
        <div className="relative mx-auto flex max-w-xl flex-col items-center">
          <span className="depth relative grid size-14 place-items-center rounded-[18px] bg-white/[0.04] text-muted">
            <GitPullRequest className="size-6" />
          </span>
          <h2 className="mt-5 text-[22px] font-semibold tracking-[-0.02em]">{copy.emptyTitle}</h2>
          <p className="mt-2.5 max-w-lg text-[14px] leading-relaxed text-muted">{copy.emptyText}</p>
          <a
            href="/dashboard/repositories"
            className="mt-6 inline-flex h-11 items-center gap-2 rounded-control bg-fg px-5 text-[14px] font-medium text-bg transition-colors hover:bg-white"
          >
            {copy.emptyRepositoriesCta}
            <ArrowRight className="size-4" />
          </a>
        </div>
      </section>
    )
  }

  const normalizedQuery = query.trim().toLowerCase()
  const counts = {
    all: reviews.length,
    running: reviews.filter((r) => r.state === 'running' || r.state === 'queued').length,
    completed: reviews.filter((r) => r.state === 'completed').length,
    failed: reviews.filter((r) => r.state === 'failed').length,
  }

  const filtered = reviews.filter((review) => {
    if (statusFilter === 'running' && review.state !== 'running' && review.state !== 'queued') return false
    else if (statusFilter !== 'all' && statusFilter !== 'running' && review.state !== statusFilter) return false
    if (!normalizedQuery) return true
    const haystack = [
      review.repository.owner,
      review.repository.name,
      String(review.pullRequest.number),
      review.pullRequest.title,
      review.headSha,
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(normalizedQuery)
  })

  return (
    <div className="mt-6 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={statusFilter}
          onChange={(val) => setStatusFilter(val as 'all' | ReviewState)}
          ariaLabel="Filter reviews by status"
          items={[
            { value: 'all', label: 'All', count: counts.all },
            { value: 'running', label: 'Running', count: counts.running },
            { value: 'completed', label: 'Completed', count: counts.completed },
            { value: 'failed', label: 'Failed', count: counts.failed },
          ]}
        />
        <div className="flex items-center gap-3 sm:w-72">
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search pull requests"
            aria-label="Search pull requests"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<GitPullRequest />}
          title="No matching reviews"
          description="No reviews match these filters. Try clearing your search or status filter."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setQuery('')
                setStatusFilter('all')
              }}
            >
              Reset filters
            </Button>
          }
        />
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableHead>
                <tr>
                  <th className="px-5 py-3 font-medium">Pull request</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Findings</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </TableHead>
              <tbody>
                {filtered.map((review) => (
                  <TableRow key={review.id}>
                    <td className="px-5 py-3.5">
                      <p className="font-mono text-[12px] text-muted">
                        {review.repository.owner}/{review.repository.name} #{review.pullRequest.number} ·{' '}
                        {shortSha(review.headSha)}
                      </p>
                      <p className="mt-0.5 max-w-md truncate text-[13px] font-medium text-fg">
                        {review.pullRequest.title}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone={toneForStatus(review.state)} dot>
                        {copy.state[review.state] ?? review.state}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5 tabular-nums text-[13px] text-muted">
                      {review.findingsCount}
                      {review.severityCounts.critical > 0 ? (
                        <span className="ml-1.5 text-danger">({review.severityCounts.critical} critical)</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5 text-[12px] text-faint whitespace-nowrap">
                      {formatDateTime(review.updatedAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-3">
                        <a
                          href={review.pullRequest.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg"
                        >
                          PR
                          <ExternalLink className="size-3" aria-hidden />
                        </a>
                        <a
                          href={`/dashboard/reviews/${review.id}`}
                          className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
                        >
                          {dashboard.overview.viewReview}
                          <ArrowRight className="size-3.5" aria-hidden />
                        </a>
                      </div>
                    </td>
                  </TableRow>
                ))}
              </tbody>
            </Table>
          </div>

          <Panel padding="none" className="overflow-hidden md:hidden">
            <ul className="divide-y divide-border-subtle">
              {filtered.map((review) => (
                <li key={review.id} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-mono text-[12px] text-muted">
                        {review.repository.owner}/{review.repository.name} #{review.pullRequest.number}
                      </p>
                      <p className="mt-0.5 truncate text-[14px] font-medium text-fg">
                        {review.pullRequest.title}
                      </p>
                    </div>
                    <Badge tone={toneForStatus(review.state)} dot>
                      {copy.state[review.state] ?? review.state}
                    </Badge>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-faint">
                      {dashboard.overview.findingsCount(review.findingsCount)} · {formatDateTime(review.updatedAt)}
                    </span>
                    <a
                      href={`/dashboard/reviews/${review.id}`}
                      className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                    >
                      {dashboard.overview.viewReview}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
    </div>
  )
}

function FindingCard({ finding }: { finding: ReviewFinding }) {
  const [copied, setCopied] = useState(false)
  const location = copy.lineLabel(finding.path, finding.line)
  async function copyLocation() {
    try {
      await navigator.clipboard.writeText(location)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <article className="depth relative rounded-control bg-white/[0.02] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-fg">
            <FileCode className="size-4 shrink-0 text-muted" />
            <button
              type="button"
              onClick={() => void copyLocation()}
              className="break-all font-mono text-[13px] text-fg/90 underline-offset-4 hover:underline"
              title="Copy file path"
            >
              {location}
            </button>
            <span className="text-[11px] text-faint">{copied ? 'Copied' : 'Copy'}</span>
          </p>
          <h4 className="mt-2 text-[14px] font-medium leading-snug text-fg">{finding.title}</h4>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <span
            className={cx(
              'rounded-[8px] border px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.04em]',
              severityTone(finding.severity),
            )}
          >
            {copy.severity[finding.severity] ?? finding.severity}
          </span>
          <span className="rounded-[8px] bg-white/[0.05] px-2 py-0.5 text-[11px] text-muted">
            {finding.category}
          </span>
          <span className="text-[11px] text-faint">{copy.confidenceLabel(finding.confidence)}</span>
        </div>
      </div>
      <p className="mt-3 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">{finding.rationale}</p>
      {finding.impact ? (
        <p className="mt-2.5 text-[12px] leading-relaxed text-faint">
          <span className="font-medium text-muted">{copy.impactLabel}:</span> {finding.impact}
        </p>
      ) : null}
      {finding.remediation ? (
        <p className="mt-1.5 text-[12px] leading-relaxed text-faint">
          <span className="font-medium text-muted">{copy.remediationLabel}:</span> {finding.remediation}
        </p>
      ) : null}
    </article>
  )
}

function formatReason(value: string): string {
  return value.replace(/_/g, ' ')
}

function findingLocation(finding: ReviewAutofixFinding): string {
  if (finding.path) {
    return finding.line === null ? finding.path : `${finding.path}:${finding.line}`
  }
  return finding.key ?? copy.notAvailable
}

function autofixStatusTone(status: string): string {
  if (status === 'succeeded') return 'bg-ok/10 text-ok'
  if (status === 'unverified' || status === 'running') return 'bg-accent-2/10 text-accent-2'
  if (status === 'failed') return 'bg-accent-3/10 text-accent-3'
  if (status === 'rolled_back') return 'bg-accent/10 text-accent'
  return 'bg-white/[0.06] text-muted'
}

function verificationStatusTone(status: string): string {
  if (status === 'passed') return 'bg-ok/10 text-ok'
  if (status === 'failed') return 'bg-accent-3/10 text-accent-3'
  if (status === 'unavailable') return 'bg-accent-2/10 text-accent-2'
  return 'bg-white/[0.06] text-muted'
}

function AutofixSection({ autofix }: { autofix: ReviewAutofix }) {
  const statusLabel = copy.autofixStatus[autofix.status] ?? autofix.status
  return (
    <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em]">
          <Wrench className="size-4 text-muted" />
          {copy.autofixTitle}
        </h3>
        <span
          className={cx(
            'inline-flex shrink-0 rounded-[8px] px-2.5 py-1 text-[12px] font-medium',
            autofixStatusTone(autofix.status),
          )}
        >
          {statusLabel}
        </span>
      </div>
      <p className="mt-1.5 text-[12px] text-faint">{copy.autofixText}</p>

      <div className="mt-4 flex flex-wrap gap-2 text-[12px]">
        <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-muted">
          {copy.autofixEligibleCount(autofix.eligibleCount)}
        </span>
        <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-muted">
          {copy.autofixExcludedCount(autofix.excludedCount)}
        </span>
        {autofix.maxAttempts !== null ? (
          <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-muted">
            {copy.autofixMaxAttempts(autofix.maxAttempts)}
          </span>
        ) : null}
        <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-muted">
          {autofix.attempts.length} {autofix.attempts.length === 1 ? 'attempt' : 'attempts'}
        </span>
      </div>

      {autofix.failureReason ? (
        <p className="mt-3 rounded-control bg-accent-3/[0.06] px-3.5 py-2.5 text-[12px] text-muted">
          <span className="font-medium text-fg">{copy.autofixFailureReason}:</span>{' '}
          {formatReason(autofix.failureReason)}
        </p>
      ) : null}

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <div>
          <h4 className="text-[13px] font-medium text-fg">{copy.autofixEligibleTitle}</h4>
          {autofix.eligibleFindings.length === 0 ? (
            <p className="mt-2 text-[12px] text-muted">{copy.autofixNoEligible}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {autofix.eligibleFindings.map((finding, index) => (
                <li
                  key={`${finding.key ?? 'eligible'}-${index}`}
                  className="rounded-control bg-white/[0.02] px-3 py-2 text-[12px] text-muted"
                >
                  <span className="break-all font-mono text-fg/90">{findingLocation(finding)}</span>
                  {finding.category || finding.severity ? (
                    <span className="ml-2 text-faint">
                      {[finding.severity, finding.category].filter(Boolean).join(' · ')}
                    </span>
                  ) : null}
                  {finding.key ? (
                    <span className="mt-0.5 block break-all font-mono text-[11px] text-faint">{finding.key}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h4 className="text-[13px] font-medium text-fg">{copy.autofixExcludedTitle}</h4>
          {autofix.excludedFindings.length === 0 ? (
            <p className="mt-2 text-[12px] text-muted">{copy.autofixNoExcluded}</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {autofix.excludedFindings.map((finding, index) => (
                <li
                  key={`${finding.key ?? 'excluded'}-${index}`}
                  className="rounded-control bg-white/[0.02] px-3 py-2 text-[12px] text-muted"
                >
                  <span className="break-all font-mono text-fg/90">{findingLocation(finding)}</span>
                  <span className="mt-0.5 block text-faint">
                    {finding.reason ? formatReason(finding.reason) : copy.notAvailable}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {Object.keys(autofix.exclusionReasons).length > 0 ? (
            <p className="mt-2 text-[11px] text-faint">
              {Object.entries(autofix.exclusionReasons)
                .map(([reason, count]) => `${formatReason(reason)}: ${count}`)
                .join(' · ')}
            </p>
          ) : null}
        </div>
      </div>

      <div className="mt-6">
        <h4 className="text-[13px] font-medium text-fg">{copy.autofixAttemptsTitle}</h4>
        {autofix.attempts.length === 0 ? (
          <p className="mt-2 rounded-control bg-white/[0.02] px-4 py-4 text-[13px] text-muted">
            {copy.autofixNoAttempts}
          </p>
        ) : (
          <div className="mt-2.5 flex flex-col gap-3">
            {autofix.attempts.map((attempt) => (
              <article
                key={attempt.attemptNumber}
                className="depth relative rounded-control bg-white/[0.02] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h5 className="text-[14px] font-medium text-fg">
                    {copy.autofixAttemptLabel(attempt.attemptNumber)}
                  </h5>
                  <span
                    className={cx(
                      'inline-flex shrink-0 rounded-[8px] px-2.5 py-1 text-[11px] font-medium',
                      autofixStatusTone(attempt.status),
                    )}
                  >
                    {copy.autofixAttemptStatus[attempt.status] ?? attempt.status}
                  </span>
                </div>

                {attempt.failureReason ? (
                  <p className="mt-2 text-[12px] text-muted">
                    <span className="font-medium text-fg">{copy.autofixFailureReason}:</span>{' '}
                    {formatReason(attempt.failureReason)}
                  </p>
                ) : null}

                <div className="mt-3">
                  <p className="text-[12px] font-medium text-fg">{copy.autofixChangedFiles}</p>
                  {attempt.changedFiles.length === 0 ? (
                    <p className="mt-1 text-[12px] text-faint">{copy.autofixNoChangedFiles}</p>
                  ) : (
                    <ul className="mt-1 flex flex-col gap-1">
                      {attempt.changedFiles.map((file) => (
                        <li key={file} className="break-all font-mono text-[12px] text-muted">
                          {file}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {attempt.commitSha ? (
                  <p className="mt-3 text-[12px] text-muted">
                    <span className="font-medium text-fg">{copy.autofixCommit}:</span>{' '}
                    {attempt.commitUrl ? (
                      <a
                        href={attempt.commitUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[12px] text-fg/90 underline decoration-white/20 hover:text-fg"
                      >
                        {shortSha(attempt.commitSha)}
                        <ExternalLink className="size-3" />
                      </a>
                    ) : (
                      <span className="font-mono text-fg/90">{shortSha(attempt.commitSha)}</span>
                    )}
                    {attempt.status === 'unverified' ? (
                      <span className="mt-1 block text-accent-2">{copy.autofixUnverifiedCommit}</span>
                    ) : null}
                  </p>
                ) : null}

                {attempt.rollbackStatus ? (
                  <p className="mt-2 text-[12px] text-muted">
                    <span className="font-medium text-fg">{copy.autofixRollback}:</span>{' '}
                    {copy.autofixRollbackStatus[attempt.rollbackStatus] ?? formatReason(attempt.rollbackStatus)}
                  </p>
                ) : null}

                {attempt.test ? (
                  <div className="mt-3 rounded-control bg-white/[0.02] px-3.5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[12px] font-medium text-fg">
                        {copy.autofixTestTitle} ·{' '}
                        {copy.autofixTestKind[attempt.test.kind] ?? formatReason(attempt.test.kind)}
                      </p>
                      <span className="rounded-[8px] bg-white/[0.05] px-2 py-0.5 text-[11px] text-muted">
                        {copy.autofixTestStatus[attempt.test.status] ?? formatReason(attempt.test.status)}
                      </span>
                    </div>
                    {attempt.test.command ? (
                      <p className="mt-2 break-all text-[12px] text-muted">
                        <span className="font-medium text-fg">{copy.autofixTestCommand}:</span>{' '}
                        <span className="font-mono">{attempt.test.command}</span>
                      </p>
                    ) : null}
                    {attempt.test.exitCode !== null ? (
                      <p className="mt-1 text-[12px] text-muted">
                        <span className="font-medium text-fg">{copy.autofixTestExitCode}:</span>{' '}
                        {attempt.test.exitCode}
                      </p>
                    ) : null}
                    {attempt.test.timedOut ? (
                      <p className="mt-1 text-[12px] text-accent-2">{copy.autofixTestTimedOut}</p>
                    ) : null}
                    {attempt.test.failureReason ? (
                      <p className="mt-1 text-[12px] text-muted">
                        <span className="font-medium text-fg">{copy.autofixFailureReason}:</span>{' '}
                        {formatReason(attempt.test.failureReason)}
                      </p>
                    ) : null}
                    {attempt.test.output ? (
                      <div className="mt-2">
                        <p className="text-[11px] font-medium text-faint">{copy.autofixTestOutput}</p>
                        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-black/20 p-2 font-mono text-[11px] text-muted">
                          {attempt.test.output}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="mt-3 text-[12px] text-faint">{copy.autofixTestStatus.not_run}</p>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

function EvidenceRow({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: 'ok' | 'failed' | 'muted'
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-2.5 text-[12px]">
      <span className="text-muted">{label}</span>
      <span
        className={cx(
          'inline-flex shrink-0 items-center gap-1.5 rounded-[8px] px-2 py-0.5 font-medium',
          tone === 'ok'
            ? 'bg-ok/10 text-ok'
            : tone === 'failed'
              ? 'bg-accent-3/10 text-accent-3'
              : 'bg-white/[0.05] text-faint',
        )}
      >
        {tone === 'ok' ? (
          <CheckCircle2 className="size-3" />
        ) : tone === 'failed' ? (
          <AlertTriangle className="size-3" />
        ) : (
          <Clock className="size-3" />
        )}
        {value}
      </span>
    </div>
  )
}

function VerificationSection({ autofix }: { autofix: ReviewAutofix }) {
  const summary = autofix.summary
  const independent = summary.independentVerification
  const evidenceLabel = copy.verificationEvidence[summary.strongestEvidence] ?? summary.strongestEvidence
  const attempted = autofix.attempts.length > 0 || ['running', 'succeeded', 'unverified', 'failed', 'rolled_back'].includes(autofix.status)
  return (
    <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
      <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em]">
        <ShieldCheck className="size-4 text-muted" />
        {copy.verificationTitle}
      </h3>
      <p className="mt-1.5 text-[12px] text-faint">{copy.verificationText}</p>

      <p className="mt-4 rounded-control bg-white/[0.04] px-4 py-3 text-[13px] text-fg">
        <span className="text-faint">{copy.verificationStrongestTitle}:</span>{' '}
        <span className="font-medium">{evidenceLabel}</span>
      </p>

      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <EvidenceRow
          label={copy.verificationAttempted}
          value={attempted ? copy.verificationYes : copy.verificationNo}
          tone={attempted ? 'ok' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationCommitted}
          value={summary.committed ? copy.verificationYes : copy.verificationNo}
          tone={summary.committed ? 'ok' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationTestsPassed}
          value={summary.testsPassed ? copy.verificationYes : copy.verificationNo}
          tone={summary.testsPassed ? 'ok' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationIndependentPassed}
          value={independent === 'passed' ? copy.verificationYes : copy.verificationNo}
          tone={independent === 'passed' ? 'ok' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationFailed}
          value={independent === 'failed' ? copy.verificationYes : copy.verificationNo}
          tone={independent === 'failed' ? 'failed' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationStatus.unavailable}
          value={independent === 'unavailable' ? copy.verificationYes : copy.verificationNo}
          tone={independent === 'unavailable' ? 'failed' : 'muted'}
        />
        <EvidenceRow
          label={copy.verificationNotPerformed}
          value={independent === 'not_performed' ? copy.verificationYes : copy.verificationNo}
          tone="muted"
        />
      </div>

      <div className="mt-5">
        <h4 className="text-[13px] font-medium text-fg">{copy.verificationAttemptsTitle}</h4>
        {autofix.attempts.length === 0 ? (
          <p className="mt-2 text-[12px] text-muted">{copy.verificationNoAttempts}</p>
        ) : (
          <div className="mt-2 flex flex-col gap-2">
            {autofix.attempts.map((attempt) => {
              const status = attempt.verification?.status ?? 'not_performed'
              return (
                <div
                  key={attempt.attemptNumber}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-2.5 text-[12px]"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-fg">{copy.autofixAttemptLabel(attempt.attemptNumber)}</p>
                    {attempt.verification?.failureReason ? (
                      <p className="mt-1 text-muted">
                        <span className="font-medium text-fg">{copy.verificationFailureReason}:</span>{' '}
                        {formatReason(attempt.verification.failureReason)}
                      </p>
                    ) : null}
                  </div>
                  <span
                    className={cx(
                      'inline-flex shrink-0 rounded-[8px] px-2.5 py-1 text-[11px] font-medium',
                      verificationStatusTone(status),
                    )}
                  >
                    {copy.verificationStatus[status] ?? formatReason(status)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
      <div className="mt-4 rounded-control bg-white/[0.02] px-3.5 py-3 text-[11px] text-faint">
        <p className="font-medium text-muted">Verification states:</p>
        <ul className="mt-1.5 flex flex-col gap-1">
          <li>Passed — independent verification run succeeded.</li>
          <li>Failed — independent verification ran and did not pass.</li>
          <li>Not performed — no independent verification was run.</li>
          <li>Unavailable — verification could not be completed.</li>
        </ul>
      </div>
      <p className="mt-3 text-[12px] text-faint">{copy.verificationCaution}</p>
    </section>
  )
}

export function ReviewDetailView({
  workspaceId,
  reviewId,
  initialReview,
}: {
  workspaceId: string
  reviewId: string
  // Used by the render test. Production calls do not pass this value.
  initialReview?: ReviewDetail
}) {
  const [status, setStatus] = useState<LoadStatus>(initialReview ? 'ready' : 'loading')
  const [review, setReview] = useState<ReviewDetail | null>(initialReview ?? null)
  const [errorText, setErrorText] = useState(copy.detailLoadError)
  const busyRef = useRef(false)

  const load = useCallback(
    async (initial = false): Promise<boolean> => {
      if (initial) setStatus('loading')
      try {
        const result = await apiRequest<{ review: ReviewDetail }>(
          `/workspaces/${workspaceId}/reviews/${encodeURIComponent(reviewId)}`,
        )
        setReview(result.review)
        setStatus('ready')
        return true
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return false
        }
        if (error instanceof ApiError && error.status === 404) {
          setStatus('not_found')
          return false
        }
        setErrorText(error instanceof ApiError ? error.message : copy.detailLoadError)
        if (initial) setStatus('error')
        return false
      }
    },
    [workspaceId, reviewId],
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

  const back = (
    <a
      href="/dashboard/reviews"
      className="inline-flex items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-fg"
    >
      <ArrowLeft className="size-3.5" />
      {copy.backToReviews}
    </a>
  )

  if (status === 'loading') {
    return (
      <div className="mt-6">
        {back}
        <div className="mt-4">
          <PageSkeleton label={copy.loadingLabel} />
        </div>
      </div>
    )
  }

  if (status === 'not_found') {
    return (
      <div className="mt-6 flex flex-col gap-4">
        {back}
        <div className="depth relative rounded-card bg-surface p-8 text-center shadow-glow">
          <ShieldAlert className="mx-auto size-6 text-muted" />
          <h2 className="mt-3 text-[18px] font-semibold">{copy.notFoundTitle}</h2>
          <p className="mt-1.5 text-[13px] text-muted">{copy.notFoundText}</p>
        </div>
      </div>
    )
  }

  if (status === 'error' || !review) {
    return (
      <div className="mt-6 flex flex-col gap-4">
        {back}
        <div className="depth relative rounded-card bg-surface p-6 shadow-glow" role="alert">
          <p className="text-[14px] text-muted">{errorText}</p>
          <button
            type="button"
            onClick={() => void load(true)}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
          >
            <RefreshCw className="size-3.5" />
            {copy.retry}
          </button>
        </div>
      </div>
    )
  }

  const grouped = copy.severityOrder
    .map((severity) => ({
      severity,
      findings: review.findings.filter((finding) => finding.severity === severity),
    }))
    .filter((group) => group.findings.length > 0)
  const otherFindings = review.findings.filter((finding) => !copy.severityOrder.includes(finding.severity))

  return (
    <div className="mt-6 space-y-5">
      {back}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        <div className="order-2 space-y-5 lg:order-1 lg:col-span-8">
          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <GitBranch className="size-3.5" aria-hidden />
                    {review.repository.owner}/{review.repository.name}
                  </span>
                  <span aria-hidden>·</span>
                  <span>#{review.pullRequest.number}</span>
                </p>
                <h2 className="mt-1.5 text-[20px] font-semibold tracking-[-0.02em] text-fg">
                  {review.pullRequest.title}
                </h2>
              </div>
              <StatusBadge state={review.state} />
            </div>

            {review.state === 'failed' ? (
              <Banner tone="danger" title={copy.failedTitle} className="mt-4">
                <span className="whitespace-pre-wrap break-words">
                  {review.errorMessage || copy.failedFallback}
                </span>
              </Banner>
            ) : (
              <div className="mt-4 border-t border-border-subtle pt-4">
                <h3 className="text-[14px] font-semibold text-fg">{copy.summaryTitle}</h3>
                <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-muted">
                  {review.summary ?? copy.noSummary}
                </p>
              </div>
            )}
          </Panel>

          {review.autofix ? (
            <>
              <AutofixSection autofix={review.autofix} />
              <VerificationSection autofix={review.autofix} />
            </>
          ) : (
            <Panel>
              <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em] text-fg">
                <Wrench className="size-4 text-muted" aria-hidden />
                {copy.autofixTitle}
              </h3>
              <p className="mt-2 text-[13px] text-muted">{copy.autofixEmpty}</p>
            </Panel>
          )}

          <Panel>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.015em] text-fg">
                <ShieldAlert className="size-4 text-muted" aria-hidden />
                {copy.findingsTitle}
              </h3>
              <Badge tone="neutral">{review.findingsCount}</Badge>
            </div>

            {review.state === 'queued' || review.state === 'running' ? (
              <p className="mt-4 rounded-[12px] border border-border-subtle bg-inset px-4 py-5 text-[13px] text-muted">
                {copy.findingsPending}
              </p>
            ) : review.findings.length === 0 ? (
              <p className="mt-4 rounded-[12px] border border-border-subtle bg-inset px-4 py-5 text-[13px] text-muted">
                {copy.findingsEmpty}
              </p>
            ) : (
              <div className="mt-4 flex flex-col gap-5">
                {grouped.map((group) => (
                  <div key={group.severity}>
                    <div className="flex items-center gap-2">
                      <span
                        className={cx(
                          'rounded-[8px] border px-2 py-0.5 text-[12px] font-medium uppercase tracking-[0.04em]',
                          severityTone(group.severity),
                        )}
                      >
                        {copy.severity[group.severity] ?? group.severity}
                      </span>
                      <span className="text-[12px] text-faint">{group.findings.length}</span>
                    </div>
                    <div className="mt-2.5 flex flex-col gap-2.5">
                      {group.findings.map((finding) => (
                        <FindingCard key={finding.id} finding={finding} />
                      ))}
                    </div>
                  </div>
                ))}
                {otherFindings.length > 0 ? (
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded-[8px] border border-white/[0.12] bg-white/[0.05] px-2 py-0.5 text-[12px] font-medium uppercase tracking-[0.04em] text-muted">
                        {copy.severity.general}
                      </span>
                      <span className="text-[12px] text-faint">{otherFindings.length}</span>
                    </div>
                    <div className="mt-2.5 flex flex-col gap-2.5">
                      {otherFindings.map((finding) => (
                        <FindingCard key={finding.id} finding={finding} />
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </Panel>
        </div>

        <aside className="order-1 space-y-4 lg:sticky lg:top-20 lg:order-2 lg:col-span-4">
          <Panel className="space-y-4">
            <h3 className="text-[14px] font-semibold text-fg">Review evidence</h3>
            <dl className="divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset text-[13px]">
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <dt className="text-muted">{copy.commitLabel}</dt>
                <dd className="font-mono text-[12px] text-fg">{shortSha(review.headSha)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <dt className="text-muted">{copy.createdLabel}</dt>
                <dd className="text-[12px] text-fg">{formatDateTime(review.createdAt)}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <dt className="text-muted">{copy.updatedLabel}</dt>
                <dd className="text-[12px] text-fg">{formatDateTime(review.updatedAt)}</dd>
              </div>
              {review.workflowRun ? (
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <dt className="text-muted">{copy.workflowRun}</dt>
                  <dd className="font-mono text-[12px] text-fg">
                    #{review.workflowRun.runId}
                    {review.workflowRun.attempt > 1 ? ` (${copy.workflowAttempt(review.workflowRun.attempt)})` : ''}
                    {review.workflowRun.conclusion ? ` · ${review.workflowRun.conclusion}` : ''}
                  </dd>
                </div>
              ) : null}
            </dl>
            <div className="flex flex-col gap-2">
              <Button href={review.pullRequest.url} target="_blank" rel="noreferrer" variant="secondary" size="sm">
                {copy.githubPrCta}
                <ExternalLink />
              </Button>
              {review.workflowRun?.url ? (
                <Button href={review.workflowRun.url} target="_blank" rel="noreferrer" variant="outline" size="sm">
                  {copy.githubRunCta}
                  <ExternalLink />
                </Button>
              ) : null}
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  )
}

export function ReviewsPage({ workspaceId, reviewId }: { workspaceId: string; reviewId?: string }) {
  return reviewId ? (
    <ReviewDetailView workspaceId={workspaceId} reviewId={reviewId} />
  ) : (
    <ReviewList workspaceId={workspaceId} />
  )
}

// Exported for render tests of the empty state.
export function ReviewsEmptyState() {
  return (
    <section className="depth relative rounded-card bg-surface px-6 py-12 text-center shadow-glow">
      <h2 className="text-[22px] font-semibold tracking-[-0.02em]">{copy.emptyTitle}</h2>
      <p className="mx-auto mt-2.5 max-w-lg text-[14px] leading-relaxed text-muted">{copy.emptyText}</p>
      <a href="/dashboard/repositories" className="mt-6 inline-flex h-11 items-center rounded-control bg-fg px-5 text-[14px] font-medium text-bg">
        {copy.emptyRepositoriesCta}
      </a>
    </section>
  )
}
