// Centralized rate-limiting helper built on Cloudflare Workers' native
// RateLimit bindings. Limits are approximate and per-location (PoP).
// Unavailable or failing bindings fail open so legitimate traffic is never
// dropped by a limiter outage.

import type { Context } from 'hono'

import { sha256Hex } from './auth'
import type { AppEnv } from './types'

export const RATE_LIMIT_PERIOD_SECONDS = 60

// Only trust Cloudflare's edge-populated cf-connecting-ip header for anonymous
// IP rate limiting. Never trust client-spoofable x-forwarded-for headers.
export function trustedClientIp(headers: Headers): string {
  const connecting = headers.get('cf-connecting-ip')?.trim()
  return connecting && connecting.length > 0 ? connecting : 'unknown'
}

export async function hashedIpKey(prefix: string, headers: Headers): Promise<string> {
  const ipHash = await sha256Hex(trustedClientIp(headers))
  return `${prefix}:${ipHash}`
}

export async function hashedTokenKey(prefix: string, token: string): Promise<string> {
  const tokenHash = await sha256Hex(token)
  return `${prefix}:${tokenHash}`
}

export async function checkRateLimit(
  limiter: RateLimit | undefined,
  key: string,
  bindingName: string,
): Promise<{ allowed: boolean }> {
  if (!limiter) {
    return { allowed: true }
  }
  try {
    const outcome = await limiter.limit({ key })
    return { allowed: outcome.success }
  } catch (error) {
    console.warn(
      `[rate-limit] ${bindingName} failed; failing open:`,
      error instanceof Error ? error.name : 'unknown error',
    )
    return { allowed: true }
  }
}

export function rateLimitResponse(
  c: Context<AppEnv>,
  message: string,
  retryAfterSeconds = RATE_LIMIT_PERIOD_SECONDS,
) {
  c.header('Retry-After', String(retryAfterSeconds))
  return c.json({ error: message }, 429)
}
