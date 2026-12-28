import type { ReactNode } from 'react'

import { cx } from '../../lib/cx'

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cx('animate-shimmer rounded-[10px] bg-white/[0.06]', className)}
    />
  )
}

export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-5" role="status" aria-label="Loading content">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <Skeleton key={idx} className="h-24 rounded-[14px]" />
        ))}
      </div>
      <div className="rounded-[14px] border border-line bg-panel p-5 space-y-3">
        <Skeleton className="h-5 w-40" />
        {Array.from({ length: rows }).map((_, idx) => (
          <Skeleton key={idx} className="h-12 w-full rounded-[10px]" />
        ))}
      </div>
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode
  title: string
  description: string
  action?: ReactNode
  className?: string
}) {
  return (
    <div
      className={cx(
        'flex flex-col items-center justify-center rounded-[14px] border border-dashed border-line-strong bg-panel/60 px-6 py-12 text-center',
        className,
      )}
    >
      {icon ? (
        <div
          className="mb-3 flex size-11 items-center justify-center rounded-[12px] border border-line bg-panel-subtle text-muted [&_svg]:size-5"
          aria-hidden
        >
          {icon}
        </div>
      ) : null}
      <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
      <p className="mt-1.5 max-w-md text-[13px] leading-relaxed text-muted">{description}</p>
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  )
}
