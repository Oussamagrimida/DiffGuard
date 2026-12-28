import { ChevronDown, Plus } from 'lucide-react'
import { useState } from 'react'

import { Button } from '../components/Button'
import { Input } from '../components/ui/Field'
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
    <div className={cx('flex flex-col gap-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <label className="text-[12px] font-medium text-muted" htmlFor="workspace-switcher">
          {workspaceUi.label}
        </label>
        {!creating ? (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex min-h-7 items-center gap-1 rounded-[7px] px-1.5 text-[12px] text-muted transition-colors duration-[120ms] hover:bg-white/[0.06] hover:text-fg"
          >
            <Plus className="size-3.5" aria-hidden />
            <span>{workspaceUi.newWorkspace}</span>
          </button>
        ) : null}
      </div>
      <div className="relative">
        <select
          id="workspace-switcher"
          value={me.workspace.id}
          disabled={busy}
          onChange={(event) => void handleSwitch(event.target.value)}
          aria-label={workspaceUi.switchLabel}
          className="h-11 w-full cursor-pointer appearance-none rounded-[10px] border border-line bg-inset pl-3 pr-8 text-[13px] font-medium text-fg transition-colors duration-[120ms] hover:border-line-strong focus:border-accent/65 focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-50"
        >
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id} className="bg-panel text-fg">
              {workspace.name}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
      </div>
      {creating ? (
        <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-inset p-2.5">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={workspaceUi.namePlaceholder}
            aria-label={workspaceUi.createTitle}
            maxLength={80}
            className="h-10 text-[13px]"
          />
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              onClick={() => void handleCreate()}
              loading={busy}
              loadingLabel={workspaceUi.creating}
              disabled={name.trim().length === 0}
              className="flex-1"
            >
              {workspaceUi.createCta}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCreating(false)
                setName('')
                setError(null)
              }}
            >
              {workspaceUi.cancel}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-[12px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
