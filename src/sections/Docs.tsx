import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { docsPage } from '../content'

export function Docs() {
  return (
    <section className="relative overflow-hidden pb-24 pt-32 sm:pb-32 sm:pt-40">
      <Container className="max-w-[860px]">
        <SectionHeading eyebrow={docsPage.eyebrow} title={docsPage.title} description={docsPage.description} align="left" />
        <Reveal className="mt-8">
          <p className="depth relative rounded-card-sm bg-accent-2/[0.06] px-5 py-4 text-[14px] leading-relaxed text-accent-2 [--depth-edge:rgb(255_181_71/0.3)]">
            {docsPage.notice}
          </p>
        </Reveal>
        <div className="mt-10 flex flex-col gap-4">
          {docsPage.sections.map((section, i) => (
            <Reveal key={section.title} delay={i * 0.05}>
              <article className="depth relative rounded-card bg-surface p-6 shadow-glow sm:p-7">
                <h2 className="text-[18px] font-semibold tracking-tight">{section.title}</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">{section.body}</p>
              </article>
            </Reveal>
          ))}
        </div>
      </Container>
    </section>
  )
}
