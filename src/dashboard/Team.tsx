import { RefreshCw, UserMinus, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '../components/Button'
import { Badge } from '../components/ui/Badge'
import { Banner } from '../components/ui/Banner'
import { CopyButton } from '../components/ui/CopyButton'
import { Field, Input, Select } from '../components/ui/Field'
import { Panel, PanelHeader } from '../components/ui/Panel'
import { workspaceUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { formatDate } from '../lib/format'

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
      setEmail('')
      await actions.invite(email, inviteRole).catch(() => {})
    } catch (err) {
      setError(err instanceof ApiError ? err.message : workspaceUi.inviteFailed)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-5">
      {message ? <Banner tone="success">{message}</Banner> : null}
      {error ? <Banner tone="danger">{error}</Banner> : null}

      <Panel padding="none" className="overflow-hidden">
        <div className="border-b border-line px-4 py-4 sm:px-5">
          <PanelHeader title={workspaceUi.membersTitle} description={workspaceUi.permissionNote} />
        </div>
        {members.length === 0 ? (
          <p className="px-4 py-6 text-[13px] text-muted sm:px-5">{workspaceUi.membersEmpty}</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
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
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-fg">
                      {member.name}
                      <span className="text-[12px] font-normal text-muted">@{member.githubLogin}</span>
                      {self ? <Badge tone="neutral">{workspaceUi.youLabel}</Badge> : null}
                    </p>
                    <p className="mt-0.5 text-[12px] text-faint">
                      {member.email ?? 'No email'} · {workspaceUi.joinedLabel} {formatDate(member.joinedAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canChangeRole ? (
                      <Select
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
                        className="h-10 w-32 text-[13px]"
                      >
                        <option value="member">{workspaceUi.roleMember}</option>
                        <option value="admin">{workspaceUi.roleAdmin}</option>
                      </Select>
                    ) : (
                      <Badge
                        tone={
                          member.role === 'owner'
                            ? 'accent'
                            : member.role === 'admin'
                              ? 'warning'
                              : 'neutral'
                        }
                      >
                        {roleLabel(member.role)}
                      </Badge>
                    )}
                    {canRemove || canLeave ? (
                      <Button
                        variant="ghost"
                        size="sm"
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
                        className="hover:bg-danger/10 hover:text-danger"
                      >
                        <UserMinus />
                        {self ? workspaceUi.removeSelfCta : workspaceUi.removeCta}
                      </Button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <div className="border-t border-border-subtle bg-panel-subtle/40 px-4 py-3 text-[12px] text-faint sm:px-5">
          {workspaceUi.ownerProtected}
        </div>
      </Panel>

      {canManage ? (
        <Panel>
          <PanelHeader
            title={workspaceUi.inviteTitle}
            description={workspaceUi.inviteText}
            actions={<UserPlus className="size-4 text-muted" aria-hidden />}
          />
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field label={workspaceUi.inviteEmailLabel} htmlFor="invite-email" className="min-w-0 flex-1">
              <Input
                id="invite-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={workspaceUi.inviteEmailPlaceholder}
              />
            </Field>
            <Field label={workspaceUi.inviteRoleLabel} htmlFor="invite-role" className="sm:w-40">
              <Select
                id="invite-role"
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as 'admin' | 'member')}
              >
                <option value="member">{workspaceUi.inviteRoleMember}</option>
                {isOwner ? <option value="admin">{workspaceUi.inviteRoleAdmin}</option> : null}
              </Select>
            </Field>
            <Button
              onClick={() => void handleInvite()}
              loading={busy === 'invite'}
              loadingLabel={workspaceUi.inviting}
              disabled={busy !== null || email.trim().length === 0}
            >
              {workspaceUi.inviteCta}
            </Button>
          </div>
          {!isOwner ? <p className="mt-2 text-[12px] text-faint">{workspaceUi.inviteAdminRestricted}</p> : null}

          {invitePath ? (
            <div className="mt-4 rounded-[12px] border border-ok/25 bg-ok/8 p-4" role="status">
              <h3 className="text-[14px] font-medium text-fg">{workspaceUi.inviteCreatedTitle}</h3>
              <p className="mt-1 text-[12px] text-muted">{workspaceUi.inviteCreatedText}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-[9px] bg-inset px-3 py-2 font-mono text-[12px] text-fg">
                  {`${typeof window !== 'undefined' ? window.location.origin : ''}${invitePath}`}
                </code>
                <CopyButton
                  value={`${typeof window !== 'undefined' ? window.location.origin : ''}${invitePath}`}
                  label={workspaceUi.inviteCopyCta}
                  copiedLabel={workspaceUi.inviteCopied}
                  toastMessage="Invitation link copied"
                />
              </div>
              <p className="mt-2 text-[12px] text-warning">{workspaceUi.inviteEmailNotSent}</p>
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
        </Panel>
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
