import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight, ShieldCheck } from 'lucide-react'

import { Button } from '../components/Button'
import { Container } from '../components/Container'
import { DashboardMock } from '../components/DashboardMock'
import { hero } from '../content'
import { useSession } from '../lib/session'

const ease = [0.22, 1, 0.36, 1] as const

export function Hero() {
  const [line1, line2] = hero.title
  const session = useSession()
  const reduceMotion = useReducedMotion()
  const signedIn = session.status === 'ready' && session.me !== null
  const pending = session.status === 'loading' || session.status === 'error'
  const fade = (delay: number) => ({
    initial: reduceMotion ? false : { opacity: 0, y: 14 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.6, delay, ease },
  })

  return (
    <section className="relative overflow-hidden pt-32 pb-10 sm:pt-40">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[620px] bg-[radial-gradient(45%_50%_at_50%_0%,rgb(255_122_69/0.12),transparent)]"
      />
      <div aria-hidden className="grid-lines absolute inset-x-0 top-0 h-[640px]" />

      <Container className="relative">
        <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
          <motion.p
            {...fade(0)}
            className="inline-flex h-8 items-center gap-2 rounded-[12px] bg-white/[0.04] px-3 text-[13px] text-muted"
          >
            <ShieldCheck className="size-3.5 text-accent" />
            {hero.eyebrow}
          </motion.p>

          <motion.h1
            {...fade(0.08)}
            className="mt-6 text-balance text-[40px] font-semibold leading-[1.04] tracking-[-0.035em] sm:text-[62px] sm:leading-[1.02] md:text-[72px]"
          >
            {line1}
            <br className="hidden sm:block" />{' '}
            {line2.split(hero.highlight)[0]}
            <span className="text-gradient">{hero.highlight}</span>
            {line2.split(hero.highlight)[1]}
          </motion.h1>

          <motion.p
            {...fade(0.16)}
            className="mt-6 max-w-2xl text-pretty text-[17px] leading-relaxed text-muted sm:text-[19px]"
          >
            {hero.description}
          </motion.p>

          <motion.div
            {...fade(0.24)}
            className="mt-8 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row"
          >
            {pending ? (
              <span aria-hidden className="h-13 w-full animate-pulse rounded-control-lg bg-white/[0.06] sm:w-44" />
            ) : (
              <Button
                size="lg"
                href={signedIn ? hero.signedInPrimary.href : hero.primary.href}
                className="w-full sm:w-auto"
              >
                {signedIn ? hero.signedInPrimary.label : hero.primary.label}
                <ArrowRight />
              </Button>
            )}
            <Button size="lg" variant="secondary" href={hero.secondary.href} className="w-full sm:w-auto">
              {hero.secondary.label}
            </Button>
          </motion.div>
          <motion.p {...fade(0.32)} className="mt-4 text-[13px] text-faint">
            {hero.footnote}
          </motion.p>
        </div>

        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.3, ease }}
          className="relative mx-auto mt-14 max-w-[1060px] sm:mt-16"
        >
          <div className="mb-3 flex items-center justify-center">
            <span className="inline-flex h-7 items-center rounded-[8px] border border-line bg-surface/80 px-2.5 text-[11px] text-muted">
              {hero.demoLabel}
            </span>
          </div>
          <DashboardMock />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 -bottom-px h-32 bg-gradient-to-t from-bg to-transparent"
          />
        </motion.div>
      </Container>
    </section>
  )
}
