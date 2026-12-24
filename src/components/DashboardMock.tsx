import { motion } from 'motion/react'
import { AlertTriangle, Folder, GitPullRequest, Key, LayoutDashboard, Settings, ShieldCheck, Users, Wrench } from 'lucide-react'

import { LogoMark } from './Logo'
import { cx } from '../lib/cx'

const navItems = [
  { icon: LayoutDashboard, label: 'Overview' },
  { icon: Folder, label: 'Repositories' },
  { icon: GitPullRequest, label: 'Pull requests', active: true },
  { icon: AlertTriangle, label: 'Findings', count: 3 },
  { icon: Wrench, label: 'Auto-Fix', count: 1 },
  { icon: ShieldCheck, label: 'Verification' },
  { icon: Key, label: 'AI providers' },
  { icon: Users, label: 'Team' },
  { icon: Settings, label: 'Settings' },
]

const kpis = [
  { label: 'Findings', value: '3', note: '1 high', tone: 'text-sev-high' },
  { label: 'Fix attempts', value: '1', note: 'proposed', tone: 'text-accent' },
  { label: 'Verified fixes', value: '1', note: 'tests pass', tone: 'text-ok' },
  { label: 'AI provider', value: 'BYOK', note: 'key in secrets', tone: 'text-muted' },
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

const checks = [
  { label: 'Command', value: 'bun test', cls: 'text-fg/90 font-mono' },
  { label: 'Exit status', value: '0', cls: 'text-ok' },
  { label: 'Evidence', value: '24 passed, 0 failed', cls: 'text-muted' },
  { label: 'Independent verification', value: 'Passed', cls: 'text-ok' },
]

export function Monogram({ initials, hue, className }: { initials: string; hue: number; className?: string }) {
  return (
    <span
      className={cx('round grid size-6 shrink-0 place-items-center text-[10px] font-semibold text-white', className)}
      style={{
        background: `linear-gradient(135deg, hsl(${hue} 70% 62%), hsl(${hue + 40} 70% 48%))`,
      }}
    >
      {initials}
    </span>
  )
}

export function DashboardMock() {
  return (
    <div className="depth relative flex aspect-[16/10] w-full overflow-hidden rounded-window bg-surface text-left shadow-glow sm:aspect-[16/9]">
      {/* Sidebar */}
      <aside className="hidden w-[200px] shrink-0 flex-col border-r border-line bg-bg/60 p-3 sm:flex">
        <div className="flex items-center gap-2 px-1.5 py-1">
          <LogoMark className="size-6 rounded-[8px]" />
          <span className="text-[12px] font-semibold">DiffGuard</span>
        </div>
        <ul className="mt-4 flex flex-col gap-0.5">
          {navItems.map(({ icon: Icon, label, count, active }) => (
            <li
              key={label}
              className={cx(
                'flex h-8 items-center gap-2 rounded-[10px] px-2 text-[12px]',
                active ? 'bg-white/[0.07] text-fg' : 'text-muted',
              )}
            >
              <Icon className="size-3.5" />
              <span className="flex-1">{label}</span>
              {count && <span className="rounded-[6px] bg-accent/20 px-1.5 text-[10px] text-accent">{count}</span>}
            </li>
          ))}
        </ul>
        <div className="mt-auto border-t border-line px-1.5 pt-3">
          <p className="text-[10px] text-faint">Workspace</p>
          <p className="mt-0.5 text-[11px] font-medium text-muted">acme / backend</p>
        </div>
      </aside>

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 items-center justify-between gap-3 border-b border-line px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[13px] font-medium">Add invoice export endpoint</span>
            <span className="shrink-0 text-[12px] text-faint">#42</span>
          </div>
          <span className="shrink-0 rounded-[8px] bg-accent-2/15 px-2 py-0.5 text-[11px] text-accent-2">Reviewed</span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            {kpis.map((kpi, i) => (
              <motion.div
                key={kpi.label}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.5 + i * 0.08, duration: 0.5 }}
                className="depth relative rounded-[14px] bg-white/[0.02] p-3"
              >
                <p className="text-[10px] text-muted sm:text-[11px]">{kpi.label}</p>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-[18px] font-semibold tracking-tight sm:text-[20px]">{kpi.value}</span>
                  <span className={cx('hidden text-[10px] sm:inline', kpi.tone)}>{kpi.note}</span>
                </div>
              </motion.div>
            ))}
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-3">
            <div className="depth relative col-span-1 flex min-h-0 flex-col rounded-[14px] bg-white/[0.02] p-3 md:col-span-2">
              <div className="flex items-center justify-between">
                <p className="text-[12px] font-medium">Findings</p>
                <span className="text-[10px] text-faint">Pull request #42</span>
              </div>
              <ul className="mt-2 flex min-h-0 flex-col gap-1.5 overflow-hidden">
                {findings.map((finding, i) => (
                  <motion.li
                    key={finding.title}
                    initial={{ opacity: 0, x: 8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: 0.7 + i * 0.1, duration: 0.45 }}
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

            <div className="depth relative col-span-1 flex min-h-0 flex-col rounded-[14px] bg-white/[0.02] p-3">
              <div className="flex items-center justify-between">
                <p className="text-[12px] font-medium">Verification</p>
                <span className="text-[10px] text-faint">Attempt #1</span>
              </div>
              <ul className="mt-2 flex flex-col gap-2">
                {checks.map((check) => (
                  <li key={check.label}>
                    <p className="text-[10px] text-faint">{check.label}</p>
                    <p className={cx('mt-0.5 truncate text-[11px]', check.cls)}>{check.value}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-auto pt-2 text-[10px] leading-snug text-faint">
                A proposed patch is not a fix until verification passes.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
