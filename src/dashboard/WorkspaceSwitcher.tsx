import { ChevronDown, Plus } from 'lucide-react'
import { useState } from 'react'

import { workspaceUi } from '../content'
import { ApiError } from '../lib/api'
import { cx } from '../lib/cx'
import { useSession, type Me } from '../lib/session'

// Active workspace selector with an inline "new workspace" form. The server
// checks membership on switch and creation.
export function WorkspaceSwitcher({
  me,
  className,
  onChanged,
}: {
  me: Me
  className?: string
  onChanged?: () => void
}) {
  const { switchWorkspace, createWorkspace } = useSession()
  const workspaces = me.workspaces && me.workspaces.length > 0 ? me.workspaces : [me.workspace]
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function handleSwitch(value: string) {
    if (value === me.workspace.id || busy) return
    setBusy(true)
    setError(null)
    try {
      await switchWorkspace(value)
      if (onChanged) onChanged()
      else window.location.href = '/dashboard'
    } catch (err) {
      setError(err instanceof ApiError ? err.message : workspaceUi.switchFailed)
    } finally {
      setBusy(false)
    }
  }

  async function handleCreate() {
    if (busy) return
    const trimmed = name.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      await createWorkspace(trimmed)
      setName('')
      setCreating(false)
      if (onChanged) onChanged()
      else window.location.href = '/dashboard'
    } catch (err) {
      setError(err instanceof ApiError ? err.message : workspaceUi.createFailed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label className="text-[11px] text-faint" htmlFor="workspace-switcher">
        {workspaceUi.label}
      </label>
      <div className="relative">
        <select
          id="workspace-switcher"
          value={me.workspace.id}
          disabled={busy}
          onChange={(event) => void handleSwitch(event.target.value)}
          aria-label={workspaceUi.switchLabel}
          className="h-9 w-full appearance-none rounded-control border border-line bg-white/[0.03] pl-2.5 pr-7 text-[13px] text-fg outline-none focus:border-line-strong disabled:opacity-50"
        >
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id} className="bg-surface text-fg">
              {workspace.name}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
      </div>
      {!creating ? (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="inline-flex items-center gap-1.5 self-start text-[12px] text-muted transition-colors hover:text-fg"
        >
          <Plus className="size-3.5" />
          {workspaceUi.newWorkspace}
        </button>
      ) : (
        <div className="mt-1 flex flex-col gap-1.5 rounded-control bg-white/[0.03] p-2">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={workspaceUi.namePlaceholder}
            aria-label={workspaceUi.createTitle}
            maxLength={80}
            className="h-8 w-full rounded-control border border-line bg-bg px-2 text-[12px] text-fg outline-none placeholder:text-faint focus:border-line-strong"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={busy || name.trim().length === 0}
              className="inline-flex h-8 items-center rounded-control bg-fg px-2.5 text-[12px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
            >
              {busy ? workspaceUi.creating : workspaceUi.createCta}
            </button>
            <button
              type="button"
              onClick={() => {
                setCreating(false)
                setName('')
                setError(null)
              }}
              className="inline-flex h-8 items-center rounded-control px-2 text-[12px] text-muted transition-colors hover:text-fg"
            >
              {workspaceUi.cancel}
            </button>
          </div>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-[11px] leading-snug text-accent-3">
          {error}
        </p>
      ) : null}
    </div>
  )
}
