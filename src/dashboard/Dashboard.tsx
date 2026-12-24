import {
  AlertTriangle,
  Folder,
  GitPullRequest,
  Key,
  LayoutDashboard,
  Rocket,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
} from 'lucide-react'
import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'

import { AccountMenu } from '../components/AccountMenu'
import { Logo } from '../components/Logo'
import { UserAvatar } from '../components/UserAvatar'
import { dashboard } from '../content'
import { cx } from '../lib/cx'
import { useSession } from '../lib/session'
import {
  AutoFixPage,
  FindingsPage,
  VerificationPage,
} from './ActivityLists'
import { AIProvidersPage } from './AIProviders'
import { OnboardingPage } from './Onboarding'
import { OverviewPage } from './Overview'
import { RepositoriesPage } from './Repositories'
import { ReviewsPage } from './Reviews'
import { SettingsPage } from './Settings'
import { TeamPage } from './Team'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'

const icons: Record<string, ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  onboarding: Rocket,
  repositories: Folder,
  reviews: GitPullRequest,
  'pull-requests': GitPullRequest,
  findings: AlertTriangle,
  autofix: Wrench,
  verification: ShieldCheck,
  'ai-providers': Key,
  team: Users,
  settings: Settings,
}

function DashboardSkeleton() {
  return (
    <div className="flex min-h-dvh bg-bg" role="status" aria-label={dashboard.loadingLabel}>
      <aside className="hidden w-[232px] shrink-0 flex-col border-r border-line bg-surface/60 p-3 lg:flex">
        <div className="px-2 py-2">
          <Logo />
        </div>
        <div className="mt-5 flex flex-col gap-2" aria-hidden>
          {[0, 1, 2, 3, 4].map((item) => (
            <span key={item} className="h-9 animate-pulse rounded-control bg-white/[0.04]" />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between gap-3 border-b border-line px-5 lg:px-8">
          <Logo className="lg:hidden" />
          <span className="hidden h-4 w-32 animate-pulse rounded bg-white/[0.06] lg:block" aria-hidden />
          <span className="h-10 w-28 animate-pulse rounded-control bg-white/[0.06]" aria-hidden />
        </header>
        <main className="px-5 py-8 lg:px-8">
          <div className="mx-auto w-full max-w-[1040px]">
            <div aria-hidden>
              <span className="block h-7 w-40 animate-pulse rounded bg-white/[0.06]" />
              <span className="mt-3 block h-4 w-80 max-w-full animate-pulse rounded bg-white/[0.04]" />
            </div>
            <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden>
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="depth relative h-[112px] animate-pulse rounded-card-sm bg-surface shadow-glow" />
              ))}
            </div>
            <div className="depth relative mt-5 h-56 animate-pulse rounded-card bg-surface shadow-glow" aria-hidden />
          </div>
        </main>
      </div>
    </div>
  )
}

function Sidebar({ active, me }: { active: string; me: NonNullable<ReturnType<typeof useSession>['me']> }) {
  return (
    <aside className="sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col border-r border-line bg-surface/60 p-3 lg:flex">
      <div className="px-2 py-2">
        <Logo />
      </div>
      <div className="mt-4 rounded-control bg-white/[0.03] px-3 py-2.5">
        <WorkspaceSwitcher me={me} />
      </div>
      <nav className="mt-4 flex flex-col gap-0.5" aria-label="Dashboard">
        {dashboard.nav.map((item) => {
          const Icon = icons[item.key] ?? LayoutDashboard
          const isActive = item.key === active
          return (
            <a
              key={item.key}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={cx(
                'flex h-10 items-center gap-2.5 rounded-control px-3 text-[13px] transition-colors',
                isActive
                  ? 'depth relative bg-white/[0.06] text-fg'
                  : 'text-muted hover:bg-white/[0.04] hover:text-fg',
              )}
            >
              <Icon className="size-4" />
              {item.label}
            </a>
          )
        })}
      </nav>
      <div className="mt-auto flex items-center gap-2.5 border-t border-line px-2 pt-3">
        <UserAvatar user={me.user} size="size-7" />
        <div className="min-w-0">
          <p className="truncate text-[12px] font-medium text-fg">{me.user.name}</p>
          <p className="truncate text-[11px] text-faint">@{me.user.githubLogin}</p>
        </div>
      </div>
    </aside>
  )
}

function CenteredMessage({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col items-center justify-center px-5">
      <Logo className="absolute left-5 top-6" />
      <div className="depth relative w-full max-w-md rounded-card bg-surface p-7 text-center shadow-glow">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em]">{title}</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">{text}</p>
        {children}
      </div>
    </div>
  )
}

function PlaceholderSection({ section, page }: { section: string; page: { title: string; description: string; empty: string } }) {
  const Icon = icons[section] ?? LayoutDashboard
  return (
    <div className="depth relative mt-8 flex flex-col items-center rounded-card bg-surface px-6 py-14 text-center shadow-glow">
      <span className="depth relative grid size-11 place-items-center rounded-[14px] bg-white/[0.04] text-muted">
        <Icon className="size-4.5" />
      </span>
      <h2 className="mt-4 text-[16px] font-semibold tracking-[-0.015em]">{page.title}</h2>
      <p className="mt-2 max-w-md text-[14px] leading-relaxed text-muted">{page.empty}</p>
      <a
        href="/dashboard/repositories"
        className="mt-5 inline-flex h-10 items-center justify-center rounded-control bg-white/[0.06] px-4 text-[13px] font-medium text-fg transition-colors hover:bg-white/[0.1]"
      >
        {dashboard.overview.viewRepositories}
      </a>
    </div>
  )
}

// Authenticated dashboard. The shared session store reads /api/v1/auth/me:
// a missing, invalid or expired session returns 401 and the browser goes to the
// login page. Every panel uses real workspace data or an honest empty state.
export function Dashboard({ section, reviewId }: { section: string; reviewId?: string }) {
  const basePage = dashboard.pages[section] ?? dashboard.pages.overview
  const page =
    section === 'reviews' && reviewId
      ? { ...basePage, title: dashboard.reviews.detailTitle, description: dashboard.reviews.detailDescription }
      : basePage
  const { status, me, signOut, refresh } = useSession()
  const leavingRef = useRef(false)

  useEffect(() => {
    if (status === 'signedOut' && !leavingRef.current) window.location.replace('/login')
  }, [status])

  async function handleSignOut() {
    leavingRef.current = true
    await signOut()
    window.location.replace('/')
  }

  if (status === 'loading' || (status === 'ready' && !me)) {
    return <DashboardSkeleton />
  }

  if (status === 'signedOut') {
    return <DashboardSkeleton />
  }

  if (status === 'error' || !me) {
    return (
      <CenteredMessage title="Account unavailable" text={dashboard.loadError}>
        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex h-11 items-center justify-center rounded-control bg-fg px-5 text-[14px] font-medium text-bg transition-colors hover:bg-white"
          >
            Try again
          </button>
          <a
            href="/login"
            className="inline-flex h-11 items-center justify-center rounded-control text-[14px] text-muted transition-colors hover:text-fg"
          >
            Go to sign in
          </a>
        </div>
      </CenteredMessage>
    )
  }

  return (
    <div className="flex min-h-dvh bg-bg">
      <Sidebar active={section} me={me} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-line bg-bg/85 px-5 backdrop-blur-xl lg:px-8">
          <Logo className="lg:hidden" />
          <div className="hidden min-w-0 lg:block">
            <p className="text-[12px] text-faint">{dashboard.account.workspaceLabel}</p>
            <p className="truncate text-[14px] font-medium">{me.workspace.name}</p>
          </div>
          <AccountMenu me={me} onSignOut={handleSignOut} />
        </header>

        <div className="border-b border-line px-4 py-3 lg:hidden">
          <WorkspaceSwitcher me={me} />
        </div>

        <nav
          className="flex gap-1 overflow-x-auto border-b border-line px-4 py-2 lg:hidden"
          aria-label="Dashboard sections"
        >
          {dashboard.nav.map((item) => (
            <a
              key={item.key}
              href={item.href}
              aria-current={item.key === section ? 'page' : undefined}
              className={cx(
                'inline-flex h-9 shrink-0 items-center rounded-control px-3 text-[13px] transition-colors',
                item.key === section ? 'bg-white/[0.06] text-fg' : 'text-muted hover:text-fg',
              )}
            >
              {item.label}
            </a>
          ))}
        </nav>

        <main className="px-5 py-8 lg:px-8 lg:py-10">
          <div className="mx-auto w-full max-w-[1040px]">
            <div className="flex flex-col gap-1.5">
              <h1 className="text-[26px] font-semibold tracking-[-0.025em] sm:text-[28px]">{page.title}</h1>
              <p className="max-w-2xl text-[14px] leading-relaxed text-muted">{page.description}</p>
            </div>
            {section === 'overview' ? (
              <OverviewPage workspaceId={me.workspace.id} role={me.workspace.role} />
            ) : section === 'onboarding' ? (
              <OnboardingPage workspaceId={me.workspace.id} />
            ) : section === 'repositories' ? (
              <RepositoriesPage workspaceId={me.workspace.id} role={me.workspace.role} />
            ) : section === 'reviews' || section === 'pull-requests' ? (
              <ReviewsPage workspaceId={me.workspace.id} reviewId={reviewId} />
            ) : section === 'findings' ? (
              <FindingsPage workspaceId={me.workspace.id} />
            ) : section === 'autofix' ? (
              <AutoFixPage workspaceId={me.workspace.id} />
            ) : section === 'verification' ? (
              <VerificationPage workspaceId={me.workspace.id} />
            ) : section === 'ai-providers' ? (
              <AIProvidersPage workspaceId={me.workspace.id} role={me.workspace.role} />
            ) : section === 'team' ? (
              <TeamPage workspaceId={me.workspace.id} role={me.workspace.role} currentUserId={me.user.id} />
            ) : section === 'settings' ? (
              <SettingsPage me={me} />
            ) : (
              <PlaceholderSection section={section} page={page} />
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
