import { motion, useReducedMotion } from 'motion/react'
import type { ReactNode } from 'react'

import { DURATION, EASE_STANDARD } from '../lib/motion'

// Fade-and-rise on scroll. Respects prefers-reduced-motion by rendering
// directly in its final state without transform movement.
export function Reveal({
  children,
  delay = 0,
  className,
  y = 14,
  once = true,
}: {
  children: ReactNode
  delay?: number
  className?: string
  y?: number
  once?: boolean
}) {
  const prefersReduced = useReducedMotion()

  if (prefersReduced) {
    return <div className={className}>{children}</div>
  }

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once, margin: '0px 0px -8% 0px' }}
      transition={{ duration: DURATION.reveal, delay, ease: EASE_STANDARD }}
    >
      {children}
    </motion.div>
  )
}
