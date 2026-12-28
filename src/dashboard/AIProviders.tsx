import { ArrowRight, ExternalLink, KeyRound, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { Panel, PanelHeader } from '../components/ui/Panel'
import { providersUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { formatDate } from '../lib/format'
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
    <div className="mt-6 space-y-6">
      {message ? <Banner tone="success">{message}</Banner> : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}

      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-[12px] border border-line bg-panel-subtle text-muted">
              <KeyRound className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-fg">{providersUi.title}</h2>
              <p className="mt-0.5 text-[12px] text-muted">{providersUi.noKeyStored}</p>
            </div>
          </div>
          <Badge
            tone={
              credential.status === 'active'
                ? 'success'
                : credential.status === 'removed'
                  ? 'danger'
                  : 'warning'
            }
            dot
          >
            {statusText(credential.status)}
          </Badge>
        </div>

        <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <dt className="text-[12px] text-muted">{providersUi.secretNameLabel}</dt>
            <dd className="mt-1 font-mono text-[13px] text-fg">{credential.secretName}</dd>
          </div>
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <dt className="text-[12px] text-muted">{providersUi.confirmedAtLabel}</dt>
            <dd className="mt-1 text-[13px] text-fg">{formatDate(credential.confirmedAt)}</dd>
          </div>
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <dt className="text-[12px] text-muted">{providersUi.confirmedByLabel}</dt>
            <dd className="mt-1 text-[13px] text-fg">
              {credential.confirmedByLogin ? `@${credential.confirmedByLogin}` : '—'}
            </dd>
          </div>
        </dl>

        <div className="mt-4 rounded-[12px] border border-border-subtle bg-panel-subtle px-4 py-3">
          <p className="text-[13px] font-medium text-fg">{providersUi.verificationTitle}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.verificationText}</p>
        </div>

        {canManage ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {credential.status === 'active' ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void act('confirm', providersUi.confirmedMessage)}
                  loading={busy}
                >
                  {providersUi.replaceCta}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void act('remove', providersUi.removedMessage)}
                  disabled={busy}
                >
                  {providersUi.removeCta}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                onClick={() => void act('confirm', providersUi.confirmedMessage)}
                loading={busy}
                loadingLabel={providersUi.confirming}
              >
                {providersUi.confirmCta}
              </Button>
            )}
          </div>
        ) : (
          <p className="mt-4 text-[12px] text-faint">{providersUi.ownerRequired}</p>
        )}
        <div className="mt-4 border-t border-line pt-4">
          <h3 className="text-[13px] font-medium text-fg">{providersUi.rotationTitle}</h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.rotationText}</p>
        </div>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel>
          <PanelHeader title={providersUi.manualTitle} description={providersUi.manualText} />
          <ol className="mt-4 flex flex-col gap-2.5 text-[13px] leading-relaxed text-muted">
            {providersUi.steps.map((step, index) => (
              <li key={step} className="flex items-start gap-2.5">
                <span className="round mt-0.5 grid size-5 shrink-0 place-items-center bg-white/[0.08] text-[12px] font-medium text-fg">
                  {index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
          <div className="mt-4 rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <p className="text-[12px] font-medium text-fg">{providersUi.confirmTitle}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{providersUi.confirmText}</p>
          </div>
        </Panel>

        <Panel>
          <PanelHeader title={providersUi.repositoriesTitle} />
          {repositories.length === 0 ? (
            <p className="mt-3 text-[13px] text-muted">{providersUi.repositoriesEmpty}</p>
          ) : (
            <ul className="mt-4 divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset">
              {repositories.map((repo) => (
                <li
                  key={repo.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3"
                >
                  <span className="min-w-0 truncate font-mono text-[13px] font-medium text-fg">
                    {repo.owner}/{repo.name}
                  </span>
                  <a
                    href={repo.links?.workflowSecrets ?? `https://github.com/${repo.owner}/${repo.name}/settings/secrets/actions`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent hover:underline"
                  >
                    {providersUi.openSecretSettings}
                    <ExternalLink className="size-3" aria-hidden />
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
            <ArrowRight className="size-3" aria-hidden />
          </a>
        </Panel>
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
