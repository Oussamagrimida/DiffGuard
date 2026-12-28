import { Loader2 } from 'lucide-react'
import type { ComponentPropsWithoutRef, ReactNode, Ref } from 'react'

import { cx } from '../lib/cx'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline'
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon'

const base =
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap font-medium select-none touch-manipulation transition-[background-color,border-color,color,transform,box-shadow,opacity] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.985] disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:transition-transform [&_svg]:duration-[180ms]'

const variants: Record<ButtonVariant, string> = {
  primary:
    'bg-fg text-bg shadow-[inset_0_1px_0_rgb(255_255_255/0.65),0_8px_20px_-10px_rgb(255_255_255/0.45)] hover:bg-white',
  secondary:
    'border border-line-strong bg-white/[0.05] text-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] hover:bg-white/[0.09] hover:border-white/20',
  outline:
    'border border-line bg-transparent text-fg hover:bg-white/[0.05] hover:border-line-strong',
  ghost:
    'text-muted hover:bg-white/[0.06] hover:text-fg',
  danger:
    'border border-danger/30 bg-danger/15 text-danger hover:bg-danger/22 hover:border-danger/45',
}

// Minimum 44px touch targets on mobile/touch; md = 44px, lg = 52px, icon = 44x44px.
const sizes: Record<ButtonSize, string> = {
  sm: 'min-h-11 sm:min-h-9 sm:h-9 rounded-[10px] px-3.5 text-[13px]',
  md: 'h-11 rounded-[11px] px-4 text-[14px]',
  lg: 'h-13 rounded-[13px] px-6 text-[15px]',
  icon: 'size-11 rounded-[11px] p-0',
}

type Common = {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  loadingLabel?: string
  className?: string
  children: ReactNode
}

type ButtonProps =
  | (Common & { href: string; ref?: Ref<HTMLAnchorElement> } & ComponentPropsWithoutRef<'a'>)
  | (Common & { href?: undefined; ref?: Ref<HTMLButtonElement> } & ComponentPropsWithoutRef<'button'>)

export function Button(props: ButtonProps) {
  const {
    variant = 'primary',
    size = 'md',
    loading = false,
    loadingLabel,
    className,
    children,
    ...rest
  } = props

  const classes = cx(base, variants[variant], sizes[size], className)

  if ('href' in rest && rest.href !== undefined) {
    return (
      <a className={classes} {...(rest as ComponentPropsWithoutRef<'a'>)}>
        {children}
      </a>
    )
  }

  const buttonRest = rest as ComponentPropsWithoutRef<'button'>
  const isDisabled = Boolean(buttonRest.disabled || loading)

  return (
    <button
      type="button"
      className={classes}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      {...buttonRest}
    >
      {loading ? (
        <>
          <Loader2 className="animate-spin" aria-hidden />
          {loadingLabel ?? children}
        </>
      ) : (
        children
      )}
    </button>
  )
}
