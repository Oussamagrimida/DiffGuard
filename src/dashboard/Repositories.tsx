import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Check,
  Copy,
  ExternalLink,
  GitBranch,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Unplug,
  User,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../components/Button'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { Input } from '../components/ui/Field'
import { dashboard, repositorySetupUi } from '../content'
import { workflowExample } from './Onboarding'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { cx } from '../lib/cx'
import { useFocusTrap } from '../lib/focusTrap'

export type ApiActionCredential = {
  credentialId: string
  repositoryId: string
  status: 'active' | 'revoked'
  createdAt: string
  revokedAt: string | null
  lastUsedAt: string | null
}

export type RepositorySetupState = {
  connected: boolean
  credentialConfigured: boolean
  workflowConfigured: boolean
  firstReviewReceived: boolean
  workflowRunCount: number
  reviewCount: number
  completedReviewCount: number
}

export type RepositoryLinks = {
  github: string
  pulls?: string
  actions: string
  settings: string
  workflowSecrets: string
}

export type ApiRepository = {
  id: string
  githubId: number
  owner: string
  name: string
  defaultBranch: string | null
  private: boolean
  status: 'active' | 'disconnected' | 'removed'
  githubAccess?: 'granted' | 'removed'
  connectionState?: 'connected' | 'disconnected'
  available?: boolean
  githubRemovedAt?: string | null
  autofixEnabled: boolean
  actionCredential: ApiActionCredential | null
  setup?: RepositorySetupState
  links?: RepositoryLinks
}

export type RepositoryReviewSummary = {
  id: string
  state: 'queued' | 'running' | 'completed' | 'failed'
  headSha: string
  summary: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  pullRequest: { number: number; title: string; url: string }
  repository: { id: string; owner: string; name: string }
  workflowRun: { runId: number; status: string; conclusion: string | null; url: string | null } | null
  findingsCount: number
}

type PendingConfirm =
  | { kind: 'repo'; repo: ApiRepository }
  | { kind: 'installation'; installation: ApiInstallation }
  | { kind: 'revoke'; repo: ApiRepository }
  | null

export type ApiInstallation = {
  id: string
  installationId: number
  status: 'active' | 'suspended' | 'removed'
  workspaceLinked?: boolean
  accountLogin: string | null
  accountType: string | null
  repositorySelection: string | null
  lastSyncedAt: string | null
  suspendedAt: string | null
  syncState?: 'idle' | 'synced' | 'failed'
  syncError?: string | null
  createdAt: string
  updatedAt: string
  repositories: ApiRepository[]
  inactiveRepositories?: ApiRepository[]
}

export type InstallationResponse = {
  appConfigured: boolean
  webhookConfigured: boolean
  installations: ApiInstallation[]
}

type LoadStatus = 'loading' | 'error' | 'ready'

const copy = dashboard.githubApp
const notices = dashboard.repositoryNotices

function formatTime(value: string | null): string {
  if (!value) return copy.neverSynced
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  if (!Number.isFinite(date.getTime())) return value
  return date.toLocaleString()
}

function accountTypeLabel(type: string | null): string {
  if (type === 'Organization') return copy.organizationAccount
  if (type === 'User') return copy.personalAccount
  return copy.unknownAccount
}

function statusLabel(status: ApiInstallation['status']): string {
  if (status === 'active') return copy.statusActive
  if (status === 'suspended') return copy.statusSuspended
  return copy.statusRemoved
}

function installStartHref(workspaceId: string): string {
  return `/api/v1/workspaces/${workspaceId}/github/install/start`
}

// The browser generates the credential secret. Only an encrypted copy reaches
// the server; the API response carries metadata and never the plaintext.
function generateCredentialSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// GitHub's installation settings URL for this exact installation id. Personal
// accounts use /settings/installations/<id>; organizations use the
// organization settings path. Nothing is built without a valid id.
function githubInstallationUrl(
  installation: Pick<ApiInstallation, 'installationId' | 'accountLogin' | 'accountType'>,
): string | null {
  if (!Number.isSafeInteger(installation.installationId) || installation.installationId <= 0) return null
  if (installation.accountType === 'Organization' && installation.accountLogin) {
    return `https://github.com/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${installation.installationId}`
  }
  return `https://github.com/settings/installations/${installation.installationId}`
}

function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2.17c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.05.78 2.12v3.15c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  )
}

// Empty repository state. It only offers actions that really exist: the
// GitHub App install flow and the public "how it works" page.
export function RepositoriesEmptyState({
  workspaceId,
  canManage,
  appConfigured,
}: {
  workspaceId: string
  canManage: boolean
  appConfigured: boolean
}) {
  return (
    <section className="depth relative overflow-hidden rounded-card bg-surface px-6 py-12 text-center shadow-glow sm:px-10 sm:py-16">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-[radial-gradient(55%_70%_at_50%_0%,rgb(255_122_69/0.14),transparent)]"
      />
      <div className="relative mx-auto flex max-w-xl flex-col items-center">
        <div className="relative grid size-16 place-items-center rounded-[20px] bg-white/[0.04] text-fg">
          <span className="depth absolute inset-0 rounded-[20px]" aria-hidden />
          <GitHubMark className="size-8" />
          <span className="round absolute -bottom-1.5 -right-1.5 grid size-6 place-items-center rounded-full bg-accent text-bg shadow-[0_6px_18px_-6px_rgb(255_122_69/0.9)]">
            <GitBranch className="size-3.5" />
          </span>
        </div>

        <h2 className="mt-6 text-balance text-[24px] font-semibold tracking-[-0.025em] sm:text-[28px]">
          {copy.emptyTitle}
        </h2>
        <p className="mt-3 max-w-lg text-pretty text-[14px] leading-relaxed text-muted sm:text-[15px]">
          {copy.emptyDescription}
        </p>

        <div className="mt-7 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row">
          {appConfigured && canManage ? (
            <a
              href={installStartHref(workspaceId)}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-control bg-fg px-5 text-[14px] font-medium text-bg transition-colors hover:bg-white sm:w-auto"
            >
              {copy.emptyCta}
              <ArrowRight className="size-4" />
            </a>
          ) : null}
          <a
            href="/how-it-works"
            className="inline-flex h-11 w-full items-center justify-center rounded-control border border-line-strong px-5 text-[14px] text-muted transition-colors hover:bg-white/[0.04] hover:text-fg sm:w-auto"
          >
            {copy.emptyLearn}
          </a>
        </div>
        {!canManage ? <p className="mt-4 text-[13px] text-faint">{copy.ownerRequired}</p> : null}
        {canManage && !appConfigured ? (
          <p className="mt-4 text-[13px] text-accent-2">{copy.notConfigured}</p>
        ) : null}
      </div>
    </section>
  )
}

function RepositoriesSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label={copy.loadingLabel}>
      {[0, 1].map((item) => (
        <div key={item} className="depth relative rounded-card bg-surface p-6 shadow-glow" aria-hidden>
          <div className="flex items-center gap-3">
            <span className="size-10 animate-pulse rounded-[14px] bg-white/[0.06]" />
            <div className="flex-1">
              <span className="block h-4 w-36 animate-pulse rounded bg-white/[0.06]" />
              <span className="mt-2 block h-3 w-48 animate-pulse rounded bg-white/[0.04]" />
            </div>
            <span className="h-7 w-20 animate-pulse rounded-[8px] bg-white/[0.06]" />
          </div>
          <div className="mt-5 h-20 animate-pulse rounded-control bg-white/[0.03]" />
        </div>
      ))}
    </div>
  )
}

type InstallationCardProps = {
  installation: ApiInstallation
  appConfigured: boolean
  canManage: boolean
  busyKey: string | null
  onSync: (installation: ApiInstallation) => void
  onDisconnect: (installation: ApiInstallation) => void
  onConnect: (repo: ApiRepository) => void
}

function InstallationCard({
  installation,
  appConfigured,
  canManage,
  busyKey,
  onSync,
  onDisconnect,
  onConnect,
}: InstallationCardProps) {
  const settingsUrl = githubInstallationUrl(installation)
  const connectedCount = installation.repositories.length
  const inactive = installation.inactiveRepositories ?? []
  const syncing = busyKey === `sync:${installation.id}`
  const disconnecting = busyKey === `disconnect:${installation.id}`
  const canSync = canManage && appConfigured && installation.status === 'active' && busyKey === null
  const canDisconnect = canManage && busyKey === null

  return (
    <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="depth relative grid size-10 shrink-0 place-items-center rounded-[14px] bg-white/[0.04] text-muted">
            {installation.accountType === 'Organization' ? (
              <Building2 className="size-4" />
            ) : (
              <User className="size-4" />
            )}
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-[16px] font-semibold tracking-[-0.015em]">
              {installation.accountLogin ?? copy.unknownAccount}
            </h3>
            <p className="mt-0.5 text-[12px] text-faint">
              {accountTypeLabel(installation.accountType)} ·{' '}
              {installation.repositorySelection === 'all'
                ? copy.selectionAll
                : copy.selectionSelected}
            </p>
            <p className="mt-2 text-[13px] text-muted">{copy.repositoryCount(connectedCount)}</p>
          </div>
        </div>
        <span
          className={cx(
            'shrink-0 rounded-[8px] px-2.5 py-1 text-[12px] font-medium',
            installation.status === 'active'
              ? 'bg-ok/10 text-ok'
              : installation.status === 'suspended'
                ? 'bg-accent-2/10 text-accent-2'
                : 'bg-accent-3/10 text-accent-3',
          )}
        >
          {statusLabel(installation.status)}
        </span>
      </div>

      {installation.status === 'suspended' ? (
        <p className="mt-4 flex items-start gap-2 rounded-control bg-accent-2/[0.06] px-3.5 py-2.5 text-[13px] leading-relaxed text-accent-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {copy.suspendedNotice}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-control bg-white/[0.02] px-4 py-3">
        <p className="text-[12px] text-muted">
          <span className="font-medium text-fg/90">{copy.lastSynced}:</span> {formatTime(installation.lastSyncedAt)}
        </p>
        <p className="text-[12px] text-faint">
          {installation.status === 'active'
            ? installation.syncState === 'failed'
              ? copy.syncStateFailed
              : installation.syncState === 'idle'
                ? copy.syncStateIdle
                : copy.syncStateSynced
            : installation.status === 'suspended'
              ? copy.syncSuspended
              : copy.syncRemoved}
        </p>
      </div>

      {installation.status === 'active' && installation.syncState === 'failed' ? (
        <p className="mt-3 flex items-start gap-2 rounded-control bg-accent-2/[0.06] px-3.5 py-2.5 text-[13px] leading-relaxed text-accent-2">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {installation.syncError ?? copy.syncErrorSafety}
        </p>
      ) : null}

      {installation.status === 'active' && connectedCount === 0 ? (
        <p className="mt-3 text-[13px] leading-relaxed text-muted">{copy.zeroRepositories}</p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {settingsUrl ? (
          <a
            href={settingsUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
          >
            <ExternalLink className="size-3.5" />
            {copy.manageAccessCta}
          </a>
        ) : null}
        {canSync || syncing ? (
          <button
            type="button"
            onClick={() => onSync(installation)}
            disabled={!canSync}
            className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
          >
            <RefreshCw className={cx('size-3.5', syncing && 'animate-spin')} />
            {syncing ? copy.syncing : copy.syncCta}
          </button>
        ) : null}
        {canManage ? (
          <button
            type="button"
            onClick={() => onDisconnect(installation)}
            disabled={!canDisconnect}
            className="inline-flex h-10 items-center gap-2 rounded-control px-3.5 text-[13px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
          >
            <Unplug className="size-3.5" />
            {disconnecting ? copy.disconnecting : copy.disconnectCta}
          </button>
        ) : null}
      </div>
      {canManage ? <p className="mt-2.5 text-[12px] leading-relaxed text-faint">{copy.disconnectHint}</p> : null}

      {inactive.length > 0 ? (
        <div className="mt-5 border-t border-line pt-4">
          <h4 className="text-[13px] font-medium text-fg">{copy.inactiveTitle}</h4>
          <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-muted">{copy.inactiveText}</p>
          <ul className="mt-3 flex flex-col gap-2">
            {inactive.map((repo) => {
              const repoBusy = busyKey === `repo:${repo.id}` || busyKey === `connect:${repo.id}`
              const canConnect = canManage && installation.status === 'active' && repo.status === 'disconnected'
              return (
                <li
                  key={repo.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-fg">
                      {repo.owner}/{repo.name}
                    </p>
                    <p className="mt-1 text-[12px] leading-relaxed text-faint">
                      {repo.status === 'removed' ? copy.removedRepoHint : copy.disconnectedRepoHint}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <span
                      className={cx(
                        'rounded-[8px] px-2 py-0.5 text-[11px] font-medium',
                        repo.status === 'removed'
                          ? 'bg-accent-2/10 text-accent-2'
                          : 'bg-white/[0.06] text-muted',
                      )}
                    >
                      {repo.status === 'removed' ? copy.removedBadge : copy.disconnectedBadge}
                    </span>
                    {canConnect ? (
                      <button
                        type="button"
                        onClick={() => onConnect(repo)}
                        disabled={repoBusy || busyKey !== null}
                        className="inline-flex h-9 items-center gap-2 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
                      >
                        {repoBusy ? copy.connecting : copy.connectCta}
                      </button>
                    ) : null}
                    {repo.status === 'removed' && settingsUrl ? (
                      <a
                        href={settingsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
                      >
                        {copy.manageAccessCta}
                        <ExternalLink className="size-3" />
                      </a>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {settingsUrl ? (
        <div className="mt-5 border-t border-line pt-4">
          <h4 className="text-[13px] font-medium text-fg">{copy.uninstallTitle}</h4>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{copy.uninstallText}</p>
          <a
            href={settingsUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2.5 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-2 underline-offset-4 hover:underline"
          >
            {copy.uninstallCta}
            <ExternalLink className="size-3.5" />
          </a>
        </div>
      ) : null}
    </section>
  )
}

// One-time credential display. The dialog is fixed to the viewport so the value
// is visible no matter where the repository card sits on the page. The
// credential stays in component memory only and is cleared when it closes.
export function IssuedCredentialDialog({
  repository,
  credential,
  copied,
  copyFailed,
  onCopy,
  onClose,
}: {
  repository: string
  credential: string
  copied: boolean
  copyFailed: boolean
  onCopy: () => void
  onClose: () => void
}) {
  const copyButtonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)

  useFocusTrap(true, panelRef, onClose, copyButtonRef)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm">
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="issued-credential-title"
        className="w-full max-w-xl rounded-[18px] border border-line-strong bg-panel p-5 shadow-[var(--shadow-dialog)] sm:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-[12px] border border-accent/25 bg-accent/10 text-accent">
            <ShieldCheck className="size-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 id="issued-credential-title" className="text-[17px] font-semibold tracking-[-0.015em] text-fg">
              {copy.credentialIssuedTitle}
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">
              {copy.credentialIssuedText(repository)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                type="text"
                readOnly
                value={credential}
                aria-label={copy.credentialFieldLabel}
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1 font-mono text-[12px]"
              />
              <Button
                ref={copyButtonRef as React.RefObject<HTMLButtonElement>}
                variant="secondary"
                size="sm"
                onClick={onCopy}
              >
                <Copy />
                {copied ? copy.credentialCopied : copy.credentialCopyCta}
              </Button>
            </div>
            {copyFailed ? (
              <p role="alert" className="mt-2 text-[12px] leading-relaxed text-danger">
                {copy.credentialCopyFailed}
              </p>
            ) : null}
            <div className="mt-3 rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
              <p className="text-[12px] font-medium text-fg">{copy.credentialStoreTitle}</p>
              <p className="mt-1 text-[12px] leading-relaxed text-muted">{copy.credentialStoreText}</p>
            </div>
            <p className="mt-3 text-[12px] leading-relaxed text-warning">{copy.credentialOnceNotice}</p>
            <div className="mt-4 flex justify-end">
              <Button size="sm" onClick={onClose}>
                {copy.credentialCloseCta}
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

export function RepositoriesPage({ workspaceId, role }: { workspaceId: string; role: string }) {
  const canManage = role === 'owner' || role === 'admin'
  const [status, setStatus] = useState<LoadStatus>('loading')
  const [data, setData] = useState<InstallationResponse | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [issuedCredential, setIssuedCredential] = useState<{
    repository: string
    credential: string
  } | null>(null)
  const [copiedCredential, setCopiedCredential] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [copiedWorkflow, setCopiedWorkflow] = useState(false)
  const [recentReviews, setRecentReviews] = useState<RepositoryReviewSummary[]>([])
  const [recentReviewsError, setRecentReviewsError] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null)
  const [queryCode] = useState(() => new URLSearchParams(window.location.search).get('github_app') ?? '')
  const busyRef = useRef(false)

  const load = useCallback(
    async (initial = false): Promise<boolean> => {
      if (initial) setStatus('loading')
      try {
        const result = await apiRequest<InstallationResponse>(`/workspaces/${workspaceId}/github/installation`)
        setData(result)
        setStatus('ready')
        return true
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          window.location.replace('/login')
          return false
        }
        if (initial) setStatus('error')
        return false
      }
    },
    [workspaceId],
  )

  useEffect(() => {
    void load(true)
  }, [load])

  // Refresh when the tab returns to the foreground and every 30 seconds. This
  // picks up GitHub webhook changes (for example an uninstall) without a
  // manual page reload.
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

  async function refreshAfterAction(successMessage: string) {
    const refreshed = await load()
    if (refreshed) setSuccess(successMessage)
    else setActionError(copy.loadError)
  }

  async function sync(installation: ApiInstallation) {
    if (!beginAction(`sync:${installation.id}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/installations/${installation.id}/sync`, {})
      await refreshAfterAction(copy.synced)
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : copy.actionFailed)
    } finally {
      endAction()
    }
  }

  const loadReviews = useCallback(async () => {
    try {
      const result = await apiRequest<{ reviews: RepositoryReviewSummary[] }>(`/workspaces/${workspaceId}/reviews`)
      setRecentReviews(result.reviews)
      setRecentReviewsError(false)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        window.location.replace('/login')
        return
      }
      setRecentReviewsError(true)
    }
  }, [workspaceId])

  useEffect(() => {
    void loadReviews()
  }, [loadReviews])

  async function disconnectRepository(repositoryId: string) {
    if (!beginAction(`repo:${repositoryId}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/repositories/${repositoryId}/disconnect`, {})
      await refreshAfterAction(copy.disconnectedRepo)
      void loadReviews()
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : copy.actionFailed)
    } finally {
      endAction()
      setPendingConfirm(null)
    }
  }

  async function disconnectInstallation(installation: ApiInstallation) {
    if (!beginAction(`disconnect:${installation.id}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/installations/${installation.id}/disconnect`, {})
      await refreshAfterAction(copy.disconnected)
      void loadReviews()
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : copy.actionFailed)
    } finally {
      endAction()
      setPendingConfirm(null)
    }
  }

  async function connectRepository(repositoryId: string) {
    if (!beginAction(`connect:${repositoryId}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/repositories/${repositoryId}/connect`, {})
      await refreshAfterAction(copy.reconnectedRepo)
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : copy.actionFailed)
    } finally {
      endAction()
    }
  }

  async function createCredential(repo: ApiRepository) {
    const fullName = `${repo.owner}/${repo.name}`
    if (!beginAction(`credential:${repo.id}`)) return
    try {
      const secret = generateCredentialSecret()
      const result = await apiPost<{ credential: { credentialId: string } }>(
        `/workspaces/${workspaceId}/repositories/${repo.id}/action-credential`,
        { secret },
      )
      const credential = `${result.credential.credentialId}.${secret}`
      setIssuedCredential({ repository: fullName, credential })
      setCopiedCredential(false)
      setCopyFailed(false)
      await refreshAfterAction(copy.credentialCreated)
    } catch (error) {
      setIssuedCredential(null)
      setActionError(error instanceof ApiError ? (error.message || copy.credentialFailed) : copy.credentialFailed)
    } finally {
      endAction()
    }
  }

  async function revokeCredential(repo: ApiRepository) {
    const fullName = `${repo.owner}/${repo.name}`
    if (!beginAction(`credential:${repo.id}`)) return
    try {
      await apiPost(`/workspaces/${workspaceId}/repositories/${repo.id}/action-credential/revoke`, {})
      setIssuedCredential((current) => (current?.repository === fullName ? null : current))
      setCopiedCredential(false)
      setCopyFailed(false)
      await refreshAfterAction(copy.credentialRevoked)
    } catch (error) {
      setActionError(error instanceof ApiError ? (error.message || copy.credentialFailed) : copy.credentialFailed)
    } finally {
      endAction()
      setPendingConfirm(null)
    }
  }

  async function copyWorkflowExample() {
    try {
      await navigator.clipboard.writeText(workflowExample())
      setCopiedWorkflow(true)
    } catch {
      setCopiedWorkflow(false)
    }
  }

  async function copyIssuedCredential() {
    if (!issuedCredential) return
    try {
      await navigator.clipboard.writeText(issuedCredential.credential)
      setCopiedCredential(true)
      setCopyFailed(false)
    } catch {
      setCopiedCredential(false)
      setCopyFailed(true)
    }
  }

  const closeIssuedCredential = useCallback(() => {
    setIssuedCredential(null)
    setCopiedCredential(false)
    setCopyFailed(false)
  }, [])

  const notice = queryCode ? notices[queryCode] : undefined
  const noticeIsError = Boolean(queryCode && queryCode !== 'installed')
  const activeRepositories =
    status === 'ready' && data ? data.installations.flatMap((installation) => installation.repositories) : []

  return (
    <div className="mt-6 flex flex-col gap-5">
      {notice ? (
        <p
          role={noticeIsError ? 'alert' : 'status'}
          className={cx(
            'depth relative flex items-start gap-2 rounded-control-lg px-4 py-3 text-[13px] leading-relaxed',
            noticeIsError
              ? 'bg-accent-2/[0.08] text-accent-2 [--depth-edge:rgb(255_181_71/0.3)]'
              : 'bg-ok/[0.08] text-ok [--depth-edge:rgb(99_214_143/0.3)]',
          )}
        >
          {noticeIsError ? (
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <Check className="mt-0.5 size-3.5 shrink-0" />
          )}
          {notice}
        </p>
      ) : null}

      {status === 'loading' ? <RepositoriesSkeleton /> : null}

      {status === 'error' ? (
        <div className="depth relative rounded-card bg-surface p-6 shadow-glow" role="alert">
          <p className="text-[14px] text-muted">{copy.loadError}</p>
          <button
            type="button"
            onClick={() => void load(true)}
            className="mt-4 inline-flex h-10 items-center rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
          >
            {copy.retry}
          </button>
        </div>
      ) : null}

      {status === 'ready' && data ? (
        <>
          {!data.appConfigured ? (
            <p className="depth relative flex items-start gap-2 rounded-control-lg bg-accent-2/[0.08] px-4 py-3 text-[13px] leading-relaxed text-accent-2 [--depth-edge:rgb(255_181_71/0.3)]">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {copy.notConfigured}
            </p>
          ) : null}

          {data.installations.length === 0 ? (
            <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="depth relative grid size-10 shrink-0 place-items-center rounded-[14px] bg-white/[0.04] text-muted">
                    <GitHubMark className="size-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.installTitle}</h2>
                    <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-muted">{copy.installText}</p>
                  </div>
                </div>
                {data.appConfigured && canManage ? (
                  <a
                    href={installStartHref(workspaceId)}
                    className="inline-flex h-10 shrink-0 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
                  >
                    {copy.installCta}
                    <ArrowRight className="size-3.5" />
                  </a>
                ) : null}
              </div>
              {!canManage ? <p className="mt-3 text-[13px] text-faint">{copy.ownerRequired}</p> : null}
            </section>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.moreTitle}</h2>
                  <p className="mt-1 text-[13px] text-muted">{copy.moreText}</p>
                </div>
                {data.appConfigured && canManage ? (
                  <a
                    href={installStartHref(workspaceId)}
                    className="inline-flex h-10 shrink-0 items-center justify-center rounded-control bg-white/[0.06] px-4 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
                  >
                    {copy.installAnotherCta}
                  </a>
                ) : null}
              </div>

              {data.installations.map((installation) => (
                <InstallationCard
                  key={installation.id}
                  installation={installation}
                  appConfigured={data.appConfigured}
                  canManage={canManage}
                  busyKey={busyKey}
                  onSync={(item) => void sync(item)}
                  onDisconnect={(item) => setPendingConfirm({ kind: 'installation', installation: item })}
                  onConnect={(item) => void connectRepository(item.id)}
                />
              ))}
            </>
          )}

          {success ? (
            <p
              role="status"
              aria-live="polite"
              className="depth relative flex items-start gap-2 rounded-control-lg bg-ok/[0.08] px-4 py-3 text-[13px] leading-relaxed text-ok [--depth-edge:rgb(99_214_143/0.3)]"
            >
              <Check className="mt-0.5 size-3.5 shrink-0" />
              {success}
            </p>
          ) : null}

          {actionError ? (
            <p
              role="alert"
              aria-live="assertive"
              className="depth relative flex items-start gap-2 rounded-control-lg bg-accent-3/[0.08] px-4 py-3 text-[13px] leading-relaxed text-accent-3 [--depth-edge:rgb(255_77_109/0.3)]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {actionError}
            </p>
          ) : null}

          {activeRepositories.length === 0 ? (
            <RepositoriesEmptyState
              workspaceId={workspaceId}
              canManage={canManage}
              appConfigured={data.appConfigured}
            />
          ) : (
            <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{copy.repositoryListTitle}</h2>
                  <p className="mt-1 text-[13px] text-muted">{copy.repositoryListText}</p>
                </div>
                <span className="rounded-[8px] bg-white/[0.06] px-2.5 py-1 text-[12px] text-muted">
                  {activeRepositories.length}
                </span>
              </div>

              <ul className="mt-4 flex flex-col gap-2">
                {activeRepositories.map((repo) => {
                  const busy = busyKey === `repo:${repo.id}`
                  const credentialBusy = busyKey === `credential:${repo.id}`
                  const parentInstallation = data.installations.find((installation) =>
                    installation.repositories.some((repository) => repository.id === repo.id),
                  )
                  const installationActive = parentInstallation?.status === 'active'
                  const repoReviews = recentReviews.filter((review) => review.repository.id === repo.id).slice(0, 3)
                  return (
                    <li
                      key={repo.id}
                      className="depth relative flex flex-col gap-4 rounded-control bg-white/[0.02] p-4 sm:p-5"
                    >
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 truncate text-[14px]">
                          <span className="truncate font-medium">
                            {repo.owner}/{repo.name}
                          </span>
                          {repo.private ? (
                            <span className="shrink-0 rounded-[8px] bg-white/[0.06] px-2 py-0.5 text-[11px] text-muted">
                              {copy.privateLabel}
                            </span>
                          ) : null}
                        </p>
                        <p className="mt-1 flex items-center gap-1.5 text-[12px] text-faint">
                          <GitBranch className="size-3.5" />
                          {repo.defaultBranch ?? copy.unknownBranch}
                        </p>
                        <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-faint">
                          <KeyRound className="size-3.5" />
                          {repo.actionCredential ? copy.credentialActive : copy.credentialNone}
                        </p>
                        {repo.actionCredential ? (
                          <div className="mt-2.5 rounded-control bg-white/[0.02] px-3 py-2.5 text-[11px] text-muted">
                            <p>
                              <span className="font-medium text-fg/90">{copy.credentialIdLabel}:</span>{' '}
                              <span className="font-mono">{repo.actionCredential.credentialId}</span>
                            </p>
                            <p className="mt-1">
                              <span className="font-medium text-fg/90">{copy.credentialCreatedLabel}:</span>{' '}
                              {formatTime(repo.actionCredential.createdAt)}
                            </p>
                            <p className="mt-1">
                              <span className="font-medium text-fg/90">{copy.credentialLastUsedLabel}:</span>{' '}
                              {repo.actionCredential.lastUsedAt
                                ? formatTime(repo.actionCredential.lastUsedAt)
                                : copy.credentialNeverUsed}
                            </p>
                          </div>
                        ) : null}
                        {!installationActive ? (
                          <p className="mt-2.5 text-[12px] leading-relaxed text-accent-2">{copy.credentialDisabledHint}</p>
                        ) : null}
                        {repo.setup ? (
                          <div className="mt-2.5 flex flex-col gap-1.5">
                            <p className="text-[11px] text-faint">{repositorySetupUi.statesTitle}</p>
                            <div className="flex flex-wrap gap-1.5">
                              {[
                                { key: 'connected', label: repositorySetupUi.stateConnected, on: repo.setup.connected },
                                {
                                  key: 'credential',
                                  label: repositorySetupUi.stateCredential,
                                  on: repo.setup.credentialConfigured,
                                },
                                {
                                  key: 'workflow',
                                  label: repositorySetupUi.stateWorkflow,
                                  on: repo.setup.workflowConfigured,
                                },
                                {
                                  key: 'review',
                                  label: repositorySetupUi.stateReview,
                                  on: repo.setup.firstReviewReceived,
                                },
                              ].map((state) => (
                                <span
                                  key={state.key}
                                  className={cx(
                                    'inline-flex items-center gap-1.5 rounded-[8px] px-2 py-0.5 text-[11px]',
                                    state.on ? 'bg-ok/10 text-ok' : 'bg-white/[0.05] text-faint',
                                  )}
                                >
                                  <span
                                    className={cx('round size-1.5 rounded-full', state.on ? 'bg-ok' : 'bg-white/20')}
                                    aria-hidden
                                  />
                                  {state.label}: {state.on ? repositorySetupUi.stateYes : repositorySetupUi.stateNo}
                                </span>
                              ))}
                            </div>
                            <p className="text-[11px] text-faint">{repositorySetupUi.workflowNote}</p>
                          </div>
                        ) : null}
                        {repo.links ? (
                          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                            <span className="text-[11px] text-faint">{repositorySetupUi.linksTitle}:</span>
                            <a href={repo.links.github} target="_blank" rel="noreferrer" className="text-accent-2 underline-offset-4 hover:underline">
                              {repositorySetupUi.repoLink}
                            </a>
                            <a href={repo.links.actions} target="_blank" rel="noreferrer" className="text-accent-2 underline-offset-4 hover:underline">
                              {repositorySetupUi.actionsLink}
                            </a>
                            <a href={repo.links.settings} target="_blank" rel="noreferrer" className="text-accent-2 underline-offset-4 hover:underline">
                              {repositorySetupUi.settingsLink}
                            </a>
                            <a href={repo.links.workflowSecrets} target="_blank" rel="noreferrer" className="text-accent-2 underline-offset-4 hover:underline">
                              {repositorySetupUi.secretsLink}
                            </a>
                          </div>
                        ) : null}
                        <div className="mt-3 border-t border-line pt-3">
                          <div className="flex items-baseline justify-between gap-2">
                            <h4 className="text-[12px] font-medium text-fg">{copy.recentReviewsTitle}</h4>
                            <a href="/dashboard/reviews" className="text-[11px] font-medium text-accent-2 underline-offset-4 hover:underline">
                              {copy.recentReviewsViewAll}
                            </a>
                          </div>
                          {recentReviewsError ? (
                            <p className="mt-2 text-[12px] text-accent-3">{copy.recentReviewsLoadError}</p>
                          ) : repoReviews.length === 0 ? (
                            <p className="mt-2 text-[12px] leading-relaxed text-muted">{copy.recentReviewsEmpty}</p>
                          ) : (
                            <ul className="mt-2 flex flex-col gap-1.5">
                              {repoReviews.map((review) => (
                                <li key={review.id} className="rounded-control bg-white/[0.02] px-3 py-2">
                                  <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="truncate text-[12px] font-medium text-fg">
                                        #{review.pullRequest.number} {review.pullRequest.title}
                                      </p>
                                      <p className="mt-0.5 text-[11px] text-faint">{formatTime(review.createdAt)}</p>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <span className="text-[11px] text-muted">{review.findingsCount} findings</span>
                                      <a href={`/dashboard/reviews/${review.id}`} className="text-[11px] font-medium text-accent-2 underline-offset-4 hover:underline">
                                        {copy.recentReviewsViewAll}
                                      </a>
                                    </div>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-[8px] bg-ok/10 px-2.5 py-1 text-[12px] text-ok">
                          <span className="round size-1.5 rounded-full bg-ok" aria-hidden />
                          {copy.repoConnected}
                        </span>
                        {canManage ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void createCredential(repo)}
                              disabled={busyKey !== null || !installationActive}
                              className="inline-flex h-9 items-center gap-2 rounded-control bg-white/[0.06] px-3 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
                            >
                              <KeyRound className="size-3.5" />
                              {credentialBusy
                                ? copy.credentialWorking
                                : repo.actionCredential
                                  ? copy.credentialRotateCta
                                  : copy.credentialCreateCta}
                            </button>
                            {repo.actionCredential ? (
                              <button
                                type="button"
                                onClick={() => setPendingConfirm({ kind: 'revoke', repo })}
                                disabled={busyKey !== null || !installationActive}
                                className="inline-flex h-9 items-center rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
                              >
                                {copy.credentialRevokeCta}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => setPendingConfirm({ kind: 'repo', repo })}
                              disabled={busyKey !== null}
                              className="inline-flex h-9 items-center gap-2 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg disabled:opacity-50"
                            >
                              <Unplug className="size-3.5" />
                              {busy ? copy.disconnecting : copy.disconnectCta}
                            </button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{repositorySetupUi.instructionsTitle}</h2>
                <p className="mt-1 text-[13px] text-muted">{repositorySetupUi.instructionsText}</p>
              </div>
              <button
                type="button"
                onClick={() => void copyWorkflowExample()}
                className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                <Copy className="size-3.5" />
                {copiedWorkflow ? repositorySetupUi.copied : repositorySetupUi.copyWorkflow}
              </button>
            </div>
            <pre className="mt-3 max-h-72 overflow-auto rounded-control border border-line bg-black/25 p-3 font-mono text-[11px] leading-relaxed text-muted">
              {workflowExample()}
            </pre>
            <div className="mt-4 border-t border-line pt-4">
              <h3 className="text-[14px] font-medium text-fg">{repositorySetupUi.troubleshootingTitle}</h3>
              <ul className="mt-2 flex flex-col gap-1.5 text-[12px] leading-relaxed text-muted">
                {repositorySetupUi.troubleshooting.map((item) => (
                  <li key={item} className="rounded-control bg-white/[0.02] px-3.5 py-2.5">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </section>

          {!canManage ? (
            <p className="flex items-start gap-2 text-[13px] text-faint">
              <Check className="mt-0.5 size-3.5 shrink-0" />
              {copy.ownerRequired}
            </p>
          ) : null}
        </>
      ) : null}

      {pendingConfirm ? (
        <ConfirmDialog
          title={
            pendingConfirm.kind === 'repo'
              ? copy.confirmTitle
              : pendingConfirm.kind === 'installation'
                ? copy.confirmInstallationTitle
                : copy.credentialRevokeConfirmTitle
          }
          text={
            pendingConfirm.kind === 'repo'
              ? copy.confirmText
              : pendingConfirm.kind === 'installation'
                ? copy.confirmInstallationText
                : copy.credentialRevokeConfirmText
          }
          confirmLabel={
            pendingConfirm.kind === 'repo'
              ? copy.confirmCta
              : pendingConfirm.kind === 'installation'
                ? copy.confirmInstallationCta
                : copy.credentialRevokeConfirmCta
          }
          cancelLabel={copy.confirmCancelCta}
          busy={busyKey !== null}
          busyLabel={copy.confirmWorking}
          onConfirm={() => {
            if (pendingConfirm.kind === 'repo') void disconnectRepository(pendingConfirm.repo.id)
            else if (pendingConfirm.kind === 'installation') void disconnectInstallation(pendingConfirm.installation)
            else if (pendingConfirm.kind === 'revoke') void revokeCredential(pendingConfirm.repo)
          }}
          onCancel={() => setPendingConfirm(null)}
        />
      ) : null}

      {issuedCredential ? (
        <IssuedCredentialDialog
          repository={issuedCredential.repository}
          credential={issuedCredential.credential}
          copied={copiedCredential}
          copyFailed={copyFailed}
          onCopy={() => void copyIssuedCredential()}
          onClose={closeIssuedCredential}
        />
      ) : null}
    </div>
  )
}
