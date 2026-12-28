import { motion, useReducedMotion } from 'motion/react'
import { AlertTriangle, Folder, GitPullRequest, LayoutDashboard, Settings, ShieldCheck, Wrench } from 'lucide-react'

import { LogoMark } from './Logo'
import { cx } from '../lib/cx'

const navItems = [
  { icon: LayoutDashboard, label: 'Overview' },
  { icon: Folder, label: 'Repositories' },
  { icon: GitPullRequest, label: 'Reviews', active: true },
  { icon: Wrench, label: 'Auto-Fix' },
  { icon: ShieldCheck, label: 'Verification' },
  { icon: Settings, label: 'Settings' },
]

const findings = [
  { severity: 'High', tone: 'high', title: 'Unsafe SQL query with user input', where: 'src/users.ts:42', confidence: '0.92' },
  { severity: 'Medium', tone: 'medium', title: 'Missing rate limit on export', where: 'src/routes/export.ts:18', confidence: '0.78' },
  { severity: 'Low', tone: 'low', title: 'Unused import in exporter', where: 'src/export.ts:3', confidence: '0.95' },
]

const severityClass: Record<string, string> = {
  high: 'bg-sev-high/15 text-sev-high',
  medium: 'bg-sev-medium/15 text-sev-medium',
  low: 'bg-sev-low/15 text-sev-low',
}

const attemptSteps = [
  { label: 'Attempt #1 proposed', tone: 'text-accent' },
  { label: 'Commit pushed', tone: 'text-accent-2' },
  { label: 'Tests passed · exit 0', tone: 'text-ok' },
]

const checks = [
  { label: 'Patch created', value: 'Yes', tone: 'text-accent' },
  { label: 'Commit pushed', value: 'Yes', tone: 'text-accent-2' },
  { label: 'Tests passed', value: 'Exit 0', tone: 'text-ok' },
  { label: 'Independent verification', value: 'Passed', tone: 'text-ok' },
]

// Faithful product-interface composition for the hero. The page labels it as
// an illustrative example; it is not live customer data.
export function DashboardMock() {
  const reduceMotion = useReducedMotion()
  const rise = (delay: number) => ({
    initial: reduceMotion ? false : { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: { delay, duration: 0.4 },
  })

  return (
    <div className="depth relative flex aspect-[16/11] w-full overflow-hidden rounded-window bg-surface text-left shadow-glow sm:aspect-[16/9]">
      <aside className="hidden w-[190px] shrink-0 flex-col border-r border-line bg-bg/60 p-3 sm:flex">
        <div className="flex items-center gap-2 px-1.5 py-1">
          <LogoMark className="size-6 rounded-[8px]" />
          <span className="text-[12px] font-semibold">DiffGuard</span>
        </div>
        <ul className="mt-4 flex flex-col gap-0.5">
          {navItems.map(({ icon: Icon, label, active }) => (
            <li
              key={label}
              className={cx(
                'flex h-8 items-center gap-2 rounded-[10px] px-2 text-[12px] transition-colors',
                active ? 'bg-white/[0.07] text-fg' : 'text-muted',
              )}
            >
              <Icon className="size-3.5" />
              <span className="flex-1">{label}</span>
            </li>
          ))}
        </ul>
        <div className="mt-auto border-t border-line px-1.5 pt-3">
          <p className="text-[12px] text-faint">Workspace</p>
          <p className="mt-0.5 truncate text-[12px] font-medium text-muted">acme / backend</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 items-center justify-between gap-3 border-b border-line px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium">Add invoice export endpoint</span>
            <span className="shrink-0 text-[12px] text-faint">#42</span>
          </div>
          <span className="shrink-0 rounded-[8px] bg-ok/10 px-2 py-0.5 text-[12px] text-ok">Completed</span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="depth relative flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[12px] bg-white/[0.02] px-3 py-2 text-[12px] text-muted">
            <span className="font-mono text-fg/80">acme-org/api</span>
            <span>head 4f2c9a1</span>
            <span>3 findings</span>
            <span>workflow run #9812 · success</span>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-3">
            <div className="depth relative col-span-1 flex min-h-0 flex-col rounded-[14px] bg-white/[0.02] p-3 md:col-span-2">
              <div className="flex items-center justify-between">
                <p className="text-[12px] font-medium">Findings</p>
                <span className="text-[10px] text-faint">Grouped by severity</span>
              </div>
              <ul className="mt-2 flex min-h-0 flex-col gap-1.5 overflow-hidden">
                {findings.map((finding, i) => (
                  <motion.li
                    key={finding.title}
                    {...rise(0.45 + i * 0.08)}
                    className="depth relative flex items-center gap-2.5 rounded-[12px] bg-white/[0.02] px-2.5 py-2"
                  >
                    <span className={cx('shrink-0 rounded-[6px] px-1.5 py-0.5 text-[10px] font-medium', severityClass[finding.tone])}>
                      {finding.severity}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] text-fg/90">{finding.title}</span>
                    <span className="hidden shrink-0 font-mono text-[10px] text-faint lg:inline">{finding.where}</span>
                    <span className="shrink-0 text-[10px] text-faint">conf {finding.confidence}</span>
                  </motion.li>
                ))}
              </ul>
            </div>

            <div className="flex min-h-0 flex-col gap-3">
              <motion.div
                {...rise(0.35)}
                className="depth relative flex min-h-0 flex-1 flex-col rounded-[14px] bg-white/[0.02] p-3"
              >
                <div className="flex items-center justify-between">
                  <p className="text-[12px] font-medium">Auto-Fix</p>
                  <span className="text-[10px] text-faint">Attempt #1</span>
                </div>
                <ol className="mt-2 flex flex-col gap-1.5">
                  {attemptSteps.map((step) => (
                    <li key={step.label} className="flex items-center gap-2 text-[10px]">
                      <span className="round size-1.5 rounded-full bg-current opacity-70" aria-hidden />
                      <span className={step.tone}>{step.label}</span>
                    </li>
                  ))}
                </ol>
              </motion.div>

              <motion.div
                {...rise(0.55)}
                className="depth relative flex min-h-0 flex-1 flex-col rounded-[14px] bg-white/[0.02] p-3"
              >
                <div className="flex items-center justify-between">
                  <p className="text-[12px] font-medium">Verification</p>
                  <span className="rounded-[6px] bg-ok/10 px-1.5 py-0.5 text-[10px] text-ok">Passed</span>
                </div>
                <ul className="mt-2 flex flex-col gap-1">
                  {checks.map((check) => (
                    <li key={check.label} className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="truncate text-faint">{check.label}</span>
                      <span className={cx('shrink-0', check.tone)}>{check.value}</span>
                    </li>
                  ))}
                </ul>
              </motion.div>
            </div>
          </div>
          <p className="flex items-center gap-1.5 text-[10px] text-faint">
            <AlertTriangle className="size-3" aria-hidden />
            A proposed patch is not a fix until independent verification passes.
          </p>
        </div>
      </div>
    </div>
  )
}
