import { ArrowRight, CheckCircle2, XCircle } from 'lucide-react'

import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { problemValue } from '../content'

// Progressive comparison: what an AI review comment gives you, and what
// DiffGuard keeps as separate, inspectable evidence.
export function ProblemValue() {
  return (
    <section id="why" className="scroll-mt-24 border-t border-line py-20 sm:py-28">
      <Container>
        <SectionHeading
          eyebrow={problemValue.eyebrow}
          title={problemValue.title}
          description={problemValue.description}
        />
        <ol className="mx-auto mt-12 flex max-w-4xl flex-col gap-3">
          {problemValue.items.map((item, index) => (
            <Reveal key={item.key} delay={index * 0.05}>
              <li className="depth relative grid gap-4 rounded-card bg-surface p-5 shadow-glow sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:p-6">
                <div className="flex items-start gap-3">
                  <XCircle className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                  <div>
                    <p className="text-[12px] text-faint">{item.problemLabel}</p>
                    <p className="mt-1 text-[15px] leading-snug text-muted">{item.problem}</p>
                  </div>
                </div>
                <ArrowRight className="hidden size-4 text-faint sm:block" aria-hidden />
                <div className="flex items-start gap-3 rounded-control bg-white/[0.03] p-3.5 sm:p-4">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
                  <div>
                    <p className="text-[12px] text-faint">{item.solvedLabel}</p>
                    <p className="mt-1 text-[14px] leading-snug text-fg">{item.solved}</p>
                  </div>
                </div>
              </li>
            </Reveal>
          ))}
        </ol>
      </Container>
    </section>
  )
}
