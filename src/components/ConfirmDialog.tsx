import { useRef } from 'react'
import { motion, useReducedMotion } from 'motion/react'

import { useFocusTrap } from '../lib/focusTrap'
import { dialogMotion } from '../lib/motion'
import { Button } from './Button'

// Accessible confirmation dialog for destructive actions. Traps focus,
// restores focus on close, and respects prefers-reduced-motion.
export function ConfirmDialog({
  title,
  text,
  confirmLabel,
  cancelLabel,
  busy = false,
  busyLabel,
  onConfirm,
  onCancel,
}: {
  title: string
  text: string
  confirmLabel: string
  cancelLabel: string
  busy?: boolean
  busyLabel?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const prefersReduced = useReducedMotion()

  useFocusTrap(
    true,
    panelRef,
    () => {
      if (!busy) onCancel()
    },
    cancelRef,
  )

  const anim = dialogMotion(prefersReduced)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto p-4">
      <div
        aria-hidden
        onClick={() => {
          if (!busy) onCancel()
        }}
        className="fixed inset-0 bg-black/75 backdrop-blur-sm"
      />
      <motion.section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-text"
        {...anim}
        className="relative z-10 w-full max-w-md rounded-[18px] border border-line-strong bg-panel p-5 shadow-[var(--shadow-dialog)] sm:p-6"
      >
        <h2 id="confirm-dialog-title" className="text-[17px] font-semibold tracking-[-0.015em] text-fg">
          {title}
        </h2>
        <p id="confirm-dialog-text" className="mt-2 text-[13px] leading-relaxed text-muted">
          {text}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button
            ref={cancelRef as React.RefObject<HTMLButtonElement>}
            variant="secondary"
            size="sm"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={onConfirm}
            loading={busy}
            loadingLabel={busyLabel ?? confirmLabel}
          >
            {confirmLabel}
          </Button>
        </div>
      </motion.section>
    </div>
  )
}
