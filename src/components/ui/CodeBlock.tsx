import { cx } from '../../lib/cx'
import { CopyButton } from './CopyButton'

export function CodeBlock({
  code,
  label,
  maxHeight = 'max-h-72',
  className,
}: {
  code: string
  label?: string
  maxHeight?: string
  className?: string
}) {
  return (
    <div className={cx('overflow-hidden rounded-[12px] border border-line bg-inset', className)}>
      {label ? (
        <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2">
          <span className="font-mono text-[12px] text-muted">{label}</span>
          <CopyButton value={code} label="Copy" variant="ghost" size="sm" toastMessage="Copied snippet" />
        </div>
      ) : null}
      <pre className={cx('overflow-auto p-3.5 font-mono text-[12px] leading-relaxed text-fg/90', maxHeight)}>
        <code>{code}</code>
      </pre>
    </div>
  )
}
