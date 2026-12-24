import { AlertTriangle, ArrowRight, Check, ExternalLink, KeyRound, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { providersUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { cx } from '../lib/cx'
import type { ApiRepository } from './Repositories'

export type ProviderCredentialData = {
  provider: 'nvidia'
  label: string
  secretName: string
  status: 'not_configured' | 'active' | 'removed'
  confirmedAt: string | null
  confirmedBy: string | null
  confirmedByLogin: string | null
  userConfirmed: boolean
  verificationNote: string
}

function statusText(status: ProviderCredentialData['status']): string {
  if (status === 'active') return providersUi.statusActive
  if (status === 'removed') return providersUi.statusRemoved
  return providersUi.statusNotConfigured
}

function formatDate(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value
}

function statusTone(status: ProviderCredentialData['status']): string {
  if (status === 'active') return 'bg-ok/10 text-ok'
  if (status === 'removed') return 'bg-accent-3/10 text-accent-3'
  return 'bg-accent-2/10 text-accent-2'
}

export function ProvidersView({
  workspaceId,
  role,
  credential,
  repositories,
  onChanged,
}: {
  workspaceId: string
  role: string
  credential: ProviderCredentialData
  repositories: ApiRepository[]
  onChanged?: () => Promise<void> | void
}) {
  const canManage = role === 'owner' || role === 'admin'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function act(path: string, success: string) {
    if (busy) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await apiPost(`/workspaces/${encodeURIComponent(workspaceId)}/ai-providers/nvidia/${path}`, {})
      setMessage(success)
      if (onChanged) await onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : providersUi.actionFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      {message ? (
        <p role="status" className="depth relative flex items-start gap-2 rounded-control-lg bg-ok/[0.08] px-4 py-3 text-[13px] text-ok">
          <Check className="mt-0.5 size-3.5 shrink-0" />
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="depth relative flex items-start gap-2 rounded-control-lg bg-accent-3/[0.08] px-4 py-3 text-[13px] text-accent-3">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="depth relative grid size-10 shrink-0 place-items-center rounded-[14px] bg-white/[0.04] text-muted">
              <KeyRound className="size-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{providersUi.title}</h2>
              <p className="mt-0.5 text-[12px] text-faint">{providersUi.noKeyStored}</p>
            </div>
          </div>
          <span className={cx('rounded-[8px] px-2.5 py-1 text-[12px] font-medium', statusTone(credential.status))}>
            {statusText(credential.status)}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
            <dt className="text-[11px] text-faint">{providersUi.secretNameLabel}</dt>
            <dd className="mt-1 font-mono text-[12px] text-fg">{credential.secretName}</dd>
          </div>
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
            <dt className="text-[11px] text-faint">{providersUi.confirmedAtLabel}</dt>
            <dd className="mt-1 text-[12px] text-fg">{formatDate(credential.confirmedAt)}</dd>
          </div>
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
            <dt className="text-[11px] text-faint">{providersUi.confirmedByLabel}</dt>
            <dd className="mt-1 text-[12px] text-fg">
              {credential.confirmedByLogin ? `@${credential.confirmedByLogin}` : '—'}
            </dd>
          </div>
        </dl>

        <div className="mt-4 rounded-control bg-white/[0.02] px-4 py-3">
          <p className="text-[13px] font-medium text-fg">{providersUi.verificationTitle}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.verificationText}</p>
        </div>

        {canManage ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {credential.status === 'active' ? (
              <>
                <button
                  type="button"
                  onClick={() => void act('confirm', providersUi.confirmedMessage)}
                  disabled={busy}
                  className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1] disabled:opacity-50"
                >
                  {providersUi.replaceCta}
                </button>
                <button
                  type="button"
                  onClick={() => void act('remove', providersUi.removedMessage)}
                  disabled={busy}
                  className="inline-flex h-10 items-center rounded-control px-3.5 text-[13px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
                >
                  {providersUi.removeCta}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void act('confirm', providersUi.confirmedMessage)}
                disabled={busy}
                className="inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
              >
                {busy ? providersUi.confirming : providersUi.confirmCta}
              </button>
            )}
          </div>
        ) : (
          <p className="mt-4 text-[12px] text-faint">{providersUi.ownerRequired}</p>
        )}
        <div className="mt-4 border-t border-line pt-4">
          <h3 className="text-[13px] font-medium text-fg">{providersUi.rotationTitle}</h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.rotationText}</p>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{providersUi.manualTitle}</h2>
          <p className="mt-1.5 text-[12px] leading-relaxed text-muted">{providersUi.manualText}</p>
          <ol className="mt-4 flex flex-col gap-2 text-[13px] leading-relaxed text-muted">
            {providersUi.steps.map((step, index) => (
              <li key={step} className="flex items-start gap-2.5">
                <span className="round mt-0.5 grid size-5 shrink-0 place-items-center bg-white/[0.06] text-[11px] text-muted">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
          <div className="mt-4 rounded-control bg-white/[0.02] px-3.5 py-3">
            <p className="text-[12px] font-medium text-fg">{providersUi.confirmTitle}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.confirmText}</p>
          </div>
        </section>

        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{providersUi.repositoriesTitle}</h2>
          {repositories.length === 0 ? (
            <p className="mt-3 text-[13px] text-muted">{providersUi.repositoriesEmpty}</p>
          ) : (
            <ul className="mt-4 flex flex-col gap-2">
              {repositories.map((repo) => (
                <li
                  key={repo.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-2.5"
                >
                  <span className="min-w-0 truncate text-[13px] font-medium text-fg">
                    {repo.owner}/{repo.name}
                  </span>
                  <a
                    href={repo.links?.workflowSecrets ?? `https://github.com/${repo.owner}/${repo.name}/settings/secrets/actions`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
                  >
                    {providersUi.openSecretSettings}
                    <ExternalLink className="size-3" />
                  </a>
                </li>
              ))}
            </ul>
          )}
          <a
            href="/dashboard/repositories"
            className="mt-4 inline-flex items-center gap-1.5 text-[12px] text-muted transition-colors hover:text-fg"
          >
            {providersUi.openSecretSettingsHint}
            <ArrowRight className="size-3" />
          </a>
        </section>
      </div>
    </div>
  )
}

export function AIProvidersPage({ workspaceId, role }: { workspaceId: string; role: string }) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [credential, setCredential] = useState<ProviderCredentialData | null>(null)
  const [repositories, setRepositories] = useState<ApiRepository[]>([])
  const [reloadKey, setReloadKey] = useState(0)

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const [providerResult, repoResult] = await Promise.all([
        apiRequest<{ credential: ProviderCredentialData }>(
          `/workspaces/${encodeURIComponent(workspaceId)}/ai-providers`,
        ),
        apiRequest<{ repositories: ApiRepository[] }>(
          `/workspaces/${encodeURIComponent(workspaceId)}/repositories`,
        ),
      ])
      setCredential(providerResult.credential)
      setRepositories(repoResult.repositories)
      setStatus('ready')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        window.location.replace('/login')
        return
      }
      setStatus('error')
    }
  }, [workspaceId])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  if (status === 'loading') {
    return (
      <div className="mt-6 flex flex-col gap-4" role="status" aria-label={providersUi.loadingLabel}>
        {[0, 1].map((item) => (
          <div key={item} className="depth relative h-40 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
        ))}
      </div>
    )
  }

  if (status === 'error' || !credential) {
    return (
      <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="text-[14px] text-muted">{providersUi.loadError}</p>
        <button
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          <RefreshCw className="size-3.5" />
          {providersUi.retry}
        </button>
      </div>
    )
  }

  return (
    <ProvidersView
      workspaceId={workspaceId}
      role={role}
      credential={credential}
      repositories={repositories}
      onChanged={() => load()}
    />
  )
}
