import { Check, Copy } from 'lucide-react'
import { useState } from 'react'

import { cx } from '../../lib/cx'
import { Button, type ButtonSize, type ButtonVariant } from '../Button'
import { useToast } from './Toast'

export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  ariaLabel,
  variant = 'secondary',
  size = 'sm',
  toastMessage,
  className,
}: {
  value: string
  label?: string
  copiedLabel?: string
  ariaLabel?: string
  variant?: ButtonVariant
  size?: ButtonSize
  toastMessage?: string
  className?: string
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const { toast } = useToast()

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('copied')
      if (toastMessage) toast({ title: toastMessage, tone: 'success' })
      window.setTimeout(() => setStatus('idle'), 1500)
    } catch {
      setStatus('failed')
      toast({ title: 'Could not copy to clipboard', tone: 'danger' })
      window.setTimeout(() => setStatus('idle'), 2000)
    }
  }

  return (
    <Button
      variant={variant}
      size={size}
      onClick={() => void handleCopy()}
      aria-label={ariaLabel ?? label}
      className={cx(status === 'copied' && 'border-ok/35 text-ok', className)}
    >
      {status === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span>{status === 'copied' ? copiedLabel : status === 'failed' ? 'Copy failed' : label}</span>
    </Button>
  )
}
