import { Check } from 'lucide-react'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'

import { cx } from '../../lib/cx'

const controlBase =
  'w-full rounded-[10px] border border-line bg-inset text-[14px] text-fg placeholder:text-faint transition-[border-color,background-color,box-shadow] duration-[120ms] hover:border-line-strong focus:border-accent/65 focus:bg-panel focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-50'

export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: string
  htmlFor?: string
  hint?: string
  error?: string
  required?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-fg">
        {label}
        {required ? <span className="ml-1 text-accent" aria-hidden>*</span> : null}
      </label>
      {children}
      {error ? (
        <p className="text-[12px] text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[12px] text-faint">{hint}</p>
      ) : null}
    </div>
  )
}

export const Input = forwardRef<
  HTMLInputElement,
  ComponentPropsWithoutRef<'input'> & { invalid?: boolean }
>(function Input({ className, invalid, ...rest }, ref) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cx(
        controlBase,
        'h-11 px-3.5',
        invalid && 'border-danger/60 focus:border-danger focus:ring-danger/20',
        className,
      )}
      {...rest}
    />
  )
})

export const Select = forwardRef<
  HTMLSelectElement,
  ComponentPropsWithoutRef<'select'> & { invalid?: boolean }
>(function Select({ className, invalid, children, ...rest }, ref) {
  return (
    <select
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cx(
        controlBase,
        'h-11 cursor-pointer appearance-none bg-[length:16px_16px] bg-[right_12px_center] bg-no-repeat pl-3.5 pr-9',
        invalid && 'border-danger/60 focus:border-danger focus:ring-danger/20',
        className,
      )}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23a89e97' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
      }}
      {...rest}
    >
      {children}
    </select>
  )
})

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  ComponentPropsWithoutRef<'textarea'> & { invalid?: boolean }
>(function Textarea({ className, invalid, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cx(
        controlBase,
        'min-h-[96px] px-3.5 py-2.5 leading-relaxed',
        invalid && 'border-danger/60 focus:border-danger focus:ring-danger/20',
        className,
      )}
      {...rest}
    />
  )
})

export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  description,
  id,
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  label: string
  description?: string
  id?: string
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer text-[14px] font-medium text-fg">
          {label}
        </label>
        {description ? <p className="mt-0.5 text-[12px] text-muted">{description}</p> : null}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cx(
          'round relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border p-0.5 transition-colors duration-[180ms] disabled:cursor-not-allowed disabled:opacity-45',
          checked
            ? 'border-accent/60 bg-accent'
            : 'border-line-strong bg-white/[0.08]',
        )}
      >
        <span
          aria-hidden
          className={cx(
            'round flex size-5.5 items-center justify-center rounded-full bg-white shadow-sm transition-transform duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
            checked ? 'translate-x-5' : 'translate-x-0',
          )}
        >
          {checked ? <Check className="size-3 text-bg" /> : null}
        </span>
      </button>
    </div>
  )
}
