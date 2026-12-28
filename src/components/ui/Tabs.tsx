import { motion, useReducedMotion } from 'motion/react'
import { useId, type KeyboardEvent } from 'react'

import { cx } from '../../lib/cx'
import { SPRING } from '../../lib/motion'

export type TabItem<T extends string = string> = {
  value: T
  label: string
  count?: number
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel = 'Filter options',
  className,
}: {
  items: TabItem<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel?: string
  className?: string
}) {
  const id = useId()
  const prefersReduced = useReducedMotion()

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const idx = items.findIndex((item) => item.value === value)
    if (idx === -1) return
    let next = idx
    if (event.key === 'ArrowRight') next = (idx + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (idx - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else return

    event.preventDefault()
    onChange(items[next].value)
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons[next]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cx(
        'inline-flex max-w-full flex-wrap items-center gap-1 rounded-[12px] border border-line bg-inset p-1',
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.value === value
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.value)}
            className={cx(
              'relative inline-flex min-h-9 items-center gap-1.5 rounded-[9px] px-3 py-1.5 text-[13px] font-medium transition-colors duration-[120ms] touch-manipulation',
              selected ? 'text-fg' : 'text-muted hover:text-fg',
            )}
          >
            {selected ? (
              prefersReduced ? (
                <span
                  aria-hidden
                  className="absolute inset-0 rounded-[9px] border border-line-strong bg-panel-subtle"
                />
              ) : (
                <motion.span
                  layoutId={`tab-pill-${id}`}
                  aria-hidden
                  transition={SPRING.layout}
                  className="absolute inset-0 rounded-[9px] border border-line-strong bg-panel-subtle"
                />
              )
            ) : null}
            <span className="relative z-10">{item.label}</span>
            {typeof item.count === 'number' ? (
              <span
                className={cx(
                  'relative z-10 rounded-[6px] px-1.5 py-0.5 text-[12px] tabular-nums',
                  selected ? 'bg-white/[0.08] text-fg' : 'bg-white/[0.04] text-faint',
                )}
              >
                {item.count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
