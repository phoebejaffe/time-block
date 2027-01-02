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
import { isScreenshotDemoMode } from '../lib/screenshotDemo'

function screenshotDemoDiagnostics(): SessionDiagnostics {
  const now = Date.now()
  return {
    hasStoredSession: true,
    hasRefreshToken: true,
    hasAccessToken: true,
    degraded: false,
    canRecoverWithoutOauth: false,
    accessExpiresAt: now + 60 * 60_000,
    msUntilAccessExpiry: 60 * 60_000,
    refreshLoopActive: false,
    restoreAttempted: true,
    restoreSucceeded: true,
    restoreDetail: 'screenshot demo',
    lastRefreshAt: new Date(now).toISOString(),
    lastRefreshSource: null,
    lastRefreshOk: true,
    lastRefreshError: null,
    lastRefreshMs: 0,
    authEndpoint: 'screenshot-demo',
    refreshCheckIntervalMs: 0,
    refreshBeforeExpiryMs: 0,
  }
}

export function useGoogleSession() {
  const screenshotDemo = isScreenshotDemoMode()
  const [ready, setReady] = useState(screenshotDemo)
  const [signedIn, setSignedIn] = useState(screenshotDemo)
  const [busy, setBusy] = useState(false)
  const [testRefreshBusy, setTestRefreshBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [diagnostics, setDiagnostics] = useState<SessionDiagnostics>(() =>
    screenshotDemo ? screenshotDemoDiagnostics() : getSessionDiagnostics(),
  )

  const refreshDiagnostics = useCallback(() => {
    setDiagnostics(getSessionDiagnostics())
  }, [])

  useEffect(() => {
    if (screenshotDemo) return
    const id = window.setInterval(refreshDiagnostics, 5_000)
    return () => window.clearInterval(id)
  }, [refreshDiagnostics, screenshotDemo])

  useEffect(() => {
    if (screenshotDemo) return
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
  }, [refreshDiagnostics, screenshotDemo])

  useEffect(() => {
    if (screenshotDemo) return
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
  }, [refreshDiagnostics, screenshotDemo])

  const signIn = useCallback(async () => {
    if (screenshotDemo) return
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
  }, [refreshDiagnostics, screenshotDemo])

  const testRefresh = useCallback(async () => {
    if (screenshotDemo) return true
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
  }, [refreshDiagnostics, screenshotDemo])

  /** Returns false if the user cancelled the confirm dialog. */
  const signOut = useCallback((): boolean => {
    if (screenshotDemo) return true
    if (!window.confirm('Sign out of Time Block?')) return false
    googleSignOut()
    refreshDiagnostics()
    setSignedIn(false)
    setError(null)
    return true
  }, [refreshDiagnostics, screenshotDemo])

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
