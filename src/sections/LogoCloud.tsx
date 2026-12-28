import { GitPullRequest, ListChecks, Workflow } from 'lucide-react'

import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { logos } from '../content'

const icons = [GitPullRequest, Workflow, ListChecks]

// Trust and workflow strip: one statement and the three-step sequence.
export function LogoCloud() {
  return (
    <section className="py-14 sm:py-20" aria-labelledby="workflow-strip-title">
      <Container>
        <Reveal>
          <div className="depth relative rounded-card bg-surface p-6 shadow-glow sm:p-8">
            <p className="text-center text-[13px] font-medium text-accent">{logos.eyebrow}</p>
            <h2
              id="workflow-strip-title"
              className="mx-auto mt-2 max-w-2xl text-balance text-center text-[22px] font-semibold leading-snug tracking-[-0.02em] sm:text-[26px]"
            >
              {logos.caption}
            </h2>
            <ol className="mt-8 grid gap-4 md:grid-cols-3">
              {logos.steps.map((step, index) => {
                const Icon = icons[index] ?? ListChecks
                return (
                  <li key={step.title} className="rounded-control bg-white/[0.02] p-4 sm:p-5">
                    <div className="flex items-center gap-2.5">
                      <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/[0.05] text-muted">
                        <Icon className="size-4" />
                      </span>
                      <span className="text-[12px] tabular-nums text-faint">Step {index + 1}</span>
                    </div>
                    <h3 className="mt-3 text-[15px] font-medium text-fg">{step.title}</h3>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{step.description}</p>
                  </li>
                )
              })}
            </ol>
          </div>
        </Reveal>
      </Container>
    </section>
  )
}
