import { motion, useReducedMotion } from 'motion/react'
import { Check, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '../components/Button'
import { Container } from '../components/Container'
import { Logo } from '../components/Logo'
import { Banner } from '../components/ui/Banner'
import { auth } from '../content'
import { DURATION, EASE_STANDARD } from '../lib/motion'
import { useSession } from '../lib/session'

export type AuthMode = 'signup' | 'signin'

function GitHubIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2.17c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.05.78 2.12v3.15c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  )
}

function initialError(): string {
  const code = new URLSearchParams(window.location.search).get('error')
  if (!code) return ''
  return auth.errors[code] ?? auth.errors.default
}

// Sign-in and sign-up both use GitHub OAuth. The button navigates to the
// Worker start route, which redirects to GitHub. No token ever reaches this
// page: the Worker sets the session cookie and redirects to the dashboard.
export function Auth({ mode }: { mode: AuthMode }) {
  const copy = auth[mode]
  const session = useSession()
  const [redirecting, setRedirecting] = useState(false)
  const [error, setError] = useState(initialError)
  const checking = session.status === 'loading' || session.status === 'ready'

  useEffect(() => {
    if (session.status === 'ready') window.location.replace('/dashboard')
  }, [session.status])

  function continueWithGithub() {
    setError('')
    setRedirecting(true)
    // Keep the page the user came from (for example the repositories page).
    // The Worker checks this value again before it redirects back.
    const requested = new URLSearchParams(window.location.search).get('next') ?? ''
    const safeNext =
      requested.startsWith('/') && !requested.startsWith('//') && !requested.startsWith('/\\')
        ? requested
        : '/dashboard'
    window.location.assign(`/api/v1/auth/github/start?next=${encodeURIComponent(safeNext)}`)
  }

  const busy = checking || redirecting
  const prefersReduced = useReducedMotion()

  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(45%_50%_at_50%_0%,rgb(255_122_69/0.12),transparent)]"
      />
      <div aria-hidden className="grid-lines absolute inset-x-0 top-0 h-[620px]" />

      <header className="relative">
        <Container className="flex h-20 items-center">
          <Logo />
        </Container>
      </header>

      <main className="relative flex flex-1 items-center justify-center px-5 pb-20 pt-4 sm:pt-0">
        <motion.div
          initial={prefersReduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DURATION.reveal, ease: EASE_STANDARD }}
          className="w-full max-w-[440px]"
        >
          <div className="rounded-[20px] border border-line-strong bg-panel p-7 shadow-[var(--shadow-dialog)] sm:p-9">
            <div className="text-center">
              <h1 className="text-balance text-[28px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[32px]">
                {copy.title}
              </h1>
              <p className="mt-2 text-pretty text-[15px] leading-relaxed text-muted">{copy.description}</p>
            </div>

            <Button
              variant="primary"
              size="lg"
              onClick={continueWithGithub}
              loading={busy}
              loadingLabel={redirecting ? auth.github.busy : auth.github.checking}
              className="mt-7 w-full [&_svg]:size-4.5"
            >
              <GitHubIcon />
              {auth.github.label}
            </Button>

            {error ? (
              <Banner tone="danger" className="mt-4">
                {error}
              </Banner>
            ) : null}

            <p className="mt-5 flex items-start gap-2.5 rounded-[12px] border border-border-subtle bg-inset px-3.5 py-3 text-[13px] leading-relaxed text-muted">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
              {auth.permissionsNote}
            </p>

            <p className="mt-6 text-center text-[14px] text-muted">
              {copy.switchText}{' '}
              <a href={copy.switchHref} className="font-medium text-fg underline-offset-4 hover:underline">
                {copy.switchLabel}
              </a>
            </p>

            {checking ? (
              <p className="mt-4 flex items-center justify-center gap-2 text-[12px] text-faint">
                <Check className="size-3.5" aria-hidden />
                {auth.github.checking}
              </p>
            ) : null}
          </div>

          <p className="mt-5 text-center text-[12px] leading-relaxed text-faint">{auth.terms}</p>
        </motion.div>
      </main>
    </div>
  )
}
