import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  GitCommit,
  GitPullRequest,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { EmptyState, Skeleton } from '../components/ui/EmptyState'
import { Panel, PanelHeader } from '../components/ui/Panel'
import { firstReviewUi } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { cx } from '../lib/cx'
import { formatDateTime } from '../lib/format'
import { toneForStatus, type StatusTone } from '../lib/status'

export type FirstReviewEventStatus = 'completed' | 'in_progress' | 'failed' | 'skipped'

export type FirstReviewEvent = {
  key: string
  title: string
  status: FirstReviewEventStatus
  at: string | null
  detail: string
  href: string | null
}

export type FirstReviewData = {
  hasReview: boolean
  generatedAt: string
  review: {
    id: string
    state: 'queued' | 'running' | 'completed' | 'failed'
    summary: string | null
    errorMessage: string | null
    createdAt: string
    updatedAt: string
    pullRequest: { number: number; title: string; state: string; url: string }
    repository: { id: string; owner: string; name: string }
    workflowRun: { runId: number; status: string; conclusion: string | null; url: string } | null
    findingsCount: number
    findingsBySeverity?: { critical: number; high: number; medium: number; low: number; info: number }
    hasAutofix?: boolean
    hasVerification?: boolean
  } | null
  events: FirstReviewEvent[]
  links: { pullRequest: string; workflowRun: string | null; commit: string | null } | null
  repositories: Array<{ id: string; fullName: string; pullsUrl: string }>
}

function EventIcon({ status }: { status: FirstReviewEventStatus }) {
  if (status === 'completed') return <CheckCircle2 className="size-4 text-ok" />
  if (status === 'failed') return <XCircle className="size-4 text-danger" />
  if (status === 'in_progress') return <Clock className="size-4 text-warning" />
  return <Circle className="size-4 text-muted" />
}

const eventTone: Record<FirstReviewEventStatus, StatusTone> = {
  completed: 'success',
  failed: 'danger',
  in_progress: 'warning',
  skipped: 'neutral',
}

export function FirstReviewView({
  data,
  onRefresh,
  refreshing = false,
}: {
  data: FirstReviewData
  onRefresh?: () => void
  refreshing?: boolean
}) {
  if (!data.hasReview || !data.review) {
    return (
      <EmptyState
        className="mt-6"
        icon={<GitPullRequest />}
        title={firstReviewUi.noReviewTitle}
        description={firstReviewUi.noReviewText}
        action={
          <>
            {data.repositories[0] ? (
              <Button
                href={data.repositories[0].pullsUrl}
                target="_blank"
                rel="noreferrer"
                size="sm"
              >
                {firstReviewUi.openPullRequest}
                <ExternalLink />
              </Button>
            ) : null}
            <Button href="/dashboard/onboarding" variant="secondary" size="sm">
              {firstReviewUi.viewSetup}
            </Button>
            <Button href="/dashboard/repositories" variant="outline" size="sm">
              {firstReviewUi.manageRepositories}
            </Button>
          </>
        }
      />
    )
  }

  const { review, events, links } = data
  const active = review.state === 'queued' || review.state === 'running'

  const statusCard = (
    <Panel className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-[12px] text-muted">
            {review.repository.owner}/{review.repository.name} #{review.pullRequest.number}
          </p>
          <h2 className="mt-1 text-[17px] font-semibold tracking-[-0.015em] text-fg">
            {review.pullRequest.title}
          </h2>
        </div>
        <Badge tone={toneForStatus(review.state)} dot>
          {firstReviewUi.state[review.state] ?? review.state}
        </Badge>
      </div>

      <dl className="divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset text-[13px]">
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <dt className="text-muted">{firstReviewUi.pullRequestLabel}</dt>
          <dd>
            <a
              href={review.pullRequest.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
            >
              #{review.pullRequest.number}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </dd>
        </div>
        {review.workflowRun ? (
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
            <dt className="text-muted">{firstReviewUi.workflowLabel}</dt>
            <dd>
              <a
                href={review.workflowRun.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[12px] font-medium text-accent hover:underline"
              >
                {review.workflowRun.runId}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </dd>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
          <dt className="text-muted">Findings</dt>
          <dd className="font-medium tabular-nums text-fg">{review.findingsCount}</dd>
        </div>
      </dl>

      {review.summary ? (
        <div className="rounded-[12px] border border-border-subtle bg-panel-subtle px-3.5 py-3">
          <p className="text-[12px] font-medium text-fg">{firstReviewUi.summaryTitle}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{review.summary}</p>
        </div>
      ) : null}

      {review.errorMessage ? (
        <Banner tone="danger" title={firstReviewUi.errorTitle}>
          {review.errorMessage}
        </Banner>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button href={`/dashboard/reviews/${review.id}`} size="sm">
          {firstReviewUi.openReviewLink}
          <ArrowRight />
        </Button>
        {links?.workflowRun ? (
          <Button href={links.workflowRun} target="_blank" rel="noreferrer" variant="secondary" size="sm">
            {firstReviewUi.openWorkflowLink}
            <ExternalLink />
          </Button>
        ) : null}
        {links?.commit ? (
          <Button href={links.commit} target="_blank" rel="noreferrer" variant="secondary" size="sm">
            <GitCommit />
            {firstReviewUi.openCommitLink}
          </Button>
        ) : null}
        {onRefresh ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onRefresh}
            loading={refreshing}
            loadingLabel="Updating"
          >
            <RefreshCw />
            {firstReviewUi.refresh}
          </Button>
        ) : null}
      </div>

      {active ? (
        <p className="flex items-center gap-2 text-[12px] text-muted">
          <Clock className="size-3.5 text-warning" aria-hidden />
          {firstReviewUi.liveNote}
        </p>
      ) : null}
    </Panel>
  )

  const timelineCard = (
    <Panel>
      <PanelHeader
        title={firstReviewUi.timelineTitle}
        description={firstReviewUi.timelineText}
        actions={
          <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
            <ShieldCheck className="size-4 text-accent" aria-hidden />
            {active ? 'Live polling every 10s' : 'Recorded events'}
          </span>
        }
      />

      {events.length === 0 ? (
        <p className="mt-5 text-[13px] text-muted">{firstReviewUi.noEvents}</p>
      ) : (
        <ol className="mt-5 divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset">
          {events.map((event) => (
            <li key={event.key} className="flex items-start gap-3.5 px-4 py-3.5">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-panel-subtle">
                <EventIcon status={event.status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[14px] font-medium text-fg">{event.title}</p>
                  <Badge tone={eventTone[event.status]}>
                    {firstReviewUi.eventStatus[event.status] ?? event.status}
                  </Badge>
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">{event.detail}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-faint">
                  {event.at ? <time dateTime={event.at}>{formatDateTime(event.at)}</time> : <span />}
                  {event.href ? (
                    <a
                      href={event.href}
                      {...(event.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})}
                      className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                    >
                      {firstReviewUi.openReviewLink}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </a>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}

      {active ? (
        <p className={cx('mt-4 flex items-center gap-2 text-[12px] text-muted')}>
          <Clock className="size-3.5" aria-hidden />
          {firstReviewUi.waitingNext}
        </p>
      ) : null}
    </Panel>
  )

  return (
    <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
      <div className="order-2 lg:order-1 lg:col-span-8">{timelineCard}</div>
      <div className="order-1 lg:sticky lg:top-20 lg:order-2 lg:col-span-4">{statusCard}</div>
    </div>
  )
}

export function FirstReviewPage({
  workspaceId,
  initialData,
}: {
  workspaceId: string
  initialData?: FirstReviewData
}) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>(initialData ? 'ready' : 'loading')
  const [data, setData] = useState<FirstReviewData | null>(initialData ?? null)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setStatus('loading')
      try {
        const result = await apiRequest<{ firstReview: FirstReviewData }>(
          `/workspaces/${encodeURIComponent(workspaceId)}/first-review`,
        )
        setData(result.firstReview)
        setStatus('ready')
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return
        }
        if (!quiet) setStatus('error')
      } finally {
        setRefreshing(false)
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    if (!initialData) void load()
  }, [load, initialData])

  useEffect(() => {
    if (!data?.review || (data.review.state !== 'queued' && data.review.state !== 'running')) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setRefreshing(true)
        void load(true)
      }
    }, 10_000)
    return () => window.clearInterval(timer)
  }, [data?.review, load])

  if (status === 'loading') {
    return (
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12" role="status" aria-label={firstReviewUi.loadingLabel}>
        <Skeleton className="h-80 rounded-[14px] lg:col-span-8" />
        <Skeleton className="h-64 rounded-[14px] lg:col-span-4" />
      </div>
    )
  }

  if (status === 'error' || !data) {
    return (
      <Banner
        tone="danger"
        className="mt-6"
        title={firstReviewUi.loadError}
        actions={
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            <RefreshCw />
            {firstReviewUi.retry}
          </Button>
        }
      />
    )
  }

  return <FirstReviewView data={data} onRefresh={() => void load(true)} refreshing={refreshing} />
}
