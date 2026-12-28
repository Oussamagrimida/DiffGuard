// Repository-scoped credentials for Action result ingestion.
//
// The browser generates the credential secret and sends it once over HTTPS.
// The server encrypts it with AES-GCM using a key derived from the server-only
// ACTION_RESULT_TOKEN master secret. D1 stores only ciphertext and the public
// credential id. API responses return metadata only; plaintext secrets never
// come from the server and are never written to D1.
//
// One active credential is bound to one repository and workspace. A credential
// from one repository cannot authenticate reports for another repository.

import type { Env } from './types'

export const ACTION_CREDENTIAL_ID_PATTERN = /^dgac_[a-f0-9]{32}$/
export const ACTION_CREDENTIAL_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/
const ENCRYPTION_CONTEXT = 'diffguard-action-credential-encryption:v1'
const encoder = new TextEncoder()

export class ActionCredentialError extends Error {
  code: 'invalid_secret' | 'not_found' | 'repository_inactive' | 'not_configured'
  status: number

  constructor(
    code: 'invalid_secret' | 'not_found' | 'repository_inactive' | 'not_configured',
    message: string,
    status: number,
  ) {
    super(message)
    this.name = 'ActionCredentialError'
    this.code = code
    this.status = status
  }
}

export type ActionCredentialRow = {
  id: string
  workspace_id: string
  repository_id: string
  status: 'active' | 'revoked'
  secret_ciphertext: string
  secret_iv: string
  created_by: string | null
  created_at: string
  revoked_at: string | null
  last_used_at: string | null
}

export type ActionCredentialMetadata = {
  credentialId: string
  repositoryId: string
  status: 'active' | 'revoked'
  createdAt: string
  revokedAt: string | null
  lastUsedAt: string | null
}

export type ActionCredentialState = {
  active: ActionCredentialMetadata | null
  revokedCount: number
}

export type ResolvedActionCredential = {
  credential: ActionCredentialRow
  secret: string
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

function newCredentialId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `dgac_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

async function encryptionKey(masterSecret: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(masterSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const derived = await crypto.subtle.sign('HMAC', baseKey, encoder.encode(ENCRYPTION_CONTEXT))
  return crypto.subtle.importKey('raw', derived, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function encryptSecret(masterSecret: string, secret: string) {
  const key = await encryptionKey(masterSecret)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: arrayBuffer(iv) },
    key,
    arrayBuffer(encoder.encode(secret)),
  )
  return {
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)),
    iv: bytesToBase64Url(iv),
  }
}

async function decryptSecret(masterSecret: string, ciphertextValue: string, ivValue: string): Promise<string | null> {
  const ciphertext = base64UrlToBytes(ciphertextValue)
  const iv = base64UrlToBytes(ivValue)
  if (!ciphertext || !iv || iv.length !== 12) return null
  try {
    const key = await encryptionKey(masterSecret)
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: arrayBuffer(iv) },
      key,
      arrayBuffer(ciphertext),
    )
    return new TextDecoder().decode(plain)
  } catch {
    // A wrong master key or damaged ciphertext returns null. Never log values.
    return null
  }
}

function mapMetadata(row: ActionCredentialRow): ActionCredentialMetadata {
  return {
    credentialId: row.id,
    repositoryId: row.repository_id,
    status: row.status,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  }
}

async function findRepositoryForCredential(
  db: D1Database,
  workspaceId: string,
  repositoryId: string,
): Promise<{ id: string; status: string; installation_status: string; workspace_linked: number } | null> {
  return db
    .prepare(
      `SELECT r.id, r.status, i.status AS installation_status, i.workspace_linked AS workspace_linked
       FROM repositories r
       JOIN github_installations i ON i.id = r.installation_id
       WHERE r.id = ? AND r.workspace_id = ?`,
    )
    .bind(repositoryId, workspaceId)
    .first<{ id: string; status: string; installation_status: string; workspace_linked: number }>()
}

export async function getActionCredentialState(
  db: D1Database,
  workspaceId: string,
  repositoryId: string,
): Promise<ActionCredentialState> {
  const rows = await db
    .prepare(
      `SELECT * FROM action_credentials
       WHERE workspace_id = ? AND repository_id = ?
       ORDER BY created_at DESC`,
    )
    .bind(workspaceId, repositoryId)
    .all<ActionCredentialRow>()
  const all = rows.results ?? []
  const active = all.find((row) => row.status === 'active') ?? null
  return {
    active: active ? mapMetadata(active) : null,
    revokedCount: all.filter((row) => row.status === 'revoked').length,
  }
}

export async function getActiveCredentialMetadataForRepositories(
  db: D1Database,
  workspaceId: string,
): Promise<Map<string, ActionCredentialMetadata>> {
  const rows = await db
    .prepare(
      `SELECT * FROM action_credentials
       WHERE workspace_id = ? AND status = 'active'`,
    )
    .bind(workspaceId)
    .all<ActionCredentialRow>()
  const map = new Map<string, ActionCredentialMetadata>()
  for (const row of rows.results ?? []) map.set(row.repository_id, mapMetadata(row))
  return map
}

export async function createOrRotateActionCredential(
  env: Env,
  params: { workspaceId: string; repositoryId: string; userId: string; secret: string },
): Promise<ActionCredentialState> {
  if (!env.ACTION_RESULT_TOKEN) {
    throw new ActionCredentialError(
      'not_configured',
      'Action result ingestion is not configured on this server yet.',
      503,
    )
  }
  if (!ACTION_CREDENTIAL_SECRET_PATTERN.test(params.secret)) {
    throw new ActionCredentialError('invalid_secret', 'The credential secret is invalid.', 400)
  }
  const db = env.DB
  const repository = await findRepositoryForCredential(db, params.workspaceId, params.repositoryId)
  if (!repository) {
    throw new ActionCredentialError('not_found', 'Repository not found.', 404)
  }
  if (
    repository.status !== 'active' ||
    repository.installation_status !== 'active' ||
    repository.workspace_linked !== 1
  ) {
    throw new ActionCredentialError(
      'repository_inactive',
      'Connect the repository and its GitHub App installation before creating a credential.',
      409,
    )
  }

  const now = new Date().toISOString()
  const credentialId = newCredentialId()
  const encrypted = await encryptSecret(env.ACTION_RESULT_TOKEN, params.secret)
  await db.batch([
    db
      .prepare(
        `UPDATE action_credentials
         SET status = 'revoked', revoked_at = ?
         WHERE workspace_id = ? AND repository_id = ? AND status = 'active'`,
      )
      .bind(now, params.workspaceId, params.repositoryId),
    db
      .prepare(
        `INSERT INTO action_credentials
           (id, workspace_id, repository_id, status, secret_ciphertext, secret_iv, created_by, created_at)
         VALUES (?, ?, ?, 'active', ?, ?, ?, ?)`,
      )
      .bind(
        credentialId,
        params.workspaceId,
        params.repositoryId,
        encrypted.ciphertext,
        encrypted.iv,
        params.userId,
        now,
      ),
    // A new token value means the DIFFGUARD_ACTION_TOKEN secret must be
    // updated and confirmed again. No secret value is stored here.
    db
      .prepare(
        `DELETE FROM onboarding_confirmations
         WHERE workspace_id = ? AND repository_id = ? AND step_key = 'actions_secrets'`,
      )
      .bind(params.workspaceId, params.repositoryId),
  ])
  return getActionCredentialState(db, params.workspaceId, params.repositoryId)
}

export async function revokeActionCredential(
  env: Env,
  params: { workspaceId: string; repositoryId: string },
): Promise<ActionCredentialState> {
  const db = env.DB
  const repository = await findRepositoryForCredential(db, params.workspaceId, params.repositoryId)
  if (!repository) {
    throw new ActionCredentialError('not_found', 'Repository not found.', 404)
  }
  const now = new Date().toISOString()
  await db.batch([
    db
      .prepare(
        `UPDATE action_credentials
         SET status = 'revoked', revoked_at = ?
         WHERE workspace_id = ? AND repository_id = ? AND status = 'active'`,
      )
      .bind(now, params.workspaceId, params.repositoryId),
    db
      .prepare(
        `DELETE FROM onboarding_confirmations
         WHERE workspace_id = ? AND repository_id = ? AND step_key = 'actions_secrets'`,
      )
      .bind(params.workspaceId, params.repositoryId),
  ])
  return getActionCredentialState(db, params.workspaceId, params.repositoryId)
}

export async function resolveActionCredential(
  env: Env,
  credentialId: string,
): Promise<ResolvedActionCredential | null> {
  if (!env.ACTION_RESULT_TOKEN) return null
  if (!ACTION_CREDENTIAL_ID_PATTERN.test(credentialId)) return null
  const row = await env.DB.prepare('SELECT * FROM action_credentials WHERE id = ?')
    .bind(credentialId)
    .first<ActionCredentialRow>()
  if (!row || row.status !== 'active') return null
  const secret = await decryptSecret(env.ACTION_RESULT_TOKEN, row.secret_ciphertext, row.secret_iv)
  if (!secret || !ACTION_CREDENTIAL_SECRET_PATTERN.test(secret)) return null
  return { credential: row, secret }
}
