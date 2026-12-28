import {
  Activity,
  AlertTriangle,
  ChevronRight,
  Folder,
  GitPullRequest,
  Key,
  LayoutDashboard,
  ListChecks,
  Menu,
  Rocket,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
} from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'

import { AccountMenu } from '../components/AccountMenu'
import { Button } from '../components/Button'
import { Logo } from '../components/Logo'
import { Banner } from '../components/ui/Banner'
import { EmptyState, Skeleton } from '../components/ui/EmptyState'
import { Sheet } from '../components/ui/Sheet'
import { UserAvatar } from '../components/UserAvatar'
import { dashboard } from '../content'
import { apiRequest } from '../lib/api'
import { cx } from '../lib/cx'
import { SPRING } from '../lib/motion'
import { useSession } from '../lib/session'
import { ActivityPage } from './Activity'
import {
  AutoFixPage,
  FindingsPage,
  VerificationPage,
} from './ActivityLists'
import { AIProvidersPage } from './AIProviders'
import { FirstReviewPage } from './FirstReview'
import { OnboardingPage } from './Onboarding'
import { OverviewPage } from './Overview'
import { RepositoriesPage } from './Repositories'
import { ReviewsPage } from './Reviews'
import { SettingsPage } from './Settings'
import { TeamPage } from './Team'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'

const icons: Record<string, ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  onboarding: ListChecks,
  'first-review': Rocket,
  repositories: Folder,
  reviews: GitPullRequest,
  'pull-requests': GitPullRequest,
  findings: AlertTriangle,
  autofix: Wrench,
  verification: ShieldCheck,
  activity: Activity,
  'ai-providers': Key,
  team: Users,
  settings: Settings,
}

type NavGroup = {
  label: string
  items: Array<{ key: string; label: string; href: string }>
}

function buildNavGroups(onboardingComplete: boolean | null): NavGroup[] {
  const primary = [
    { key: 'overview', label: 'Overview', href: '/dashboard' },
    { key: 'reviews', label: 'Reviews', href: '/dashboard/reviews' },
    { key: 'repositories', label: 'Repositories', href: '/dashboard/repositories' },
    { key: 'autofix', label: 'Auto-Fix', href: '/dashboard/autofix' },
    { key: 'verification', label: 'Verification', href: '/dashboard/verification' },
    { key: 'activity', label: 'Activity', href: '/dashboard/activity' },
  ]
  const manage = [
    { key: 'team', label: 'Team', href: '/dashboard/team' },
    { key: 'ai-providers', label: 'AI providers', href: '/dashboard/ai-providers' },
    { key: 'settings', label: 'Settings', href: '/dashboard/settings' },
  ]
  const setup = [
    { key: 'onboarding', label: 'Get started', href: '/dashboard/onboarding' },
    { key: 'first-review', label: 'First review', href: '/dashboard/first-review' },
  ]

  if (onboardingComplete === false) {
    return [
      { label: 'Setup', items: setup },
      { label: 'Workspace', items: primary },
      { label: 'Manage', items: manage },
    ]
  }

  return [
    { label: 'Workspace', items: primary },
    { label: 'Manage', items: manage },
    { label: 'Setup', items: setup },
  ]
}

const mobilePrimaryKeys = ['overview', 'reviews', 'repositories']

function DashboardSkeleton() {
  return (
    <div className="flex min-h-dvh bg-bg" role="status" aria-label={dashboard.loadingLabel}>
      <aside className="hidden w-[240px] shrink-0 flex-col border-r border-line bg-panel/70 p-3 lg:flex">
        <div className="px-2 py-2">
          <Logo />
        </div>
        <div className="mt-5 flex flex-col gap-2" aria-hidden>
          {[0, 1, 2, 3, 4, 5].map((item) => (
            <Skeleton key={item} className="h-10 rounded-[10px]" />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between gap-3 border-b border-line px-5 lg:px-8">
          <Logo className="lg:hidden" />
          <Skeleton className="hidden h-4 w-44 lg:block" />
          <Skeleton className="h-10 w-28" />
        </header>
        <main className="px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="mx-auto w-full max-w-[1160px] space-y-6">
            <div aria-hidden>
              <Skeleton className="h-7 w-44" />
              <Skeleton className="mt-2.5 h-4 w-80 max-w-full" />
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden>
              {[0, 1, 2, 3].map((item) => (
                <Skeleton key={item} className="h-24 rounded-[14px]" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-[14px]" />
          </div>
        </main>
      </div>
    </div>
  )
}

function Sidebar({
  active,
  me,
  onboardingComplete,
}: {
  active: string
  me: NonNullable<ReturnType<typeof useSession>['me']>
  onboardingComplete: boolean | null
}) {
  const prefersReduced = useReducedMotion()
  const groups = buildNavGroups(onboardingComplete)
  const resolvedActive = active === 'pull-requests' ? 'reviews' : active === 'findings' ? 'reviews' : active

  return (
    <aside className="sticky top-0 hidden h-dvh w-[240px] shrink-0 flex-col border-r border-line bg-panel/75 p-3 lg:flex">
      <div className="px-2 py-2">
        <Logo />
      </div>
      <div className="mt-3 rounded-[12px] border border-border-subtle bg-panel-subtle/70 p-2.5">
        <WorkspaceSwitcher me={me} />
      </div>

      <div className="mt-4 flex-1 space-y-5 overflow-y-auto pr-0.5">
        {groups.map((group) => (
          <div key={group.label}>
            <p className="px-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
              {group.label}
            </p>
            <nav className="mt-1.5 flex flex-col gap-0.5" aria-label={`${group.label} navigation`}>
              {group.items.map((item) => {
                const Icon = icons[item.key] ?? LayoutDashboard
                const isActive = item.key === resolvedActive
                return (
                  <a
                    key={item.key}
                    href={item.href}
                    aria-current={isActive ? 'page' : undefined}
                    className={cx(
                      'relative flex min-h-10 items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-medium transition-colors duration-[120ms]',
                      isActive
                        ? 'text-fg'
                        : 'text-muted hover:bg-white/[0.04] hover:text-fg',
                    )}
                  >
                    {isActive ? (
                      prefersReduced ? (
                        <span
                          aria-hidden
                          className="absolute inset-0 rounded-[10px] border border-line bg-white/[0.07]"
                        />
                      ) : (
                        <motion.span
                          layoutId="sidebar-active-pill"
                          aria-hidden
                          transition={SPRING.layout}
                          className="absolute inset-0 rounded-[10px] border border-line bg-white/[0.07]"
                        />
                      )
                    ) : null}
                    {isActive ? (
                      <span
                        aria-hidden
                        className="absolute left-0 top-2 z-10 h-6 w-[2.5px] rounded-full bg-accent"
                      />
                    ) : null}
                    <Icon className={cx('relative z-10 size-4 shrink-0', isActive && 'text-accent')} />
                    <span className="relative z-10 truncate">{item.label}</span>
                  </a>
                )
              })}
            </nav>
          </div>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-2.5 border-t border-line px-2 pt-3">
        <UserAvatar user={me.user} size="size-8" />
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-fg">{me.user.name}</p>
          <p className="truncate text-[12px] text-faint">@{me.user.githubLogin}</p>
        </div>
      </div>
    </aside>
  )
}

function MobileDrawer({
  open,
  active,
  me,
  onboardingComplete,
  onClose,
}: {
  open: boolean
  active: string
  me: NonNullable<ReturnType<typeof useSession>['me']>
  onboardingComplete: boolean | null
  onClose: () => void
}) {
  const groups = buildNavGroups(onboardingComplete)
  const resolvedActive = active === 'pull-requests' ? 'reviews' : active

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Navigation"
      description={`${me.workspace.name} · ${me.workspace.role}`}
      side="bottom"
      className="lg:hidden"
    >
      <div className="space-y-5">
        <div className="rounded-[12px] border border-line bg-panel-subtle p-3">
          <WorkspaceSwitcher me={me} />
        </div>
        {groups.map((group) => (
          <div key={group.label}>
            <p className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">
              {group.label}
            </p>
            <nav className="grid grid-cols-2 gap-2" aria-label={`${group.label} mobile navigation`}>
              {group.items.map((item) => {
                const Icon = icons[item.key] ?? LayoutDashboard
                const isActive = item.key === resolvedActive
                return (
                  <a
                    key={item.key}
                    href={item.href}
                    onClick={onClose}
                    aria-current={isActive ? 'page' : undefined}
                    className={cx(
                      'flex min-h-11 items-center gap-2.5 rounded-[10px] border px-3 text-[13px] font-medium transition-colors duration-[120ms]',
                      isActive
                        ? 'border-accent/35 bg-accent/10 text-fg'
                        : 'border-line bg-panel-subtle/60 text-muted hover:bg-white/[0.05] hover:text-fg',
                    )}
                  >
                    <Icon className={cx('size-4 shrink-0', isActive && 'text-accent')} />
                    <span className="truncate">{item.label}</span>
                  </a>
                )
              })}
            </nav>
          </div>
        ))}
      </div>
    </Sheet>
  )
}

function MobileBottomNav({
  active,
  onMore,
}: {
  active: string
  onMore: () => void
}) {
  const items = dashboard.nav.filter((item) => mobilePrimaryKeys.includes(item.key))
  const resolvedActive = active === 'pull-requests' ? 'reviews' : active

  return (
    <nav
      aria-label="Primary workspace navigation"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg/92 backdrop-blur-xl lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ul className="grid grid-cols-4">
        {items.map((item) => {
          const Icon = icons[item.key] ?? LayoutDashboard
          const isActive = item.key === resolvedActive
          return (
            <li key={item.key}>
              <a
                href={item.href}
                aria-current={isActive ? 'page' : undefined}
                className={cx(
                  'flex h-16 flex-col items-center justify-center gap-1 text-[12px] font-medium transition-colors duration-[120ms] touch-manipulation',
                  isActive ? 'text-fg' : 'text-muted hover:text-fg',
                )}
              >
                <Icon className={cx('size-5', isActive && 'text-accent')} />
                <span>{item.label}</span>
              </a>
            </li>
          )
        })}
        <li>
          <button
            type="button"
            onClick={onMore}
            className="flex h-16 w-full flex-col items-center justify-center gap-1 text-[12px] font-medium text-muted transition-colors duration-[120ms] hover:text-fg touch-manipulation"
          >
            <Menu className="size-5" />
            <span>More</span>
          </button>
        </li>
      </ul>
    </nav>
  )
}

function CenteredMessage({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="relative isolate flex min-h-dvh flex-col items-center justify-center px-5">
      <Logo className="absolute left-5 top-6" />
      <div className="w-full max-w-md rounded-[18px] border border-line-strong bg-panel p-7 text-center shadow-[var(--shadow-dialog)]">
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-fg">{title}</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-muted">{text}</p>
        {children}
      </div>
    </div>
  )
}

function PlaceholderSection({ section, page }: { section: string; page: { title: string; description: string; empty: string } }) {
  const Icon = icons[section] ?? LayoutDashboard
  return (
    <EmptyState
      className="mt-6"
      icon={<Icon />}
      title={page.title}
      description={page.empty}
      action={
        <Button href="/dashboard/repositories" variant="secondary">
          {dashboard.overview.viewRepositories}
        </Button>
      }
    />
  )
}

// Authenticated dashboard. The shared session store reads /api/v1/auth/me:
// a missing, invalid or expired session returns 401 and the browser goes to the
// login page. Every panel uses real workspace data or an honest empty state.
export function Dashboard({ section, reviewId, home = false }: { section: string; reviewId?: string; home?: boolean }) {
  const basePage = dashboard.pages[section] ?? dashboard.pages.overview
  const page =
    section === 'reviews' && reviewId
      ? { ...basePage, title: dashboard.reviews.detailTitle, description: dashboard.reviews.detailDescription }
      : basePage
  const { status, me, signOut, refresh } = useSession()
  const leavingRef = useRef(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [onboardingComplete, setOnboardingComplete] = useState<boolean | null>(null)
  const workspaceIdForSetup = me?.workspace.id ?? null

  useEffect(() => {
    if (status === 'signedOut' && !leavingRef.current) window.location.replace('/login')
  }, [status])

  useEffect(() => {
    setDrawerOpen(false)
  }, [section])

  useEffect(() => {
    if (status !== 'ready' || !workspaceIdForSetup) return
    let cancelled = false
    apiRequest<{ onboarding: { allComplete: boolean } }>(
      `/workspaces/${encodeURIComponent(workspaceIdForSetup)}/onboarding`,
    )
      .then((result) => {
        if (!cancelled) setOnboardingComplete(result.onboarding.allComplete)
      })
      .catch(() => {
        if (!cancelled) setOnboardingComplete(null)
      })
    return () => {
      cancelled = true
    }
  }, [status, workspaceIdForSetup])

  useEffect(() => {
    if (home && onboardingComplete === false) {
      window.location.replace('/dashboard/onboarding')
    }
  }, [home, onboardingComplete])

  async function handleSignOut() {
    leavingRef.current = true
    await signOut()
    window.location.replace('/')
  }

  if (status === 'loading' || (status === 'ready' && !me) || status === 'signedOut') {
    return <DashboardSkeleton />
  }

  if (status === 'error' || !me) {
    return (
      <CenteredMessage title="Account unavailable" text={dashboard.loadError}>
        <div className="mt-5 flex flex-col gap-2">
          <Button onClick={() => void refresh()}>Try again</Button>
          <Button href="/login" variant="ghost">
            Go to sign in
          </Button>
        </div>
      </CenteredMessage>
    )
  }

  if (home && onboardingComplete === false) {
    return <DashboardSkeleton />
  }

  const showSetupBanner =
    onboardingComplete === false && section !== 'onboarding' && section !== 'first-review'

  return (
    <div className="flex min-h-dvh bg-bg">
      <Sidebar active={section} me={me} onboardingComplete={onboardingComplete} />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-line bg-bg/85 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Logo className="lg:hidden" />
            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 lg:flex">
              <span className="text-[12px] text-faint">{dashboard.account.workspaceLabel}</span>
              <ChevronRight className="size-3.5 text-faint" aria-hidden />
              <span className="truncate text-[13px] font-medium text-muted">{me.workspace.name}</span>
              <ChevronRight className="size-3.5 text-faint" aria-hidden />
              <span className="truncate text-[13px] font-medium text-fg">{page.title}</span>
            </nav>
            <span className="min-w-0 truncate text-[14px] font-medium text-fg lg:hidden">{page.title}</span>
          </div>
          <AccountMenu me={me} onSignOut={handleSignOut} />
        </header>

        <main className="px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pb-12 lg:pt-8">
          <div className="mx-auto w-full max-w-[1160px]">
            <div className="flex flex-col gap-1">
              <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-fg sm:text-[28px]">
                {page.title}
              </h1>
              <p className="max-w-2xl text-[14px] leading-relaxed text-muted">{page.description}</p>
            </div>

            {showSetupBanner ? (
              <Banner
                tone="info"
                className="mt-5"
                title="Workspace setup is still in progress"
                actions={
                  <Button href="/dashboard/onboarding" size="sm" variant="secondary">
                    Continue setup
                  </Button>
                }
              >
                Complete the remaining steps so GitHub Actions can report reviews to this workspace.
              </Banner>
            ) : null}

            {section === 'overview' ? (
              <OverviewPage workspaceId={me.workspace.id} role={me.workspace.role} />
            ) : section === 'onboarding' ? (
              <OnboardingPage workspaceId={me.workspace.id} />
            ) : section === 'first-review' ? (
              <FirstReviewPage workspaceId={me.workspace.id} />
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
            ) : section === 'activity' ? (
              <ActivityPage workspaceId={me.workspace.id} />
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

      <MobileBottomNav active={section} onMore={() => setDrawerOpen(true)} />
      <MobileDrawer
        open={drawerOpen}
        active={section}
        me={me}
        onboardingComplete={onboardingComplete}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  )
}
