import { AnimatePresence, motion } from 'motion/react'
import { FolderGit2, LayoutDashboard, LogOut, Menu, Settings, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { AccountMenu } from '../components/AccountMenu'
import { Button } from '../components/Button'
import { Logo } from '../components/Logo'
import { UserAvatar } from '../components/UserAvatar'
import { dashboard, nav } from '../content'
import { cx } from '../lib/cx'
import { useSession } from '../lib/session'

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const session = useSession()

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : ''
    return () => {
      document.body.style.overflow = ''
    }
  }, [open])

  async function handleSignOut() {
    if (signingOut) return
    setSigningOut(true)
    try {
      await session.signOut()
    } finally {
      setSigningOut(false)
      setOpen(false)
    }
  }

  // Stay neutral while the session loads or when the check fails, so signed-out
  // actions never flash for a signed-in user.
  const pending = session.status === 'loading' || session.status === 'error'
  const signedIn = session.status === 'ready' && session.me !== null

  return (
    <header className="fixed inset-x-0 top-0 z-50 flex justify-center px-4 pt-4">
      <motion.nav
        initial={{ y: -16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className={cx(
          'relative flex h-14 w-full max-w-[1120px] items-center justify-between rounded-control-lg px-3 pl-4 transition-[background-color,box-shadow] duration-300',
          scrolled || open ? 'depth bg-bg/70 shadow-[0_10px_40px_-20px_rgb(0_0_0/0.8)] backdrop-blur-xl' : 'bg-transparent',
        )}
      >
        <Logo />
        <ul className="hidden items-center gap-1 md:flex">
          {nav.links.map((link) => (
            <li key={link.label}>
              <a
                href={link.href}
                className="inline-flex h-9 items-center rounded-[12px] px-3 text-[14px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>

        {pending ? (
          // Keep the bar height stable while the session loads. No signed-out
          // actions are shown during this check.
          <div className="hidden items-center gap-2 md:flex" aria-hidden>
            <span className="h-9 w-20 animate-pulse rounded-[12px] bg-white/[0.06]" />
            <span className="h-9 w-28 animate-pulse rounded-[12px] bg-white/[0.06]" />
          </div>
        ) : signedIn ? (
          <div className="hidden items-center gap-2 md:flex">
            <Button variant="secondary" href="/dashboard" className="h-9 px-3.5 text-[14px]">
              <LayoutDashboard className="size-3.5" />
              {dashboard.account.dashboard}
            </Button>
            <AccountMenu me={session.me!} onSignOut={session.signOut} />
          </div>
        ) : (
          <div className="hidden items-center gap-2 md:flex">
            <Button variant="ghost" href={nav.signIn.href} className="h-9 px-3 text-[14px]">
              {nav.signIn.label}
            </Button>
            <Button href={nav.cta.href} className="h-9 rounded-[12px] px-4 text-[14px]">
              {nav.cta.label}
            </Button>
          </div>
        )}

        <button
          type="button"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="grid size-9 place-items-center rounded-[12px] text-fg transition-colors hover:bg-white/[0.06] md:hidden"
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </motion.nav>

      <AnimatePresence>
        {open && (
          <motion.div
            key="sheet"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.25 }}
            className="depth absolute inset-x-4 top-[76px] rounded-card bg-surface p-3 shadow-glow md:hidden"
          >
            <ul className="flex flex-col">
              {nav.links.map((link) => (
                <li key={link.label}>
                  <a
                    href={link.href}
                    onClick={() => setOpen(false)}
                    className="flex h-12 items-center rounded-control px-3 text-[16px] text-fg transition-colors hover:bg-white/[0.06]"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
            <div className="mt-2 border-t border-line pt-3">
              {pending ? (
                <div className="grid grid-cols-2 gap-2" aria-hidden>
                  <span className="h-11 animate-pulse rounded-control bg-white/[0.06]" />
                  <span className="h-11 animate-pulse rounded-control bg-white/[0.06]" />
                </div>
              ) : signedIn ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-3 rounded-control bg-white/[0.03] px-3 py-3">
                    <UserAvatar user={session.me!.user} size="size-9" />
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium text-fg">{session.me!.user.name}</p>
                      <p className="truncate text-[12px] text-faint">@{session.me!.user.githubLogin}</p>
                    </div>
                  </div>
                  <a
                    href="/dashboard"
                    onClick={() => setOpen(false)}
                    className="flex h-11 items-center gap-2.5 rounded-control px-3 text-[14px] text-fg transition-colors hover:bg-white/[0.06]"
                  >
                    <LayoutDashboard className="size-4 text-muted" />
                    {dashboard.account.dashboard}
                  </a>
                  <a
                    href="/dashboard/repositories"
                    onClick={() => setOpen(false)}
                    className="flex h-11 items-center gap-2.5 rounded-control px-3 text-[14px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
                  >
                    <FolderGit2 className="size-4" />
                    {dashboard.account.githubIntegration}
                  </a>
                  <a
                    href="/dashboard/settings"
                    onClick={() => setOpen(false)}
                    className="flex h-11 items-center gap-2.5 rounded-control px-3 text-[14px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
                  >
                    <Settings className="size-4" />
                    {dashboard.account.settings}
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                    className="flex h-11 items-center gap-2.5 rounded-control px-3 text-left text-[14px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg disabled:opacity-50"
                  >
                    <LogOut className="size-4" />
                    {signingOut ? dashboard.account.signingOut : dashboard.signOut}
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="secondary" href={nav.signIn.href} onClick={() => setOpen(false)}>
                    {nav.signIn.label}
                  </Button>
                  <Button href={nav.cta.href} onClick={() => setOpen(false)}>
                    {nav.cta.label}
                  </Button>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  )
}
