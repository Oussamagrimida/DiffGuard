import { CheckCircle2, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '../components/Button'
import { Logo } from '../components/Logo'
import { Banner } from '../components/ui/Banner'
import { inviteUi } from '../content'
import { ApiError, apiRequest, apiPost } from '../lib/api'
import { useSession } from '../lib/session'

type InvitationInspection =
  | { valid: true; workspaceId: string; workspaceName: string; role: 'admin' | 'member'; email: string; expiresAt: string }
  | { valid: false; reason: 'invalid' | 'expired' | 'used' | 'revoked' | 'email_mismatch'; workspaceName?: string }

const reasonMessages: Record<string, string> = {
  invalid: inviteUi.invalid,
  expired: inviteUi.expired,
  used: inviteUi.used,
  revoked: inviteUi.revoked,
  email_mismatch: inviteUi.emailMismatch,
}

export function InvitePage({ token }: { token: string }) {
  const { status: sessionStatus, me } = useSession()
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading')
  const [inspection, setInspection] = useState<InvitationInspection | null>(null)
  const [accepting, setAccepting] = useState(false)
  const [acceptError, setAcceptError] = useState<string | null>(null)
  const [accepted, setAccepted] = useState<{ workspaceName: string; workspaceId: string } | null>(null)

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const result = await apiRequest<{ invitation: InvitationInspection }>(
        `/invitations/${encodeURIComponent(token)}`,
      )
      setInspection(result.invitation)
      setStatus('ready')
    } catch {
      setStatus('error')
    }
  }, [token])

  useEffect(() => {
    if (sessionStatus === 'ready' && me) void load()
  }, [sessionStatus, me, load])

  async function accept() {
    if (accepting) return
    setAccepting(true)
    setAcceptError(null)
    try {
      const result = await apiPost<{ workspace: { id: string; name: string } }>(
        `/invitations/${encodeURIComponent(token)}/accept`,
        {},
      )
      setAccepted({ workspaceName: result.workspace.name, workspaceId: result.workspace.id })
    } catch (error) {
      setAcceptError(error instanceof ApiError ? error.message : inviteUi.acceptFailed)
    } finally {
      setAccepting(false)
    }
  }

  return (
    <div className="relative isolate flex min-h-dvh flex-col items-center justify-center bg-bg px-5">
      <Logo className="absolute left-5 top-6" />
      <div className="w-full max-w-md rounded-[20px] border border-line-strong bg-panel p-7 text-center shadow-[var(--shadow-dialog)]">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-fg">{inviteUi.title}</h1>

        {accepted ? (
          <>
            <CheckCircle2 className="mx-auto mt-4 size-6 text-ok" aria-hidden />
            <p className="mt-3 text-[16px] font-semibold text-fg">{inviteUi.successTitle}</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{inviteUi.successText(accepted.workspaceName)}</p>
            <Button href="/dashboard" className="mt-5 w-full">
              {inviteUi.openWorkspaceCta}
            </Button>
          </>
        ) : !me ? (
          <>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">
              Sign in with GitHub to check and accept this invitation.
            </p>
            <Button href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="mt-5 w-full">
              {inviteUi.signInCta}
            </Button>
          </>
        ) : status === 'loading' ? (
          <p className="mt-4 flex items-center justify-center gap-2 text-[13px] text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {inviteUi.loading}
          </p>
        ) : status === 'error' || !inspection ? (
          <div className="mt-4 space-y-4">
            <Banner tone="danger" className="text-left">
              {inviteUi.invalid}
            </Banner>
            <Button href="/dashboard" variant="secondary" className="w-full">
              Return to workspace
            </Button>
          </div>
        ) : inspection.valid ? (
          <>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">
              {inviteUi.roleLine(
                inspection.role === 'admin' ? 'admin' : 'member',
                inspection.workspaceName,
              )}
            </p>
            <p className="mt-1 break-all text-[12px] text-faint">{inspection.email}</p>
            {acceptError ? (
              <Banner tone="danger" className="mt-3 text-left">
                {acceptError}
              </Banner>
            ) : null}
            <Button
              onClick={() => void accept()}
              loading={accepting}
              loadingLabel={inviteUi.accepting}
              className="mt-5 w-full"
            >
              {inviteUi.acceptCta}
            </Button>
          </>
        ) : (
          <div className="mt-4 space-y-4">
            <Banner tone="warning" className="text-left">
              {inspection.reason === 'email_mismatch'
                ? inviteUi.emailMismatchSignedIn(me.user.email)
                : reasonMessages[inspection.reason] ?? inviteUi.invalid}
            </Banner>
            {inspection.reason === 'email_mismatch' ? (
              <p className="text-[12px] text-faint">{inviteUi.emailMismatch}</p>
            ) : null}
            <Button href="/dashboard" variant="secondary" className="w-full">
              Return to workspace
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
