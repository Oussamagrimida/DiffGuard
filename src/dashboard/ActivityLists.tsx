import { AlertTriangle, ArrowRight, FileCode, RefreshCw, ShieldCheck, Wrench } from 'lucide-react'
import { useEffect, useState } from 'react'

import { dashboard, listsUi } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { cx } from '../lib/cx'

type LoadStatus = 'loading' | 'error' | 'ready'

function formatDateTime(value: string): string {
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value
}

function toneFor(status: string): string {
  if (['completed', 'succeeded', 'passed', 'applied'].includes(status)) return 'bg-ok/10 text-ok'
  if (['failed', 'error', 'rejected', 'rolled_back'].includes(status)) return 'bg-accent-3/10 text-accent-3'
  if (['running', 'queued', 'proposed', 'unverified'].includes(status)) return 'bg-accent-2/10 text-accent-2'
  return 'bg-white/[0.06] text-muted'
}

function StatusChip({ status }: { status: string }) {
  return (
    <span className={cx('inline-flex shrink-0 rounded-[8px] px-2.5 py-1 text-[11px] font-medium', toneFor(status))}>
      {listsUi.status[status] ?? status.replace(/_/g, ' ')}
    </span>
  )
}

function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="mt-6 flex flex-col gap-3" role="status" aria-label={label}>
      {[0, 1, 2].map((item) => (
        <div key={item} className="depth relative h-20 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
      ))}
    </div>
  )
}

function ErrorBlock({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
      <p className="flex items-start gap-2 text-[14px] text-muted">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        {listsUi.loadError}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
      >
        <RefreshCw className="size-3.5" />
        {listsUi.retry}
      </button>
    </div>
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

export function FindingsListView({ findings }: { findings: FindingItem[] }) {
  if (findings.length === 0) {
    return (
      <section className="depth relative mt-6 rounded-card bg-surface px-6 py-12 text-center shadow-glow">
        <FileCode className="mx-auto size-6 text-muted" />
        <h2 className="mt-3 text-[18px] font-semibold">{listsUi.findingsTitle}</h2>
        <p className="mt-1.5 text-[13px] text-muted">{listsUi.findingsEmpty}</p>
      </section>
    )
  }
  return (
    <div className="mt-6 flex flex-col gap-3">
      {findings.map((finding) => (
        <article key={finding.id} className="depth relative rounded-card bg-surface p-4 shadow-glow sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-all font-mono text-[12px] text-faint">
                {finding.path}
                {finding.line !== null ? `:${finding.line}` : ''}
              </p>
              <h3 className="mt-1 text-[14px] font-medium text-fg">{finding.title}</h3>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="rounded-[8px] bg-white/[0.06] px-2 py-0.5 text-[11px] uppercase text-muted">
                {dashboard.reviews.severity[finding.severity] ?? finding.severity}
              </span>
              <span className="text-[11px] text-faint">{dashboard.reviews.confidenceLabel(finding.confidence)}</span>
            </div>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">{finding.rationale}</p>
          <a
            href={`/dashboard/reviews/${finding.reviewId}`}
            className="mt-2.5 inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
          >
            {listsUi.viewReview}
            <ArrowRight className="size-3" />
          </a>
        </article>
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
  if (status === 'loading') return <LoadingBlock label={dashboard.loadingLabel} />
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
  if (attempts.length === 0) {
    return (
      <section className="depth relative mt-6 rounded-card bg-surface px-6 py-12 text-center shadow-glow">
        <Wrench className="mx-auto size-6 text-muted" />
        <h2 className="mt-3 text-[18px] font-semibold">{listsUi.autofixEmptyTitle}</h2>
        <p className="mt-1.5 text-[13px] text-muted">{listsUi.autofixEmpty}</p>
      </section>
    )
  }
  return (
    <div className="mt-6 flex flex-col gap-3">
      {attempts.map((attempt) => (
        <article
          key={`${attempt.reviewId}-${attempt.attemptNumber}`}
          className="depth relative rounded-card bg-surface p-4 shadow-glow sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[12px] text-faint">
                {attempt.repository.owner}/{attempt.repository.name} #{attempt.pullRequest.number}
              </p>
              <h3 className="mt-0.5 truncate text-[14px] font-medium text-fg">
                {listsUi.attemptLabel(attempt.attemptNumber)} · {attempt.pullRequest.title}
              </h3>
            </div>
            <StatusChip status={attempt.status} />
          </div>
          {attempt.changedFiles.length > 0 ? (
            <p className="mt-2 break-all font-mono text-[12px] text-muted">{attempt.changedFiles.join(', ')}</p>
          ) : null}
          {attempt.commitSha ? (
            <p className="mt-1.5 text-[12px] text-muted">
              {attempt.commitUrl ? (
                <a href={attempt.commitUrl} target="_blank" rel="noreferrer" className="font-mono text-fg/90 underline decoration-white/20">
                  {attempt.commitSha.slice(0, 10)}
                </a>
              ) : (
                <span className="font-mono">{attempt.commitSha.slice(0, 10)}</span>
              )}
              {attempt.status === 'unverified' ? (
                <span className="ml-2 text-accent-2">Committed but not independently verified.</span>
              ) : null}
            </p>
          ) : null}
          {attempt.failureReason ? (
            <p className="mt-1.5 text-[12px] text-muted">Failure reason: {attempt.failureReason.replace(/_/g, ' ')}</p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-faint">{formatDateTime(attempt.createdAt)}</span>
            <a
              href={`/dashboard/reviews/${attempt.reviewId}`}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
            >
              {listsUi.viewReview}
              <ArrowRight className="size-3" />
            </a>
          </div>
        </article>
      ))}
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
  if (status === 'loading') return <LoadingBlock label={dashboard.loadingLabel} />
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
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-3 text-[12px]">
      <div className="min-w-0">
        <p className="font-medium text-fg">
          {run.repository.owner}/{run.repository.name} #{run.pullRequest.number}
          {run.attemptNumber !== null ? ` · ${listsUi.attemptLabel(run.attemptNumber)}` : ''}
        </p>
        <p className="mt-0.5 break-all text-muted">
          {listsUi.kind[run.kind] ?? run.kind}
          {run.command ? ` · ${run.command}` : ''}
          {run.exitCode !== null ? ` · exit ${run.exitCode}` : ''}
        </p>
        {run.failureReason ? (
          <p className="mt-0.5 text-faint">Failure reason: {run.failureReason.replace(/_/g, ' ')}</p>
        ) : null}
        <p className="mt-0.5 text-[11px] text-faint">{formatDateTime(run.createdAt)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <StatusChip status={run.status} />
        <a
          href={`/dashboard/reviews/${run.reviewId}`}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
        >
          {listsUi.viewReview}
          <ArrowRight className="size-3" />
        </a>
      </div>
    </li>
  )
}

export function VerificationListView({ runs }: { runs: VerificationRunItem[] }) {
  const independent = runs.filter((run) => run.kind === 'independent')
  const tests = runs.filter((run) => run.kind !== 'independent')
  if (runs.length === 0) {
    return (
      <section className="depth relative mt-6 rounded-card bg-surface px-6 py-12 text-center shadow-glow">
        <ShieldCheck className="mx-auto size-6 text-muted" />
        <h2 className="mt-3 text-[18px] font-semibold">{listsUi.verificationEmptyTitle}</h2>
        <p className="mt-1.5 text-[13px] text-muted">{listsUi.verificationEmpty}</p>
      </section>
    )
  }
  return (
    <div className="mt-6 flex flex-col gap-5">
      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <h2 className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.015em]">
          <ShieldCheck className="size-4 text-muted" />
          {listsUi.independentTitle}
        </h2>
        <p className="mt-1.5 text-[12px] text-muted">{listsUi.independentText}</p>
        {independent.length === 0 ? (
          <p className="mt-3 text-[13px] text-muted">{listsUi.independentEmpty}</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {independent.map((run) => (
              <VerificationRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </section>
      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{listsUi.testsTitle}</h2>
        <p className="mt-1.5 text-[12px] text-muted">{listsUi.testsText}</p>
        {tests.length === 0 ? (
          <p className="mt-3 text-[13px] text-muted">{listsUi.testsEmpty}</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {tests.map((run) => (
              <VerificationRow key={run.id} run={run} />
            ))}
          </ul>
        )}
      </section>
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
  if (status === 'loading') return <LoadingBlock label={dashboard.loadingLabel} />
  if (status === 'error') return <ErrorBlock onRetry={() => setReloadKey((v) => v + 1)} />
  return <VerificationListView runs={runs} />
}
