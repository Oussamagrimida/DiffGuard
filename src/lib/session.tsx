import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { ApiError, apiPost, apiRequest } from './api'

export type SessionUser = {
  id: string
  githubLogin: string
  name: string
  email: string | null
  avatarUrl: string | null
}

export type SessionWorkspace = {
  id: string
  name: string
  type: string
  role: string
}

export type Me = {
  user: SessionUser
  workspace: SessionWorkspace
  workspaces?: SessionWorkspace[]
}

export type SessionStatus = 'loading' | 'ready' | 'signedOut' | 'error'

export type SessionValue = {
  status: SessionStatus
  me: Me | null
  signOut: () => Promise<void>
  refresh: () => Promise<void>
  switchWorkspace: (workspaceId: string) => Promise<void>
  createWorkspace: (name: string) => Promise<void>
}

export const SessionContext = createContext<SessionValue | null>(null)

// One shared session state for the whole single-page app. /api/v1/auth/me is
// the source of truth: it reads the HttpOnly session cookie, so a page refresh
// restores the signed-in state. While the first request is in flight the status
// is 'loading', which lets the UI show a skeleton instead of signed-out actions.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>('loading')
  const [me, setMe] = useState<Me | null>(null)
  // Only the newest session request may change the state. This stops a slow
  // /auth/me response from signing the user back in after sign out.
  const requestSeq = useRef(0)

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current
    setStatus('loading')
    try {
      const data = await apiRequest<Me>('/auth/me')
      if (seq !== requestSeq.current) return
      setMe(data)
      setStatus('ready')
    } catch (error) {
      if (seq !== requestSeq.current) return
      setMe(null)
      if (error instanceof ApiError && error.status === 401) {
        setStatus('signedOut')
      } else {
        setStatus('error')
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
    // A back-forward cache restore can bring back a page from before sign in
    // or sign out, for example after a GitHub OAuth redirect. Check again.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void refresh()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [refresh])

  const signOut = useCallback(async () => {
    // Cancel any in-flight session check and clear the interface at once.
    requestSeq.current += 1
    setMe(null)
    setStatus('signedOut')
    try {
      await apiRequest('/auth/logout', { method: 'POST' })
    } catch {
      // The session may already be gone. The interface stays signed out.
    }
  }, [])

  // Switch the active workspace of this session. The server checks membership;
  // the page reloads so every panel reads the new workspace from scratch.
  const switchWorkspace = useCallback(
    async (workspaceId: string) => {
      await apiPost(`/workspaces/${encodeURIComponent(workspaceId)}/switch`, {})
      await refresh()
    },
    [refresh],
  )

  const createWorkspace = useCallback(
    async (name: string) => {
      await apiPost('/workspaces', { name })
      await refresh()
    },
    [refresh],
  )

  const value = useMemo<SessionValue>(
    () => ({ status, me, signOut, refresh, switchWorkspace, createWorkspace }),
    [status, me, signOut, refresh, switchWorkspace, createWorkspace],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside SessionProvider.')
  return value
}
