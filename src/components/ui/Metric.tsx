import type { ReactNode } from 'react'

import { cx } from '../../lib/cx'

export function Metric({
  label,
  value,
  hint,
  icon,
  className,
}: {
  label: string
  value: string | number
  hint?: string
  icon?: ReactNode
  className?: string
}) {
  return (
    <div className={cx('flex flex-col justify-between gap-2 px-4 py-3.5 sm:px-5 sm:py-4', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-muted">{label}</span>
        {icon ? <span className="text-faint [&_svg]:size-4" aria-hidden>{icon}</span> : null}
      </div>
      <div>
        <p className="text-[24px] font-semibold tracking-[-0.02em] text-fg tabular-nums sm:text-[26px]">
          {value}
        </p>
        {hint ? <p className="mt-0.5 text-[12px] text-faint">{hint}</p> : null}
      </div>
    </div>
  )
}

export function MetricStrip({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div
      className={cx(
        'grid grid-cols-2 divide-x divide-y divide-line overflow-hidden rounded-[14px] border border-line bg-panel lg:grid-cols-4 lg:divide-y-0',
        className,
      )}
    >
      {children}
    </div>
  )
}
