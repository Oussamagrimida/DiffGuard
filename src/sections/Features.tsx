import { motion } from 'motion/react'
import type { ReactElement } from 'react'

import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { features } from '../content'
import { cx } from '../lib/cx'

const visuals: Record<string, () => ReactElement> = {
  findings: FindingsVisual,
  fixes: FixesVisual,
  verify: VerifyVisual,
  workflow: WorkflowVisual,
}

export function Features() {
  return (
    <section id="features" className="scroll-mt-24 py-20 sm:py-28">
      <Container>
        <SectionHeading eyebrow={features.eyebrow} title={features.title} description={features.description} />
        <div className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2">
          {features.items.map((item, i) => {
            const Visual = visuals[item.key]
            return (
              <Reveal key={item.key} delay={(i % 2) * 0.08}>
                <article className="depth group relative flex h-full min-h-[300px] flex-col overflow-hidden rounded-card bg-surface shadow-glow transition-colors duration-300 hover:[--depth-edge:rgb(255_236_224/0.22)]">
                  <div className="relative h-[180px] overflow-hidden">
                    <Visual />
                  </div>
                  <div className="border-t border-line px-6 py-4">
                    <h3 className="text-[16px] font-semibold tracking-tight">{item.title}</h3>
                    <p className="mt-1.5 text-[14px] leading-snug text-muted">{item.description}</p>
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

const severityClass: Record<string, string> = {
  high: 'bg-sev-high/15 text-sev-high',
  medium: 'bg-sev-medium/15 text-sev-medium',
  low: 'bg-sev-low/15 text-sev-low',
}

function FindingsVisual() {
  const rows = [
    { severity: 'High', tone: 'high', title: 'Unsafe SQL query with user input', where: 'src/users.ts:42', confidence: '0.92' },
    { severity: 'Medium', tone: 'medium', title: 'Missing rate limit on export', where: 'src/routes/export.ts:18', confidence: '0.78' },
    { severity: 'Low', tone: 'low', title: 'Unused import in exporter', where: 'src/export.ts:3', confidence: '0.95' },
  ]
  return (
    <div className="absolute inset-0 p-6 pb-0">
      <div className="depth relative flex h-[calc(100%+2px)] flex-col overflow-hidden rounded-t-[16px] bg-bg/50 p-4">
        <div className="flex items-center justify-between text-[11px] text-faint">
          <span className="font-mono">Findings</span>
          <span className="rounded-[6px] bg-white/[0.05] px-1.5 py-0.5">Illustrative example</span>
        </div>
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {rows.map((row) => (
            <li key={row.title} className="flex items-center gap-2.5 rounded-[10px] bg-surface-2/80 px-2.5 py-2">
              <span className={cx('shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10px] font-medium', severityClass[row.tone])}>
                {row.severity}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-fg/90">{row.title}</span>
              <span className="hidden shrink-0 font-mono text-[10px] text-faint sm:inline">{row.where}</span>
              <span className="shrink-0 text-[10px] text-faint">conf {row.confidence}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

const flow = [
  { label: 'Finding detected', color: '#ff4d6d' },
  { label: 'Attempt #1 proposed', color: '#ff7a45' },
  { label: 'Commit pushed', color: '#ffb547' },
  { label: 'Tests passed', color: '#63d68f' },
]

function FixesVisual() {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-5">
      <ol className="relative flex w-full max-w-[300px] flex-col gap-2">
        <svg aria-hidden className="absolute left-[17px] top-4 h-[calc(100%-32px)] w-px overflow-visible">
          <line x1="0.5" y1="0" x2="0.5" y2="100%" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" strokeDasharray="4 6" strokeLinecap="round" />
        </svg>
        {flow.map((step, i) => (
          <motion.li
            key={step.label}
            initial={{ opacity: 0, x: -8 }}
            whileInView={{ opacity: 1, x: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.1, duration: 0.4 }}
            className="depth relative flex h-8 items-center gap-3 rounded-[12px] bg-bg/60 pl-2.5 pr-3 text-[12px]"
          >
            <span className="round size-2.5 shrink-0 ring-4 ring-surface" style={{ background: step.color }} />
            {step.label}
          </motion.li>
        ))}
      </ol>
    </div>
  )
}

const checks = [
  { label: 'Patch created', value: 'Yes', tone: 'bg-accent/10 text-accent' },
  { label: 'Commit pushed', value: 'Yes', tone: 'bg-accent-2/10 text-accent-2' },
  { label: 'Tests passed', value: 'Exit 0', tone: 'bg-ok/10 text-ok' },
  { label: 'Independent verification', value: 'Passed', tone: 'bg-ok/10 text-ok' },
]

function VerifyVisual() {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-5">
      <ul className="flex w-full max-w-[320px] flex-col gap-2">
        {checks.map((check, i) => (
          <motion.li
            key={check.label}
            initial={{ opacity: 0, y: 6 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.08, duration: 0.35 }}
            className="depth relative flex h-8 items-center justify-between rounded-[12px] bg-bg/60 px-3 text-[12px]"
          >
            <span className="text-muted">{check.label}</span>
            <span className={cx('rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium', check.tone)}>{check.value}</span>
          </motion.li>
        ))}
      </ul>
    </div>
  )
}

const links = [
  { label: 'Repository', value: 'acme-org/api' },
  { label: 'Pull request', value: '#42 · Add export' },
  { label: 'Workflow run', value: '#9812 · success' },
  { label: 'Commit', value: '4f2c9a1' },
]

function WorkflowVisual() {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-6">
      <ul className="grid w-full max-w-[360px] grid-cols-2 gap-2">
        {links.map((link, i) => (
          <motion.li
            key={link.label}
            initial={{ opacity: 0, y: 6 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ delay: i * 0.08, duration: 0.35 }}
            className="depth relative rounded-[12px] bg-bg/60 px-3 py-2.5"
          >
            <p className="text-[10px] uppercase tracking-[0.06em] text-faint">{link.label}</p>
            <p className="mt-1 truncate font-mono text-[11px] text-fg/90">{link.value}</p>
          </motion.li>
        ))}
      </ul>
    </div>
  )
}
