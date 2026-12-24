import { ChevronDown, FolderGit2, LayoutDashboard, LogOut, Rocket, Settings, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { dashboard } from '../content'
import { cx } from '../lib/cx'
import type { Me } from '../lib/session'
import { UserAvatar } from './UserAvatar'

type AccountMenuProps = {
  me: Me
  onSignOut: () => Promise<void> | void
  // Open on first render. Used by the component render test.
  defaultOpen?: boolean
}

export function AccountMenu({ me, onSignOut, defaultOpen = false }: AccountMenuProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [signingOut, setSigningOut] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await onSignOut()
    } finally {
      setSigningOut(false)
      setOpen(false)
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={`Account menu for ${me.user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cx(
          'depth relative inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.04] pl-1.5 pr-2.5 text-[13px] text-fg transition-colors hover:bg-white/[0.08]',
          open && 'bg-white/[0.08]',
        )}
      >
        <UserAvatar user={me.user} size="size-7" />
        <span className="hidden max-w-[120px] truncate sm:inline">{me.user.name}</span>
        <ChevronDown className={cx('size-3.5 text-muted transition-transform', open && 'rotate-180')} />
      </button>

      {open ? (
        <div
          role="menu"
          className="depth absolute right-0 top-[calc(100%+8px)] z-50 w-[264px] rounded-card-sm bg-surface p-2 shadow-glow"
        >
          <div className="flex items-start gap-3 rounded-control bg-white/[0.03] px-3 py-3">
            <UserAvatar user={me.user} size="size-9" />
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium text-fg">{me.user.name}</p>
              <p className="truncate text-[12px] text-faint">@{me.user.githubLogin}</p>
              {me.user.email ? <p className="mt-0.5 truncate text-[11px] text-faint">{me.user.email}</p> : null}
            </div>
          </div>

          <div className="mt-2 px-3 pb-1">
            <p className="text-[11px] text-faint">{dashboard.account.workspaceLabel}</p>
            <p className="truncate text-[12px] text-muted">
              {me.workspace.name} · <span className="capitalize">{me.workspace.role}</span>
            </p>
          </div>

          <div className="my-2 h-px bg-line" />

          <a
            role="menuitem"
            href="/dashboard"
            onClick={() => setOpen(false)}
            className="flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
          >
            <LayoutDashboard className="size-4" />
            {dashboard.account.dashboard}
          </a>
          <a
            role="menuitem"
            href="/dashboard/repositories"
            onClick={() => setOpen(false)}
            className="flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
          >
            <FolderGit2 className="size-4" />
            {dashboard.account.githubIntegration}
          </a>
          <a
            role="menuitem"
            href="/dashboard/onboarding"
            onClick={() => setOpen(false)}
            className="flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
          >
            <Rocket className="size-4" />
            Onboarding
          </a>
          <a
            role="menuitem"
            href="/dashboard/team"
            onClick={() => setOpen(false)}
            className="flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
          >
            <Users className="size-4" />
            Members
          </a>
          <a
            role="menuitem"
            href="/dashboard/settings"
            onClick={() => setOpen(false)}
            className="flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
          >
            <Settings className="size-4" />
            {dashboard.account.settings}
          </a>

          <div className="my-2 h-px bg-line" />

          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="flex h-10 w-full items-center gap-2.5 rounded-control px-3 text-left text-[13px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg disabled:opacity-50"
          >
            <LogOut className="size-4" />
            {signingOut ? dashboard.account.signingOut : dashboard.signOut}
          </button>
        </div>
      ) : null}
    </div>
  )
}
