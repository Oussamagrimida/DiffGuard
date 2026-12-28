import { MotionConfig } from 'motion/react'
import { PublicLayout } from './components/PublicLayout'
import { ToastProvider } from './components/ui/Toast'
import { InvitePage } from './sections/Invite'
import { Dashboard } from './dashboard/Dashboard'
import { Auth } from './sections/Auth'
import { Cta } from './sections/Cta'
import { Docs } from './sections/Docs'
import { Faq } from './sections/Faq'
import { Features } from './sections/Features'
import { Hero } from './sections/Hero'
import { LogoCloud } from './sections/LogoCloud'
import { Pricing } from './sections/Pricing'
import { ProblemValue } from './sections/ProblemValue'
import { Showcase } from './sections/Showcase'
import { Steps } from './sections/Steps'
import { dashboard } from './content'

// Public pages, auth screens and the dashboard layout share one route switch.
// Each page is built from sections; copy for each lives in src/content.ts.
export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <AppRoutes />
      </ToastProvider>
    </MotionConfig>
  )
}

function AppRoutes() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/'

  if (path === '/signup' || path === '/login' || path === '/signin') {
    return <Auth mode={path === '/signup' ? 'signup' : 'signin'} />
  }

  if (path.startsWith('/invite/')) {
    const token = decodeURIComponent(path.slice('/invite/'.length))
    return <InvitePage token={token} />
  }

  if (path === '/dashboard/reviews' || path.startsWith('/dashboard/reviews/')) {
    const reviewId = path === '/dashboard/reviews' ? undefined : decodeURIComponent(path.slice('/dashboard/reviews/'.length))
    return <Dashboard section="reviews" reviewId={reviewId} />
  }

  if (path === '/dashboard/pull-requests') {
    return <Dashboard section="reviews" />
  }

  if (path === '/dashboard/get-started') {
    return <Dashboard section="onboarding" />
  }

  if (path === '/dashboard' || path === '/dashboard/overview') {
    return <Dashboard section="overview" home />
  }

  if (path === '/dashboard' || path.startsWith('/dashboard/')) {
    const requested = path === '/dashboard' ? 'overview' : path.slice('/dashboard/'.length)
    return <Dashboard section={dashboard.pages[requested] ? requested : 'overview'} />
  }

  switch (path) {
    case '/features':
      return (
        <PublicLayout>
          <div className="pt-24">
            <Features />
            <ProblemValue />
            <Steps />
            <Cta />
          </div>
        </PublicLayout>
      )
    case '/how-it-works':
      return (
        <PublicLayout>
          <div className="pt-24">
            <Steps />
            <Showcase />
            <Cta />
          </div>
        </PublicLayout>
      )
    case '/pricing':
      return (
        <PublicLayout>
          <div className="pt-24">
            <Pricing />
            <Faq />
            <Cta />
          </div>
        </PublicLayout>
      )
    case '/docs':
      return (
        <PublicLayout>
          <Docs />
          <Cta />
        </PublicLayout>
      )
    default:
      return (
        <PublicLayout>
          <Hero />
          <LogoCloud />
          <ProblemValue />
          <Features />
          <Showcase />
          <Steps />
          <Pricing />
          <Faq />
          <Cta />
        </PublicLayout>
      )
  }
}
