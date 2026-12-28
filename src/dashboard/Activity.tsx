import { AlertTriangle, ArrowRight, ExternalLink, GitPullRequest, RefreshCw, ShieldCheck, Wrench } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { EmptyState } from '../components/ui/EmptyState'
import { Field, Input, Select } from '../components/ui/Field'
import { Panel } from '../components/ui/Panel'
import { activityPageUi, dashboard, listsUi } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { formatDateGroup, formatTime } from '../lib/format'
import { toneForStatus } from '../lib/status'

type LoadStatus = 'loading' | 'error' | 'ready'

export type ActivityEventKind = 'review' | 'fix' | 'verification'

export type ActivityLink = { label: string; href: string; external?: boolean }

export type ActivityEvent = {
  id: string
  kind: ActivityEventKind
  timestamp: string
  title: string
  detail: string
  status: string
  repositoryId: string
  repository: string
  pullRequestNumber: number
  reviewId: string
  links: ActivityLink[]
}

export type ActivityFilters = {
  search: string
  repositoryId: string
  kind: 'all' | ActivityEventKind
  days: 'all' | '7' | '30'
}

export const emptyActivityFilters: ActivityFilters = {
  search: '',
  repositoryId: 'all',
  kind: 'all',
  days: 'all',
}

function parseTime(value: string): number {
  const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`
  const time = Date.parse(normalized)
  return Number.isFinite(time) ? time : 0
}

export function filterActivityEvents(
  events: ActivityEvent[],
  filters: ActivityFilters,
  now = Date.now(),
): ActivityEvent[] {
  const query = filters.search.trim().toLowerCase()
  const cutoff =
    filters.days === 'all' ? null : now - Number(filters.days) * 24 * 60 * 60 * 1000
  return events.filter((event) => {
    if (filters.kind !== 'all' && event.kind !== filters.kind) return false
    if (filters.repositoryId !== 'all' && event.repositoryId !== filters.repositoryId) return false
    if (cutoff !== null && parseTime(event.timestamp) < cutoff) return false
    if (query) {
      const haystack = `${event.repository} #${event.pullRequestNumber} ${event.title} ${event.detail}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

const kindLabel: Record<ActivityEventKind, string> = {
  review: activityPageUi.eventReview,
  fix: activityPageUi.eventFix,
  verification: activityPageUi.eventVerification,
}

const kindIcon: Record<ActivityEventKind, typeof GitPullRequest> = {
  review: GitPullRequest,
  fix: Wrench,
  verification: ShieldCheck,
}

export function ActivityListView({ events }: { events: ActivityEvent[] }) {
  const [filters, setFilters] = useState<ActivityFilters>(emptyActivityFilters)

  const repositories = useMemo(() => {
    const map = new Map<string, string>()
    for (const event of events) map.set(event.repositoryId, event.repository)
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [events])

  const sorted = useMemo(
    () => [...events].sort((a, b) => parseTime(b.timestamp) - parseTime(a.timestamp)),
    [events],
  )
  const filtered = filterActivityEvents(sorted, filters)
  const hasFilters =
    filters.search.trim() !== '' ||
    filters.repositoryId !== 'all' ||
    filters.kind !== 'all' ||
    filters.days !== 'all'

  const groupedByDate = useMemo(() => {
    const groups: Array<{ dateLabel: string; items: ActivityEvent[] }> = []
    for (const event of filtered) {
      const label = formatDateGroup(event.timestamp)
      const last = groups[groups.length - 1]
      if (last && last.dateLabel === label) {
        last.items.push(event)
      } else {
        groups.push({ dateLabel: label, items: [event] })
      }
    }
    return groups
  }, [filtered])

  if (events.length === 0) {
    return (
      <EmptyState
        className="mt-6"
        icon={<GitPullRequest />}
        title={activityPageUi.emptyTitle}
        description={activityPageUi.emptyText}
        action={
          <Button href="/dashboard/repositories" size="sm">
            {activityPageUi.emptyCta}
            <ArrowRight />
          </Button>
        }
      />
    )
  }

  return (
    <div className="mt-6 space-y-5">
      <Panel padding="sm" aria-label={activityPageUi.filtersTitle}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={activityPageUi.searchLabel} htmlFor="activity-search">
            <Input
              id="activity-search"
              type="search"
              value={filters.search}
              onChange={(event) => setFilters((f) => ({ ...f, search: event.target.value }))}
              placeholder={activityPageUi.searchPlaceholder}
            />
          </Field>
          <Field label={activityPageUi.repositoryLabel} htmlFor="activity-repo">
            <Select
              id="activity-repo"
              value={filters.repositoryId}
              onChange={(event) => setFilters((f) => ({ ...f, repositoryId: event.target.value }))}
            >
              <option value="all" className="bg-panel">
                {activityPageUi.allRepositories}
              </option>
              {repositories.map(([id, name]) => (
                <option key={id} value={id} className="bg-panel">
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={activityPageUi.typeLabel} htmlFor="activity-type">
            <Select
              id="activity-type"
              value={filters.kind}
              onChange={(event) =>
                setFilters((f) => ({ ...f, kind: event.target.value as ActivityFilters['kind'] }))
              }
            >
              <option value="all" className="bg-panel">
                {activityPageUi.allTypes}
              </option>
              <option value="review" className="bg-panel">
                {activityPageUi.typeReview}
              </option>
              <option value="fix" className="bg-panel">
                {activityPageUi.typeFix}
              </option>
              <option value="verification" className="bg-panel">
                {activityPageUi.typeVerification}
              </option>
            </Select>
          </Field>
          <Field label={activityPageUi.dateLabel} htmlFor="activity-days">
            <Select
              id="activity-days"
              value={filters.days}
              onChange={(event) => setFilters((f) => ({ ...f, days: event.target.value as ActivityFilters['days'] }))}
            >
              <option value="all" className="bg-panel">
                {activityPageUi.dateAll}
              </option>
              <option value="7" className="bg-panel">
                {activityPageUi.date7}
              </option>
              <option value="30" className="bg-panel">
                {activityPageUi.date30}
              </option>
            </Select>
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
          <span>{activityPageUi.resultCount(filtered.length)}</span>
          {hasFilters ? (
            <button
              type="button"
              onClick={() => setFilters(emptyActivityFilters)}
              className="text-[12px] font-medium text-accent hover:underline"
            >
              {activityPageUi.clearFilters}
            </button>
          ) : null}
        </div>
      </Panel>

      {filtered.length === 0 ? (
        <EmptyState
          title={activityPageUi.noMatchesTitle}
          description={activityPageUi.noMatchesText}
          action={
            <Button variant="secondary" size="sm" onClick={() => setFilters(emptyActivityFilters)}>
              {activityPageUi.clearFilters}
            </Button>
          }
        />
      ) : (
        <div className="space-y-5">
          {groupedByDate.map((group) => (
            <Panel key={group.dateLabel} padding="none" className="overflow-hidden">
              <div className="border-b border-line bg-panel-subtle/60 px-4 py-2.5 sm:px-5">
                <h2 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-muted">
                  {group.dateLabel}
                </h2>
              </div>
              <ol className="divide-y divide-border-subtle">
                {group.items.map((event) => {
                  const Icon = kindIcon[event.kind]
                  return (
                    <li key={event.id} className="px-4 py-4 transition-colors duration-[120ms] hover:bg-white/[0.02] sm:px-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[10px] border border-line bg-panel-subtle text-muted">
                            <Icon className="size-4" aria-hidden />
                          </span>
                          <div className="min-w-0">
                            <p className="font-mono text-[12px] text-muted">
                              {kindLabel[event.kind]} · {event.repository} #{event.pullRequestNumber}
                            </p>
                            <h3 className="mt-0.5 text-[14px] font-medium leading-snug text-fg">{event.title}</h3>
                          </div>
                        </div>
                        <Badge tone={toneForStatus(event.status)} dot>
                          {listsUi.status[event.status] ??
                            dashboard.reviews.verificationStatus[event.status] ??
                            event.status.replace(/_/g, ' ')}
                        </Badge>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap pl-11 text-[13px] leading-relaxed text-muted">
                        {event.detail}
                      </p>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pl-11 text-[12px]">
                        <time className="text-faint" dateTime={event.timestamp}>
                          {formatTime(event.timestamp)}
                        </time>
                        <div className="flex flex-wrap items-center gap-3">
                          {event.links.map((link) => (
                            <a
                              key={link.label + link.href}
                              href={link.href}
                              {...(link.external ? { target: '_blank', rel: 'noreferrer' } : {})}
                              className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                            >
                              {link.label}
                              {link.external ? <ExternalLink className="size-3" /> : <ArrowRight className="size-3" />}
                            </a>
                          ))}
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ol>
            </Panel>
          ))}
        </div>
      )}
    </div>
  )
}

type ActivityReview = {
  id: string
  state: string
  summary: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  pullRequest: { number: number; title: string; url: string }
  repository: { id: string; owner: string; name: string }
  workflowRun: { runId: number; status: string; conclusion: string | null; url: string | null } | null
}

type ActivityAutofixAttempt = {
  reviewId: string
  attemptNumber: number
  status: string
  commitSha: string | null
  commitUrl: string | null
  changedFiles: string[]
  createdAt: string
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

type ActivityVerificationRun = {
  id: string
  kind: 'test' | 'basic_validation' | 'independent'
  status: string
  command: string
  exitCode: number | null
  createdAt: string
  reviewId: string
  attemptNumber: number | null
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

export function buildActivityEvents(input: {
  reviews: ActivityReview[]
  attempts: ActivityAutofixAttempt[]
  runs: ActivityVerificationRun[]
}): ActivityEvent[] {
  const reviewRepo = new Map<string, { id: string; label: string; number: number }>()
  const events: ActivityEvent[] = []

  for (const review of input.reviews) {
    const repoLabel = `${review.repository.owner}/${review.repository.name}`
    reviewRepo.set(review.id, {
      id: review.repository.id,
      label: repoLabel,
      number: review.pullRequest.number,
    })
    const links: ActivityLink[] = [
      { label: activityPageUi.openReview, href: `/dashboard/reviews/${review.id}` },
      { label: activityPageUi.openPullRequest, href: review.pullRequest.url, external: true },
    ]
    if (review.workflowRun?.url) {
      links.push({ label: activityPageUi.openWorkflowRun, href: review.workflowRun.url, external: true })
    }
    events.push({
      id: `review:${review.id}:${review.updatedAt}`,
      kind: 'review',
      timestamp: review.updatedAt || review.createdAt,
      title: review.pullRequest.title,
      detail:
        review.summary ??
        review.errorMessage ??
        (review.workflowRun
          ? `${activityPageUi.eventReview} · workflow run #${review.workflowRun.runId}${review.workflowRun.conclusion ? ` · ${review.workflowRun.conclusion}` : ''}`
          : 'No summary recorded.'),
      status: review.state,
      repositoryId: review.repository.id,
      repository: repoLabel,
      pullRequestNumber: review.pullRequest.number,
      reviewId: review.id,
      links,
    })
  }

  for (const attempt of input.attempts) {
    const repo = reviewRepo.get(attempt.reviewId)
    const repoLabel = `${attempt.repository.owner}/${attempt.repository.name}`
    const links: ActivityLink[] = [
      { label: activityPageUi.openReview, href: `/dashboard/reviews/${attempt.reviewId}` },
    ]
    if (attempt.commitUrl) {
      links.push({ label: activityPageUi.openCommit, href: attempt.commitUrl, external: true })
    }
    const detailParts = [`Attempt ${attempt.attemptNumber}`]
    if (attempt.changedFiles.length > 0) detailParts.push(`changed ${attempt.changedFiles.join(', ')}`)
    if (attempt.commitSha) detailParts.push(`commit ${attempt.commitSha.slice(0, 10)}`)
    events.push({
      id: `fix:${attempt.reviewId}:${attempt.attemptNumber}`,
      kind: 'fix',
      timestamp: attempt.createdAt,
      title: attempt.pullRequest.title,
      detail: detailParts.join(' · '),
      status: attempt.status,
      repositoryId: repo?.id ?? repoLabel,
      repository: repoLabel,
      pullRequestNumber: attempt.pullRequest.number,
      reviewId: attempt.reviewId,
      links,
    })
  }

  for (const run of input.runs) {
    const repo = reviewRepo.get(run.reviewId)
    const repoLabel = `${run.repository.owner}/${run.repository.name}`
    const kindText = listsUi.kind[run.kind] ?? run.kind
    const parts = [kindText]
    if (run.attemptNumber !== null) parts.push(listsUi.attemptLabel(run.attemptNumber))
    if (run.command) parts.push(run.command)
    if (run.exitCode !== null) parts.push(`exit ${run.exitCode}`)
    events.push({
      id: `verification:${run.id}`,
      kind: 'verification',
      timestamp: run.createdAt,
      title: run.pullRequest.title,
      detail: parts.join(' · '),
      status: run.status,
      repositoryId: repo?.id ?? repoLabel,
      repository: repoLabel,
      pullRequestNumber: run.pullRequest.number,
      reviewId: run.reviewId,
      links: [{ label: activityPageUi.openReview, href: `/dashboard/reviews/${run.reviewId}` }],
    })
  }

  return events
}

function ActivitySkeleton() {
  return (
    <div className="mt-6 flex flex-col gap-3" role="status" aria-label={activityPageUi.loadingLabel}>
      {[0, 1, 2].map((item) => (
        <div key={item} className="depth relative h-28 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
      ))}
    </div>
  )
}

export function ActivityPage({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [events, setEvents] = useState<ActivityEvent[]>([])
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    Promise.all([
      apiRequest<{ reviews: ActivityReview[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/reviews`),
      apiRequest<{ attempts: ActivityAutofixAttempt[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/autofix`),
      apiRequest<{ runs: ActivityVerificationRun[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/verification`),
    ])
      .then(([reviews, attempts, runs]) => {
        if (cancelled) return
        setEvents(
          buildActivityEvents({
            reviews: reviews.reviews,
            attempts: attempts.attempts,
            runs: runs.runs,
          }),
        )
        setStatus('ready')
      })
      .catch((error) => {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return
        }
        setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [workspaceId, reloadKey])

  if (status === 'loading') return <ActivitySkeleton />
  if (status === 'error') {
    return (
      <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="flex items-start gap-2 text-[14px] text-muted">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {activityPageUi.loadError}
        </p>
        <button
          type="button"
          onClick={() => setReloadKey((v) => v + 1)}
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          <RefreshCw className="size-3.5" />
          {activityPageUi.retry}
        </button>
      </div>
    )
  }
  return <ActivityListView events={events} />
}
