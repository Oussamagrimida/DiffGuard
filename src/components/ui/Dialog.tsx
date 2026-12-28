import { X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useId, useRef, type ReactNode } from 'react'

import { cx } from '../../lib/cx'
import { useFocusTrap } from '../../lib/focusTrap'
import { dialogMotion } from '../../lib/motion'

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = 'max-w-lg',
  dismissible = true,
  className,
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  maxWidth?: string
  dismissible?: boolean
  className?: string
}) {
  const titleId = useId()
  const descId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const prefersReduced = useReducedMotion()

  useFocusTrap(open, panelRef, () => {
    if (dismissible) onClose()
  })

  const anim = dialogMotion(prefersReduced)

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4">
          <motion.div
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReduced ? 0.12 : 0.24 }}
            onClick={() => {
              if (dismissible) onClose()
            }}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
          />
          <motion.section
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={description ? descId : undefined}
            {...anim}
            className={cx(
              'relative z-10 w-full rounded-[18px] border border-line-strong bg-panel p-5 shadow-[var(--shadow-dialog)] sm:p-6',
              maxWidth,
              className,
            )}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[17px] font-semibold tracking-[-0.015em] text-fg">
                  {title}
                </h2>
                {description ? (
                  <p id={descId} className="mt-1 text-[13px] leading-relaxed text-muted">
                    {description}
                  </p>
                ) : null}
              </div>
              {dismissible ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close dialog"
                  className="-mr-1.5 -mt-1.5 inline-flex size-11 shrink-0 items-center justify-center rounded-[10px] text-muted transition-colors hover:bg-white/[0.06] hover:text-fg"
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            <div className="mt-4">{children}</div>
            {footer ? (
              <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
                {footer}
              </div>
            ) : null}
          </motion.section>
        </div>
      ) : null}
    </AnimatePresence>
  )
}
