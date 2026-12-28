import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  GitPullRequest,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { Skeleton } from '../components/ui/EmptyState'
import { Panel } from '../components/ui/Panel'
import { onboardingUi } from '../content'
import { ApiError, apiPost, apiRequest } from '../lib/api'
import { cx } from '../lib/cx'
import { buildWorkflowYaml, WORKFLOW_FILE_NAME, WORKFLOW_PATH, type WorkflowTemplateOptions } from '../lib/workflowTemplate'

export const ONBOARDING_POLL_MS = 15_000

export function workflowExample(options?: WorkflowTemplateOptions): string {
  return buildWorkflowYaml(options)
}

export type OnboardingStepStatus = 'not_started' | 'in_progress' | 'user_confirmed' | 'completed' | 'blocked'

export type OnboardingStepView = {
  key: string
  title: string
  description: string
  status: OnboardingStepStatus
  complete: boolean
  userConfirmedOnly: boolean
  evidence: string
  updatedAt?: string | null
  issue?: string | null
  issueCode?: string | null
  actionHref: string | null
  actionLabel: string | null
  actionExternal?: boolean
}

export type OnboardingRepositoryView = {
  id: string
  owner: string
  name: string
  fullName: string
  private: boolean
  visibility: 'private' | 'public'
  defaultBranch: string | null
  githubAccess: 'granted' | 'removed'
  connectionState: 'connected' | 'disconnected'
  status: 'active' | 'disconnected' | 'removed'
  connected: boolean
  available: boolean
  selected: boolean
  actionCredential: {
    credentialId: string
    repositoryId: string
    status: 'active' | 'revoked'
    createdAt: string
    revokedAt: string | null
    lastUsedAt: string | null
  } | null
  links: {
    github: string
    pulls: string
    actions: string
    settings: string
    workflowSecrets: string
  }
}

export type OnboardingConfirmationView = {
  repositoryId: string
  confirmedAt: string
  confirmedByLogin: string | null
}

export type OnboardingFirstReview = {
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
  events: Array<{
    key: string
    title: string
    status: 'completed' | 'in_progress' | 'failed' | 'skipped'
    at: string | null
    detail: string
    href: string | null
  }>
  links: { pullRequest: string; workflowRun: string | null; commit: string | null } | null
  repositories: Array<{ id: string; fullName: string; pullsUrl: string }>
}

export type OnboardingData = {
  workspace: { id: string; name: string; type: string; role: string }
  generatedAt?: string
  steps: OnboardingStepView[]
  completedSteps: number
  trackedSteps: number
  allComplete: boolean
  nextStepKey: string | null
  firstReviewAvailable?: boolean
  selectedRepositoryId?: string | null
  selectedRepository?: OnboardingRepositoryView | null
  repositoriesEmptyReason?: 'no_installation' | 'sync_failed' | 'no_repositories_granted' | null
  confirmations?: {
    actionsSecrets: OnboardingConfirmationView | null
    workflow: OnboardingConfirmationView | null
  }
  firstReview?: OnboardingFirstReview | null
  guidance?: Array<{ key: string; title: string; description: string; href: string | null }>
  github: {
    appConfigured: boolean
    webhookConfigured: boolean
    installationHref: string
    installSettingsUrl?: string | null
    syncState?: string | null
    syncError?: string | null
    installationRowId?: string | null
    installationId?: number | null
    installationStatus?: string | null
    accountLogin?: string | null
    accountType?: string | null
    signedInLogin?: string | null
  }
  nvidia?: { secretName: string; status: string; confirmedAt: string | null; confirmedByLogin: string | null }
  repositories: OnboardingRepositoryView[]
  workflow?: {
    path: string
    fileName: string
    actionRepository: string
    actionRef: string
    dispatchUrl: string | null
  }
}

export type OnboardingLoadFailure = { message: string; status: number | null }

export function toOnboardingLoadFailure(error: unknown): OnboardingLoadFailure {
  if (error instanceof ApiError) return { message: error.message, status: error.status }
  if (error instanceof Error && error.message) return { message: error.message, status: null }
  return { message: 'Unknown request error.', status: null }
}

export function formatOnboardingLoadFailure(failure: OnboardingLoadFailure, workspaceId: string): string {
  const status = failure.status === null ? '' : ` (HTTP ${failure.status})`
  return `GET /api/v1/workspaces/${workspaceId}/onboarding failed: ${failure.message}${status}`
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  if (!Number.isFinite(date.getTime())) return value
  return date.toLocaleString()
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value
}

function statusTone(status: OnboardingStepStatus): string {
  if (status === 'completed') return 'bg-ok/10 text-ok'
  if (status === 'user_confirmed') return 'bg-accent-2/10 text-accent-2'
  if (status === 'blocked') return 'bg-accent-3/10 text-accent-3'
  if (status === 'in_progress') return 'bg-accent/10 text-accent'
  return 'bg-white/[0.06] text-muted'
}

function StatusIcon({ status }: { status: OnboardingStepStatus }) {
  if (status === 'completed') return <CheckCircle2 className="size-3.5" />
  if (status === 'user_confirmed') return <Check className="size-3.5" />
  if (status === 'blocked') return <XCircle className="size-3.5" />
  if (status === 'in_progress') return <Clock className="size-3.5" />
  return <Circle className="size-3.5" />
}

function CopyButton({
  text,
  label,
  copiedLabel = onboardingUi.copied,
  className,
}: {
  text: string
  label: string
  copiedLabel?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className={
        className ??
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control bg-white/[0.06] px-2.5 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]'
      }
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? copiedLabel : label}
    </button>
  )
}

function StepPanelShell({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <div id={id} className="depth relative mt-4 rounded-control bg-white/[0.02] p-4 sm:p-5">
      {children}
    </div>
  )
}

function GithubPanel({
  data,
  canManage,
  busy,
  onSync,
}: {
  data: OnboardingData
  canManage: boolean
  busy: boolean
  onSync?: (installationRowId: string) => void
}) {
  const github = data.github
  const installationActive = github.installationStatus === 'active'
  const installationLabel = installationActive
    ? onboardingUi.githubInstallationActive
    : github.installationStatus === 'suspended'
      ? onboardingUi.githubInstallationSuspended
      : github.installationStatus === 'removed'
        ? onboardingUi.githubInstallationRemoved
        : onboardingUi.githubInstallationNone
  const syncLabel =
    github.syncState === 'failed'
      ? onboardingUi.githubSyncFailed
      : github.syncState === 'synced'
        ? onboardingUi.githubSyncSynced
        : onboardingUi.githubSyncIdle
  const installHref = github.installationHref
  return (
    <StepPanelShell id="step-github_app">
      <dl className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-control bg-white/[0.02] px-3.5 py-2.5">
          <dt className="text-[11px] text-faint">{onboardingUi.githubIdentityLabel}</dt>
          <dd className="mt-0.5 text-[13px] font-medium text-fg">
            {onboardingUi.githubSignedInAs(github.signedInLogin ?? null)}
          </dd>
        </div>
        <div className="rounded-control bg-white/[0.02] px-3.5 py-2.5">
          <dt className="text-[11px] text-faint">{onboardingUi.githubInstallationLabel}</dt>
          <dd className="mt-0.5 text-[13px] font-medium text-fg">
            {installationLabel}
            {github.accountLogin ? ` · ${github.accountLogin}` : ''}
          </dd>
          {installationActive ? <p className="mt-0.5 text-[11px] text-faint">{syncLabel}</p> : null}
        </div>
      </dl>
      <p className="mt-3 text-[12px] leading-relaxed text-muted">{onboardingUi.githubAccessNote}</p>
      {!github.appConfigured ? (
        <p className="mt-3 text-[12px] leading-relaxed text-accent-2">
          The GitHub App is not set up on this server yet.
        </p>
      ) : null}
      {github.syncError && github.syncState === 'failed' ? (
        <p role="alert" className="mt-3 flex items-start gap-2 text-[12px] leading-relaxed text-accent-3">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {github.syncError}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!installationActive && github.appConfigured && canManage ? (
          <a
            href={installHref}
            className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
          >
            {github.installationStatus === 'removed' || github.installationStatus === null
              ? onboardingUi.githubInstallCta
              : onboardingUi.githubReconnectCta}
            <ArrowRight className="size-3.5" />
          </a>
        ) : null}
        {installationActive && github.installationRowId ? (
          <button
            type="button"
            onClick={() => onSync?.(github.installationRowId!)}
            disabled={busy || !canManage}
            className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
          >
            <RefreshCw className={cx('size-3.5', busy && 'motion-safe:animate-spin')} />
            {busy ? onboardingUi.githubSyncing : onboardingUi.githubSyncCta}
          </button>
        ) : null}
        {github.installSettingsUrl ? (
          <a
            href={github.installSettingsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
          >
            {onboardingUi.githubManageCta}
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
      </div>
      {!canManage ? <p className="mt-3 text-[12px] text-faint">{onboardingUi.ownerRequired}</p> : null}
    </StepPanelShell>
  )
}

function RepositoryPanel({
  data,
  canManage,
  busyKey,
  search,
  onSearch,
  onSelect,
  onConnect,
  onSync,
}: {
  data: OnboardingData
  canManage: boolean
  busyKey: string | null
  search: string
  onSearch: (value: string) => void
  onSelect?: (repo: OnboardingRepositoryView) => void
  onConnect?: (repo: OnboardingRepositoryView) => void
  onSync?: (installationRowId: string) => void
}) {
  const selected = data.selectedRepository ?? null
  const query = search.trim().toLowerCase()
  const repositories = data.repositories.filter((repo) =>
    query ? repo.fullName.toLowerCase().includes(query) : true,
  )
  const emptyReason = data.repositoriesEmptyReason
  const installationId = data.github.installationRowId
  const canSync = Boolean(data.github.appConfigured && installationId && data.github.installationStatus === 'active')
  const installSettingsUrl = data.github.installSettingsUrl ?? null
  return (
    <StepPanelShell id="step-select_repository">
      {selected ? (
        <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
          <p className="text-[11px] text-faint">{onboardingUi.repositorySelectedLabel}</p>
          <p className="mt-0.5 text-[13px] font-medium text-fg">{selected.fullName}</p>
          <p className="mt-0.5 text-[12px] text-muted">{onboardingUi.repositorySelectedHint}</p>
        </div>
      ) : null}
      {data.repositories.length === 0 ? (
        <div className="mt-4 flex flex-col gap-2 rounded-control bg-white/[0.02] px-3.5 py-3 text-[13px] text-muted">
          <p>
            {emptyReason === 'sync_failed'
              ? onboardingUi.repositoryEmptySyncFailed
              : emptyReason === 'no_repositories_granted'
                ? onboardingUi.repositoryEmptyNone
                : onboardingUi.repositoryEmptyNoInstallation}
          </p>
          <div className="flex flex-wrap gap-2">
            {canSync && installationId && canManage ? (
              <button
                type="button"
                onClick={() => onSync?.(installationId)}
                disabled={busyKey !== null}
                className="inline-flex h-9 items-center gap-2 rounded-control bg-fg px-3 text-[12px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
              >
                <RefreshCw className="size-3.5" />
                {onboardingUi.githubSyncCta}
              </button>
            ) : null}
            {installSettingsUrl ? (
              <a
                href={installSettingsUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {onboardingUi.repositoryEmptyManage}
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="mt-4">
            <label htmlFor="onboarding-repository-search" className="text-[12px] font-medium text-muted">
              {onboardingUi.repositorySearchLabel}
            </label>
            <input
              id="onboarding-repository-search"
              type="search"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder={onboardingUi.repositorySearchPlaceholder}
              className="mt-1.5 h-10 w-full rounded-control border border-line bg-white/[0.03] px-3 text-[13px] text-fg placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-accent/50"
            />
          </div>
          {repositories.length === 0 ? (
            <p className="mt-4 text-[13px] text-muted">{onboardingUi.repositoryEmptyNoMatch}</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {repositories.map((repo) => {
                const busy = busyKey === `repo:${repo.id}`
                const canConnect =
                  canManage && repo.githubAccess === 'granted' && repo.connectionState !== 'connected'
                const canSelect =
                  canManage &&
                  repo.githubAccess === 'granted' &&
                  repo.connectionState === 'connected' &&
                  !repo.selected
                return (
                  <li
                    key={repo.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-[13px] font-medium text-fg">{repo.fullName}</p>
                        <span className="rounded-[8px] bg-white/[0.06] px-2 py-0.5 text-[11px] text-muted">
                          {repo.private ? onboardingUi.repositoryPrivate : onboardingUi.repositoryPublic}
                        </span>
                        {repo.selected && repo.connected ? (
                          <span className="rounded-[8px] bg-ok/10 px-2 py-0.5 text-[11px] font-medium text-ok">
                            {onboardingUi.repositorySelected}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] text-faint">
                        {repo.githubAccess === 'granted'
                          ? onboardingUi.repositoryAccessGranted
                          : onboardingUi.repositoryAccessRemoved}
                        {' · '}
                        {repo.connected ? onboardingUi.repositoryConnected : onboardingUi.repositoryDisconnected}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {repo.githubAccess === 'removed' ? (
                        <span className="text-[11px] text-accent-3">GitHub App access required</span>
                      ) : null}
                      {canConnect ? (
                        <button
                          type="button"
                          onClick={() => onConnect?.(repo)}
                          disabled={busyKey !== null}
                          className="inline-flex h-9 items-center rounded-control bg-fg px-3 text-[12px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
                        >
                          {busy
                            ? onboardingUi.repositoryConnecting
                            : repo.connectionState === 'disconnected'
                              ? onboardingUi.repositoryReconnectCta
                              : onboardingUi.repositoryConnectCta}
                        </button>
                      ) : null}
                      {canSelect ? (
                        <button
                          type="button"
                          onClick={() => onSelect?.(repo)}
                          disabled={busyKey !== null}
                          className="inline-flex h-9 items-center rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
                        >
                          {onboardingUi.repositoryUseCta}
                        </button>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
      {!canManage ? <p className="mt-3 text-[12px] text-faint">{onboardingUi.ownerRequired}</p> : null}
    </StepPanelShell>
  )
}

function CredentialPanel({
  data,
  canManage,
  busy,
  issuedCredential,
  credentialCopied,
  credentialCopyFailed,
  onCopyCredential,
  onCloseCredential,
  onCreateCredential,
}: {
  data: OnboardingData
  canManage: boolean
  busy: boolean
  issuedCredential: { repository: string; credential: string } | null
  credentialCopied: boolean
  credentialCopyFailed: boolean
  onCopyCredential?: () => void
  onCloseCredential?: () => void
  onCreateCredential?: (repo: OnboardingRepositoryView) => void
}) {
  const selected = data.selectedRepository ?? null
  const credential = selected?.actionCredential ?? null
  if (!selected) {
    return (
      <StepPanelShell id="step-action_credential">
        <p className="text-[13px] text-muted">Choose and connect a repository first.</p>
      </StepPanelShell>
    )
  }
  return (
    <StepPanelShell id="step-action_credential">
      <p className="text-[12px] leading-relaxed text-muted">{onboardingUi.credentialWhy}</p>
      <p className="mt-2 text-[12px] text-faint">
        {onboardingUi.secretsRepoLabel}: <span className="font-medium text-fg">{selected.fullName}</span>
      </p>
      {issuedCredential ? (
        <div className="mt-4 rounded-control bg-white/[0.03] p-3.5" role="status">
          <p className="text-[13px] font-semibold text-fg">{onboardingUi.credentialIssuedTitle}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">
            {onboardingUi.credentialIssuedText(issuedCredential.repository)}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input
              type="text"
              readOnly
              value={issuedCredential.credential}
              aria-label={onboardingUi.credentialFieldLabel}
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 rounded-control bg-white/[0.04] px-3 py-2 font-mono text-[12px] text-fg"
            />
            <button
              type="button"
              onClick={() => onCopyCredential?.()}
              className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
            >
              {credentialCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {credentialCopied ? onboardingUi.credentialCopied : onboardingUi.credentialCopyCta}
            </button>
          </div>
          {credentialCopyFailed ? (
            <p role="alert" className="mt-2 text-[12px] text-accent-3">
              {onboardingUi.credentialCopyFailed}
            </p>
          ) : null}
          <div className="mt-3 rounded-control bg-white/[0.03] px-3.5 py-2.5">
            <p className="text-[12px] font-medium text-fg">{onboardingUi.credentialStoreTitle}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{onboardingUi.credentialStoreText}</p>
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-accent-2">{onboardingUi.credentialOnceNotice}</p>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={() => onCloseCredential?.()}
              className="inline-flex h-10 items-center rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
            >
              {onboardingUi.credentialCloseCta}
            </button>
          </div>
        </div>
      ) : (
        <>
          {credential ? (
            <div className="mt-4 rounded-control bg-white/[0.02] px-3.5 py-3 text-[12px] text-muted">
              <p className="font-medium text-fg">{onboardingUi.credentialActiveTitle}</p>
              <p className="mt-1">
                <span className="font-medium text-fg/90">{onboardingUi.credentialIdLabel}:</span>{' '}
                <span className="font-mono">{credential.credentialId}</span>
              </p>
              <p className="mt-1">
                <span className="font-medium text-fg/90">{onboardingUi.credentialCreatedLabel}:</span>{' '}
                {formatDate(credential.createdAt)}
              </p>
              <p className="mt-1">
                <span className="font-medium text-fg/90">{onboardingUi.credentialLastUsedLabel}:</span>{' '}
                {credential.lastUsedAt ? formatDate(credential.lastUsedAt) : onboardingUi.credentialNeverUsed}
              </p>
            </div>
          ) : null}
          <p className="mt-3 text-[12px] leading-relaxed text-faint">{onboardingUi.credentialLostHint}</p>
          {canManage ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => onCreateCredential?.(selected)}
                disabled={busy}
                className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
              >
                <KeyRound className="size-3.5" />
                {busy
                  ? onboardingUi.credentialWorking
                  : credential
                    ? onboardingUi.credentialRotateCta
                    : onboardingUi.credentialCreateCta}
              </button>
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-faint">{onboardingUi.ownerRequired}</p>
          )}
        </>
      )}
    </StepPanelShell>
  )
}

function SecretsPanel({
  data,
  canManage,
  busy,
  onConfirmStep,
}: {
  data: OnboardingData
  canManage: boolean
  busy: boolean
  onConfirmStep?: (stepKey: string, confirmed: boolean) => void
}) {
  const selected = data.selectedRepository ?? null
  const step = data.steps.find((item) => item.key === 'actions_secrets')
  const credentialActive = Boolean(selected?.actionCredential && selected.actionCredential.status === 'active')
  const confirmed = step?.status === 'user_confirmed'
  const confirmation = data.confirmations?.actionsSecrets ?? null
  if (!selected) {
    return (
      <StepPanelShell id="step-actions_secrets">
        <p className="text-[13px] text-muted">Choose and connect a repository first.</p>
      </StepPanelShell>
    )
  }
  return (
    <StepPanelShell id="step-actions_secrets">
      <p className="text-[12px] leading-relaxed text-muted">{onboardingUi.secretsWhy}</p>
      <p className="mt-2 text-[12px] text-faint">
        {onboardingUi.secretsRepoLabel}: <span className="font-medium text-fg">{selected.fullName}</span>
      </p>
      <div className="mt-4">
        <p className="text-[12px] font-medium text-fg">{onboardingUi.secretsNamesTitle}</p>
        <p className="mt-0.5 text-[12px] text-muted">{onboardingUi.secretsNamesText}</p>
        <ul className="mt-2 flex flex-col gap-2">
          {onboardingUi.secrets.map((secret) => (
            <li
              key={secret.name}
              className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <code className="font-mono text-[12px] text-fg">{secret.name}</code>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{secret.description}</p>
              </div>
              <CopyButton text={secret.name} label={onboardingUi.secretsCopyCta} />
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[12px] leading-relaxed text-faint">{onboardingUi.secretsGithubTokenNote}</p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <a
          href={selected.links.workflowSecrets}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
        >
          {onboardingUi.secretsOpenCta}
          <ExternalLink className="size-3" />
        </a>
      </div>
      {confirmed ? (
        <div className="mt-4 rounded-control bg-accent-2/[0.08] px-3.5 py-3">
          <p className="flex items-center gap-2 text-[13px] font-medium text-accent-2">
            <Check className="size-3.5" />
            {onboardingUi.secretsConfirmedLabel}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">
            {onboardingUi.secretsConfirmedText(
              confirmation?.confirmedByLogin ? `@${confirmation.confirmedByLogin}` : 'a workspace member',
              formatDateTime(confirmation?.confirmedAt),
            )}{' '}
            {onboardingUi.secretsConfirmedNote}
          </p>
          {canManage ? (
            <button
              type="button"
              onClick={() => onConfirmStep?.('actions_secrets', false)}
              disabled={busy}
              className="mt-2 inline-flex h-9 items-center rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
            >
              {busy ? onboardingUi.secretsConfirming : onboardingUi.secretsReviseCta}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="mt-4">
          {!credentialActive ? (
            <p className="text-[12px] leading-relaxed text-accent-2">{onboardingUi.secretsNeedCredential}</p>
          ) : null}
          {canManage ? (
            <button
              type="button"
              onClick={() => onConfirmStep?.('actions_secrets', true)}
              disabled={busy || !credentialActive}
              className="mt-2 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
            >
              {busy ? onboardingUi.secretsConfirming : onboardingUi.secretsConfirmCta}
            </button>
          ) : (
            <p className="mt-2 text-[12px] text-faint">{onboardingUi.ownerRequired}</p>
          )}
        </div>
      )}
    </StepPanelShell>
  )
}

function WorkflowPanel({
  data,
  canManage,
  busy,
  onConfirmStep,
  onDownload,
  downloaded,
}: {
  data: OnboardingData
  canManage: boolean
  busy: boolean
  onConfirmStep?: (stepKey: string, confirmed: boolean) => void
  onDownload?: () => void
  downloaded?: boolean
}) {
  const selected = data.selectedRepository ?? null
  const step = data.steps.find((item) => item.key === 'workflow')
  const detected = step?.status === 'completed'
  const userConfirmed = step?.status === 'user_confirmed'
  return (
    <StepPanelShell id="step-workflow">
      <p className="text-[12px] leading-relaxed text-muted">{onboardingUi.workflowWhy}</p>
      <div className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-control border border-line bg-white/[0.03] px-3 py-2">
          <code className="truncate font-mono text-[11px] text-muted">
            {data.workflow?.path ?? WORKFLOW_PATH}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton text={workflowExample()} label={onboardingUi.workflowCopyCta} />
            <button
              type="button"
              onClick={() => onDownload?.()}
              className="inline-flex h-8 items-center gap-1.5 rounded-control bg-white/[0.06] px-2.5 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
            >
              <Download className="size-3.5" />
              {downloaded ? onboardingUi.workflowDownloaded : onboardingUi.workflowDownloadCta}
            </button>
            {selected ? (
              <a
                href={selected.links.github}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-control bg-white/[0.06] px-2.5 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                <ExternalLink className="size-3.5" />
                {onboardingUi.workflowOpenRepoCta}
              </a>
            ) : null}
          </div>
        </div>
        <pre className="max-h-[420px] overflow-auto rounded-b-control border border-t-0 border-line bg-black/25 p-3 font-mono text-[11px] leading-relaxed text-muted">
          {workflowExample()}
        </pre>
      </div>
      <ul className="mt-3 flex flex-col gap-1.5 text-[12px] leading-relaxed text-muted">
        <li className="flex items-start gap-2">
          <FileCode2 className="mt-0.5 size-3.5 shrink-0" />
          {onboardingUi.workflowCommitNote}
        </li>
        <li className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          {onboardingUi.workflowPermissionsNote}
        </li>
        <li className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {onboardingUi.workflowForkNote}
        </li>
        <li className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {onboardingUi.workflowTargetNote}
        </li>
      </ul>
      {detected ? (
        <div className="mt-4 rounded-control bg-ok/[0.08] px-3.5 py-3 text-[12px] leading-relaxed text-ok">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-3.5" />
            {onboardingUi.workflowDetectedNote}
          </p>
          <p className="mt-1">{step?.evidence}</p>
        </div>
      ) : userConfirmed ? (
        <div className="mt-4 rounded-control bg-accent-2/[0.08] px-3.5 py-3 text-[12px] leading-relaxed text-muted">
          <p className="flex items-center gap-2 font-medium text-accent-2">
            <Check className="size-3.5" />
            {onboardingUi.stepStatus.user_confirmed}
          </p>
          <p className="mt-1">{step?.evidence}</p>
          <p className="mt-1">{onboardingUi.workflowUserConfirmedNote}</p>
          {canManage ? (
            <button
              type="button"
              onClick={() => onConfirmStep?.('workflow', false)}
              disabled={busy}
              className="mt-2 inline-flex h-9 items-center rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
            >
              {busy ? onboardingUi.workflowConfirming : onboardingUi.workflowReviseCta}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="mt-4">
          {canManage ? (
            <button
              type="button"
              onClick={() => onConfirmStep?.('workflow', true)}
              disabled={busy}
              className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
            >
              {busy ? onboardingUi.workflowConfirming : onboardingUi.workflowConfirmCta}
            </button>
          ) : (
            <p className="text-[12px] text-faint">{onboardingUi.ownerRequired}</p>
          )}
        </div>
      )}
    </StepPanelShell>
  )
}

function FirstPullRequestPanel({
  data,
  canManage,
  refreshing,
  onRefresh,
}: {
  data: OnboardingData
  canManage: boolean
  refreshing: boolean
  onRefresh?: () => void
}) {
  const selected = data.selectedRepository ?? null
  const step = data.steps.find((item) => item.key === 'first_pull_request')
  const firstReview = data.firstReview ?? null
  const review = firstReview?.review ?? null
  const completed = step?.status === 'completed' && Boolean(review)
  const dispatchUrl = data.workflow?.dispatchUrl ?? null
  return (
    <StepPanelShell id="step-first_pull_request">
      <p className="text-[12px] leading-relaxed text-muted">{onboardingUi.firstPrWhy}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {selected ? (
          <a
            href={selected.links.github}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
          >
            {onboardingUi.firstPrOpenRepoCta}
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
        {dispatchUrl ? (
          <a
            href={dispatchUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
          >
            {onboardingUi.firstPrRunWorkflowCta}
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
        <button
          type="button"
          onClick={() => onRefresh?.()}
          disabled={refreshing}
          className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
        >
          <RefreshCw className={cx('size-3.5', refreshing && 'motion-safe:animate-spin')} />
          {onboardingUi.firstPrRefreshCta}
        </button>
      </div>

      {completed && review && firstReview ? (
        <div className="mt-4 rounded-control bg-ok/[0.08] px-4 py-4" role="status">
          <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-fg">{onboardingUi.completionTitle}</h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{onboardingUi.completionText}</p>
          {review.state === 'failed' ? (
            <p role="alert" className="mt-3 rounded-control bg-accent-3/[0.08] px-3.5 py-2.5 text-[12px] leading-relaxed text-accent-3">
              {onboardingUi.completionFailedNote} {review.errorMessage ?? ''}
            </p>
          ) : null}
          {review.summary ? (
            <p className="mt-3 text-[13px] leading-relaxed text-muted">{review.summary}</p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {firstReview.links?.pullRequest ? (
              <a
                href={firstReview.links.pullRequest}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                <GitPullRequest className="size-3.5" />
                {onboardingUi.completionOpenPrCta}
              </a>
            ) : null}
            <a
              href={`/dashboard/reviews/${review.id}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
            >
              {onboardingUi.completionOpenReviewCta}
              <ArrowRight className="size-3" />
            </a>
            {firstReview.links?.workflowRun ? (
              <a
                href={firstReview.links.workflowRun}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {onboardingUi.completionOpenWorkflowCta}
                <ExternalLink className="size-3" />
              </a>
            ) : null}
            {firstReview.links?.commit ? (
              <a
                href={firstReview.links.commit}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {onboardingUi.completionOpenCommitCta}
                <ExternalLink className="size-3" />
              </a>
            ) : null}
          </div>
          <div className="mt-4 rounded-control bg-white/[0.02] px-3.5 py-3">
            <p className="text-[12px] font-medium text-fg">{onboardingUi.completionFindingsTitle}</p>
            {review.findingsCount > 0 ? (
              <>
                <p className="mt-1 text-[12px] text-muted">
                  {onboardingUi.completionFindingsCount(review.findingsCount)}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {onboardingUi.severityOrder.map((severity) => {
                    const count = review.findingsBySeverity?.[severity as keyof NonNullable<typeof review.findingsBySeverity>] ?? 0
                    if (!count) return null
                    return (
                      <span
                        key={severity}
                        className="rounded-[8px] bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-fg"
                      >
                        {onboardingUi.severity[severity] ?? severity}: {count}
                      </span>
                    )
                  })}
                </div>
              </>
            ) : (
              <p className="mt-1 text-[12px] text-muted">{onboardingUi.completionNoFindings}</p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {review.hasAutofix ? (
                <a
                  href="/dashboard/autofix"
                  className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
                >
                  {onboardingUi.completionAutofixLink}
                </a>
              ) : null}
              {review.hasVerification ? (
                <a
                  href="/dashboard/verification"
                  className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
                >
                  {onboardingUi.completionVerificationLink}
                </a>
              ) : null}
            </div>
          </div>
          <div className="mt-4">
            <a
              href="/dashboard/overview"
              className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
            >
              {onboardingUi.completionOverviewCta}
              <ArrowRight className="size-3.5" />
            </a>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded-control bg-white/[0.02] px-3.5 py-3">
          <p className="flex items-center gap-2 text-[13px] font-medium text-fg">
            <Clock className="size-3.5 text-accent-2" />
            {onboardingUi.firstPrWaitingTitle}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{onboardingUi.firstPrWaitingText}</p>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            {firstReview?.review
              ? onboardingUi.firstPrPending
              : onboardingUi.firstPrNoPrYet}
          </p>
          {firstReview?.events && firstReview.events.length > 0 ? (
            <ul className="mt-2 flex flex-col gap-1">
              {firstReview.events.slice(-4).map((event) => (
                <li key={event.key} className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-muted">{event.title}</span>
                  <span className={cx('rounded-[8px] px-2 py-0.5 text-[11px] font-medium', statusTone(event.status as OnboardingStepStatus))}>
                    {event.status.replace('_', ' ')}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {selected ? (
              <a
                href={selected.links.pulls}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {onboardingUi.firstPrOpenRepoCta}
                <ExternalLink className="size-3" />
              </a>
            ) : null}
            {canManage ? (
              <button
                type="button"
                onClick={() => onRefresh?.()}
                disabled={refreshing}
                className="inline-flex h-9 items-center gap-2 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
              >
                <RefreshCw className={cx('size-3.5', refreshing && 'motion-safe:animate-spin')} />
                {onboardingUi.firstPrConfirmOpenCta}
              </button>
            ) : null}
          </div>
          {data.generatedAt ? (
            <p className="mt-2 text-[11px] text-faint">
              {onboardingUi.firstPrLastChecked}: {formatDateTime(data.generatedAt)}
            </p>
          ) : null}
          {data.firstReviewAvailable ? (
            <a
              href="/dashboard/first-review"
              className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
            >
              {onboardingUi.firstReviewLink}
              <ArrowRight className="size-3" />
            </a>
          ) : null}
        </div>
      )}
      {!canManage ? <p className="mt-3 text-[12px] text-faint">{onboardingUi.ownerRequired}</p> : null}
    </StepPanelShell>
  )
}

export function OnboardingView({
  data,
  initialStepKey,
  busyKey = null,
  actionError = null,
  success = null,
  refreshing = false,
  search = '',
  onSearch,
  onRefresh,
  onSelectRepository,
  onConnectRepository,
  onSyncInstallation,
  onCreateCredential,
  onConfirmStep,
  issuedCredential = null,
  credentialCopied = false,
  credentialCopyFailed = false,
  onCopyCredential,
  onCloseCredential,
  onDownloadWorkflow,
  workflowDownloaded = false,
}: {
  data: OnboardingData
  initialStepKey?: string | null
  busyKey?: string | null
  actionError?: string | null
  success?: string | null
  refreshing?: boolean
  search?: string
  onSearch?: (value: string) => void
  onRefresh?: () => void
  onSelectRepository?: (repo: OnboardingRepositoryView) => void
  onConnectRepository?: (repo: OnboardingRepositoryView) => void
  onSyncInstallation?: (installationRowId: string) => void
  onCreateCredential?: (repo: OnboardingRepositoryView) => void
  onConfirmStep?: (stepKey: string, confirmed: boolean) => void
  issuedCredential?: { repository: string; credential: string } | null
  credentialCopied?: boolean
  credentialCopyFailed?: boolean
  onCopyCredential?: () => void
  onCloseCredential?: () => void
  onDownloadWorkflow?: () => void
  workflowDownloaded?: boolean
}) {
  const fallbackStep = data.nextStepKey ?? 'first_pull_request'
  const [selectedStepKey, setSelectedStepKey] = useState(initialStepKey ?? fallbackStep)
  const [localSearch, setLocalSearch] = useState(search)
  const searchValue = onSearch ? search : localSearch
  const handleSearch = onSearch ?? setLocalSearch
  const canManage = data.workspace.role === 'owner' || data.workspace.role === 'admin'
  const activeStep =
    data.steps.find((step) => step.key === selectedStepKey) ??
    data.steps.find((step) => step.key === fallbackStep) ??
    data.steps[0] ??
    null
  const progress = Math.round((data.completedSteps / Math.max(1, data.trackedSteps)) * 100)

  return (
    <div className="mt-6 space-y-5">
      {data.allComplete ? (
        <Banner
          tone="success"
          title={onboardingUi.allCompleteTitle}
          actions={
            <Button href="/dashboard/overview" size="sm" variant="secondary">
              {onboardingUi.completionOverviewCta}
              <ArrowRight />
            </Button>
          }
        >
          {onboardingUi.allCompleteText}
        </Banner>
      ) : null}

      {actionError ? (
        <Banner tone="danger" role="alert">
          {actionError}
        </Banner>
      ) : null}

      {success ? (
        <Banner tone="success" role="status">
          {success}
        </Banner>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        <Panel className="lg:sticky lg:top-20 lg:col-span-5 xl:col-span-4" padding="sm">
          <div className="flex items-baseline justify-between gap-2 px-1">
            <div>
              <p className="text-[12px] font-medium text-muted">{data.workspace.name}</p>
              <h2 className="mt-0.5 text-[16px] font-semibold tracking-[-0.015em] text-fg">
                {onboardingUi.progressTitle}
              </h2>
            </div>
            <p className="text-[12px] font-medium tabular-nums text-muted" aria-live="polite">
              {onboardingUi.progressText(data.completedSteps, data.trackedSteps)}
            </p>
          </div>
          <p className="mt-1 px-1 text-[13px] text-muted">{onboardingUi.resumeText}</p>
          <div className="mx-1 mt-3 h-2 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
            <div
              className="h-full rounded-full bg-ok transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>

          <ol className="mt-4 flex flex-col gap-1.5">
            {data.steps.map((step, index) => {
              const isCurrent = activeStep?.key === step.key
              const isDone = step.status === 'completed' || step.status === 'user_confirmed'
              return (
                <li key={step.key}>
                  <button
                    type="button"
                    onClick={() => setSelectedStepKey(step.key)}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-controls={`step-${step.key}`}
                    className={cx(
                      'flex min-h-11 w-full items-start gap-3 rounded-[11px] border px-3 py-2.5 text-left transition-colors duration-[120ms] touch-manipulation',
                      isCurrent
                        ? 'border-accent/40 bg-accent/[0.08]'
                        : 'border-transparent bg-white/[0.02] hover:border-line hover:bg-white/[0.04]',
                    )}
                  >
                    <span
                      className={cx(
                        'round mt-0.5 grid size-6 shrink-0 place-items-center text-[12px] font-semibold',
                        isDone
                          ? 'bg-ok/15 text-ok'
                          : step.status === 'blocked'
                            ? 'bg-danger/15 text-danger'
                            : isCurrent
                              ? 'bg-accent/20 text-accent'
                              : 'bg-white/[0.07] text-muted',
                      )}
                    >
                      {isDone ? <CheckCircle2 className="size-3.5" /> : index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[13px] font-medium text-fg">{step.title}</span>
                        <Badge
                          tone={
                            step.status === 'completed'
                              ? 'success'
                              : step.status === 'user_confirmed'
                                ? 'warning'
                                : step.status === 'blocked'
                                  ? 'danger'
                                  : step.status === 'in_progress'
                                    ? 'accent'
                                    : 'neutral'
                          }
                          icon={<StatusIcon status={step.status} />}
                        >
                          {onboardingUi.stepStatus[step.status] ?? step.status}
                        </Badge>
                      </span>
                      <span className="mt-1 block text-[12px] leading-relaxed text-faint">
                        <span className="font-medium text-muted">{onboardingUi.evidenceLabel}:</span>{' '}
                        {step.evidence}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </Panel>

        <div className="lg:col-span-7 xl:col-span-8">
          {refreshing ? (
            <p role="status" className="mb-3 text-[12px] text-muted">
              {onboardingUi.refreshing}
            </p>
          ) : null}

          {activeStep ? (
            <Panel aria-live="polite">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[12px] font-semibold uppercase tracking-[0.08em] text-faint">
                    {onboardingUi.nextActionLabel}
                  </p>
                  <h2 className="mt-1 text-[18px] font-semibold tracking-[-0.02em] text-fg">
                    {activeStep.title}
                  </h2>
                  <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">
                    {activeStep.description}
                  </p>
                </div>
                {onRefresh ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onRefresh()}
                    loading={refreshing}
                    loadingLabel={onboardingUi.refresh}
                  >
                    <RefreshCw />
                    {onboardingUi.refresh}
                  </Button>
                ) : null}
              </div>
              {activeStep.issue ? (
                <Banner tone="warning" className="mt-4">
                  {activeStep.issue}
                </Banner>
              ) : null}
          {activeStep.key === 'github_app' ? (
            <GithubPanel
              data={data}
              canManage={canManage}
              busy={busyKey === 'sync'}
              onSync={onSyncInstallation}
            />
          ) : activeStep.key === 'select_repository' ? (
            <RepositoryPanel
              data={data}
              canManage={canManage}
              busyKey={busyKey}
              search={searchValue}
              onSearch={handleSearch}
              onSelect={onSelectRepository}
              onConnect={onConnectRepository}
              onSync={onSyncInstallation}
            />
          ) : activeStep.key === 'action_credential' ? (
            <CredentialPanel
              data={data}
              canManage={canManage}
              busy={busyKey === 'credential'}
              issuedCredential={issuedCredential}
              credentialCopied={credentialCopied}
              credentialCopyFailed={credentialCopyFailed}
              onCopyCredential={onCopyCredential}
              onCloseCredential={onCloseCredential}
              onCreateCredential={onCreateCredential}
            />
          ) : activeStep.key === 'actions_secrets' ? (
            <SecretsPanel
              data={data}
              canManage={canManage}
              busy={busyKey === 'confirm:actions_secrets'}
              onConfirmStep={onConfirmStep}
            />
          ) : activeStep.key === 'workflow' ? (
            <WorkflowPanel
              data={data}
              canManage={canManage}
              busy={busyKey === 'confirm:workflow'}
              onConfirmStep={onConfirmStep}
              onDownload={onDownloadWorkflow}
              downloaded={workflowDownloaded}
            />
          ) : (
            <FirstPullRequestPanel
              data={data}
              canManage={canManage}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          )}
            </Panel>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-faint">
        <a href={onboardingUi.helpHref} className="font-medium text-accent-2 underline-offset-4 hover:underline">
          {onboardingUi.helpLinkLabel}
        </a>
        <span>{onboardingUi.stepStatus.user_confirmed}: DiffGuard marks verified steps from real records only.</span>
      </div>
    </div>
  )
}

function generateCredentialSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function OnboardingPage({
  workspaceId,
  initialOnboarding,
}: {
  workspaceId: string
  initialOnboarding?: OnboardingData
}) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>(initialOnboarding ? 'ready' : 'loading')
  const [data, setData] = useState<OnboardingData | null>(initialOnboarding ?? null)
  const [loadFailure, setLoadFailure] = useState<OnboardingLoadFailure | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [issuedCredential, setIssuedCredential] = useState<{ repository: string; credential: string } | null>(null)
  const [credentialCopied, setCredentialCopied] = useState(false)
  const [credentialCopyFailed, setCredentialCopyFailed] = useState(false)
  const [workflowDownloaded, setWorkflowDownloaded] = useState(false)
  const busyRef = useRef(false)
  const loadSeq = useRef(0)

  const load = useCallback(
    async (quiet = false): Promise<OnboardingData | null> => {
      const seq = ++loadSeq.current
      if (!quiet) {
        setStatus('loading')
        setLoadFailure(null)
      } else {
        setRefreshing(true)
      }
      try {
        const result = await apiRequest<{ onboarding: OnboardingData }>(
          `/workspaces/${encodeURIComponent(workspaceId)}/onboarding`,
        )
        if (seq !== loadSeq.current) return null
        setData(result.onboarding)
        setLoadFailure(null)
        setStatus('ready')
        return result.onboarding
      } catch (error) {
        if (seq !== loadSeq.current) return null
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return null
        }
        setLoadFailure(toOnboardingLoadFailure(error))
        if (!quiet) setStatus('error')
        return null
      } finally {
        if (seq === loadSeq.current) setRefreshing(false)
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    if (!initialOnboarding) void load()
  }, [load, initialOnboarding])

  // Poll only while the user is waiting for the first pull-request report.
  // The interval is bounded and pauses when the tab is hidden.
  useEffect(() => {
    if (status !== 'ready' || !data || data.allComplete) return
    if (data.nextStepKey !== 'first_pull_request') return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !busyRef.current) void load(true)
    }, ONBOARDING_POLL_MS)
    return () => window.clearInterval(timer)
  }, [data, load, status])

  function beginAction(key: string): boolean {
    if (busyRef.current) return false
    busyRef.current = true
    setBusyKey(key)
    setActionError(null)
    setSuccess(null)
    return true
  }

  function endAction() {
    busyRef.current = false
    setBusyKey(null)
  }

  async function refresh(quiet = true): Promise<OnboardingData | null> {
    const next = await load(quiet)
    if (!next && quiet) setActionError(onboardingUi.loadError)
    return next
  }

  async function syncInstallation(installationRowId: string) {
    if (!beginAction('sync')) return
    try {
      await apiPost(`/workspaces/${workspaceId}/installations/${installationRowId}/sync`, {})
      await refresh(true)
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : onboardingUi.actionFailed)
      await refresh(true)
    } finally {
      endAction()
    }
  }

  async function selectRepository(repo: OnboardingRepositoryView) {
    if (!beginAction(`repo:${repo.id}`)) return
    try {
      const result = await apiPost<{ onboarding: OnboardingData }>(
        `/workspaces/${workspaceId}/onboarding/select-repository`,
        { repositoryId: repo.id },
      )
      setData(result.onboarding)
      setStatus('ready')
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : onboardingUi.actionFailed)
    } finally {
      endAction()
    }
  }

  async function connectRepository(repo: OnboardingRepositoryView) {
    if (!beginAction(`repo:${repo.id}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/onboarding/select-repository`, { repositoryId: repo.id })
      await apiPost(`/workspaces/${workspaceId}/repositories/${repo.id}/connect`, {})
      await refresh(true)
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : onboardingUi.actionFailed)
      await refresh(true)
    } finally {
      endAction()
    }
  }

  async function createCredential(repo: OnboardingRepositoryView) {
    if (!beginAction('credential')) return
    try {
      const secret = generateCredentialSecret()
      const result = await apiPost<{ credential: { credentialId: string } }>(
        `/workspaces/${workspaceId}/repositories/${repo.id}/action-credential`,
        { secret },
      )
      setIssuedCredential({
        repository: repo.fullName,
        credential: `${result.credential.credentialId}.${secret}`,
      })
      setCredentialCopied(false)
      setCredentialCopyFailed(false)
      await refresh(true)
    } catch (error) {
      setIssuedCredential(null)
      setActionError(
        error instanceof ApiError && error.message ? error.message : onboardingUi.credentialFailed,
      )
    } finally {
      endAction()
    }
  }

  async function confirmStep(stepKey: string, confirmed: boolean) {
    const repositoryId = data?.selectedRepository?.id
    if (!repositoryId) {
      setActionError('Choose and connect a repository first.')
      return
    }
    if (!beginAction(`confirm:${stepKey}`)) return
    try {
      const result = await apiPost<{ onboarding: OnboardingData }>(
        `/workspaces/${workspaceId}/onboarding/steps/${stepKey}/confirm`,
        { repositoryId, confirmed },
      )
      setData(result.onboarding)
      setStatus('ready')
      setSuccess(confirmed ? 'Confirmation saved.' : 'Confirmation removed. You can confirm again at any time.')
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : onboardingUi.actionFailed)
    } finally {
      endAction()
    }
  }

  async function copyIssuedCredential() {
    if (!issuedCredential) return
    try {
      await navigator.clipboard.writeText(issuedCredential.credential)
      setCredentialCopied(true)
      setCredentialCopyFailed(false)
    } catch {
      setCredentialCopied(false)
      setCredentialCopyFailed(true)
    }
  }

  function closeIssuedCredential() {
    setIssuedCredential(null)
    setCredentialCopied(false)
    setCredentialCopyFailed(false)
  }

  function downloadWorkflow() {
    try {
      const blob = new Blob([workflowExample()], { type: 'text/yaml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = WORKFLOW_FILE_NAME
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setWorkflowDownloaded(true)
    } catch {
      setWorkflowDownloaded(false)
    }
  }

  if (status === 'loading') {
    return (
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12" role="status" aria-label={onboardingUi.loadingLabel}>
        <Skeleton className="h-96 rounded-[14px] lg:col-span-5 xl:col-span-4" />
        <Skeleton className="h-96 rounded-[14px] lg:col-span-7 xl:col-span-8" />
      </div>
    )
  }

  if (status === 'error' || !data) {
    return (
      <Banner
        tone="danger"
        className="mt-6"
        title={onboardingUi.loadError}
        actions={
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            <RefreshCw />
            {onboardingUi.retry}
          </Button>
        }
      >
        {loadFailure ? formatOnboardingLoadFailure(loadFailure, workspaceId) : null}
      </Banner>
    )
  }

  return (
    <>
      {loadFailure ? (
        <div
          role="alert"
          className="depth relative mt-6 flex flex-wrap items-center justify-between gap-3 rounded-control-lg bg-accent-3/[0.08] px-4 py-3 text-[13px] leading-relaxed text-accent-3 [--depth-edge:rgb(255_77_109/0.3)]"
        >
          <p className="min-w-0 break-words">
            {onboardingUi.loadError} {formatOnboardingLoadFailure(loadFailure, workspaceId)}
          </p>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
          >
            <RefreshCw className="size-3.5" />
            {onboardingUi.retry}
          </button>
        </div>
      ) : null}
      <OnboardingView
        data={data}
        busyKey={busyKey}
        actionError={actionError}
        success={success}
        refreshing={refreshing}
        search={search}
        onSearch={setSearch}
        onRefresh={() => void load(true)}
        onSelectRepository={(repo) => void selectRepository(repo)}
        onConnectRepository={(repo) => void connectRepository(repo)}
        onSyncInstallation={(installationRowId) => void syncInstallation(installationRowId)}
        onCreateCredential={(repo) => void createCredential(repo)}
        onConfirmStep={(stepKey, confirmed) => void confirmStep(stepKey, confirmed)}
        issuedCredential={issuedCredential}
        credentialCopied={credentialCopied}
        credentialCopyFailed={credentialCopyFailed}
        onCopyCredential={() => void copyIssuedCredential()}
        onCloseCredential={closeIssuedCredential}
        onDownloadWorkflow={downloadWorkflow}
        workflowDownloaded={workflowDownloaded}
      />
    </>
  )
}

export function OnboardingEmptyHint() {
  return (
    <p className="flex items-start gap-2 text-[12px] text-faint">
      <Circle className="mt-0.5 size-3.5 shrink-0" />
      {onboardingUi.resumeText}
    </p>
  )
}
