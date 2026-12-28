import type { ReactNode } from 'react'

import { cx } from '../../lib/cx'

export function Table({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cx('overflow-x-auto rounded-[14px] border border-line bg-panel', className)}>
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  )
}

export function TableHead({ children }: { children: ReactNode }) {
  return (
    <thead className="border-b border-line bg-panel-subtle/70 text-[12px] font-medium text-muted">
      {children}
    </thead>
  )
}

export function TableRow({
  children,
  onClick,
  className,
}: {
  children: ReactNode
  onClick?: () => void
  className?: string
}) {
  return (
    <tr
      onClick={onClick}
      className={cx(
        'border-b border-border-subtle last:border-b-0 transition-colors duration-[120ms]',
        onClick && 'cursor-pointer hover:bg-white/[0.03]',
        className,
      )}
    >
      {children}
    </tr>
  )
}
