import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { logos } from '../content'

export function LogoCloud() {
  return (
    <section className="py-12">
      <Container>
        <Reveal>
          <p className="text-center text-[13px] text-faint">{logos.caption}</p>
          <ul className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            {logos.items.map((name) => (
              <li
                key={name}
                className="depth relative inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.03] px-4 text-[14px] font-medium text-fg/70"
              >
                <span className="round size-1.5 bg-accent" />
                {name}
              </li>
            ))}
          </ul>
        </Reveal>
      </Container>
    </section>
  )
}
