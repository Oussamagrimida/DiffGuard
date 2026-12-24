// Validation and persistence for Auto-Fix lifecycle events from the Action.
//
// Every value here is validated and bounded. Secrets are never accepted or
// stored: test output, commands and failure reasons pass a final scrub for
// common credential formats. A later report can extend earlier attempts but
// can never erase or rewrite terminal attempt history. Invalid transitions and
// conflicting terminal updates are rejected with 409.

import { ActionIngestError } from './ingestError'

export const AUTOFIX_STATUSES = [
  'disabled',
  'not_eligible',
  'skipped',
  'running',
  'succeeded',
  'unverified',
  'failed',
  'rolled_back',
] as const

export const AUTOFIX_ATTEMPT_STATUSES = ['running', 'succeeded', 'unverified', 'failed', 'rolled_back'] as const
export const AUTOFIX_TEST_STATUSES = ['not_run', 'passed', 'failed', 'error'] as const
export const AUTOFIX_VERIFICATION_STATUSES = ['not_performed', 'passed', 'failed', 'unavailable'] as const
export const AUTOFIX_ROLLBACK_STATUSES = ['not_needed', 'pending', 'verified', 'not_verified', 'failed'] as const

export type AutofixStatus = (typeof AUTOFIX_STATUSES)[number]
export type AutofixAttemptStatus = (typeof AUTOFIX_ATTEMPT_STATUSES)[number]
export type AutofixTestStatus = (typeof AUTOFIX_TEST_STATUSES)[number]
export type AutofixVerificationStatus = (typeof AUTOFIX_VERIFICATION_STATUSES)[number]
export type AutofixRollbackStatus = (typeof AUTOFIX_ROLLBACK_STATUSES)[number]

export type AutofixFindingRef = {
  key: string | null
  path: string | null
  line: number | null
  category: string | null
  severity: string | null
  confidence: number | null
  reason: string | null
}

export type AutofixTestResult = {
  kind: 'test' | 'basic_validation'
  command: string | null
  status: AutofixTestStatus
  exitCode: number | null
  timedOut: boolean
  output: string | null
  failureReason: string | null
}

export type AutofixVerification = {
  status: AutofixVerificationStatus
  failureReason: string | null
  completedAt: string | null
}

export type AutofixAttempt = {
  attemptNumber: number
  status: AutofixAttemptStatus
  findingKeys: string[]
  changedFiles: string[]
  commitSha: string | null
  commitUrl: string | null
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
  rollbackStatus: AutofixRollbackStatus | null
  test: AutofixTestResult | null
  verification: AutofixVerification | null
}

export type AutofixPayload = {
  enabled: boolean
  status: AutofixStatus
  maxAttempts: number | null
  eligibleCount: number
  excludedCount: number
  exclusionReasons: Record<string, number>
  eligibleFindings: AutofixFindingRef[]
  excludedFindings: AutofixFindingRef[]
  attempts: AutofixAttempt[]
  startedAt: string | null
  completedAt: string | null
  failureReason: string | null
}

type RecordLike = Record<string, unknown>

const FINDING_KEY_PATTERN = /^finding-[0-9a-f]{16}$/
const FINDING_CATEGORIES = new Set([
  'correctness',
  'security',
  'concurrency',
  'performance',
  'resource_management',
  'error_handling',
  'edge_case',
  'missing_test',
])
const FINDING_SEVERITIES = new Set(['critical', 'high', 'medium', 'low', 'info'])
const REASON_PATTERN = /^[a-z][a-z0-9_]{0,39}$/
const SHA_PATTERN = /^[0-9a-f]{40}$/
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/
const MAX_FINDING_REFS = 500
const MAX_ATTEMPTS = 10
const MAX_CHANGED_FILES = 200
const MAX_TEST_OUTPUT = 2000
const MAX_REASON = 500

function isRecord(value: unknown): value is RecordLike {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invalid(message: string): never {
  throw new ActionIngestError(400, 'invalid_payload', message)
}

function hasControl(value: string, allowWhitespace = false): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code === 127 || (code < 32 && !(allowWhitespace && (char === '\n' || char === '\r' || char === '\t')))) {
      return true
    }
  }
  return false
}

// Remove common credential formats from free-form evidence before storage.
// The Action redacts first; this is a server-side second line of defense.
export function scrubSensitiveText(value: string): string {
  return value
    .replace(/dgac_[a-f0-9]{32}\.[A-Za-z0-9_-]{43}/g, '[redacted]')
    .replace(/\b(?:nvapi-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/gi, '[redacted]')
    .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi, '$1[redacted]')
    .replace(/(\b(?:[A-Z0-9_]*(?:TOKEN|API[_-]?KEY|SECRET|PASSWORD)|X-API-KEY)\b\s*[:=]\s*)['"]?[^\s,;'"]+/gi, '$1[redacted]')
    .replace(/\b(?:https?|ssh|git):\/\/[^\s<>'"]+/gi, '[redacted-url]')
}

function readText(
  value: unknown,
  field: string,
  options: { max: number; optional?: boolean; allowWhitespace?: boolean; scrub?: boolean },
): string | null {
  if (value === undefined || value === null) {
    if (options.optional) return null
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'string') invalid(`${field} must be a string.`)
  if (hasControl(value, options.allowWhitespace ?? false)) invalid(`${field} contains invalid characters.`)
  let text = options.scrub ? scrubSensitiveText(value) : value
  text = options.allowWhitespace === false ? text.trim() : text.trim()
  if (text.length > options.max) text = text.slice(0, options.max)
  return text.length > 0 ? text : null
}

function readReason(value: unknown, field: string, optional = true): string | null {
  return readText(value, field, { max: MAX_REASON, optional, allowWhitespace: true, scrub: true })
}

function readSafePath(value: unknown, field: string): string {
  const path = readText(value, field, { max: 512 })
  if (!path) invalid(`${field} is required.`)
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) invalid(`${field} is invalid.`)
  const parts = path.split('/')
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) invalid(`${field} is invalid.`)
  return path
}

function readInt(value: unknown, field: string, options: { min: number; max: number; optional?: boolean }): number | null {
  if (value === undefined || value === null) {
    if (options.optional) return null
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < options.min || value > options.max) {
    invalid(`${field} is invalid.`)
  }
  return value
}

function readBoolean(value: unknown, field: string, fallback?: boolean): boolean {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'boolean') invalid(`${field} must be a boolean.`)
  return value
}

function readTimestamp(value: unknown, field: string, optional = true): string | null {
  if (value === undefined || value === null) {
    if (optional) return null
    invalid(`${field} is required.`)
  }
  if (typeof value !== 'string' || !TIMESTAMP_PATTERN.test(value) || !Number.isFinite(Date.parse(value))) {
    invalid(`${field} must be an ISO timestamp.`)
  }
  return value
}

function readEnum<T extends string>(value: unknown, field: string, allowed: readonly T[], fallback?: T): T {
  if ((value === undefined || value === null) && fallback !== undefined) return fallback
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) invalid(`${field} is invalid.`)
  return value as T
}

function readConfidence(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    invalid(`${field} must be between 0 and 1.`)
  }
  return value
}

function readFindingRef(value: unknown, field: string, excluded: boolean): AutofixFindingRef {
  if (!isRecord(value)) invalid(`${field} must be an object.`)
  let key: string | null = null
  if (value.key !== undefined && value.key !== null) {
    if (typeof value.key !== 'string' || !FINDING_KEY_PATTERN.test(value.key)) invalid(`${field}.key is invalid.`)
    key = value.key
  } else if (!excluded) {
    invalid(`${field}.key is required.`)
  }
  let path: string | null = null
  if (value.path !== undefined && value.path !== null && value.path !== '') {
    path = readSafePath(value.path, `${field}.path`)
  } else if (!excluded) {
    invalid(`${field}.path is required.`)
  }
  let category: string | null = null
  if (value.category !== undefined && value.category !== null) {
    if (typeof value.category !== 'string' || !FINDING_CATEGORIES.has(value.category)) {
      invalid(`${field}.category is invalid.`)
    }
    category = value.category
  }
  let severity: string | null = null
  if (value.severity !== undefined && value.severity !== null) {
    if (typeof value.severity !== 'string' || !FINDING_SEVERITIES.has(value.severity)) {
      invalid(`${field}.severity is invalid.`)
    }
    severity = value.severity
  }
  if (!excluded && !category) invalid(`${field}.category is required.`)
  if (!excluded && !severity) invalid(`${field}.severity is required.`)
  const line = readInt(value.line, `${field}.line`, { min: 1, max: 10_000_000, optional: true })
  const confidence = readConfidence(value.confidence, `${field}.confidence`)
  let reason: string | null = null
  if (excluded) {
    if (typeof value.reason !== 'string' || !REASON_PATTERN.test(value.reason)) invalid(`${field}.reason is invalid.`)
    reason = value.reason
  }
  return { key, path, line, category, severity, confidence, reason }
}

function readTestResult(value: unknown, field: string): AutofixTestResult | null {
  if (value === undefined || value === null) return null
  if (!isRecord(value)) invalid(`${field} must be an object.`)
  const kind = readEnum(value.kind, `${field}.kind`, ['test', 'basic_validation'] as const, 'test')
  const command = readText(value.command, `${field}.command`, {
    max: 500,
    optional: true,
    allowWhitespace: false,
    scrub: true,
  })
  const status = readEnum(value.status, `${field}.status`, AUTOFIX_TEST_STATUSES, 'not_run')
  const exitCode = readInt(value.exitCode, `${field}.exitCode`, { min: -2_147_483_648, max: 2_147_483_647, optional: true })
  const timedOut = readBoolean(value.timedOut, `${field}.timedOut`, false)
  const output = readText(value.output, `${field}.output`, {
    max: MAX_TEST_OUTPUT,
    optional: true,
    allowWhitespace: true,
    scrub: true,
  })
  const failureReason = readReason(value.failureReason, `${field}.failureReason`)
  if (status === 'passed' && exitCode !== null && exitCode !== 0) {
    invalid(`${field} cannot be passed with a non-zero exit code.`)
  }
  return { kind, command, status, exitCode, timedOut, output, failureReason }
}

function readVerification(value: unknown, field: string): AutofixVerification | null {
  if (value === undefined || value === null) return null
  if (!isRecord(value)) invalid(`${field} must be an object.`)
  const status = readEnum(value.status, `${field}.status`, AUTOFIX_VERIFICATION_STATUSES)
  const failureReason = readReason(value.failureReason, `${field}.failureReason`)
  const completedAt = readTimestamp(value.completedAt, `${field}.completedAt`)
  return { status, failureReason, completedAt }
}

function readAttempt(value: unknown, field: string): AutofixAttempt {
  if (!isRecord(value)) invalid(`${field} must be an object.`)
  const attemptNumber = readInt(value.attemptNumber, `${field}.attemptNumber`, { min: 1, max: MAX_ATTEMPTS })
  if (attemptNumber === null) invalid(`${field}.attemptNumber is required.`)
  const status = readEnum(value.status, `${field}.status`, AUTOFIX_ATTEMPT_STATUSES)
  const findingKeysRaw = value.findingKeys === undefined || value.findingKeys === null ? [] : value.findingKeys
  if (!Array.isArray(findingKeysRaw) || findingKeysRaw.length > MAX_FINDING_REFS) invalid(`${field}.findingKeys is invalid.`)
  const findingKeys: string[] = []
  for (const key of findingKeysRaw) {
    if (typeof key !== 'string' || !FINDING_KEY_PATTERN.test(key)) invalid(`${field}.findingKeys contains an invalid key.`)
    if (!findingKeys.includes(key)) findingKeys.push(key)
  }
  const changedRaw = value.changedFiles === undefined || value.changedFiles === null ? [] : value.changedFiles
  if (!Array.isArray(changedRaw) || changedRaw.length > MAX_CHANGED_FILES) invalid(`${field}.changedFiles is invalid.`)
  const changedFiles: string[] = []
  for (const path of changedRaw) {
    const safe = readSafePath(path, `${field}.changedFiles[]`)
    if (!changedFiles.includes(safe)) changedFiles.push(safe)
  }
  let commitSha: string | null = null
  if (value.commitSha !== undefined && value.commitSha !== null) {
    if (typeof value.commitSha !== 'string') invalid(`${field}.commitSha is invalid.`)
    const lower = value.commitSha.toLowerCase()
    if (!SHA_PATTERN.test(lower)) invalid(`${field}.commitSha is invalid.`)
    commitSha = lower
  }
  let commitUrl: string | null = null
  if (value.commitUrl !== undefined && value.commitUrl !== null) {
    if (typeof value.commitUrl !== 'string' || value.commitUrl.length > 300) invalid(`${field}.commitUrl is invalid.`)
    let parsed: URL
    try {
      parsed = new URL(value.commitUrl)
    } catch {
      invalid(`${field}.commitUrl is invalid.`)
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.search || parsed.hash) {
      invalid(`${field}.commitUrl is invalid.`)
    }
    commitUrl = value.commitUrl
  }
  if (commitUrl && !commitSha) invalid(`${field}.commitUrl requires commitSha.`)
  const startedAt = readTimestamp(value.startedAt, `${field}.startedAt`)
  const completedAt = readTimestamp(value.completedAt, `${field}.completedAt`)
  const failureReason = readReason(value.failureReason, `${field}.failureReason`)
  let rollbackStatus: AutofixRollbackStatus | null = null
  if (value.rollbackStatus !== undefined && value.rollbackStatus !== null) {
    rollbackStatus = readEnum(value.rollbackStatus, `${field}.rollbackStatus`, AUTOFIX_ROLLBACK_STATUSES)
  }
  const test = readTestResult(value.test, `${field}.test`)
  const verification = readVerification(value.verification, `${field}.verification`)

  // Terminal attempts must carry the evidence their state claims and must
  // never claim a commit when the attempt failed or was rolled back.
  if (status === 'succeeded') {
    if (!commitSha) invalid(`${field} succeeded without a commit.`)
    if (!test || test.status !== 'passed') invalid(`${field} succeeded without passed tests.`)
    if (!verification || verification.status !== 'passed') {
      invalid(`${field} succeeded without independent verification.`)
    }
    if (rollbackStatus === 'verified' || rollbackStatus === 'failed' || rollbackStatus === 'not_verified') {
      invalid(`${field} succeeded after a rollback.`)
    }
    if (failureReason) invalid(`${field} cannot succeed with a failure reason.`)
    if (!startedAt || !completedAt) invalid(`${field} requires start and completion timestamps.`)
  } else if (status === 'unverified') {
    if (!commitSha) invalid(`${field} unverified commit has no commit.`)
    if (!test || test.status !== 'passed') invalid(`${field} unverified commit requires passed validation.`)
    if (verification && verification.status !== 'not_performed') {
      invalid(`${field} cannot be unverified when verification ran.`)
    }
    if (failureReason) invalid(`${field} cannot be unverified with a failure reason.`)
    if (!startedAt || !completedAt) invalid(`${field} requires start and completion timestamps.`)
  } else if (status === 'rolled_back') {
    if (commitSha) invalid(`${field} rolled back after a commit.`)
    if (rollbackStatus !== 'verified') invalid(`${field} rolled_back requires a verified rollback.`)
    if (!failureReason) invalid(`${field} rolled_back requires a failure reason.`)
    if (!startedAt || !completedAt) invalid(`${field} requires start and completion timestamps.`)
  } else if (status === 'failed') {
    if (commitSha) invalid(`${field} failed after a commit.`)
    if (!failureReason) invalid(`${field} failed requires a failure reason.`)
    if (rollbackStatus === 'verified') invalid(`${field} failed cannot claim a verified rollback.`)
    if (!startedAt || !completedAt) invalid(`${field} requires start and completion timestamps.`)
  } else {
    if (commitSha) invalid(`${field} is running after a commit.`)
    if (completedAt) invalid(`${field} is running with a completion timestamp.`)
  }
  return {
    attemptNumber,
    status,
    findingKeys,
    changedFiles,
    commitSha,
    commitUrl,
    startedAt,
    completedAt,
    failureReason,
    rollbackStatus,
    test,
    verification,
  }
}

export function validateAutofixPayload(raw: unknown, field = 'autofix'): AutofixPayload {
  if (!isRecord(raw)) invalid(`${field} must be an object.`)
  const enabled = readBoolean(raw.enabled, `${field}.enabled`)
  const status = readEnum(raw.status, `${field}.status`, AUTOFIX_STATUSES)
  const maxAttempts = readInt(raw.maxAttempts, `${field}.maxAttempts`, { min: 1, max: 5, optional: true })
  const eligibleCount = readInt(raw.eligibleCount, `${field}.eligibleCount`, { min: 0, max: MAX_FINDING_REFS }) ?? 0
  const excludedCount = readInt(raw.excludedCount, `${field}.excludedCount`, { min: 0, max: MAX_FINDING_REFS }) ?? 0

  const reasonsRaw = raw.exclusionReasons === undefined || raw.exclusionReasons === null ? {} : raw.exclusionReasons
  if (!isRecord(reasonsRaw)) invalid(`${field}.exclusionReasons must be an object.`)
  const exclusionReasons: Record<string, number> = {}
  let reasonSum = 0
  for (const [key, value] of Object.entries(reasonsRaw)) {
    if (!REASON_PATTERN.test(key)) invalid(`${field}.exclusionReasons has an invalid reason.`)
    const count = readInt(value, `${field}.exclusionReasons.${key}`, { min: 0, max: 10_000 })
    if (count === null) continue
    if (count > 0) {
      exclusionReasons[key] = count
      reasonSum += count
    }
  }
  if (reasonSum !== excludedCount) invalid(`${field}.exclusionReasons does not match excludedCount.`)

  const eligibleRaw = raw.eligibleFindings === undefined || raw.eligibleFindings === null ? [] : raw.eligibleFindings
  if (!Array.isArray(eligibleRaw) || eligibleRaw.length > MAX_FINDING_REFS) invalid(`${field}.eligibleFindings is invalid.`)
  const eligibleFindings = eligibleRaw.map((item, index) => readFindingRef(item, `${field}.eligibleFindings[${index}]`, false))
  if (eligibleFindings.length !== eligibleCount) invalid(`${field}.eligibleCount does not match eligibleFindings.`)

  const excludedRaw = raw.excludedFindings === undefined || raw.excludedFindings === null ? [] : raw.excludedFindings
  if (!Array.isArray(excludedRaw) || excludedRaw.length > MAX_FINDING_REFS) invalid(`${field}.excludedFindings is invalid.`)
  const excludedFindings = excludedRaw.map((item, index) => readFindingRef(item, `${field}.excludedFindings[${index}]`, true))
  if (excludedFindings.length !== excludedCount) invalid(`${field}.excludedCount does not match excludedFindings.`)

  const attemptsRaw = raw.attempts === undefined || raw.attempts === null ? [] : raw.attempts
  if (!Array.isArray(attemptsRaw) || attemptsRaw.length > MAX_ATTEMPTS) invalid(`${field}.attempts is invalid.`)
  const attempts = attemptsRaw.map((item, index) => readAttempt(item, `${field}.attempts[${index}]`))
  for (let index = 0; index < attempts.length; index += 1) {
    if (attempts[index].attemptNumber !== index + 1) invalid(`${field}.attempts must be numbered 1 to N in order.`)
  }

  const startedAt = readTimestamp(raw.startedAt, `${field}.startedAt`)
  const completedAt = readTimestamp(raw.completedAt, `${field}.completedAt`)
  const failureReason = readReason(raw.failureReason, `${field}.failureReason`)

  if (status === 'disabled') {
    if (enabled) invalid(`${field}.status disabled requires enabled=false.`)
  } else if (!enabled) {
    invalid(`${field}.status ${status} requires enabled=true.`)
  }
  if (status === 'disabled' || status === 'not_eligible' || status === 'skipped') {
    if (attempts.length > 0) invalid(`${field}.status ${status} cannot include attempts.`)
  }
  if (status === 'not_eligible') {
    if (eligibleCount !== 0) invalid(`${field}.status not_eligible requires zero eligible findings.`)
  }
  if (status === 'running') {
    if (completedAt) invalid(`${field} running cannot have a completion timestamp.`)
    if (attempts.some((attempt) => attempt.status === 'succeeded' || attempt.status === 'unverified')) {
      invalid(`${field} running cannot include a committed attempt.`)
    }
  }
  if (status === 'succeeded' || status === 'unverified') {
    const committed = attempts.filter((attempt) => attempt.commitSha !== null)
    if (committed.length !== 1 || committed[0].status !== status) {
      invalid(`${field}.status ${status} requires exactly one matching committed attempt.`)
    }
  } else if (attempts.some((attempt) => attempt.commitSha !== null)) {
    invalid(`${field} cannot include a commit without succeeded or unverified status.`)
  }
  if (status === 'rolled_back' || status === 'failed') {
    if (attempts.some((attempt) => attempt.status === 'running')) invalid(`${field} cannot finish with a running attempt.`)
  }
  if (status === 'succeeded' || status === 'unverified' || status === 'rolled_back' || status === 'failed') {
    if (!startedAt || !completedAt) invalid(`${field} requires start and completion timestamps.`)
  }
  if (status === 'succeeded' || status === 'unverified') {
    if (failureReason) invalid(`${field} cannot succeed with a failure reason.`)
  }
  if ((status === 'rolled_back' || status === 'failed') && attempts.length > 0) {
    // Failure reasons on attempts explain per-attempt outcomes; the overall
    // reason is optional when at least one attempt carries one.
    const hasAttemptReason = attempts.some((attempt) => attempt.failureReason)
    if (!failureReason && !hasAttemptReason) invalid(`${field} requires a failure reason.`)
  }

  return {
    enabled,
    status,
    maxAttempts,
    eligibleCount,
    excludedCount,
    exclusionReasons,
    eligibleFindings,
    excludedFindings,
    attempts,
    startedAt,
    completedAt,
    failureReason,
  }
}

// --- Persistence ------------------------------------------------------------

type ReviewAutofixRow = {
  review_id: string
  workspace_id: string
  enabled: number
  status: string
  max_attempts: number | null
  eligible_count: number
  excluded_count: number
  exclusion_reasons: string | null
  eligible_findings: string | null
  excluded_findings: string | null
  started_at: string | null
  completed_at: string | null
  failure_reason: string | null
}

type FixAttemptRow = {
  id: string
  workspace_id: string
  review_id: string
  attempt_number: number
  status: string
  state: string | null
  commit_sha: string | null
  commit_url: string | null
  changed_files: string | null
  findings: string | null
  started_at: string | null
  completed_at: string | null
  failure_reason: string | null
  rollback_status: string | null
}

type VerificationRow = {
  id: string
  fix_attempt_id: string
  kind: string | null
  command: string
  exit_code: number | null
  status: string
  evidence: string | null
  failure_reason: string | null
  timed_out: number | null
  verified: number | null
}

const TERMINAL_OVERALL: AutofixStatus[] = [
  'disabled',
  'not_eligible',
  'skipped',
  'succeeded',
  'unverified',
  'failed',
  'rolled_back',
]
const TERMINAL_ATTEMPT: AutofixAttemptStatus[] = ['succeeded', 'unverified', 'failed', 'rolled_back']

function normalizeLegacyAttemptState(row: FixAttemptRow): string {
  if (row.state && row.state !== 'proposed') return row.state
  if (row.status === 'applied') return 'succeeded'
  if (row.status === 'failed') return 'failed'
  if (row.status === 'rejected') return 'rolled_back'
  return 'running'
}

function legacyStatusForAttempt(state: AutofixAttemptStatus): string {
  if (state === 'succeeded' || state === 'unverified') return 'applied'
  if (state === 'rolled_back') return 'rejected'
  if (state === 'failed') return 'failed'
  return 'proposed'
}

function dbTestStatus(status: AutofixTestStatus): string {
  return status
}

function dbIndependentStatus(status: AutofixVerificationStatus): string {
  if (status === 'passed') return 'passed'
  if (status === 'failed') return 'failed'
  if (status === 'unavailable') return 'error'
  return 'not_run'
}

function jsonOrNull(value: unknown): string {
  return JSON.stringify(value)
}

function sameTest(existing: VerificationRow | undefined, incoming: AutofixTestResult | null): boolean {
  if (!incoming) return existing === undefined
  if (!existing) return false
  return (
    existing.status === dbTestStatus(incoming.status) &&
    (existing.command ?? '') === (incoming.command ?? (incoming.kind === 'basic_validation' ? 'basic deterministic syntax validation' : '')) &&
    (existing.exit_code ?? null) === (incoming.exitCode ?? null) &&
    (existing.timed_out ?? 0) === (incoming.timedOut ? 1 : 0) &&
    (existing.evidence ?? null) === (incoming.output ?? null) &&
    (existing.failure_reason ?? null) === (incoming.failureReason ?? null)
  )
}

function sameIndependent(existing: VerificationRow | undefined, incoming: AutofixVerification | null): boolean {
  if (!incoming) return existing === undefined
  if (!existing) return false
  const verified = incoming.status === 'passed' ? 1 : incoming.status === 'failed' ? 0 : null
  return (
    existing.status === dbIndependentStatus(incoming.status) &&
    (existing.verified ?? null) === verified &&
    (existing.failure_reason ?? null) === (incoming.failureReason ?? null)
  )
}

function sameTerminalAttempt(
  row: FixAttemptRow,
  existingTest: VerificationRow | undefined,
  existingIndependent: VerificationRow | undefined,
  incoming: AutofixAttempt,
): boolean {
  return (
    normalizeLegacyAttemptState(row) === incoming.status &&
    (row.commit_sha ?? null) === (incoming.commitSha ?? null) &&
    (row.commit_url ?? null) === (incoming.commitUrl ?? null) &&
    (row.started_at ?? null) === (incoming.startedAt ?? null) &&
    (row.completed_at ?? null) === (incoming.completedAt ?? null) &&
    (row.failure_reason ?? null) === (incoming.failureReason ?? null) &&
    (row.rollback_status ?? null) === (incoming.rollbackStatus ?? null) &&
    (row.changed_files ?? null) === jsonOrNull(incoming.changedFiles) &&
    (row.findings ?? null) === jsonOrNull(incoming.findingKeys) &&
    sameTest(existingTest, incoming.test) &&
    sameIndependent(existingIndependent, incoming.verification)
  )
}

function sameTerminalReview(existing: ReviewAutofixRow, incoming: AutofixPayload): boolean {
  return (
    existing.enabled === (incoming.enabled ? 1 : 0) &&
    existing.status === incoming.status &&
    (existing.max_attempts ?? null) === (incoming.maxAttempts ?? null) &&
    existing.eligible_count === incoming.eligibleCount &&
    existing.excluded_count === incoming.excludedCount &&
    (existing.exclusion_reasons ?? null) === jsonOrNull(incoming.exclusionReasons) &&
    (existing.eligible_findings ?? null) === jsonOrNull(incoming.eligibleFindings) &&
    (existing.excluded_findings ?? null) === jsonOrNull(incoming.excludedFindings) &&
    (existing.started_at ?? null) === (incoming.startedAt ?? null) &&
    (existing.completed_at ?? null) === (incoming.completedAt ?? null) &&
    (existing.failure_reason ?? null) === (incoming.failureReason ?? null)
  )
}

export async function ingestAutofixForReview(
  db: D1Database,
  params: {
    workspaceId: string
    reviewId: string
    repoOwner: string
    repoName: string
    autofix: AutofixPayload
  },
): Promise<{ reviewId: string; status: string; attempts: number; ignored: boolean }> {
  const { workspaceId, reviewId, repoOwner, repoName, autofix } = params
  const now = new Date().toISOString()

  const existingReviewAutofix = await db
    .prepare('SELECT * FROM review_autofixes WHERE review_id = ? AND workspace_id = ?')
    .bind(reviewId, workspaceId)
    .first<ReviewAutofixRow>()

  if (existingReviewAutofix) {
    const existingStatus = existingReviewAutofix.status as AutofixStatus
    const allowed: Record<string, AutofixStatus[]> = {
      disabled: ['disabled'],
      not_eligible: ['not_eligible'],
      skipped: ['skipped'],
      running: ['running', 'skipped', 'succeeded', 'unverified', 'failed', 'rolled_back'],
      succeeded: ['succeeded'],
      unverified: ['unverified'],
      failed: ['failed'],
      rolled_back: ['rolled_back'],
    }
    if (!allowed[existingStatus]?.includes(autofix.status)) {
      throw new ActionIngestError(
        409,
        'invalid_state_transition',
        `Auto-Fix state cannot move from ${existingStatus} to ${autofix.status}.`,
      )
    }
    if (TERMINAL_OVERALL.includes(existingStatus) && !sameTerminalReview(existingReviewAutofix, autofix)) {
      throw new ActionIngestError(409, 'conflict', 'Auto-Fix report conflicts with the stored result.')
    }
  }

  const existingAttemptRows = await db
    .prepare('SELECT * FROM fix_attempts WHERE workspace_id = ? AND review_id = ? ORDER BY attempt_number ASC')
    .bind(workspaceId, reviewId)
    .all<FixAttemptRow>()
  const existingAttempts = existingAttemptRows.results ?? []
  if (autofix.attempts.length < existingAttempts.length) {
    throw new ActionIngestError(409, 'attempt_history_mismatch', 'A later report cannot remove earlier attempts.')
  }
  for (let index = 0; index < existingAttempts.length; index += 1) {
    const existing = existingAttempts[index]
    const incoming = autofix.attempts[index]
    if (!incoming || incoming.attemptNumber !== existing.attempt_number) {
      throw new ActionIngestError(409, 'attempt_history_mismatch', 'A later report cannot replace earlier attempts.')
    }
  }

  const verificationRows = existingAttempts.length
    ? await db
        .prepare(
          `SELECT vr.* FROM verification_runs vr
           JOIN fix_attempts fa ON fa.id = vr.fix_attempt_id
           WHERE fa.workspace_id = ? AND fa.review_id = ?`,
        )
        .bind(workspaceId, reviewId)
        .all<VerificationRow>()
    : { results: [] as VerificationRow[] }
  const verificationByAttempt = new Map<string, { test?: VerificationRow; independent?: VerificationRow }>()
  for (const row of verificationRows.results ?? []) {
    const entry = verificationByAttempt.get(row.fix_attempt_id) ?? {}
    if (row.kind === 'independent') entry.independent = row
    else entry.test = row
    verificationByAttempt.set(row.fix_attempt_id, entry)
  }

  const statements: D1PreparedStatement[] = []
  let changed = false

  // Validate and plan attempt rows before writing anything.
  const plannedAttempts: Array<{
    existing: FixAttemptRow | undefined
    attempt: AutofixAttempt
    id: string
    skip: boolean
  }> = []
  let previousMaxAttempt = existingAttempts.length
  for (const attempt of autofix.attempts) {
    const existing = existingAttempts.find((row) => row.attempt_number === attempt.attemptNumber)
    if (existing) {
      const existingState = normalizeLegacyAttemptState(existing) as AutofixAttemptStatus
      if (TERMINAL_ATTEMPT.includes(existingState)) {
        if (attempt.status !== existingState) {
          throw new ActionIngestError(
            409,
            'invalid_state_transition',
            `Attempt ${attempt.attemptNumber} cannot move from ${existingState} to ${attempt.status}.`,
          )
        }
        const rows = verificationByAttempt.get(existing.id) ?? {}
        if (!sameTerminalAttempt(existing, rows.test, rows.independent, attempt)) {
          throw new ActionIngestError(409, 'conflict', `Attempt ${attempt.attemptNumber} conflicts with the stored attempt.`)
        }
        plannedAttempts.push({ existing, attempt, id: existing.id, skip: true })
        continue
      }
      // Existing attempt is still running. It may update or finish, but it
      // cannot gain a commit without the required verified terminal state
      // (already enforced by validation) or rewrite its number.
    } else {
      if (attempt.attemptNumber !== previousMaxAttempt + 1) {
        throw new ActionIngestError(409, 'invalid_attempt_sequence', 'Attempts must be reported in order.')
      }
      const previous = autofix.attempts[attempt.attemptNumber - 2]
      if (previous && previous.status === 'running') {
        throw new ActionIngestError(409, 'invalid_attempt_sequence', 'A new attempt cannot start before the previous attempt finished.')
      }
      previousMaxAttempt = attempt.attemptNumber
    }
    const id = existing?.id ?? crypto.randomUUID()
    plannedAttempts.push({ existing, attempt, id, skip: false })
  }

  for (const plan of plannedAttempts) {
    if (plan.skip) continue
    changed = true
    const { attempt, id, existing } = plan
    const expectedCommitUrl = attempt.commitSha
      ? `https://github.com/${repoOwner}/${repoName}/commit/${attempt.commitSha}`
      : null
    if (attempt.commitUrl && expectedCommitUrl && attempt.commitUrl.toLowerCase() !== expectedCommitUrl.toLowerCase()) {
      throw new ActionIngestError(400, 'invalid_payload', 'Commit URL does not match the repository and commit.')
    }

    if (existing) {
      statements.push(
        db
          .prepare(
            `UPDATE fix_attempts
             SET status = ?, state = ?, commit_sha = ?, commit_url = ?, changed_files = ?, findings = ?,
                 started_at = ?, completed_at = ?, failure_reason = ?, rollback_status = ?
             WHERE id = ? AND workspace_id = ? AND review_id = ?`,
          )
          .bind(
            legacyStatusForAttempt(attempt.status),
            attempt.status,
            attempt.commitSha,
            expectedCommitUrl,
            jsonOrNull(attempt.changedFiles),
            jsonOrNull(attempt.findingKeys),
            attempt.startedAt,
            attempt.completedAt,
            attempt.failureReason,
            attempt.rollbackStatus,
            id,
            workspaceId,
            reviewId,
          ),
      )
    } else {
      statements.push(
        db
          .prepare(
            `INSERT INTO fix_attempts
               (id, workspace_id, review_id, attempt_number, status, state, commit_sha, commit_url,
                changed_files, findings, started_at, completed_at, failure_reason, rollback_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            workspaceId,
            reviewId,
            attempt.attemptNumber,
            legacyStatusForAttempt(attempt.status),
            attempt.status,
            attempt.commitSha,
            expectedCommitUrl,
            jsonOrNull(attempt.changedFiles),
            jsonOrNull(attempt.findingKeys),
            attempt.startedAt,
            attempt.completedAt,
            attempt.failureReason,
            attempt.rollbackStatus,
            attempt.startedAt ?? now,
          ),
      )
    }

    const existingRows = verificationByAttempt.get(id)

    if (attempt.test) {
      const test = attempt.test
      const command =
        test.command ?? (test.kind === 'basic_validation' ? 'basic deterministic syntax validation' : 'not configured')
      if (existingRows?.test) {
        statements.push(
          db
            .prepare(
              `UPDATE verification_runs
               SET kind = 'test', command = ?, exit_code = ?, status = ?, evidence = ?,
                   failure_reason = ?, timed_out = ?
               WHERE id = ? AND workspace_id = ?`,
            )
            .bind(
              command,
              test.exitCode,
              dbTestStatus(test.status),
              test.output,
              test.failureReason,
              test.timedOut ? 1 : 0,
              existingRows.test.id,
              workspaceId,
            ),
        )
      } else {
        statements.push(
          db
            .prepare(
              `INSERT INTO verification_runs
                 (id, workspace_id, fix_attempt_id, kind, command, exit_code, status, evidence,
                  failure_reason, timed_out, verified, created_at)
               VALUES (?, ?, ?, 'test', ?, ?, ?, ?, ?, ?, NULL, ?)`,
            )
            .bind(
              crypto.randomUUID(),
              workspaceId,
              id,
              command,
              test.exitCode,
              dbTestStatus(test.status),
              test.output,
              test.failureReason,
              test.timedOut ? 1 : 0,
              now,
            ),
        )
      }
    }

    if (attempt.verification) {
      const verification = attempt.verification
      const verified =
        verification.status === 'passed' ? 1 : verification.status === 'failed' ? 0 : null
      if (existingRows?.independent) {
        statements.push(
          db
            .prepare(
              `UPDATE verification_runs
               SET kind = 'independent', command = 'independent verification', exit_code = NULL,
                   status = ?, evidence = NULL, failure_reason = ?, timed_out = 0, verified = ?
               WHERE id = ? AND workspace_id = ?`,
            )
            .bind(
              dbIndependentStatus(verification.status),
              verification.failureReason,
              verified,
              existingRows.independent.id,
              workspaceId,
            ),
        )
      } else {
        statements.push(
          db
            .prepare(
              `INSERT INTO verification_runs
                 (id, workspace_id, fix_attempt_id, kind, command, exit_code, status, evidence,
                  failure_reason, timed_out, verified, created_at)
               VALUES (?, ?, ?, 'independent', 'independent verification', NULL, ?, NULL, ?, 0, ?, ?)`,
            )
            .bind(
              crypto.randomUUID(),
              workspaceId,
              id,
              dbIndependentStatus(verification.status),
              verification.failureReason,
              verified,
              now,
            ),
        )
      }
    }
  }

  if (!changed && existingReviewAutofix && existingReviewAutofix.status === autofix.status) {
    // Fully idempotent duplicate of a terminal report.
    return {
      reviewId,
      status: autofix.status,
      attempts: existingAttempts.length,
      ignored: true,
    }
  }

  const values = [
    autofix.enabled ? 1 : 0,
    autofix.status,
    autofix.maxAttempts,
    autofix.eligibleCount,
    autofix.excludedCount,
    jsonOrNull(autofix.exclusionReasons),
    jsonOrNull(autofix.eligibleFindings),
    jsonOrNull(autofix.excludedFindings),
    autofix.startedAt,
    autofix.completedAt,
    autofix.failureReason,
    now,
  ] as const

  if (existingReviewAutofix) {
    statements.push(
      db
        .prepare(
          `UPDATE review_autofixes
           SET enabled = ?, status = ?, max_attempts = ?, eligible_count = ?, excluded_count = ?,
               exclusion_reasons = ?, eligible_findings = ?, excluded_findings = ?,
               started_at = ?, completed_at = ?, failure_reason = ?, updated_at = ?
           WHERE review_id = ? AND workspace_id = ?`,
        )
        .bind(...values, reviewId, workspaceId),
    )
  } else {
    statements.push(
      db
        .prepare(
          `INSERT INTO review_autofixes
             (review_id, workspace_id, enabled, status, max_attempts, eligible_count, excluded_count,
              exclusion_reasons, eligible_findings, excluded_findings, started_at, completed_at,
              failure_reason, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          reviewId,
          workspaceId,
          autofix.enabled ? 1 : 0,
          autofix.status,
          autofix.maxAttempts,
          autofix.eligibleCount,
          autofix.excludedCount,
          jsonOrNull(autofix.exclusionReasons),
          jsonOrNull(autofix.eligibleFindings),
          jsonOrNull(autofix.excludedFindings),
          autofix.startedAt,
          autofix.completedAt,
          autofix.failureReason,
          now,
        ),
    )
  }

  await db.batch(statements)
  return {
    reviewId,
    status: autofix.status,
    attempts: Math.max(existingAttempts.length, autofix.attempts.length),
    ignored: false,
  }
}
