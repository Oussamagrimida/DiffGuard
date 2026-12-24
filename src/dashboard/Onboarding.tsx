import { AlertTriangle, ArrowRight, CheckCircle2, Circle, Copy, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { onboardingUi } from '../content'
import { ApiError, apiRequest } from '../lib/api'
import { cx } from '../lib/cx'

export function workflowExample(): string {
  return onboardingUi.workflowYaml
}

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="mt-2">
      <div className="flex items-center justify-between gap-2 rounded-t-control border border-line bg-white/[0.03] px-3 py-2">
        <code className="truncate font-mono text-[11px] text-muted">{onboardingUi.workflowFilePath}</code>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex h-8 items-center gap-1.5 rounded-control bg-white/[0.06] px-2.5 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
        >
          <Copy className="size-3.5" />
          {copied ? onboardingUi.copied : onboardingUi.copyCta}
        </button>
      </div>
      <pre className="max-h-[420px] overflow-auto rounded-b-control border border-t-0 border-line bg-black/25 p-3 font-mono text-[11px] leading-relaxed text-muted">
        {code}
      </pre>
    </div>
  )
}

type OnboardingStepView = {
  key: string
  title: string
  description: string
  complete: boolean
  userConfirmedOnly: boolean
  evidence: string
  actionHref: string | null
  actionLabel: string | null
}

export type OnboardingData = {
  workspace: { id: string; name: string; type: string; role: string }
  steps: OnboardingStepView[]
  completedSteps: number
  trackedSteps: number
  allComplete: boolean
  nextStepKey: string | null
  guidance: Array<{ key: string; title: string; description: string; href: string | null }>
  github: { appConfigured: boolean; webhookConfigured: boolean; installationHref: string }
  nvidia: { secretName: string; status: string; confirmedAt: string | null; confirmedByLogin: string | null }
  repositories: Array<{ id: string; fullName: string; workflowSecretsUrl: string; actionsUrl: string }>
}

function OnboardingView({ data }: { data: OnboardingData }) {
  return (
    <div className="mt-6 flex flex-col gap-5">
      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{onboardingUi.progressTitle}</h2>
          <p className="text-[12px] text-faint">
            {onboardingUi.progressText(data.completedSteps, data.trackedSteps)}
          </p>
        </div>
        <p className="mt-1.5 text-[13px] text-muted">{onboardingUi.resumeText}</p>
        <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
          <div
            className="h-full rounded-full bg-ok transition-all"
            style={{ width: `${Math.round((data.completedSteps / Math.max(1, data.trackedSteps)) * 100)}%` }}
          />
        </div>
        {data.allComplete ? (
          <p className="mt-4 rounded-control bg-ok/[0.08] px-4 py-3 text-[13px] text-ok">
            {onboardingUi.allCompleteTitle}. {onboardingUi.allCompleteText}
          </p>
        ) : null}

        <ol className="mt-5 flex flex-col gap-2">
          {data.steps.map((step, index) => (
            <li key={step.key} className="depth relative flex items-start gap-3 rounded-control bg-white/[0.02] px-4 py-3">
              <span
                className={cx(
                  'round mt-0.5 grid size-6 shrink-0 place-items-center text-[12px] font-medium',
                  step.complete ? 'bg-ok/15 text-ok' : 'bg-white/[0.06] text-muted',
                )}
              >
                {step.complete ? <CheckCircle2 className="size-3.5" /> : index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium text-fg">{step.title}</p>
                <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{step.description}</p>
                <p className="mt-1.5 text-[12px] leading-relaxed text-faint">
                  <span className="font-medium text-muted">{onboardingUi.evidenceLabel}:</span> {step.evidence}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <span
                  className={cx(
                    'rounded-[8px] px-2 py-1 text-[11px] font-medium',
                    step.complete ? 'bg-ok/10 text-ok' : 'bg-white/[0.06] text-muted',
                  )}
                >
                  {step.userConfirmedOnly ? onboardingUi.stepUserConfirmed : step.complete ? onboardingUi.stepDone : onboardingUi.stepPending}
                </span>
                {step.actionHref ? (
                  <a
                    href={step.actionHref}
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
                  >
                    {step.actionLabel ?? onboardingUi.actionCta}
                    <ArrowRight className="size-3" />
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
        <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{onboardingUi.workflowTitle}</h2>
        <p className="mt-1.5 max-w-3xl text-[13px] leading-relaxed text-muted">{onboardingUi.workflowText}</p>
        <CodeBlock code={workflowExample()} />
        <div className="mt-5">
          <h3 className="text-[14px] font-medium text-fg">{onboardingUi.secretsTitle}</h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{onboardingUi.secretsText}</p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {onboardingUi.secrets.map((secret) => (
              <li key={secret.name} className="rounded-control bg-white/[0.02] px-3.5 py-2.5 text-[12px] text-muted">
                <code className="font-mono text-fg/90">{secret.name}</code>
                <span className="ml-2">{secret.description}</span>
              </li>
            ))}
          </ul>
        </div>
        {data.repositories.length > 0 ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {data.repositories.map((repo) => (
              <a
                key={repo.id}
                href={repo.workflowSecretsUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-9 items-center gap-1.5 rounded-control bg-white/[0.06] px-3 text-[12px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
              >
                {onboardingUi.repositorySecretsLabel}: {repo.fullName}
                <ArrowRight className="size-3" />
              </a>
            ))}
          </div>
        ) : null}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{onboardingUi.guidanceTitle}</h2>
          <p className="mt-1.5 text-[13px] text-muted">{onboardingUi.guidanceText}</p>
          <ul className="mt-4 flex flex-col gap-2">
            {data.guidance.map((item) => (
              <li key={item.key} className="rounded-control bg-white/[0.02] px-3.5 py-3">
                <p className="text-[13px] font-medium text-fg">{item.title}</p>
                <p className="mt-1 text-[12px] leading-relaxed text-muted">{item.description}</p>
                {item.href ? (
                  <a
                    href={item.href}
                    className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-accent-2 underline-offset-4 hover:underline"
                  >
                    {onboardingUi.actionCta}
                    <ArrowRight className="size-3" />
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </section>

        <section className="depth relative rounded-card bg-surface p-5 shadow-glow sm:p-6">
          <h2 className="text-[16px] font-semibold tracking-[-0.015em]">{onboardingUi.troubleshootingTitle}</h2>
          <p className="mt-1.5 text-[13px] text-muted">{onboardingUi.troubleshootingText}</p>
          <dl className="mt-4 flex flex-col gap-2">
            {onboardingUi.troubleshooting.map((item) => (
              <div key={item.q} className="rounded-control bg-white/[0.02] px-3.5 py-3">
                <dt className="text-[13px] font-medium text-fg">{item.q}</dt>
                <dd className="mt-1 text-[12px] leading-relaxed text-muted">{item.a}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[12px] text-faint">{onboardingUi.revisitText}</p>
        </section>
      </div>
    </div>
  )
}

export function OnboardingPage({
  workspaceId,
  initialOnboarding,
}: {
  workspaceId: string
  initialOnboarding?: OnboardingData
}) {
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>(initialOnboarding ? 'ready' : 'loading')
  const [data, setData] = useState<OnboardingData | null>(initialOnboarding ?? null)

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const result = await apiRequest<{ onboarding: OnboardingData }>(
        `/workspaces/${encodeURIComponent(workspaceId)}/onboarding`,
      )
      setData(result.onboarding)
      setStatus('ready')
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        window.location.replace('/login')
        return
      }
      setStatus('error')
    }
  }, [workspaceId])

  useEffect(() => {
    if (!initialOnboarding) void load()
  }, [load, initialOnboarding])

  if (status === 'loading') {
    return (
      <div className="mt-6 flex flex-col gap-4" role="status" aria-label={onboardingUi.loadingLabel}>
        {[0, 1].map((item) => (
          <div key={item} className="depth relative h-40 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
        ))}
      </div>
    )
  }

  if (status === 'error' || !data) {
    return (
      <div className="depth relative mt-6 rounded-card bg-surface p-6 shadow-glow" role="alert">
        <p className="flex items-start gap-2 text-[14px] text-muted">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {onboardingUi.loadError}
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-control bg-fg px-4 text-[13px] font-medium text-bg transition-colors hover:bg-white"
        >
          <RefreshCw className="size-3.5" />
          {onboardingUi.retry}
        </button>
      </div>
    )
  }

  return <OnboardingView data={data} />
}

export function OnboardingEmptyHint() {
  return (
    <p className="flex items-start gap-2 text-[12px] text-faint">
      <Circle className="mt-0.5 size-3.5 shrink-0" />
      {onboardingUi.resumeText}
    </p>
  )
}
