import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

import { cx } from '../../lib/cx'
import { toastMotion } from '../../lib/motion'

export type ToastTone = 'success' | 'danger' | 'info'

export type ToastItem = {
  id: number
  title: string
  description?: string
  tone: ToastTone
}

type ToastContextValue = {
  toast: (opts: { title: string; description?: string; tone?: ToastTone }) => void
}

const ToastContext = createContext<ToastContextValue>({
  toast: () => {},
})

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const prefersReduced = useReducedMotion()
  const anim = toastMotion(prefersReduced)

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback(
    ({ title, description, tone = 'info' }: { title: string; description?: string; tone?: ToastTone }) => {
      const id = Date.now() + Math.floor(Math.random() * 1000)
      setItems((prev) => [...prev.slice(-3), { id, title, description, tone }])
      window.setTimeout(() => dismiss(id), 4000)
    },
    [dismiss],
  )

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="pointer-events-none fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 flex flex-col gap-2 sm:inset-x-auto sm:right-5 sm:top-5 sm:bottom-auto sm:w-[360px]"
      >
        <AnimatePresence initial={false}>
          {items.map((item) => {
            const Icon =
              item.tone === 'success' ? CheckCircle2 : item.tone === 'danger' ? AlertCircle : Info
            const iconColor =
              item.tone === 'success' ? 'text-ok' : item.tone === 'danger' ? 'text-danger' : 'text-info'
            return (
              <motion.div
                key={item.id}
                layout={!prefersReduced}
                {...anim}
                className={cx(
                  'pointer-events-auto flex items-start gap-3 rounded-[14px] border border-line-strong bg-panel-subtle p-3.5 shadow-[var(--shadow-popover)]',
                )}
              >
                <Icon className={cx('mt-0.5 size-4 shrink-0', iconColor)} aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-fg">{item.title}</p>
                  {item.description ? (
                    <p className="mt-0.5 text-[12px] text-muted">{item.description}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  aria-label="Dismiss notification"
                  className="-mr-1 -mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-faint transition-colors hover:bg-white/[0.06] hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  )
}
