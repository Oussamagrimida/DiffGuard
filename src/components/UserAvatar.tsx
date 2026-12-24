import { cx } from '../lib/cx'
import type { SessionUser } from '../lib/session'

export function UserAvatar({ user, size = 'size-8' }: { user: Pick<SessionUser, 'name' | 'githubLogin' | 'avatarUrl'>; size?: string }) {
  if (user.avatarUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt=""
        referrerPolicy="no-referrer"
        className={cx(size, 'shrink-0 rounded-[10px] object-cover')}
      />
    )
  }
  const initial = (user.name || user.githubLogin).slice(0, 1).toUpperCase()
  return (
    <span
      aria-hidden
      className={cx(size, 'grid shrink-0 place-items-center rounded-[10px] bg-white/[0.08] text-[12px] font-medium text-fg')}
    >
      {initial}
    </span>
  )
}
