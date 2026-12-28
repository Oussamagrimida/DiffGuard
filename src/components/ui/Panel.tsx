import type { ComponentPropsWithoutRef, ReactNode } from 'react'

import { cx } from '../../lib/cx'

type PanelTone = 'default' | 'subtle' | 'inset'

const tones: Record<PanelTone, string> = {
  default: 'border border-line bg-panel',
  subtle: 'border border-border-subtle bg-panel-subtle',
  inset: 'border border-border-subtle bg-inset',
}

export function Panel({
  tone = 'default',
  padding = 'md',
  className,
  children,
  ...rest
}: {
  tone?: PanelTone
  padding?: 'none' | 'sm' | 'md' | 'lg'
  className?: string
  children: ReactNode
} & ComponentPropsWithoutRef<'section'>) {
  const paddings = {
    none: '',
    sm: 'p-4',
    md: 'p-5 sm:p-6',
    lg: 'p-6 sm:p-7',
  }

  return (
    <section
      className={cx('rounded-[14px]', tones[tone], paddings[padding], className)}
      {...rest}
    >
      {children}
    </section>
  )
}

export function PanelHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string
  description?: string
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cx('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-fg">{title}</h2>
        {description ? (
          <p className="mt-1 text-[13px] leading-relaxed text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}
