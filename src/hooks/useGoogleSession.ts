import { useCallback, useEffect, useState } from 'react'
import { formatError } from '../lib/errors'
import {
  checkSessionOnFocus,
  getSessionDiagnostics,
  hasAccessToken,
  initGoogle,
  restoreSession,
  signIn as googleSignIn,
  signOutAfterAccountDeletion as googleSignOutAfterAccountDeletion,
  signOut as googleSignOut,
  testRefreshNow,
  type SessionDiagnostics,
} from '../lib/google'

export function useGoogleSession() {
  const [ready, setReady] = useState(false)
  const [signedIn, setSignedIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [testRefreshBusy, setTestRefreshBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<SessionDiagnostics>(() =>
    getSessionDiagnostics(),
  )

  const refreshDiagnostics = useCallback(() => {
    setDiagnostics(getSessionDiagnostics())
  }, [])

  useEffect(() => {
    const id = window.setInterval(refreshDiagnostics, 5_000)
    return () => window.clearInterval(id)
  }, [refreshDiagnostics])

  useEffect(() => {
    let cancelled = false
    const check = () => {
      if (document.visibilityState === 'hidden') return
      void checkSessionOnFocus().then((ok) => {
        if (cancelled) return
        refreshDiagnostics()
        if (ok) {
          setSignedIn(true)
          return
        }
        if (!getSessionDiagnostics().hasStoredSession) {
          setSignedIn(false)
        }
      })
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      cancelled = true
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [refreshDiagnostics])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        await initGoogle()
        const restored = await restoreSession()
        if (cancelled) return
        refreshDiagnostics()
        setSignedIn(restored || hasAccessToken())
        setReady(true)
      } catch (err) {
        if (cancelled) return
        refreshDiagnostics()
        setError(formatError(err))
        setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [refreshDiagnostics])

  const signIn = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      await googleSignIn()
      refreshDiagnostics()
      setSignedIn(true)
    } catch (err) {
      refreshDiagnostics()
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }, [refreshDiagnostics])

  const testRefresh = useCallback(async () => {
    setTestRefreshBusy(true)
    setError(null)
    try {
      const ok = await testRefreshNow()
      refreshDiagnostics()
      if (ok) {
        setSignedIn(true)
      } else {
        setError(
          getSessionDiagnostics().lastRefreshError ||
            'Refresh failed — see diagnostics below.',
        )
      }
    } catch (err) {
      refreshDiagnostics()
      setError(formatError(err))
    } finally {
      setTestRefreshBusy(false)
    }
  }, [refreshDiagnostics])

  /** Returns false if the user cancelled the confirm dialog. */
  const signOut = useCallback((): boolean => {
    if (!window.confirm('Sign out of Time Block?')) return false
    googleSignOut()
    refreshDiagnostics()
    setSignedIn(false)
    setError(null)
    return true
  }, [refreshDiagnostics])

  const finishAccountDeletion = useCallback(async () => {
    try {
      await googleSignOutAfterAccountDeletion()
    } finally {
      refreshDiagnostics()
      setSignedIn(false)
      setError(null)
    }
  }, [refreshDiagnostics])

  return {
    ready,
    signedIn,
    /** Signed in but the session can't reach Google — show cached plan. */
    offline: signedIn && diagnostics.degraded,
    busy,
    testRefreshBusy,
    error,
    diagnostics,
    setError,
    signIn,
    signOut,
    finishAccountDeletion,
    testRefresh,
  }
}
