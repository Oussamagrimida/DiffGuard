import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { steps } from '../content'

// Horizontal timeline on desktop, vertical on mobile. Pull requests remain on
// GitHub; the copy states this explicitly.
export function Steps() {
  return (
    <section id="how" className="scroll-mt-24 border-t border-line py-20 sm:py-28">
      <Container>
        <SectionHeading eyebrow={steps.eyebrow} title={steps.title} description={steps.description} />
        <ol className="relative mx-auto mt-12 grid max-w-5xl gap-4 md:grid-cols-5 md:gap-3">
          <span
            aria-hidden
            className="absolute left-[19px] top-4 hidden h-[calc(100%-16px)] w-px bg-line-strong md:left-0 md:top-5 md:h-px md:w-full md:bg-gradient-to-r md:from-transparent md:via-line-strong md:to-transparent"
          />
          {steps.items.map((step, i) => (
            <Reveal key={step.title} delay={i * 0.06}>
              <li className="relative flex items-start gap-4 md:flex-col md:items-center md:text-center">
                <span className="depth relative z-10 grid size-10 shrink-0 place-items-center rounded-[14px] bg-surface text-[14px] font-semibold tabular-nums text-fg">
                  {i + 1}
                </span>
                <div className="pb-4 md:pb-0">
                  <h3 className="text-[15px] font-semibold tracking-tight">{step.title}</h3>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{step.description}</p>
                </div>
              </li>
            </Reveal>
          ))}
        </ol>
      </Container>
    </section>
  )
}
