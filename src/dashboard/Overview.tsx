import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FolderGit2,
  GitPullRequest,
  LayoutDashboard,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { activityUi, dashboard, onboardingUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { cx } from '../lib/cx'
import type { ApiRepository } from './Repositories'

type RecentReview = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  summary: string | null
  errorMessage: string | null
  createdAt: string
  pullRequest: { number: number; title: string }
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

type OverviewOnboarding = {
  steps: Array<{ key: string; title: string; description: string; complete: boolean; userConfirmedOnly: boolean; evidence: string }>
  completedSteps: number
  trackedSteps: number
  allComplete: boolean
}

type OverviewResponse = {
  stats: {
    connectedRepositories: number
    activeInstallations: number
    totalReviews: number
    openFindings: number
    verification: { verified: number; failed: number; unavailable: number; pending: number }
  }
  repositories: ApiRepository[]
  recentReviews: RecentReview[]
  activity?: OverviewActivity
  onboarding?: OverviewOnboarding
  github: {
    appConfigured: boolean
    webhookConfigured: boolean
    installations: OverviewInstallation[]
  }
}

const copy = dashboard.overview
const appCopy = dashboard.githubApp
const verificationCopy = dashboard.pages.verification

function formatDateTime(value: string): string {
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  if (!Number.isFinite(date.getTime())) return value
  return date.toLocaleString()
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone = 'default',
}: {
  label: string
  value: number
  icon: typeof FolderGit2
  tone?: 'default' | 'ok' | 'warn' | 'danger'
}) {
  return (
    <div className="depth relative rounded-card-sm bg-surface p-4 shadow-glow sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[12px] leading-snug text-muted">{label}</p>
        <span
          className={cx(
            'grid size-8 shrink-0 place-items-center rounded-[10px]',
            tone === 'ok'
              ? 'bg-ok/10 text-ok'
              : tone === 'warn'
                ? 'bg-accent-2/10 text-accent-2'
                : tone === 'danger'
                  ? 'bg-accent-3/10 text-accent-3'
                  : 'bg-white/[0.05] text-muted',
          )}
        >
          <Icon className="size-4" />
        </span>
      </div>
      <p className="mt-3 text-[28px] font-semibold leading-none tracking-[-0.03em]">{value}</p>
    </div>
  )
}

function VerificationRow({
  label,
  value,
  tone,
  icon: Icon,
  hint,
}: {
  label: string
  value: number
  tone: 'ok' | 'danger' | 'warn'
  icon: typeof ShieldCheck
  hint: string
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cx(
            'grid size-8 shrink-0 place-items-center rounded-[10px]',
            tone === 'ok'
              ? 'bg-ok/10 text-ok'
              : tone === 'danger'
                ? 'bg-accent-3/10 text-accent-3'
                : 'bg-accent-2/10 text-accent-2',
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[13px] font-medium text-fg">{label}</p>
          <p className="text-[11px] text-faint">{hint}</p>
        </div>
      </div>
      <span className="text-[20px] font-semibold tabular-nums tracking-[-0.02em]">{value}</span>
    </div>
  )
}

function UsageList({ bucket, label }: { bucket: ActivityBucket; label: string }) {
  const rows: Array<[string, number]> = [
    [activityUi.reviewsStarted, bucket.reviewsStarted],
    [activityUi.reviewsCompleted, bucket.reviewsCompleted],
    [activityUi.reviewsFailed, bucket.reviewsFailed],
    [activityUi.reviewsActive, bucket.reviewsActive],
    [activityUi.autofixAttempts, bucket.autofixAttempts],
    [activityUi.fixesSucceeded, bucket.fixesSucceeded],
    [activityUi.fixesUnverified, bucket.fixesUnverified],
    [activityUi.fixesFailed, bucket.fixesFailed],
    [activityUi.fixesRolledBack, bucket.fixesRolledBack],
    [activityUi.fixesRunning, bucket.fixesRunning],
    [activityUi.independentPassed, bucket.independentVerificationPassed],
    [activityUi.independentFailed, bucket.independentVerificationFailed],
    [activityUi.independentUnavailable, bucket.independentVerificationUnavailable],
    [activityUi.testsPassed, bucket.testRunsPassed],
    [activityUi.testsFailed, bucket.testRunsFailed],
    [activityUi.testsError, bucket.testRunsError],
  ]
  return (
    <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
      <p className="text-[12px] font-medium text-fg">{label}</p>
      <dl className="mt-2 flex flex-col gap-1 text-[12px]">
        {rows.map(([name, value]) => (
          <div key={name} className="flex items-center justify-between gap-2">
            <dt className="text-muted">{name}</dt>
            <dd className="font-medium tabular-nums text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function OverviewSkeleton() {
  return (
    <div className="mt-8 flex flex-col gap-5" role="status" aria-label={copy.loadingLabel}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="depth relative h-[112px] animate-pulse rounded-card-sm bg-surface shadow-glow" />
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]" aria-hidden>
        <div className="depth relative h-56 animate-pulse rounded-card bg-surface shadow-glow" />
        <div className="depth relative h-56 animate-pulse rounded-card bg-surface shadow-glow" />
      </div>
    </div>
  )
}

export function OverviewPage({ workspaceId, role }: { workspaceId: string; role: string }) {
  const canManage = role === 'owner' || role === 'admin'
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [data, setData] = useState<OverviewResponse | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const busyRef = useRef(false)

  const load = useCallback(
    async (initial = false) => {
      if (initial) setStatus('loading')
      try {
        const result = await apiRequest<OverviewResponse>(`/workspaces/${workspaceId}/overview`)
        setData(result)
        setStatus('ready')
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return
        }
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
    return (
      <div className="depth relative mt-8 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="text-[14px] text-muted">{copy.loadError}</p>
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

  const { stats, recentReviews, github, activity, onboarding } = data
  const hasInstallation = github.installations.length > 0
  const setupItems = onboarding?.steps ?? []
  const allDone = onboarding?.allComplete ?? false

  return (
    <div className="mt-8 flex flex-col gap-5">
      {actionError ? (
        <p
          role="alert"
          className="depth relative flex items-start gap-2 rounded-control-lg bg-accent-3/[0.08] px-4 py-3 text-[13px] leading-relaxed text-accent-3 [--depth-edge:rgb(255_77_109/0.3)]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {actionError}
        </p>
      ) : null}

      {setupItems.length > 0 && !allDone ? (
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.015em]">
              {onboardingUi.resumeTitle}
            </h2>
            <p className="text-[12px] text-faint">
              {onboardingUi.progressText(onboarding?.completedSteps ?? 0, onboarding?.trackedSteps ?? setupItems.length)}
            </p>
          </div>
          <p className="mt-1.5 text-[13px] text-muted">{onboardingUi.resumeText}</p>
          <ol className="mt-4 flex flex-col gap-2">
            {setupItems.map((item, index) => (
              <li
                key={item.key}
                className="depth relative flex items-start gap-3 rounded-control bg-white/[0.02] px-4 py-3"
              >
                <span
                  className={cx(
                    'round mt-0.5 grid size-6 shrink-0 place-items-center text-[12px] font-medium',
                    item.complete ? 'bg-ok/15 text-ok' : 'bg-white/[0.06] text-muted',
                  )}
                >
                  {item.complete ? <CheckCircle2 className="size-3.5" /> : index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium text-fg">{item.title}</p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{item.description}</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-faint">
                    <span className="font-medium text-muted">{onboardingUi.evidenceLabel}:</span> {item.evidence}
                  </p>
                </div>
                <span
                  className={cx(
                    'shrink-0 rounded-[8px] px-2 py-1 text-[12px]',
                    item.complete ? 'bg-ok/10 text-ok' : 'bg-white/[0.06] text-muted',
                  )}
                >
                  {item.userConfirmedOnly
                    ? onboardingUi.stepUserConfirmed
                    : item.complete
                      ? onboardingUi.stepDone
                      : onboardingUi.stepPending}
                </span>
              </li>
            ))}
          </ol>
          <a
            href="/dashboard/onboarding"
            className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-2 underline-offset-4 hover:underline"
          >
            {onboardingUi.resumeTitle}
            <ArrowRight className="size-3.5" />
          </a>
        </section>
      ) : null}

      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.healthTitle}</h2>
          <p className="text-[12px] text-faint">{copy.healthText}</p>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label={copy.connectedRepositories}
            value={stats.connectedRepositories}
            icon={FolderGit2}
            tone={stats.connectedRepositories > 0 ? 'ok' : 'default'}
          />
          <StatCard label={copy.activeInstallations} value={stats.activeInstallations} icon={Activity} />
          <StatCard label={copy.totalReviews} value={stats.totalReviews} icon={GitPullRequest} />
          <StatCard
            label={copy.openFindings}
            value={stats.openFindings}
            icon={AlertCircle}
            tone={stats.openFindings > 0 ? 'warn' : 'default'}
          />
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-[1.05fr_1fr]">
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-muted" />
            <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.verificationTitle}</h2>
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{copy.verificationText}</p>
          <div className="mt-4 flex flex-col gap-2">
            <VerificationRow
              label={copy.verified}
              value={stats.verification.verified}
              tone="ok"
              icon={CheckCircle2}
              hint="Verification run passed"
            />
            <VerificationRow
              label={copy.failed}
              value={stats.verification.failed}
              tone="danger"
              icon={AlertCircle}
              hint="Independent verification ran and failed"
            />
            <VerificationRow
              label={activityUi.unavailable}
              value={stats.verification.unavailable}
              tone="warn"
              icon={AlertTriangle}
              hint="Independent verification could not be completed"
            />
            <VerificationRow
              label={copy.pending}
              value={stats.verification.pending}
              tone="warn"
              icon={Clock}
              hint="Running attempts without a final independent verification"
            />
          </div>
          {stats.verification.verified +
            stats.verification.failed +
            stats.verification.unavailable +
            stats.verification.pending ===
          0 ? (
            <p className="mt-4 flex items-start gap-2 text-[12px] leading-relaxed text-faint">
              <Wrench className="mt-0.5 size-3.5 shrink-0" />
              {verificationCopy.empty}
            </p>
          ) : null}
        </section>

        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <div className="flex items-center gap-2">
            <LayoutDashboard className="size-4 text-muted" />
            <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.githubTitle}</h2>
          </div>
          {hasInstallation ? (
            <div className="mt-4 flex flex-col gap-2">
              {github.installations.map((installation) => (
                <div
                  key={installation.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-fg">
                      {installation.accountLogin ?? appCopy.unknownAccount}
                    </p>
                    <p className="mt-0.5 text-[12px] text-faint">
                      {installation.status === 'active'
                        ? appCopy.statusActive
                        : installation.status === 'suspended'
                          ? appCopy.statusSuspended
                          : appCopy.statusRemoved}{' '}
                      · {appCopy.repositoryCount(installation.repositories.length)}
                    </p>
                  </div>
                  {canManage && installation.status === 'active' && github.appConfigured ? (
                    <button
                      type="button"
                      onClick={() => void syncInstallation(installation.id)}
                      disabled={busy !== null}
                      className="inline-flex h-9 items-center gap-2 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
                    >
                      <RefreshCw className={cx('size-3.5', busy === installation.id && 'animate-spin')} />
                      {busy === installation.id ? appCopy.syncing : appCopy.syncCta}
                    </button>
                  ) : null}
                </div>
              ))}
              <a
                href="/dashboard/repositories"
                className="mt-1 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-2 underline-offset-4 hover:underline"
              >
                {copy.githubManageCta}
                <ArrowRight className="size-3.5" />
              </a>
            </div>
          ) : (
            <div className="mt-4">
              <p className="text-[13px] leading-relaxed text-muted">{copy.githubNotInstalled}</p>
              {canManage && github.appConfigured ? (
                <a
                  href={`/api/v1/workspaces/${workspaceId}/github/install/start`}
                  className="mt-3 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
                >
                  {copy.githubConnectCta}
                  <ArrowRight className="size-3.5" />
                </a>
              ) : null}
            </div>
          )}
        </section>
      </div>

      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.activityTitle}</h2>
            <p className="mt-1 text-[13px] text-muted">{copy.activityText}</p>
          </div>
          <a
            href="/dashboard/reviews"
            className="inline-flex items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-fg"
          >
            {dashboard.nav[2].label}
            <ArrowRight className="size-3.5" />
          </a>
        </div>

        {recentReviews.length === 0 ? (
          <div className="mt-5 flex flex-col items-center rounded-control bg-white/[0.02] px-5 py-10 text-center">
            <span className="depth relative grid size-10 place-items-center rounded-[14px] bg-white/[0.04] text-muted">
              <GitPullRequest className="size-4" />
            </span>
            <p className="mt-3 text-[14px] font-medium text-fg">{copy.activityEmptyTitle}</p>
            <p className="mt-1.5 max-w-lg text-[13px] leading-relaxed text-muted">{copy.activityEmptyText}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <a
                href="/dashboard/repositories"
                className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-4 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {copy.viewRepositories}
                <ArrowRight className="size-3.5" />
              </a>
            </div>
          </div>
        ) : (
          <ol className="mt-5 flex flex-col">
            {recentReviews.map((review, index) => (
              <li key={review.id} className="relative flex gap-3 pb-4 last:pb-0">
                <div className="flex flex-col items-center">
                  <span
                    className={cx(
                      'round mt-1.5 size-2.5 rounded-full',
                      review.status === 'completed'
                        ? 'bg-ok'
                        : review.status === 'failed'
                          ? 'bg-accent-3'
                          : 'bg-accent-2',
                    )}
                    aria-hidden
                  />
                  {index < recentReviews.length - 1 ? (
                    <span className="mt-1 w-px flex-1 bg-line" aria-hidden />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 rounded-control bg-white/[0.02] px-3.5 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-fg">
                        {review.repository.owner}/{review.repository.name}{' '}
                        <span className="text-muted">#{review.pullRequest.number}</span>
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-muted">{review.pullRequest.title}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={cx(
                          'rounded-[8px] px-2 py-0.5 text-[11px] font-medium',
                          review.status === 'completed'
                            ? 'bg-ok/10 text-ok'
                            : review.status === 'failed'
                              ? 'bg-accent-3/10 text-accent-3'
                              : 'bg-accent-2/10 text-accent-2',
                        )}
                      >
                        {copy.reviewStatus[review.status] ?? review.status}
                      </span>
                      <time
                        className="text-[11px] text-faint"
                        dateTime={review.createdAt}
                        title={formatDateTime(review.createdAt)}
                      >
                        {formatDateTime(review.createdAt)}
                      </time>
                    </div>
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-muted">
                    {review.summary ?? (review.errorMessage || copy.noSummary)}
                  </p>
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-faint">
                      {copy.findingsCount(review.findingsCount)}
                    </span>
                    <a
                      href={`/dashboard/reviews/${review.id}`}
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
                    >
                      {copy.viewReview}
                      <ArrowRight className="size-3.5" />
                    </a>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      {activity ? (
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{activityUi.title}</h2>
              <p className="mt-1 text-[13px] text-muted">{activityUi.text}</p>
            </div>
            <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-[11px] text-muted">
              {activityUi.rangeLabel(activity.range.days)}
            </span>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <UsageList bucket={activity.last30Days} label={activityUi.rangeLabel(activity.range.days)} />
            <UsageList bucket={activity.allTime} label={activityUi.allTimeLabel} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2 text-[12px]">
            <span className="rounded-[8px] bg-white/[0.05] px-2.5 py-1 text-muted">
              {activityUi.connectedRepositories}: {activity.currentlyConnectedRepositories}
            </span>
            <span className="rounded-[8px] bg-white/[0.05] px-2.5 py-1 text-muted">
              {activityUi.activeCredentials}: {activity.activeActionCredentials}
            </span>
          </div>
          <p className="mt-3 text-[11px] text-faint">{activityUi.separateNote}</p>
        </section>
      ) : null}

      {data.repositories.length > 0 ? (
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.repositoriesTitle}</h2>
            <a
              href="/dashboard/repositories"
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-2 underline-offset-4 hover:underline"
            >
              {copy.viewRepositories}
              <ArrowRight className="size-3.5" />
            </a>
          </div>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {data.repositories.map((repo) => (
              <li
                key={repo.id}
                className="depth relative flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">
                    {repo.owner}/{repo.name}
                  </p>
                  <p className="mt-0.5 text-[12px] text-faint">{repo.defaultBranch ?? appCopy.unknownBranch}</p>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] bg-ok/10 px-2 py-0.5 text-[11px] text-ok">
                  <span className="round size-1.5 rounded-full bg-ok" aria-hidden />
                  {appCopy.repoConnected}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
