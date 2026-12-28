import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { cx } from '../../lib/cx'

export type BannerTone = 'info' | 'success' | 'warning' | 'danger' | 'neutral'

const toneStyles: Record<BannerTone, string> = {
  info: 'border-info/25 bg-info/8 text-fg',
  success: 'border-ok/25 bg-ok/8 text-fg',
  warning: 'border-warning/30 bg-warning/10 text-fg',
  danger: 'border-danger/30 bg-danger/10 text-fg',
  neutral: 'border-line bg-panel-subtle text-fg',
}

const iconStyles: Record<BannerTone, string> = {
  info: 'text-info',
  success: 'text-ok',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-muted',
}

const toneIcons = {
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  danger: AlertCircle,
  neutral: Info,
}

export function Banner({
  tone = 'info',
  title,
  children,
  actions,
  className,
  role,
}: {
  tone?: BannerTone
  title?: string
  children?: ReactNode
  actions?: ReactNode
  className?: string
  role?: 'alert' | 'status'
}) {
  const Icon = toneIcons[tone]
  const resolvedRole = role ?? (tone === 'danger' || tone === 'warning' ? 'alert' : 'status')

  return (
    <div
      role={resolvedRole}
      className={cx(
        'flex flex-col gap-3 rounded-[12px] border px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between',
        toneStyles[tone],
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <Icon className={cx('mt-0.5 size-4 shrink-0', iconStyles[tone])} aria-hidden />
        <div className="min-w-0 text-[13px] leading-relaxed">
          {title ? <p className="font-medium text-fg">{title}</p> : null}
          {children ? <div className={cx('text-muted', title && 'mt-0.5')}>{children}</div> : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2 pl-7 sm:pl-0">{actions}</div> : null}
    </div>
  )
}
