import type { Transition } from 'motion/react'

/** Shared easing curve across DiffGuard controls and overlays. */
export const EASE_STANDARD = [0.22, 1, 0.36, 1] as const

/** Duration tokens in seconds for Motion APIs. */
export const DURATION = {
  micro: 0.12,
  control: 0.18,
  popover: 0.24,
  dialog: 0.32,
  reveal: 0.32,
} as const

/** Restrained spring presets for tactile controls, layout indicators, and sheets. */
export const SPRING = {
  tactile: { type: 'spring', stiffness: 520, damping: 34, mass: 0.7 } satisfies Transition,
  layout: { type: 'spring', stiffness: 420, damping: 36, mass: 0.8 } satisfies Transition,
  sheet: { type: 'spring', stiffness: 360, damping: 34, mass: 0.9 } satisfies Transition,
} as const

/** Standard transition presets. */
export const TRANSITION = {
  micro: { duration: DURATION.micro, ease: EASE_STANDARD } satisfies Transition,
  control: { duration: DURATION.control, ease: EASE_STANDARD } satisfies Transition,
  popover: { duration: DURATION.popover, ease: EASE_STANDARD } satisfies Transition,
  dialog: { duration: DURATION.dialog, ease: EASE_STANDARD } satisfies Transition,
} as const

export function popoverMotion(reduced: boolean | null) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: 0.12 },
    }
  }
  return {
    initial: { opacity: 0, y: -4, scale: 0.98 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: -4, scale: 0.98 },
    transition: TRANSITION.popover,
  }
}

export function dialogMotion(reduced: boolean | null) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: 0.15 },
    }
  }
  return {
    initial: { opacity: 0, scale: 0.97, y: 8 },
    animate: { opacity: 1, scale: 1, y: 0 },
    exit: { opacity: 0, scale: 0.97, y: 6 },
    transition: TRANSITION.dialog,
  }
}

export function sheetMotion(reduced: boolean | null, side: 'bottom' | 'left' | 'right' = 'bottom') {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: 0.15 },
    }
  }
  const offset = side === 'bottom' ? { y: 24 } : side === 'left' ? { x: -24 } : { x: 24 }
  return {
    initial: { opacity: 0, ...offset },
    animate: { opacity: 1, x: 0, y: 0 },
    exit: { opacity: 0, ...offset },
    transition: TRANSITION.dialog,
  }
}

export function toastMotion(reduced: boolean | null) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: 0.12 },
    }
  }
  return {
    initial: { opacity: 0, y: 10, scale: 0.97 },
    animate: { opacity: 1, y: 0, scale: 1 },
    exit: { opacity: 0, y: 6, scale: 0.97 },
    transition: TRANSITION.popover,
  }
}
