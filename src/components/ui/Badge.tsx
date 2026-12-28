import type { ReactNode } from 'react'

import { cx } from '../../lib/cx'
import type { StatusTone } from '../../lib/status'

const toneClasses: Record<StatusTone, string> = {
  neutral: 'border-white/10 bg-white/[0.04] text-muted',
  success: 'border-ok/25 bg-ok/10 text-ok',
  warning: 'border-warning/25 bg-warning/10 text-warning',
  danger: 'border-danger/25 bg-danger/10 text-danger',
  info: 'border-info/25 bg-info/10 text-info',
  accent: 'border-accent/30 bg-accent/12 text-accent',
}

const dotClasses: Record<StatusTone, string> = {
  neutral: 'bg-muted',
  success: 'bg-ok',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  accent: 'bg-accent',
}

export function Badge({
  tone = 'neutral',
  dot = false,
  icon,
  children,
  className,
}: {
  tone?: StatusTone
  dot?: boolean
  icon?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-0.5 text-[12px] font-medium leading-[1.4] whitespace-nowrap',
        toneClasses[tone],
        className,
      )}
    >
      {dot ? <span className={cx('round size-1.5 shrink-0 rounded-full', dotClasses[tone])} aria-hidden /> : null}
      {icon ? <span className="shrink-0 [&_svg]:size-3.5" aria-hidden>{icon}</span> : null}
      {children}
    </span>
  )
}
