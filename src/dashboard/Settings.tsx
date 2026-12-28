import { useState } from 'react'

import { Button } from '../components/Button'
import { Banner } from '../components/ui/Banner'
import { Field, Input } from '../components/ui/Field'
import { Panel, PanelHeader } from '../components/ui/Panel'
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
    <div className="mt-6 space-y-6">
      <Banner tone="neutral">{settingsUi.freeNotice}</Banner>

      {message ? <Banner tone="success">{message}</Banner> : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}

      <Panel>
        <PanelHeader title={settingsUi.workspaceTitle} />
        <dl className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <dt className="text-[12px] text-muted">{settingsUi.typeLabel}</dt>
            <dd className="mt-1 text-[14px] font-medium text-fg">
              {me.workspace.type === 'personal' ? workspaceUi.typePersonal : workspaceUi.typeOrganization}
            </dd>
          </div>
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3">
            <dt className="text-[12px] text-muted">{settingsUi.roleLabel}</dt>
            <dd className="mt-1 text-[14px] font-medium capitalize text-fg">
              {me.workspace.role === 'owner'
                ? workspaceUi.roleOwner
                : me.workspace.role === 'admin'
                  ? workspaceUi.roleAdmin
                  : workspaceUi.roleMember}
            </dd>
          </div>
          <div className="rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3 sm:col-span-2">
            <dt className="text-[12px] text-muted">{settingsUi.idLabel}</dt>
            <dd className="mt-1 break-all font-mono text-[12px] text-fg/90">{me.workspace.id}</dd>
          </div>
        </dl>

        <div className="mt-5 max-w-md space-y-3">
          <Field
            label={settingsUi.nameLabel}
            htmlFor="workspace-name"
            hint={!canManage ? settingsUi.ownerRequired : undefined}
          >
            <Input
              id="workspace-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={!canManage || busy}
              maxLength={80}
            />
          </Field>
          {canManage ? (
            <Button
              onClick={() => void saveName()}
              loading={busy}
              loadingLabel={settingsUi.saving}
              disabled={name.trim() === me.workspace.name}
            >
              {settingsUi.saveNameCta}
            </Button>
          ) : null}
        </div>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel>
          <PanelHeader title={settingsUi.accountTitle} description={settingsUi.accountText} />
          <dl className="mt-4 divide-y divide-border-subtle rounded-[12px] border border-border-subtle bg-inset text-[13px]">
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-muted">{settingsUi.nameLabelAccount}</dt>
              <dd className="truncate font-medium text-fg">{me.user.name}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-muted">{settingsUi.loginLabel}</dt>
              <dd className="truncate font-mono text-[12px] text-fg">@{me.user.githubLogin}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-muted">{settingsUi.emailLabel}</dt>
              <dd className="truncate text-fg">{me.user.email ?? 'Not available'}</dd>
            </div>
          </dl>
        </Panel>

        <Panel>
          <PanelHeader title="Sessions" description={settingsUi.signOutAllText} />
          <div className="mt-4">
            <SignOutAll />
          </div>
        </Panel>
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
    <div className="space-y-3">
      <Button
        variant="danger"
        size="sm"
        onClick={() => void signOutAll()}
        loading={busy}
        loadingLabel={settingsUi.signingOutAll}
      >
        {settingsUi.signOutAllCta}
      </Button>
      {error ? (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function SettingsPage({ me }: { me: Me }) {
  return <SettingsView me={me} />
}
