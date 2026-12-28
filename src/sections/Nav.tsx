import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ExternalLink, FolderGit2, LayoutDashboard, LogOut, Menu, Settings, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { AccountMenu } from '../components/AccountMenu'
import { Button } from '../components/Button'
import { Logo } from '../components/Logo'
import { UserAvatar } from '../components/UserAvatar'
import { dashboard, nav } from '../content'
import { cx } from '../lib/cx'
import { useSession } from '../lib/session'

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2.17c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.05.78 2.12v3.15c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  )
}

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const session = useSession()
  const reduceMotion = useReducedMotion()
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)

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

  // Close the mobile menu with Escape and return focus to the menu button.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        menuButtonRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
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
    <header className="fixed inset-x-0 top-0 z-50 flex justify-center px-3 pt-3 sm:px-4 sm:pt-4">
      <motion.nav
        initial={reduceMotion ? false : { y: -16, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
        aria-label="Main navigation"
        className={cx(
          'relative flex w-full max-w-[1120px] items-center justify-between rounded-control-lg px-3 pl-4 transition-[background-color,box-shadow,height,opacity] duration-200',
          scrolled || open
            ? 'depth h-12 bg-bg/80 shadow-[0_10px_40px_-20px_rgb(0_0_0/0.8)] backdrop-blur-xl'
            : 'h-14 bg-transparent',
        )}
      >
        <div className="flex items-center gap-3">
          <Logo />
          <span className="hidden text-[12px] text-faint lg:inline">AI code review, with evidence</span>
        </div>

        <ul className="hidden items-center gap-0.5 md:flex">
          {nav.links.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                className="inline-flex h-9 items-center rounded-[12px] px-3 text-[14px] text-muted transition-colors duration-150 hover:bg-white/[0.06] hover:text-fg"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>

        {pending ? (
          <div className="hidden items-center gap-2 md:flex" aria-hidden>
            <span className="h-9 w-20 animate-pulse rounded-[12px] bg-white/[0.06]" />
            <span className="h-9 w-28 animate-pulse rounded-[12px] bg-white/[0.06]" />
          </div>
        ) : signedIn ? (
          <div className="hidden items-center gap-2 md:flex">
            <a
              href={nav.github.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-[12px] px-3 text-[13px] text-muted transition-colors duration-150 hover:bg-white/[0.06] hover:text-fg"
            >
              <GitHubIcon className="size-4" />
              {nav.github.label}
              <ExternalLink className="size-3" />
            </a>
            <Button href={nav.signedInCta.href} className="h-9 px-3.5 text-[14px]">
              <LayoutDashboard className="size-3.5" />
              {nav.signedInCta.label}
            </Button>
            <AccountMenu me={session.me!} onSignOut={session.signOut} />
          </div>
        ) : (
          <div className="hidden items-center gap-1.5 md:flex">
            <a
              href={nav.github.href}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-[12px] px-3 text-[13px] text-muted transition-colors duration-150 hover:bg-white/[0.06] hover:text-fg"
            >
              <GitHubIcon className="size-4" />
              {nav.github.label}
              <ExternalLink className="size-3" />
            </a>
            <Button variant="ghost" href={nav.signIn.href} className="h-9 px-3 text-[14px]">
              {nav.signIn.label}
            </Button>
            <Button href={nav.cta.href} className="h-9 rounded-[12px] px-4 text-[14px]">
              {nav.cta.label}
            </Button>
          </div>
        )}

        <button
          ref={menuButtonRef}
          type="button"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          aria-controls="mobile-navigation"
          onClick={() => setOpen((v) => !v)}
          className="grid size-10 place-items-center rounded-[12px] text-fg transition-colors hover:bg-white/[0.06] md:hidden"
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </motion.nav>

      <AnimatePresence>
        {open && (
          <motion.div
            key="sheet"
            id="mobile-navigation"
            ref={sheetRef}
            initial={reduceMotion ? false : { opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="depth absolute inset-x-3 top-[64px] rounded-card bg-surface p-3 shadow-glow sm:inset-x-4 md:hidden"
          >
            <ul className="flex flex-col">
              {nav.links.map((link) => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    onClick={() => setOpen(false)}
                    className="flex h-12 items-center rounded-control px-3 text-[16px] text-fg transition-colors hover:bg-white/[0.06]"
                  >
                    {link.label}
                  </a>
                </li>
              ))}
              <li>
                <a
                  href={nav.github.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setOpen(false)}
                  className="flex h-12 items-center gap-2 rounded-control px-3 text-[16px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
                >
                  <GitHubIcon className="size-4" />
                  {nav.github.label}
                  <ExternalLink className="size-3.5" />
                </a>
              </li>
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
