export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'

export function toneForStatus(status: string | null | undefined): StatusTone {
  switch (status) {
    case 'completed':
    case 'passed':
    case 'verified':
    case 'succeeded':
    case 'ready':
    case 'active':
    case 'connected':
    case 'confirmed':
      return 'success'
    case 'running':
    case 'queued':
    case 'pending':
    case 'in_progress':
    case 'committed_unverified':
    case 'patch_created':
      return 'warning'
    case 'failed':
    case 'error':
    case 'timed_out':
    case 'cancelled':
    case 'rolled_back':
    case 'revoked':
    case 'expired':
      return 'danger'
    case 'info':
      return 'info'
    case 'accent':
      return 'accent'
    default:
      return 'neutral'
  }
}

export function toneForSeverity(severity: string | null | undefined): StatusTone {
  switch (severity?.toLowerCase()) {
    case 'critical':
      return 'danger'
    case 'high':
      return 'accent'
    case 'medium':
      return 'warning'
    case 'low':
    default:
      return 'neutral'
  }
}

export function formatStatusLabel(status: string | null | undefined, fallback = 'Unknown'): string {
  if (!status) return fallback
  const map: Record<string, string> = {
    committed_unverified: 'Committed (unverified)',
    patch_created: 'Patch created',
    timed_out: 'Timed out',
    rolled_back: 'Rolled back',
    not_attempted: 'Not attempted',
    not_eligible: 'Not eligible',
    in_progress: 'In progress',
  }
  if (map[status]) return map[status]
  return status
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}
