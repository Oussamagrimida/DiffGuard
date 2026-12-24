// Workspace switching, workspace creation, members, roles and invitations.
//
// Every function expects the caller to have proven the user's membership (or
// the invitation token). All queries filter by workspace_id. Invitation tokens
// are random, stored only as SHA-256 hashes, expire after 7 days, are single
// use and must match the signed-in user's email address. No email is sent;
// an owner or admin copies the one-time link and shares it directly.

import { randomToken, sha256Hex, timingSafeEqual } from './auth'
import type { WorkspaceMembership, WorkspaceRole } from './types'

export const INVITATION_TTL_SECONDS = 60 * 60 * 24 * 7
export const WORKSPACE_NAME_MAX = 80
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export class WorkspaceError extends Error {
  code: string
  status: number

  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'WorkspaceError'
    this.code = code
    this.status = status
  }
}

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code === 127 || code < 32) return true
  }
  return false
}

export function normalizeWorkspaceName(raw: unknown): string {
  if (typeof raw !== 'string') throw new WorkspaceError('invalid_name', 'Enter a workspace name.', 400)
  const name = raw.trim().replace(/\s+/g, ' ')
  if (name.length === 0) throw new WorkspaceError('invalid_name', 'Enter a workspace name.', 400)
  if (name.length > WORKSPACE_NAME_MAX) {
    throw new WorkspaceError('invalid_name', `Workspace names can have at most ${WORKSPACE_NAME_MAX} characters.`, 400)
  }
  if (hasControl(name)) throw new WorkspaceError('invalid_name', 'Workspace name contains invalid characters.', 400)
  return name
}

export function normalizeInviteEmail(raw: unknown): string {
  if (typeof raw !== 'string') throw new WorkspaceError('invalid_email', 'Enter an email address.', 400)
  const email = raw.trim().toLowerCase()
  if (email.length > 254 || !EMAIL_PATTERN.test(email) || hasControl(email)) {
    throw new WorkspaceError('invalid_email', 'Enter a valid email address.', 400)
  }
  return email
}

export type UserWorkspace = WorkspaceMembership & { createdAt: string }

export async function listUserWorkspaces(db: D1Database, userId: string): Promise<UserWorkspace[]> {
  const rows = await db
    .prepare(
      `SELECT w.id, w.name, w.type, m.role, w.created_at
       FROM workspaces w
       JOIN memberships m ON m.workspace_id = w.id
       WHERE m.user_id = ?
       ORDER BY CASE WHEN w.type = 'personal' THEN 0 ELSE 1 END, w.created_at ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; type: 'personal' | 'organization'; role: WorkspaceRole; created_at: string }>()
  return (rows.results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    role: row.role,
    createdAt: row.created_at,
  }))
}

export async function setSessionWorkspace(db: D1Database, tokenHash: string, workspaceId: string): Promise<void> {
  await db.prepare('UPDATE sessions SET workspace_id = ? WHERE token_hash = ?').bind(workspaceId, tokenHash).run()
}

export async function createWorkspace(db: D1Database, userId: string, rawName: unknown): Promise<UserWorkspace> {
  const name = normalizeWorkspaceName(rawName)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  await db.batch([
    db
      .prepare("INSERT INTO workspaces (id, name, type, owner_id, created_at) VALUES (?, ?, 'organization', ?, ?)")
      .bind(id, name, userId, now),
    db
      .prepare("INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)")
      .bind(id, userId, now),
  ])
  return { id, name, type: 'organization', role: 'owner', createdAt: now }
}

export async function renameWorkspace(db: D1Database, workspaceId: string, rawName: unknown): Promise<UserWorkspace> {
  const name = normalizeWorkspaceName(rawName)
  await db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').bind(name, workspaceId).run()
  const row = await db
    .prepare('SELECT id, name, type, created_at FROM workspaces WHERE id = ?')
    .bind(workspaceId)
    .first<{ id: string; name: string; type: 'personal' | 'organization'; created_at: string }>()
  if (!row) throw new WorkspaceError('not_found', 'Workspace not found.', 404)
  return { id: row.id, name: row.name, type: row.type, role: 'owner', createdAt: row.created_at }
}

export type WorkspaceMember = {
  userId: string
  githubLogin: string
  name: string
  email: string | null
  avatarUrl: string | null
  role: WorkspaceRole
  joinedAt: string
}

export async function listWorkspaceMembers(db: D1Database, workspaceId: string): Promise<WorkspaceMember[]> {
  const rows = await db
    .prepare(
      `SELECT m.user_id, m.role, m.created_at, u.github_login, u.name, u.email, u.avatar_url
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.created_at ASC`,
    )
    .bind(workspaceId)
    .all<{
      user_id: string
      role: WorkspaceRole
      created_at: string
      github_login: string
      name: string
      email: string | null
      avatar_url: string | null
    }>()
  return (rows.results ?? []).map((row) => ({
    userId: row.user_id,
    githubLogin: row.github_login,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role,
    joinedAt: row.created_at,
  }))
}

async function getMemberRole(db: D1Database, workspaceId: string, userId: string): Promise<WorkspaceRole | null> {
  const row = await db
    .prepare('SELECT role FROM memberships WHERE workspace_id = ? AND user_id = ?')
    .bind(workspaceId, userId)
    .first<{ role: WorkspaceRole }>()
  return row?.role ?? null
}

// Only an owner can change roles. The owner membership cannot be changed and
// the last owner can never be demoted.
export async function updateMemberRole(
  db: D1Database,
  params: { workspaceId: string; actorRole: WorkspaceRole; targetUserId: string; role: unknown },
): Promise<WorkspaceMember> {
  if (params.role !== 'admin' && params.role !== 'member') {
    throw new WorkspaceError('invalid_role', 'Role must be admin or member.', 400)
  }
  if (params.actorRole !== 'owner') {
    throw new WorkspaceError('forbidden', 'Only workspace owners can change member roles.', 403)
  }
  const current = await getMemberRole(db, params.workspaceId, params.targetUserId)
  if (!current) throw new WorkspaceError('not_found', 'Member not found.', 404)
  if (current === 'owner') {
    throw new WorkspaceError('owner_protected', 'The workspace owner role cannot be changed.', 409)
  }
  await db
    .prepare('UPDATE memberships SET role = ? WHERE workspace_id = ? AND user_id = ?')
    .bind(params.role, params.workspaceId, params.targetUserId)
    .run()
  const members = await listWorkspaceMembers(db, params.workspaceId)
  const updated = members.find((member) => member.userId === params.targetUserId)
  if (!updated) throw new WorkspaceError('not_found', 'Member not found.', 404)
  return updated
}

// Owners can remove admins and members. Admins can remove members only. A
// member can leave a workspace themselves. Owners cannot be removed and the
// last owner can never be removed.
export async function removeMember(
  db: D1Database,
  params: { workspaceId: string; actorUserId: string; actorRole: WorkspaceRole; targetUserId: string },
): Promise<void> {
  const current = await getMemberRole(db, params.workspaceId, params.targetUserId)
  if (!current) throw new WorkspaceError('not_found', 'Member not found.', 404)
  const isSelf = params.actorUserId === params.targetUserId
  if (!isSelf) {
    if (params.actorRole === 'member') {
      throw new WorkspaceError('forbidden', 'Members cannot remove other members.', 403)
    }
    if (params.actorRole === 'admin' && current !== 'member') {
      throw new WorkspaceError('forbidden', 'Only owners can remove admins.', 403)
    }
  }
  if (current === 'owner') {
    throw new WorkspaceError(
      'owner_protected',
      isSelf ? 'Workspace owners cannot leave their own workspace.' : 'The workspace owner cannot be removed.',
      409,
    )
  }
  await db
    .prepare('DELETE FROM memberships WHERE workspace_id = ? AND user_id = ?')
    .bind(params.workspaceId, params.targetUserId)
    .run()
}

export type WorkspaceInvitation = {
  id: string
  email: string
  role: 'admin' | 'member'
  status: 'pending' | 'expired'
  createdAt: string
  expiresAt: string
}

type InvitationRow = {
  id: string
  workspace_id: string
  email: string
  role: 'admin' | 'member'
  token_hash: string
  created_by: string | null
  created_at: string
  expires_at: string
  accepted_at: string | null
  accepted_by: string | null
  revoked_at: string | null
}

function mapInvitation(row: InvitationRow, now = new Date().toISOString()): WorkspaceInvitation {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.expires_at <= now ? 'expired' : 'pending',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

export async function listWorkspaceInvitations(
  db: D1Database,
  workspaceId: string,
): Promise<WorkspaceInvitation[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM workspace_invitations
       WHERE workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL
       ORDER BY created_at DESC`,
    )
    .bind(workspaceId)
    .all<InvitationRow>()
  const now = new Date().toISOString()
  return (rows.results ?? []).map((row) => mapInvitation(row, now))
}

export async function createInvitation(
  db: D1Database,
  params: {
    workspaceId: string
    actorUserId: string
    actorRole: WorkspaceRole
    email: unknown
    role: unknown
  },
): Promise<{ invitation: WorkspaceInvitation; token: string; expiresInSeconds: number }> {
  const email = normalizeInviteEmail(params.email)
  if (params.role !== 'admin' && params.role !== 'member') {
    throw new WorkspaceError('invalid_role', 'Role must be admin or member.', 400)
  }
  if (params.actorRole === 'admin' && params.role === 'admin') {
    throw new WorkspaceError('forbidden', 'Only workspace owners can invite admins.', 403)
  }
  // Do not invite an email that already belongs to a member of this workspace.
  const existingMember = await db
    .prepare(
      `SELECT m.user_id FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND LOWER(u.email) = ?`,
    )
    .bind(params.workspaceId, email)
    .first<{ user_id: string }>()
  if (existingMember) {
    throw new WorkspaceError('already_member', 'That email belongs to a workspace member already.', 409)
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const expiresAt = new Date(now.getTime() + INVITATION_TTL_SECONDS * 1000).toISOString()
  const token = randomToken(32)
  const tokenHash = await sha256Hex(token)
  const id = crypto.randomUUID()
  await db.batch([
    // A new invitation for the same email replaces earlier pending invitations.
    db
      .prepare(
        `UPDATE workspace_invitations SET revoked_at = ?
         WHERE workspace_id = ? AND email = ? AND accepted_at IS NULL AND revoked_at IS NULL`,
      )
      .bind(nowIso, params.workspaceId, email),
    db
      .prepare(
        `INSERT INTO workspace_invitations
           (id, workspace_id, email, role, token_hash, created_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, params.workspaceId, email, params.role, tokenHash, params.actorUserId, nowIso, expiresAt),
  ])
  return {
    invitation: { id, email, role: params.role, status: 'pending', createdAt: nowIso, expiresAt },
    token,
    expiresInSeconds: INVITATION_TTL_SECONDS,
  }
}

export async function revokeInvitation(
  db: D1Database,
  params: { workspaceId: string; actorRole: WorkspaceRole; invitationId: string },
): Promise<void> {
  const row = await db
    .prepare('SELECT * FROM workspace_invitations WHERE id = ? AND workspace_id = ?')
    .bind(params.invitationId, params.workspaceId)
    .first<InvitationRow>()
  if (!row) throw new WorkspaceError('not_found', 'Invitation not found.', 404)
  if (row.accepted_at) throw new WorkspaceError('already_accepted', 'This invitation was already accepted.', 409)
  if (params.actorRole === 'admin' && row.role === 'admin') {
    throw new WorkspaceError('forbidden', 'Only workspace owners can revoke admin invitations.', 403)
  }
  if (row.revoked_at) return
  await db
    .prepare('UPDATE workspace_invitations SET revoked_at = ? WHERE id = ? AND workspace_id = ?')
    .bind(new Date().toISOString(), row.id, params.workspaceId)
    .run()
}

export type InvitationStatus =
  | { valid: true; workspaceId: string; workspaceName: string; role: 'admin' | 'member'; email: string; expiresAt: string }
  | { valid: false; reason: 'invalid' | 'expired' | 'used' | 'revoked' | 'email_mismatch'; workspaceName?: string }

async function lookupInvitationByToken(db: D1Database, token: string): Promise<InvitationRow | null> {
  if (!token || token.length > 200 || !/^[A-Za-z0-9_-]+$/.test(token)) return null
  const hash = await sha256Hex(token)
  const row = await db
    .prepare('SELECT * FROM workspace_invitations WHERE token_hash = ?')
    .bind(hash)
    .first<InvitationRow>()
  if (!row) return null
  // Constant-time comparison of the stored hash as a second check.
  if (!timingSafeEqual(row.token_hash, hash)) return null
  return row
}

export async function inspectInvitation(
  db: D1Database,
  token: string,
  userEmail: string | null,
): Promise<InvitationStatus> {
  const row = await lookupInvitationByToken(db, token)
  if (!row) return { valid: false, reason: 'invalid' }
  const workspace = await db
    .prepare('SELECT name FROM workspaces WHERE id = ?')
    .bind(row.workspace_id)
    .first<{ name: string }>()
  const workspaceName = workspace?.name ?? 'Workspace'
  if (row.revoked_at) return { valid: false, reason: 'revoked' }
  if (row.accepted_at) return { valid: false, reason: 'used', workspaceName }
  if (row.expires_at <= new Date().toISOString()) return { valid: false, reason: 'expired', workspaceName }
  if (!userEmail || userEmail.toLowerCase() !== row.email.toLowerCase()) {
    return { valid: false, reason: 'email_mismatch', workspaceName }
  }
  return {
    valid: true,
    workspaceId: row.workspace_id,
    workspaceName,
    role: row.role,
    email: row.email,
    expiresAt: row.expires_at,
  }
}

export async function acceptInvitation(
  db: D1Database,
  params: { token: string; userId: string; userEmail: string | null },
): Promise<{ workspaceId: string; workspaceName: string; role: 'admin' | 'member' }> {
  const status = await inspectInvitation(db, params.token, params.userEmail)
  if (!status.valid) {
    const messages: Record<typeof status.reason, string> = {
      invalid: 'Invitation is not valid.',
      expired: 'This invitation expired. Ask a workspace owner or admin for a new one.',
      used: 'This invitation was already used.',
      revoked: 'This invitation was revoked.',
      email_mismatch: 'Sign in with the GitHub email address that received this invitation.',
    }
    const httpStatus = status.reason === 'invalid' || status.reason === 'revoked' ? 404 : 409
    throw new WorkspaceError(status.reason, messages[status.reason], httpStatus)
  }
  const existing = await getMemberRole(db, status.workspaceId, params.userId)
  if (existing) throw new WorkspaceError('already_member', 'You are already a member of this workspace.', 409)

  const row = await lookupInvitationByToken(db, params.token)
  if (!row) throw new WorkspaceError('invalid', 'Invitation is not valid.', 404)
  const now = new Date().toISOString()
  const claimed = await db
    .prepare(
      `UPDATE workspace_invitations SET accepted_at = ?, accepted_by = ?
       WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(now, params.userId, row.id, now)
    .run()
  if ((claimed.meta?.changes ?? 0) === 0) {
    throw new WorkspaceError('used', 'This invitation was already used.', 409)
  }
  await db
    .prepare('INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .bind(status.workspaceId, params.userId, status.role, now)
    .run()
  return { workspaceId: status.workspaceId, workspaceName: status.workspaceName, role: status.role }
}
