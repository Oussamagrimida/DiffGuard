import { AlertTriangle, Check } from 'lucide-react'
import { useState } from 'react'

import { settingsUi, workspaceUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import type { Me } from '../lib/session'

export function SettingsView({ me, onRenamed }: { me: Me; onRenamed?: () => Promise<void> | void }) {
  const canManage = me.workspace.role === 'owner' || me.workspace.role === 'admin'
  const [name, setName] = useState(me.workspace.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  async function saveName() {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed.length === 0 || trimmed.length > 80) {
      setError(settingsUi.nameInvalid)
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await apiRequest(`/workspaces/${encodeURIComponent(me.workspace.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      })
      setMessage(settingsUi.nameSaved)
      if (onRenamed) await onRenamed()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : settingsUi.nameFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      <p className="depth relative rounded-control-lg bg-white/[0.03] px-4 py-3 text-[13px] text-muted">
        {settingsUi.freeNotice}
      </p>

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
        <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{settingsUi.workspaceTitle}</h2>
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
            <dt className="text-[11px] text-faint">{settingsUi.typeLabel}</dt>
            <dd className="mt-1 text-[13px] text-fg">
              {me.workspace.type === 'personal' ? workspaceUi.typePersonal : workspaceUi.typeOrganization}
            </dd>
          </div>
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3">
            <dt className="text-[11px] text-faint">{settingsUi.roleLabel}</dt>
            <dd className="mt-1 text-[13px] capitalize text-fg">
              {me.workspace.role === 'owner'
                ? workspaceUi.roleOwner
                : me.workspace.role === 'admin'
                  ? workspaceUi.roleAdmin
                  : workspaceUi.roleMember}
            </dd>
          </div>
          <div className="rounded-control bg-white/[0.02] px-3.5 py-3 sm:col-span-2">
            <dt className="text-[11px] text-faint">{settingsUi.idLabel}</dt>
            <dd className="mt-1 break-all font-mono text-[12px] text-muted">{me.workspace.id}</dd>
          </div>
        </dl>

        <div className="mt-5">
          <label className="flex flex-col gap-1 text-[12px] text-muted" htmlFor="workspace-name">
            {settingsUi.nameLabel}
            <input
              id="workspace-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={!canManage || busy}
              maxLength={80}
              className="h-10 max-w-md rounded-control border border-line bg-white/[0.03] px-3 text-[13px] text-fg outline-none focus:border-line-strong disabled:opacity-60"
            />
          </label>
          {canManage ? (
            <button
              type="button"
              onClick={() => void saveName()}
              disabled={busy || name.trim() === me.workspace.name}
              className="mt-3 inline-flex h-10 items-center rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
            >
              {busy ? settingsUi.saving : settingsUi.saveNameCta}
            </button>
          ) : (
            <p className="mt-2 text-[12px] text-faint">{settingsUi.ownerRequired}</p>
          )}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{settingsUi.accountTitle}</h2>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{settingsUi.accountText}</p>
          <dl className="mt-4 flex flex-col gap-2 text-[13px]">
            <div className="flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-2.5">
              <dt className="text-faint">{settingsUi.nameLabelAccount}</dt>
              <dd className="truncate text-fg">{me.user.name}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-2.5">
              <dt className="text-faint">{settingsUi.loginLabel}</dt>
              <dd className="truncate text-fg">@{me.user.githubLogin}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-control bg-white/[0.02] px-3.5 py-2.5">
              <dt className="text-faint">{settingsUi.emailLabel}</dt>
              <dd className="truncate text-fg">{me.user.email ?? 'Not available'}</dd>
            </div>
          </dl>
          <SignOutAll />
        </section>

        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{settingsUi.linksTitle}</h2>
          <ul className="mt-4 flex flex-col gap-2 text-[13px]">
            {[
              { href: '/dashboard/team', label: settingsUi.teamLink },
              { href: '/dashboard/onboarding', label: settingsUi.onboardingLink },
              { href: '/dashboard/ai-providers', label: settingsUi.providersLink },
              { href: '/dashboard/repositories', label: settingsUi.repositoriesLink },
            ].map((link) => (
              <li key={link.href}>
                <a
                  href={link.href}
                  className="flex h-10 items-center rounded-control bg-white/[0.02] px-3.5 text-muted transition-colors hover:bg-white/[0.05] hover:text-fg"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}

function SignOutAll() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function signOutAll() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await apiPost('/auth/logout-all', {})
      window.location.replace('/')
    } catch {
      setError('Could not sign out of all sessions. Try again.')
      setBusy(false)
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <p className="text-[12px] text-faint">{settingsUi.signOutAllText}</p>
      <button
        type="button"
        onClick={() => void signOutAll()}
        disabled={busy}
        className="mt-2 inline-flex h-9 items-center rounded-control px-3 text-[12px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
      >
        {busy ? settingsUi.signingOutAll : settingsUi.signOutAllCta}
      </button>
      {error ? <p role="alert" className="mt-1.5 text-[12px] text-accent-3">{error}</p> : null}
    </div>
  )
}

export function SettingsPage({ me }: { me: Me }) {
  return <SettingsView me={me} />
}
