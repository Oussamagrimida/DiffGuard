// Shared authentication for signed Action reports (review results and
// Auto-Fix lifecycle events). Authentication uses HMAC-SHA256 with a
// repository-scoped credential. The credential id travels in X-DiffGuard-Key-Id;
// the secret is never sent in the request. The signature covers
// "<timestamp>\n<delivery-id>\n<raw-body>". Requests outside a five minute
// window are rejected. Delivery ids are namespaced by repository so one
// repository cannot reserve or poison another repository's delivery ids.

import { resolveActionCredential, type ActionCredentialRow } from './actionCredentials'
import { sha256Hex, timingSafeEqual } from './auth'
import type { Env } from './types'

export const ACTION_TIMESTAMP_WINDOW_SECONDS = 300
export const DELIVERY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/

export type AuthenticatedActionRequest = {
  credential: ActionCredentialRow
  deliveryId: string
  scopedDeliveryId: string
}

export type ActionAuthFailure = {
  status: number
  body: Record<string, unknown>
}

export async function verifyActionSignature(
  secret: string,
  rawBody: string,
  timestamp: string,
  deliveryId: string,
  signatureHeader: string,
): Promise<boolean> {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim())
  if (!match) return false
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signingInput = `${timestamp}\n${deliveryId}\n${rawBody}`
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))
  const computed = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return timingSafeEqual(computed, match[1].toLowerCase())
}

export async function authenticateActionRequest(
  env: Env,
  rawBody: string,
  headers: Headers,
): Promise<{ ok: true; value: AuthenticatedActionRequest } | { ok: false; failure: ActionAuthFailure }> {
  if (!env.ACTION_RESULT_TOKEN) {
    console.warn('[action-ingest] ACTION_RESULT_TOKEN is not configured')
    return { ok: false, failure: { status: 503, body: { error: 'Action result ingestion is not configured.' } } }
  }

  const timestamp = headers.get('x-diffguard-timestamp')?.trim() ?? ''
  const deliveryId = headers.get('x-diffguard-delivery')?.trim() ?? ''
  const signature = headers.get('x-diffguard-signature')?.trim() ?? ''
  const credentialId = headers.get('x-diffguard-key-id')?.trim() ?? ''
  if (!timestamp || !deliveryId || !signature || !credentialId) {
    return { ok: false, failure: { status: 400, body: { error: 'Missing authentication headers.' } } }
  }
  if (!/^\d{1,12}$/.test(timestamp)) {
    return { ok: false, failure: { status: 401, body: { error: 'Invalid request timestamp.' } } }
  }
  const nowSeconds = Math.floor(Date.now() / 1000)
  const requestSeconds = Number(timestamp)
  if (!Number.isFinite(requestSeconds) || Math.abs(nowSeconds - requestSeconds) > ACTION_TIMESTAMP_WINDOW_SECONDS) {
    return { ok: false, failure: { status: 401, body: { error: 'Request timestamp is outside the allowed window.' } } }
  }
  if (!DELIVERY_ID_PATTERN.test(deliveryId)) {
    return { ok: false, failure: { status: 400, body: { error: 'Invalid delivery id.' } } }
  }
  const resolved = await resolveActionCredential(env, credentialId)
  if (!resolved) {
    return { ok: false, failure: { status: 401, body: { error: 'Invalid credential.' } } }
  }
  if (!(await verifyActionSignature(resolved.secret, rawBody, timestamp, deliveryId, signature))) {
    return { ok: false, failure: { status: 401, body: { error: 'Invalid signature.' } } }
  }
  return {
    ok: true,
    value: {
      credential: resolved.credential,
      deliveryId,
      scopedDeliveryId: `${resolved.credential.repository_id}:${deliveryId}`,
    },
  }
}

// Reserve a delivery id for this payload. Returns null when the id is new and
// the work may proceed. A duplicate with the same payload returns a duplicate
// result; a different payload or an unfinished duplicate is a conflict.
export async function reserveActionDelivery(
  db: D1Database,
  scopedDeliveryId: string,
  rawBody: string,
  receivedAt: string,
): Promise<
  | { ok: true }
  | { ok: false; status: number; body: Record<string, unknown> }
> {
  const payloadHash = await sha256Hex(rawBody)
  const inserted = await db
    .prepare('INSERT OR IGNORE INTO action_result_deliveries (delivery_id, payload_hash, received_at) VALUES (?, ?, ?)')
    .bind(scopedDeliveryId, payloadHash, receivedAt)
    .run()
  if ((inserted.meta?.changes ?? 0) > 0) return { ok: true }
  const existing = await db
    .prepare('SELECT payload_hash, review_id, processed_at FROM action_result_deliveries WHERE delivery_id = ?')
    .bind(scopedDeliveryId)
    .first<{ payload_hash: string; review_id: string | null; processed_at: string | null }>()
  if (!existing) return { ok: false, status: 409, body: { error: 'Delivery could not be checked.' } }
  if (existing.payload_hash !== payloadHash) {
    return { ok: false, status: 409, body: { error: 'Delivery id was already used with another payload.' } }
  }
  if (!existing.processed_at) {
    return { ok: false, status: 409, body: { error: 'Delivery is already being processed.' } }
  }
  return { ok: false, status: 200, body: { ok: true, duplicate: true, reviewId: existing.review_id } }
}
