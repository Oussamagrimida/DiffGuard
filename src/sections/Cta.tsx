import { ArrowRight, LogIn } from 'lucide-react'

import { Button } from '../components/Button'
import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { cta } from '../content'
import { useSession } from '../lib/session'

export function Cta() {
  const session = useSession()
  const signedIn = session.status === 'ready' && session.me !== null
  const pending = session.status === 'loading' || session.status === 'error'
  return (
    <section id="cta" className="scroll-mt-24 py-12 sm:py-16">
      <Container>
        <Reveal>
          <div className="depth relative overflow-hidden rounded-[32px] bg-surface px-6 py-16 text-center shadow-glow sm:px-12 sm:py-24">
            <div aria-hidden className="grid-lines absolute inset-0" />
            <div className="relative mx-auto max-w-xl">
              <h2 className="text-balance text-[34px] font-semibold leading-[1.05] tracking-[-0.03em] sm:text-[48px]">
                {cta.title}
              </h2>
              <p className="mt-4 text-[16px] text-muted sm:text-[18px]">{cta.description}</p>
              <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
                {pending ? (
                  <span aria-hidden className="h-13 w-full animate-pulse rounded-control-lg bg-white/[0.06] sm:w-48" />
                ) : (
                  <Button size="lg" href={signedIn ? cta.signedInHref : cta.primaryHref}>
                    {cta.button}
                    <ArrowRight />
                  </Button>
                )}
                {!signedIn && !pending ? (
                  <Button size="lg" variant="secondary" href={cta.secondaryHref}>
                    <LogIn />
                    {cta.secondaryLabel}
                  </Button>
                ) : null}
              </div>
              <p className="mt-4 text-[13px] text-muted">{cta.note}</p>
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  )
}
