import { ChevronDown, FolderGit2, LayoutDashboard, LogOut, Rocket, Settings, Users } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { dashboard } from '../content'
import { cx } from '../lib/cx'
import { popoverMotion } from '../lib/motion'
import type { Me } from '../lib/session'
import { UserAvatar } from './UserAvatar'

type AccountMenuProps = {
  me: Me
  onSignOut: () => Promise<void> | void
  defaultOpen?: boolean
}

export function AccountMenu({ me, onSignOut, defaultOpen = false }: AccountMenuProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [signingOut, setSigningOut] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const prefersReduced = useReducedMotion()
  const anim = popoverMotion(prefersReduced)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    )
    if (items.length === 0) return
    const idx = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(idx + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(idx - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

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

  const itemClass =
    'flex min-h-10 items-center gap-2.5 rounded-[9px] px-3 text-[13px] text-muted transition-colors duration-[120ms] hover:bg-white/[0.06] hover:text-fg focus:bg-white/[0.06] focus:text-fg focus:outline-none'

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Account menu for ${me.user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cx(
          'inline-flex h-11 items-center gap-2 rounded-[11px] border border-line bg-white/[0.04] pl-1.5 pr-2.5 text-[13px] text-fg transition-[background-color,border-color,transform] duration-[180ms] active:scale-[0.985] hover:border-line-strong hover:bg-white/[0.08]',
          open && 'border-line-strong bg-white/[0.08]',
        )}
      >
        <UserAvatar user={me.user} size="size-7" />
        <span className="hidden max-w-[120px] truncate sm:inline">{me.user.name}</span>
        <ChevronDown
          className={cx(
            'size-3.5 text-muted transition-transform duration-[180ms]',
            open && 'rotate-180',
          )}
        />
      </button>

      <AnimatePresence>
        {open ? (
          <motion.div
            ref={menuRef}
            role="menu"
            onKeyDown={handleMenuKeyDown}
            {...anim}
            className="absolute right-0 top-[calc(100%+8px)] z-50 w-[268px] origin-top-right rounded-[14px] border border-line-strong bg-panel p-2 shadow-[var(--shadow-popover)]"
          >
            <div className="flex items-start gap-3 rounded-[10px] bg-white/[0.03] px-3 py-2.5">
              <UserAvatar user={me.user} size="size-9" />
              <div className="min-w-0">
                <p className="truncate text-[13px] font-medium text-fg">{me.user.name}</p>
                <p className="truncate text-[12px] text-muted">@{me.user.githubLogin}</p>
                {me.user.email ? (
                  <p className="mt-0.5 truncate text-[12px] text-faint">{me.user.email}</p>
                ) : null}
              </div>
            </div>

            <div className="mt-2 px-3 pb-1">
              <p className="text-[11px] font-medium uppercase tracking-wider text-faint">
                {dashboard.account.workspaceLabel}
              </p>
              <p className="truncate text-[12px] text-muted">
                {me.workspace.name} · <span className="capitalize">{me.workspace.role}</span>
              </p>
            </div>

            <div className="my-2 h-px bg-line" />

            <a role="menuitem" href="/dashboard" onClick={() => setOpen(false)} className={itemClass}>
              <LayoutDashboard className="size-4" aria-hidden />
              {dashboard.account.dashboard}
            </a>
            <a role="menuitem" href="/dashboard/repositories" onClick={() => setOpen(false)} className={itemClass}>
              <FolderGit2 className="size-4" aria-hidden />
              {dashboard.account.githubIntegration}
            </a>
            <a role="menuitem" href="/dashboard/onboarding" onClick={() => setOpen(false)} className={itemClass}>
              <Rocket className="size-4" aria-hidden />
              Onboarding
            </a>
            <a role="menuitem" href="/dashboard/team" onClick={() => setOpen(false)} className={itemClass}>
              <Users className="size-4" aria-hidden />
              Members
            </a>
            <a role="menuitem" href="/dashboard/settings" onClick={() => setOpen(false)} className={itemClass}>
              <Settings className="size-4" aria-hidden />
              {dashboard.account.settings}
            </a>

            <div className="my-2 h-px bg-line" />

            <button
              type="button"
              role="menuitem"
              onClick={() => void handleSignOut()}
              disabled={signingOut}
              className={cx(itemClass, 'w-full text-left disabled:opacity-50')}
            >
              <LogOut className="size-4" aria-hidden />
              {signingOut ? dashboard.account.signingOut : dashboard.signOut}
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
