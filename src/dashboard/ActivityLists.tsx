import { ArrowRight, ExternalLink, FileCode, RefreshCw, ShieldCheck, Wrench } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { CopyButton } from '../components/ui/CopyButton'
import { EmptyState, PageSkeleton } from '../components/ui/EmptyState'
import { Metric, MetricStrip } from '../components/ui/Metric'
import { Panel, PanelHeader } from '../components/ui/Panel'
import { Tabs, type TabItem } from '../components/ui/Tabs'
import { dashboard, listsUi } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { formatDateTime, shortSha } from '../lib/format'
import { formatStatusLabel, toneForSeverity, toneForStatus } from '../lib/status'

type LoadStatus = 'loading' | 'error' | 'ready'

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={toneForStatus(status)} dot>
      {listsUi.status[status] ?? formatStatusLabel(status)}
    </Badge>
  )
}

function ErrorBlock({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner
      tone="danger"
      className="mt-6"
      title={listsUi.loadError}
      actions={
        <Button size="sm" variant="secondary" onClick={onRetry}>
          <RefreshCw />
          {listsUi.retry}
        </Button>
      }
    />
  )
}

// --- Findings ---------------------------------------------------------------

export type FindingItem = {
  id: string
  reviewId: string
  path: string
  line: number | null
  severity: string
  confidence: number
  title: string
  rationale: string
  status: string
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const

export function FindingsListView({ findings }: { findings: FindingItem[] }) {
  const [severityFilter, setSeverityFilter] = useState<string>('all')

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: findings.length }
    for (const f of findings) {
      const key = f.severity.toLowerCase()
      map[key] = (map[key] ?? 0) + 1
    }
    return map
  }, [findings])

  const filtered = useMemo(
    () =>
      severityFilter === 'all'
        ? findings
        : findings.filter((f) => f.severity.toLowerCase() === severityFilter),
    [findings, severityFilter],
  )

  const grouped = useMemo(() => {
    const groups: Array<{ severity: string; items: FindingItem[] }> = []
    for (const sev of SEVERITY_ORDER) {
      const items = filtered.filter((f) => f.severity.toLowerCase() === sev)
      if (items.length > 0) groups.push({ severity: sev, items })
    }
    const known = new Set<string>(SEVERITY_ORDER)
    const other = filtered.filter((f) => !known.has(f.severity.toLowerCase()))
    if (other.length > 0) groups.push({ severity: 'other', items: other })
    return groups
  }, [filtered])

  if (findings.length === 0) {
    return (
      <EmptyState
        className="mt-6"
        icon={<FileCode />}
        title={listsUi.findingsTitle}
        description={listsUi.findingsEmpty}
      />
    )
  }

  const tabs: TabItem<string>[] = [
    { value: 'all', label: 'All', count: counts.all },
    ...SEVERITY_ORDER.filter((s) => (counts[s] ?? 0) > 0).map((s) => ({
      value: s,
      label: dashboard.reviews.severity[s] ?? s,
      count: counts[s],
    })),
  ]

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs items={tabs} value={severityFilter} onChange={setSeverityFilter} ariaLabel="Filter findings by severity" />
      </div>

      {grouped.map((group) => (
        <Panel key={group.severity} padding="none" className="overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-line bg-panel-subtle/60 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <Badge tone={toneForSeverity(group.severity)} dot>
                {dashboard.reviews.severity[group.severity] ?? group.severity}
              </Badge>
              <span className="text-[12px] text-muted">
                {group.items.length} {group.items.length === 1 ? 'finding' : 'findings'}
              </span>
            </div>
          </div>
          <ul className="divide-y divide-border-subtle">
            {group.items.map((finding) => {
              const location = `${finding.path}${finding.line !== null ? `:${finding.line}` : ''}`
              return (
                <li key={finding.id} className="px-4 py-4 transition-colors duration-[120ms] hover:bg-white/[0.02] sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="break-all font-mono text-[12px] text-muted">{location}</code>
                        <CopyButton
                          value={location}
                          label="Copy path"
                          variant="ghost"
                          size="sm"
                          toastMessage="Copied file location"
                          className="h-7 min-h-7 px-2 text-[12px]"
                        />
                      </div>
                      <h3 className="mt-1 text-[14px] font-semibold text-fg">{finding.title}</h3>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge tone="neutral">{dashboard.reviews.confidenceLabel(finding.confidence)}</Badge>
                    </div>
                  </div>
                  <p className="mt-2 text-[13px] leading-relaxed text-muted">{finding.rationale}</p>
                  <div className="mt-3">
                    <a
                      href={`/dashboard/reviews/${finding.reviewId}`}
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
                    >
                      {listsUi.viewReview}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </a>
                  </div>
                </li>
              )
            })}
          </ul>
        </Panel>
      ))}
    </div>
  )
}

export function FindingsPage({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [findings, setFindings] = useState<FindingItem[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    apiRequest<{ findings: FindingItem[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/findings`)
      .then((result) => {
        if (cancelled) return
        setFindings(result.findings)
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
  if (status === 'loading') return <PageSkeleton rows={4} />
  if (status === 'error') return <ErrorBlock onRetry={() => setReloadKey((v) => v + 1)} />
  return <FindingsListView findings={findings} />
}

// --- Auto-Fix attempts ------------------------------------------------------

export type AutofixAttemptItem = {
  reviewId: string
  reviewStatus: string
  attemptNumber: number
  status: string
  commitSha: string | null
  commitUrl: string | null
  changedFiles: string[]
  rollbackStatus: string | null
  failureReason: string | null
  createdAt: string
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

export function AutofixListView({ attempts }: { attempts: AutofixAttemptItem[] }) {
  const [filter, setFilter] = useState<'all' | 'succeeded' | 'unverified' | 'failed'>('all')

  const summary = useMemo(() => {
    let succeeded = 0
    let unverified = 0
    let failed = 0
    for (const a of attempts) {
      if (a.status === 'succeeded' || a.status === 'applied') succeeded += 1
      else if (a.status === 'unverified') unverified += 1
      else if (a.status === 'failed' || a.status === 'rolled_back' || a.status === 'error') failed += 1
    }
    return { total: attempts.length, succeeded, unverified, failed }
  }, [attempts])

  const filtered = useMemo(() => {
    if (filter === 'all') return attempts
    if (filter === 'succeeded') return attempts.filter((a) => a.status === 'succeeded' || a.status === 'applied')
    if (filter === 'unverified') return attempts.filter((a) => a.status === 'unverified')
    return attempts.filter((a) => ['failed', 'rolled_back', 'error'].includes(a.status))
  }, [attempts, filter])

  if (attempts.length === 0) {
    return (
      <EmptyState
        className="mt-6"
        icon={<Wrench />}
        title={listsUi.autofixEmptyTitle}
        description={listsUi.autofixEmpty}
      />
    )
  }

  return (
    <div className="mt-6 space-y-5">
      <MetricStrip>
        <Metric label="Attempts" value={summary.total} />
        <Metric label="Succeeded" value={summary.succeeded} />
        <Metric label="Unverified" value={summary.unverified} />
        <Metric label="Failed / rolled back" value={summary.failed} />
      </MetricStrip>

      <Tabs
        value={filter}
        onChange={setFilter}
        ariaLabel="Filter Auto-Fix attempts"
        items={[
          { value: 'all', label: 'All', count: summary.total },
          { value: 'succeeded', label: 'Succeeded', count: summary.succeeded },
          { value: 'unverified', label: 'Unverified', count: summary.unverified },
          { value: 'failed', label: 'Failed', count: summary.failed },
        ]}
      />

      <Panel padding="none" className="overflow-hidden">
        <ul className="divide-y divide-border-subtle">
          {filtered.map((attempt) => (
            <li
              key={`${attempt.reviewId}-${attempt.attemptNumber}`}
              className="px-4 py-4 transition-colors duration-[120ms] hover:bg-white/[0.02] sm:px-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[12px] text-muted">
                    {attempt.repository.owner}/{attempt.repository.name} #{attempt.pullRequest.number}
                  </p>
                  <h3 className="mt-0.5 text-[14px] font-semibold text-fg">
                    {listsUi.attemptLabel(attempt.attemptNumber)} · {attempt.pullRequest.title}
                  </h3>
                </div>
                <StatusBadge status={attempt.status} />
              </div>

              {attempt.changedFiles.length > 0 ? (
                <p className="mt-2 break-all font-mono text-[12px] text-muted">
                  {attempt.changedFiles.join(', ')}
                </p>
              ) : null}

              {attempt.commitSha ? (
                <p className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  {attempt.commitUrl ? (
                    <a
                      href={attempt.commitUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-fg underline decoration-white/20 underline-offset-4 hover:decoration-accent"
                    >
                      {shortSha(attempt.commitSha, 10)}
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                  ) : (
                    <span className="font-mono text-fg">{shortSha(attempt.commitSha, 10)}</span>
                  )}
                  {attempt.status === 'unverified' ? (
                    <span className="text-warning">Committed but not independently verified.</span>
                  ) : null}
                </p>
              ) : null}

              {attempt.failureReason ? (
                <p className="mt-1.5 text-[12px] text-danger">
                  Failure reason: {attempt.failureReason.replace(/_/g, ' ')}
                </p>
              ) : null}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="text-faint">{formatDateTime(attempt.createdAt)}</span>
                <a
                  href={`/dashboard/reviews/${attempt.reviewId}`}
                  className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                >
                  {listsUi.viewReview}
                  <ArrowRight className="size-3.5" aria-hidden />
                </a>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}

export function AutoFixPage({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [attempts, setAttempts] = useState<AutofixAttemptItem[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    apiRequest<{ attempts: AutofixAttemptItem[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/autofix`)
      .then((result) => {
        if (cancelled) return
        setAttempts(result.attempts)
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
  if (status === 'loading') return <PageSkeleton rows={4} />
  if (status === 'error') return <ErrorBlock onRetry={() => setReloadKey((v) => v + 1)} />
  return <AutofixListView attempts={attempts} />
}

// --- Verification runs (tests and independent verification kept separate) ---

export type VerificationRunItem = {
  id: string
  kind: 'test' | 'basic_validation' | 'independent'
  status: string
  command: string
  exitCode: number | null
  timedOut: boolean
  verified: boolean | null
  failureReason: string | null
  createdAt: string
  reviewId: string
  attemptNumber: number | null
  pullRequest: { number: number; title: string }
  repository: { owner: string; name: string }
}

function VerificationRow({ run }: { run: VerificationRunItem }) {
  return (
    <li className="flex flex-col gap-3 px-4 py-3.5 transition-colors duration-[120ms] hover:bg-white/[0.02] sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-fg">
          {run.repository.owner}/{run.repository.name} #{run.pullRequest.number}
          {run.attemptNumber !== null ? ` · ${listsUi.attemptLabel(run.attemptNumber)}` : ''}
        </p>
        <p className="mt-0.5 break-all font-mono text-[12px] text-muted">
          {listsUi.kind[run.kind] ?? run.kind}
          {run.command ? ` · ${run.command}` : ''}
          {run.exitCode !== null ? ` · exit ${run.exitCode}` : ''}
        </p>
        {run.failureReason ? (
          <p className="mt-1 text-[12px] text-danger">
            Failure reason: {run.failureReason.replace(/_/g, ' ')}
          </p>
        ) : null}
        <p className="mt-1 text-[12px] text-faint">{formatDateTime(run.createdAt)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <StatusBadge status={run.status} />
        <a
          href={`/dashboard/reviews/${run.reviewId}`}
          className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline"
        >
          {listsUi.viewReview}
          <ArrowRight className="size-3.5" aria-hidden />
        </a>
      </div>
    </li>
  )
}

export function VerificationListView({ runs }: { runs: VerificationRunItem[] }) {
  const independent = runs.filter((run) => run.kind === 'independent')
  const tests = runs.filter((run) => run.kind !== 'independent')

  const counts = useMemo(() => {
    let passed = 0
    let failed = 0
    let pending = 0
    for (const r of runs) {
      if (r.status === 'passed') passed += 1
      else if (r.status === 'failed' || r.status === 'error') failed += 1
      else pending += 1
    }
    return { total: runs.length, passed, failed, pending }
  }, [runs])

  if (runs.length === 0) {
    return (
      <EmptyState
        className="mt-6"
        icon={<ShieldCheck />}
        title={listsUi.verificationEmptyTitle}
        description={listsUi.verificationEmpty}
      />
    )
  }

  return (
    <div className="mt-6 space-y-5">
      <MetricStrip>
        <Metric label="Total runs" value={counts.total} />
        <Metric label="Passed" value={counts.passed} />
        <Metric label="Failed" value={counts.failed} />
        <Metric label="Pending / other" value={counts.pending} />
      </MetricStrip>

      <Panel padding="none" className="overflow-hidden">
        <div className="border-b border-line px-4 py-4 sm:px-5">
          <PanelHeader title={listsUi.independentTitle} description={listsUi.independentText} />
        </div>
        {independent.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-muted sm:px-5">{listsUi.independentEmpty}</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {independent.map((run) => (
              <VerificationRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </Panel>

      <Panel padding="none" className="overflow-hidden">
        <div className="border-b border-line px-4 py-4 sm:px-5">
          <PanelHeader title={listsUi.testsTitle} description={listsUi.testsText} />
        </div>
        {tests.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-muted sm:px-5">{listsUi.testsEmpty}</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {tests.map((run) => (
              <VerificationRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

export function VerificationPage({ workspaceId }: { workspaceId: string }) {
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [runs, setRuns] = useState<VerificationRunItem[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    apiRequest<{ runs: VerificationRunItem[] }>(`/workspaces/${encodeURIComponent(workspaceId)}/verification`)
      .then((result) => {
        if (cancelled) return
        setRuns(result.runs)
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
  if (status === 'loading') return <PageSkeleton rows={4} />
  if (status === 'error') return <ErrorBlock onRetry={() => setReloadKey((v) => v + 1)} />
  return <VerificationListView runs={runs} />
}
