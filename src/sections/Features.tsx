import { motion } from 'motion/react'
import type { ReactElement } from 'react'

import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { features } from '../content'
import { cx } from '../lib/cx'

const visuals: Record<string, () => ReactElement> = {
  review: ReviewVisual,
  autofix: AutofixVisual,
  verify: VerifyVisual,
  byok: ByokVisual,
}

export function Features() {
  return (
    <section id="features" className="scroll-mt-24 py-24 sm:py-32">
      <Container>
        <SectionHeading eyebrow={features.eyebrow} title={features.title} description={features.description} />
        <div className="mt-14 grid auto-rows-[320px] grid-cols-1 gap-4 md:grid-cols-3">
          {features.items.map((item, i) => {
            const Visual = visuals[item.key]
            return (
              <Reveal key={item.key} delay={(i % 3) * 0.08} className={cx(item.span === 2 && 'md:col-span-2')}>
                <article className="depth group relative flex h-full flex-col overflow-hidden rounded-card bg-surface shadow-glow transition-colors duration-300 hover:[--depth-edge:rgb(255_236_224/0.22)]">
                  <div className="relative flex-1 overflow-hidden">
                    <Visual />
                  </div>
                  {/* Fixed height so dividers line up across a row regardless of copy length. */}
                  <div className="relative h-[96px] border-t border-line px-6 pt-4">
                    <h3 className="text-[16px] font-semibold tracking-tight">{item.title}</h3>
                    <p className="mt-1 line-clamp-2 text-[14px] leading-snug text-muted">{item.description}</p>
                  </div>
                </article>
              </Reveal>
            )
          })}
        </div>
      </Container>
    </section>
  )
}

const diffRows = [
  { sign: '-', text: 'db.query(`SELECT * FROM users WHERE id = ${id}`)' },
  { sign: '+', text: 'await db.get("users", id)' },
  { sign: ' ', text: 'return user' },
]

function ReviewVisual() {
  return (
    <div className="absolute inset-0 p-6 pb-0">
      <div className="depth relative flex h-[calc(100%+2px)] flex-col overflow-hidden rounded-t-[16px] bg-bg/50 p-4">
        <div className="flex items-center justify-between text-[11px] text-faint">
          <span className="font-mono">src/users.ts</span>
          <span>Pull request #42</span>
        </div>
        <div className="mt-3 space-y-1 font-mono text-[10px] leading-5 sm:text-[11px]">
          {diffRows.map((row) => (
            <p
              key={row.text}
              className={cx(
                'truncate rounded-[6px] px-2',
                row.sign === '-' && 'bg-accent-3/[0.08] text-accent-3/90',
                row.sign === '+' && 'bg-accent-2/[0.08] text-fg/90',
                row.sign === ' ' && 'text-faint',
              )}
            >
              <span className="mr-2 inline-block w-2">{row.sign}</span>
              {row.text}
            </p>
          ))}
        </div>
        <div className="depth relative mt-auto flex items-center gap-3 rounded-[12px] bg-surface-2 p-3">
          <span className="shrink-0 rounded-[6px] bg-sev-high/15 px-1.5 py-0.5 text-[10px] font-medium text-sev-high">High</span>
          <div className="min-w-0">
            <p className="truncate text-[12px] font-medium">Unsafe SQL query with user input</p>
            <p className="mt-0.5 truncate text-[11px] text-muted">Confidence 0.92 · parameterise the query</p>
          </div>
        </div>
      </div>
    </div>
  )
}

const flow = [
  { label: 'Finding detected', color: '#ff4d6d' },
  { label: 'Attempt #1 proposed', color: '#ff7a45' },
  { label: 'Tests pass', color: '#ffb547' },
  { label: 'Verified', color: '#63d68f' },
]

function AutofixVisual() {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-5">
      <ol className="relative flex w-full max-w-[260px] flex-col gap-2.5">
        <svg aria-hidden className="absolute left-[17px] top-4 h-[calc(100%-32px)] w-px overflow-visible">
          <line x1="0.5" y1="0" x2="0.5" y2="100%" stroke="rgba(255,255,255,0.25)" strokeWidth="1.5" strokeDasharray="4 6" className="animate-dash" strokeLinecap="round" />
        </svg>
        {flow.map((step, i) => (
          <motion.li
            key={step.label}
            initial={{ opacity: 0, x: -8 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.15, duration: 0.5 }}
            className="depth relative flex h-8 items-center gap-3 rounded-[12px] bg-bg/60 pl-2.5 pr-3 text-[12px] backdrop-blur"
          >
            <span className="round size-2.5 shrink-0 ring-4 ring-surface" style={{ background: step.color, boxShadow: `0 0 16px ${step.color}66` }} />
            {step.label}
          </motion.li>
        ))}
      </ol>
    </div>
  )
}

const checks = [
  { label: 'Review', value: 'Completed', tone: 'bg-ok/10 text-ok' },
  { label: 'Fix attempt #1', value: 'Applied', tone: 'bg-accent/10 text-accent' },
  { label: 'Tests', value: 'Exit 0', tone: 'bg-ok/10 text-ok' },
  { label: 'Verification', value: 'Passed', tone: 'bg-ok/10 text-ok' },
]

function VerifyVisual() {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-5">
      <ul className="flex w-full max-w-[280px] flex-col gap-2">
        {checks.map((check, i) => (
          <motion.li
            key={check.label}
            initial={{ opacity: 0, y: 6 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1, duration: 0.4 }}
            className="depth relative flex h-9 items-center justify-between rounded-[12px] bg-bg/60 px-3 text-[12px]"
          >
            <span className="text-muted">{check.label}</span>
            <span className={cx('rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium', check.tone)}>{check.value}</span>
          </motion.li>
        ))}
      </ul>
    </div>
  )
}

const pipeline = ['Pull request', 'GitHub Actions', 'Your AI provider', 'DiffGuard']

function ByokVisual() {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {pipeline.map((step, i) => (
          <div key={step} className="flex items-center gap-2">
            <motion.span
              initial={{ opacity: 0, y: 6 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.1, duration: 0.4 }}
              className={cx(
                'depth relative inline-flex h-9 items-center rounded-[12px] px-3.5 text-[12px]',
                step === 'Your AI provider' ? 'bg-accent/10 text-accent [--depth-edge:rgb(255_122_69/0.4)]' : 'bg-bg/60 text-fg/90',
              )}
            >
              {step}
            </motion.span>
            {i < pipeline.length - 1 && <span className="text-faint">→</span>}
          </div>
        ))}
      </div>
      <p className="depth relative inline-flex items-center gap-2 rounded-[10px] bg-white/[0.03] px-3 py-1.5 text-[11px] text-muted">
        <span className="round size-1.5 bg-ok" />
        The key stays in your repository secrets. DiffGuard stores only the secret status.
      </p>
    </div>
  )
}
