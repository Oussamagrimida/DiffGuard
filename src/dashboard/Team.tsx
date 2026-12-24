import { AlertTriangle, Check, Copy, RefreshCw, UserMinus, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { workspaceUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { cx } from '../lib/cx'

export type TeamMember = {
  userId: string
  githubLogin: string
  name: string
  email: string | null
  avatarUrl: string | null
  role: 'owner' | 'admin' | 'member'
  joinedAt: string
}

export type TeamInvitation = {
  id: string
  email: string
  role: 'admin' | 'member'
  status: 'pending' | 'expired'
  createdAt: string
  expiresAt: string
}

export function roleLabel(role: string): string {
  if (role === 'owner') return workspaceUi.roleOwner
  if (role === 'admin') return workspaceUi.roleAdmin
  return workspaceUi.roleMember
}

function formatDate(value: string): string {
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value
}

function TeamView({
  workspaceId,
  members,
  invitations,
  currentUserId,
  role,
  initialInvitePath,
  actions,
}: {
  workspaceId: string
  members: TeamMember[]
  invitations: TeamInvitation[]
  currentUserId: string
  role: string
  initialInvitePath?: string | null
  actions: {
    invite: (email: string, inviteRole: 'admin' | 'member') => Promise<void>
    revoke: (invitationId: string) => Promise<void>
    changeRole: (userId: string, next: 'admin' | 'member') => Promise<void>
    remove: (userId: string) => Promise<void>
  }
}) {
  const canManage = role === 'owner' || role === 'admin'
  const isOwner = role === 'owner'
  const [email, setEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [invitePath, setInvitePath] = useState<string | null>(initialInvitePath ?? null)
  const [copied, setCopied] = useState(false)

  async function run(key: string, fn: () => Promise<void>, successMessage?: string) {
    if (busy) return
    setBusy(key)
    setError(null)
    setMessage(null)
    try {
      await fn()
      if (successMessage) setMessage(successMessage)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : workspaceUi.memberActionFailed)
    } finally {
      setBusy(null)
    }
  }

  async function handleInvite() {
    if (busy) return
    setBusy('invite')
    setError(null)
    setMessage(null)
    try {
      const result = await apiPost<{ invitePath: string }>(
        `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
        { email, role: inviteRole },
      )
      setInvitePath(result.invitePath)
      setCopied(false)
      setEmail('')
      await actions.invite(email, inviteRole).catch(() => {})
    } catch (err) {
      setError(err instanceof ApiError ? err.message : workspaceUi.inviteFailed)
    } finally {
      setBusy(null)
    }
  }

  async function copyInvite() {
    if (!invitePath) return
    const full = `${window.location.origin}${invitePath}`
    try {
      await navigator.clipboard.writeText(full)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      {message ? (
        <p role="status" className="depth relative flex items-start gap-2 rounded-control-lg bg-ok/[0.08] px-4 py-3 text-[13px] text-ok">
          <Check className="mt-0.5 size-3.5 shrink-0" />
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="depth relative flex items-start gap-2 rounded-control-lg bg-accent-3/[0.08] px-4 py-3 text-[13px] text-accent-3">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{workspaceUi.membersTitle}</h2>
        <p className="mt-1 text-[12px] text-muted">{workspaceUi.permissionNote}</p>
        {members.length === 0 ? (
          <p className="mt-4 text-[13px] text-muted">{workspaceUi.membersEmpty}</p>
        ) : (
          <ul className="mt-4 flex flex-col gap-2">
            {members.map((member) => {
              const self = member.userId === currentUserId
              const isOwnerRow = member.role === 'owner'
              const canChangeRole = isOwner && !isOwnerRow
              const canRemove =
                !isOwnerRow && !self && (role === 'owner' || (role === 'admin' && member.role === 'member'))
              const canLeave = self && !isOwnerRow
              return (
                <li
                  key={member.userId}
                  className="depth relative flex flex-wrap items-center justify-between gap-3 rounded-control bg-white/[0.02] px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-fg">
                      {member.name}
                      <span className="text-[12px] font-normal text-faint">@{member.githubLogin}</span>
                      {self ? (
                        <span className="rounded-[8px] bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-muted">
                          {workspaceUi.youLabel}
                        </span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-[12px] text-faint">
                      {member.email ?? 'No email'} · {workspaceUi.joinedLabel} {formatDate(member.joinedAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cx(
                        'rounded-[8px] px-2.5 py-1 text-[12px] font-medium capitalize',
                        member.role === 'owner'
                          ? 'bg-accent/10 text-accent'
                          : member.role === 'admin'
                            ? 'bg-accent-2/10 text-accent-2'
                            : 'bg-white/[0.06] text-muted',
                      )}
                    >
                      {roleLabel(member.role)}
                    </span>
                    {canChangeRole ? (
                      <select
                        aria-label={`${workspaceUi.changeRoleCta}: ${member.githubLogin}`}
                        value={member.role}
                        disabled={busy !== null}
                        onChange={(event) =>
                          void run(`role:${member.userId}`, async () => {
                            await apiRequest(`/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(member.userId)}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ role: event.target.value }),
                            })
                            setMessage(workspaceUi.roleUpdated)
                            await actions.changeRole(member.userId, event.target.value as 'admin' | 'member')
                          })
                        }
                        className="h-9 rounded-control border border-line bg-white/[0.03] px-2 text-[12px] text-fg"
                      >
                        <option value="member">{workspaceUi.roleMember}</option>
                        <option value="admin">{workspaceUi.roleAdmin}</option>
                      </select>
                    ) : null}
                    {canRemove || canLeave ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            `remove:${member.userId}`,
                            async () => {
                              await apiRequest(`/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(member.userId)}`, {
                                method: 'DELETE',
                              })
                              if (self) {
                                window.location.href = '/dashboard'
                                return
                              }
                              setMessage(workspaceUi.memberRemoved)
                              await actions.remove(member.userId)
                            },
                          )
                        }
                        className="inline-flex h-9 items-center gap-1.5 rounded-control px-3 text-[12px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
                      >
                        <UserMinus className="size-3.5" />
                        {self ? workspaceUi.removeSelfCta : workspaceUi.removeCta}
                      </button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <p className="mt-3 text-[12px] text-faint">{workspaceUi.ownerProtected}</p>
      </section>

      {canManage ? (
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold tracking-[-0.015em]">
            <UserPlus className="size-4 text-muted" />
            {workspaceUi.inviteTitle}
          </h2>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-muted">{workspaceUi.inviteText}</p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-muted">
              {workspaceUi.inviteEmailLabel}
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={workspaceUi.inviteEmailPlaceholder}
                className="h-10 rounded-control border border-line bg-white/[0.03] px-3 text-[13px] text-fg outline-none placeholder:text-faint focus:border-line-strong"
              />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              {workspaceUi.inviteRoleLabel}
              <select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as 'admin' | 'member')}
                className="h-10 rounded-control border border-line bg-white/[0.03] px-3 text-[13px] text-fg outline-none focus:border-line-strong"
              >
                <option value="member">{workspaceUi.inviteRoleMember}</option>
                {isOwner ? <option value="admin">{workspaceUi.inviteRoleAdmin}</option> : null}
              </select>
            </label>
            <button
              type="button"
              onClick={() => void handleInvite()}
              disabled={busy !== null || email.trim().length === 0}
              className="inline-flex h-10 items-center justify-center rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white disabled:opacity-50"
            >
              {busy === 'invite' ? workspaceUi.inviting : workspaceUi.inviteCta}
            </button>
          </div>
          {!isOwner ? <p className="mt-2 text-[12px] text-faint">{workspaceUi.inviteAdminRestricted}</p> : null}

          {invitePath ? (
            <div className="mt-4 rounded-control bg-ok/[0.06] p-4" role="status">
              <h3 className="text-[14px] font-medium text-fg">{workspaceUi.inviteCreatedTitle}</h3>
              <p className="mt-1 text-[12px] text-muted">{workspaceUi.inviteCreatedText}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-control bg-white/[0.04] px-3 py-2 font-mono text-[12px] text-fg">
                  {`${typeof window !== 'undefined' ? window.location.origin : ''}${invitePath}`}
                </code>
                <button
                  type="button"
                  onClick={() => void copyInvite()}
                  className="inline-flex h-10 items-center gap-2 rounded-control bg-white/[0.06] px-3.5 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
                >
                  <Copy className="size-3.5" />
                  {copied ? workspaceUi.inviteCopied : workspaceUi.inviteCopyCta}
                </button>
              </div>
              <p className="mt-2 text-[12px] text-accent-2">{workspaceUi.inviteEmailNotSent}</p>
            </div>
          ) : null}

          <div className="mt-5 border-t border-line pt-4">
            <h3 className="text-[14px] font-medium text-fg">{workspaceUi.invitationsTitle}</h3>
            {invitations.length === 0 ? (
              <p className="mt-2 text-[12px] text-muted">{workspaceUi.invitationsEmpty}</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1.5">
                {invitations.map((invitation) => (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-white/[0.02] px-3.5 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0">
                      <p className="break-all text-fg/90">{invitation.email}</p>
                      <p className="mt-0.5 text-faint">
                        {roleLabel(invitation.role)} · {workspaceUi.inviteExpires} {formatDate(invitation.expiresAt)} ·{' '}
                        {invitation.status === 'expired' ? workspaceUi.inviteStatusExpired : workspaceUi.inviteStatusPending}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy !== null || invitation.status === 'expired'}
                      onClick={() =>
                        void run(`revoke:${invitation.id}`, async () => {
                          await actions.revoke(invitation.id)
                          setMessage(workspaceUi.inviteRevoked)
                        })
                      }
                      className="inline-flex h-8 items-center rounded-control px-2.5 text-[12px] text-muted transition-colors hover:bg-accent-3/10 hover:text-accent-3 disabled:opacity-50"
                    >
                      {workspaceUi.revokeInviteCta}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : null}
    </div>
  )
}

export function TeamViewForTest(props: {
  workspaceId: string
  members: TeamMember[]
  invitations: TeamInvitation[]
  currentUserId: string
  role: string
  initialInvitePath?: string | null
}) {
  return (
    <TeamView
      {...props}
      actions={{
        invite: async () => {},
        revoke: async () => {},
        changeRole: async () => {},
        remove: async () => {},
      }}
    />
  )
}

export function TeamPage({
  workspaceId,
  role,
  currentUserId,
}: {
  workspaceId: string
  role: string
  currentUserId: string
}) {
  const canManage = role === 'owner' || role === 'admin'
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [members, setMembers] = useState<TeamMember[]>([])
  const [invitations, setInvitations] = useState<TeamInvitation[]>([])
  const [reloadKey, setReloadKey] = useState(0)

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const memberResult = await apiRequest<{ members: TeamMember[] }>(
        `/workspaces/${encodeURIComponent(workspaceId)}/members`,
      )
      setMembers(memberResult.members)
      if (canManage) {
        const inviteResult = await apiRequest<{ invitations: TeamInvitation[] }>(
          `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
        )
        setInvitations(inviteResult.invitations)
      }
      setStatus('ready')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        window.location.replace('/login')
        return
      }
      setStatus('error')
    }
  }, [workspaceId, canManage])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  if (status === 'loading') {
    return (
      <div className="mt-6 flex flex-col gap-4" role="status" aria-label={workspaceUi.membersLoading}>
        {[0, 1].map((item) => (
          <div key={item} className="depth relative h-32 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
        ))}
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="text-[14px] text-muted">{workspaceUi.membersLoadError}</p>
        <button
          type="button"
          onClick={() => setReloadKey((value) => value + 1)}
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          <RefreshCw className="size-3.5" />
          {workspaceUi.retry}
        </button>
      </div>
    )
  }

  return (
    <TeamView
      workspaceId={workspaceId}
      members={members}
      invitations={invitations}
      currentUserId={currentUserId}
      role={role}
      actions={{
        invite: async () => {
          const result = await apiRequest<{ invitations: TeamInvitation[] }>(
            `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
          )
          setInvitations(result.invitations)
        },
        revoke: async (invitationId) => {
          await apiPost(
            `/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
            {},
          )
          const result = await apiRequest<{ invitations: TeamInvitation[] }>(
            `/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
          )
          setInvitations(result.invitations)
        },
        changeRole: async (userId, nextRole) => {
          setMembers((list) => list.map((m) => (m.userId === userId ? { ...m, role: nextRole } : m)))
        },
        remove: async (userId) => {
          setMembers((list) => list.filter((m) => m.userId !== userId))
        },
      }}
    />
  )
}
