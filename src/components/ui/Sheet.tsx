import { X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useId, useRef, type ReactNode } from 'react'

import { cx } from '../../lib/cx'
import { useFocusTrap } from '../../lib/focusTrap'
import { sheetMotion } from '../../lib/motion'

export function Sheet({
  open,
  onClose,
  title,
  description,
  side = 'bottom',
  children,
  className,
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  side?: 'bottom' | 'left' | 'right'
  children: ReactNode
  className?: string
}) {
  const titleId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const prefersReduced = useReducedMotion()

  useFocusTrap(open, panelRef, onClose)

  const anim = sheetMotion(prefersReduced, side)
  const positionClass =
    side === 'bottom'
      ? 'inset-x-0 bottom-0 max-h-[88dvh] rounded-t-[20px] border-t pb-[calc(1.25rem+env(safe-area-inset-bottom))]'
      : side === 'left'
        ? 'inset-y-0 left-0 w-full max-w-sm border-r'
        : 'inset-y-0 right-0 w-full max-w-md border-l'

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50">
          <motion.div
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReduced ? 0.12 : 0.24 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
          />
          <motion.section
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            {...anim}
            className={cx(
              'fixed z-10 flex flex-col overflow-y-auto border-line-strong bg-panel p-5 shadow-[var(--shadow-dialog)]',
              positionClass,
              className,
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[16px] font-semibold tracking-[-0.015em] text-fg">
                  {title}
                </h2>
                {description ? (
                  <p className="mt-0.5 text-[13px] text-muted">{description}</p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close panel"
                className="-mr-1.5 -mt-1.5 inline-flex size-11 shrink-0 items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="mt-4 flex-1">{children}</div>
          </motion.section>
        </div>
      ) : null}
    </AnimatePresence>
  )
}
