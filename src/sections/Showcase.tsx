import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'

import { Container } from '../components/Container'
import { Reveal } from '../components/Reveal'
import { SectionHeading } from '../components/SectionHeading'
import { showcase } from '../content'
import { cx } from '../lib/cx'

export function Showcase() {
  const [active, setActive] = useState(showcase.tabs[0].key)
  return (
    <section className="border-t border-line py-24 sm:py-32">
      <Container>
        <SectionHeading eyebrow={showcase.eyebrow} title={showcase.title} align="left" />
        <div className="mt-12 grid gap-8 lg:grid-cols-[320px_1fr] lg:gap-12">
          <Reveal>
            <ul className="flex flex-col gap-1">
              {showcase.tabs.map((tab) => {
                const isActive = tab.key === active
                return (
                  <li key={tab.key}>
                    <button
                      type="button"
                      onClick={() => setActive(tab.key)}
                      aria-pressed={isActive}
                      className={cx(
                        'relative w-full rounded-card-sm px-5 py-4 text-left transition-colors',
                        isActive ? 'bg-surface' : 'hover:bg-white/[0.03]',
                      )}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="showcase-active"
                          className="depth absolute inset-0 rounded-card-sm"
                          transition={{ type: 'spring', stiffness: 400, damping: 36 }}
                        />
                      )}
                      <span className={cx('relative block text-[16px] font-semibold', isActive ? 'text-fg' : 'text-muted')}>
                        {tab.title}
                      </span>
                      <span className="relative mt-1 block text-[14px] leading-relaxed text-muted">{tab.description}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </Reveal>

          <Reveal delay={0.1}>
            <div className="depth relative aspect-[16/10] overflow-hidden rounded-card bg-surface shadow-glow">
              <AnimatePresence mode="wait">
                <motion.div
                  key={active}
                  initial={{ opacity: 0, y: 12, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.99 }}
                  transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-0 flex flex-col p-5 sm:p-7"
                >
                  <p className="mb-3 shrink-0 text-right text-[11px] text-faint">{showcase.exampleLabel}</p>
                  <div className="min-h-0 flex-1">
                    {active === 'findings' && <FindingsPanel />}
                    {active === 'fixes' && <FixesPanel />}
                    {active === 'verification' && <VerificationPanel />}
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
          </Reveal>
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

const findings = [
  {
    severity: 'High',
    tone: 'high',
    title: 'Unsafe SQL query with user input',
    where: 'src/users.ts:42',
    confidence: '0.92',
    explanation: 'Request input is joined into a SQL string. A crafted id can read rows from other accounts.',
    impact: 'Account data can leak through the export endpoint.',
    remediation: 'Use the ORM helper or a parameterised query.',
  },
  {
    severity: 'Medium',
    tone: 'medium',
    title: 'Missing rate limit on export',
    where: 'src/routes/export.ts:18',
    confidence: '0.78',
  },
  {
    severity: 'Low',
    tone: 'low',
    title: 'Unused import in exporter',
    where: 'src/export.ts:3',
    confidence: '0.95',
  },
]

function FindingsPanel() {
  const [first, ...rest] = findings
  return (
    <div className="flex h-full flex-col gap-2.5">
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        className="depth relative rounded-card-sm bg-white/[0.03] p-4 sm:p-5"
      >
        <div className="flex items-center gap-2.5">
          <span className={cx('shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-medium', severityClass[first.tone])}>
            {first.severity}
          </span>
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{first.title}</span>
          <span className="hidden shrink-0 font-mono text-[11px] text-faint sm:inline">{first.where}</span>
        </div>
        <p className="mt-2.5 text-[13px] leading-relaxed text-muted">{first.explanation}</p>
        <dl className="mt-3 grid gap-2 border-t border-line pt-3 text-[12px] sm:grid-cols-2">
          <div>
            <dt className="text-faint">Impact</dt>
            <dd className="mt-0.5 leading-snug text-fg/90">{first.impact}</dd>
          </div>
          <div>
            <dt className="text-faint">Remediation</dt>
            <dd className="mt-0.5 leading-snug text-fg/90">{first.remediation}</dd>
          </div>
        </dl>
        <p className="mt-3 text-[11px] text-faint">Confidence {first.confidence}</p>
      </motion.div>

      {rest.map((finding, i) => (
        <motion.div
          key={finding.title}
          initial={{ opacity: 0, x: 8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.1 + i * 0.08 }}
          className="depth relative flex items-center gap-2.5 rounded-[14px] bg-white/[0.02] px-4 py-3"
        >
          <span className={cx('shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-medium', severityClass[finding.tone])}>
            {finding.severity}
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px]">{finding.title}</span>
          <span className="hidden shrink-0 font-mono text-[11px] text-faint sm:inline">{finding.where}</span>
          <span className="shrink-0 text-[11px] text-faint">Confidence {finding.confidence}</span>
        </motion.div>
      ))}
    </div>
  )
}

const attempts = [
  {
    title: 'Attempt #1',
    commit: '4f2c9a1',
    files: ['src/users.ts'],
    fix: { label: 'Applied', tone: 'bg-accent/10 text-accent' },
    tests: { label: 'Exit 0', tone: 'bg-ok/10 text-ok' },
    verification: { label: 'Passed', tone: 'bg-ok/10 text-ok' },
  },
  {
    title: 'Attempt #2',
    commit: 'not committed',
    files: ['src/routes/export.ts'],
    fix: { label: 'Proposed', tone: 'bg-accent/10 text-accent' },
    tests: { label: 'Not run', tone: 'bg-white/[0.06] text-muted' },
    verification: { label: 'Pending', tone: 'bg-sev-medium/10 text-sev-medium' },
  },
]

function FixesPanel() {
  return (
    <div className="flex h-full flex-col gap-2.5">
      {attempts.map((attempt, i) => (
        <motion.div
          key={attempt.title}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: i * 0.08 }}
          className="depth relative flex-1 rounded-card-sm bg-white/[0.03] p-4 sm:p-5"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[14px] font-medium">{attempt.title}</span>
            <span className="font-mono text-[11px] text-faint">{attempt.commit}</span>
          </div>
          <p className="mt-2 text-[12px] text-muted">
            Changed files: <span className="font-mono text-fg/90">{attempt.files.join(', ')}</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {[
              ['Fix', attempt.fix],
              ['Tests', attempt.tests],
              ['Verification', attempt.verification],
            ].map(([label, state]) => {
              const s = state as { label: string; tone: string }
              return (
                <span key={label as string} className="inline-flex items-center gap-2 rounded-[8px] bg-bg/50 px-2.5 py-1 text-[11px]">
                  <span className="text-faint">{label as string}</span>
                  <span className={cx('rounded-[6px] px-1.5 py-0.5 font-medium', s.tone)}>{s.label}</span>
                </span>
              )
            })}
          </div>
          {i === 1 && (
            <p className="mt-3 text-[11px] leading-snug text-faint">
              A proposed patch is not a fix. Verification is pending for this attempt.
            </p>
          )}
        </motion.div>
      ))}
    </div>
  )
}

const testRows = [
  { command: 'bun test', exit: 'Exit 0', evidence: '24 passed, 0 failed' },
  { command: 'bun run typecheck', exit: 'Exit 0', evidence: 'No type errors' },
]

function VerificationPanel() {
  return (
    <div className="flex h-full flex-col gap-2.5">
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="depth relative flex-1 rounded-card-sm bg-white/[0.03] p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <span className="text-[14px] font-medium">Attempt #1 · tests</span>
          <span className="font-mono text-[11px] text-faint">4f2c9a1</span>
        </div>
        <ul className="mt-3 flex flex-col gap-2">
          {testRows.map((row) => (
            <li key={row.command} className="depth relative flex items-center gap-3 rounded-[12px] bg-bg/50 px-3 py-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{row.command}</span>
              <span className="hidden text-[11px] text-muted sm:inline">{row.evidence}</span>
              <span className="shrink-0 rounded-[6px] bg-ok/10 px-1.5 py-0.5 text-[11px] font-medium text-ok">{row.exit}</span>
            </li>
          ))}
        </ul>
      </motion.div>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="depth relative rounded-card-sm bg-white/[0.03] p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-3">
          <span className="text-[14px] font-medium">Independent verification</span>
          <span className="shrink-0 rounded-[6px] bg-ok/10 px-2 py-0.5 text-[11px] font-medium text-ok">Passed</span>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-muted">
          The reviewer checked the fix commit against the finding. Only files linked to the finding changed.
        </p>
      </motion.div>
    </div>
  )
}
