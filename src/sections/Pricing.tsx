import { Check } from 'lucide-react'

import { Button } from '../components/Button'
import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { pricing } from '../content'

// DiffGuard is free for now: no plans, no paid tiers and no billing.
export function Pricing() {
  return (
    <section id="pricing" className="scroll-mt-24 border-t border-line py-24 sm:py-32">
      <Container>
        <SectionHeading eyebrow={pricing.eyebrow} title={pricing.title} description={pricing.description} />
        <Reveal className="mx-auto mt-10 max-w-3xl">
          <article className="depth relative rounded-card bg-surface p-7 shadow-glow sm:p-9">
            <span className="absolute right-6 top-6 rounded-[8px] bg-ok/15 px-2.5 py-1 text-[12px] font-medium text-ok">
              {pricing.badge}
            </span>
            <p className="text-[44px] font-semibold leading-none tracking-[-0.03em]">{pricing.price}</p>
            <p className="mt-2 text-[14px] text-muted">{pricing.priceNote}</p>
            <ul className="mt-7 grid gap-3 border-t border-line pt-7 sm:grid-cols-2">
              {pricing.features.map((feature) => (
                <li key={feature} className="flex items-start gap-3 text-[14px] text-fg/90">
                  <span className="mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-[6px] bg-white/[0.08]">
                    <Check className="size-3" />
                  </span>
                  {feature}
                </li>
              ))}
            </ul>
            <Button variant="primary" href={pricing.cta.href} className="mt-8 w-full sm:w-auto">
              {pricing.cta.label}
            </Button>
          </article>
        </Reveal>
        <p className="mx-auto mt-6 max-w-2xl text-center text-[13px] text-faint">{pricing.note}</p>
      </Container>
    </section>
  )
}
