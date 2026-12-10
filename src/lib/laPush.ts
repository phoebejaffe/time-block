import { getFirebaseAuth, isFirebaseConfigured } from './firebase'

/**
 * Client for the `la` backend function (server/) — the APNs seam-push
 * scheduler. The app publishes the live activity's per-activity push token
 * and current serialized state; the function recomputes block-boundary
 * push times from the baked blocks and fires a priority-10 APNs update at
 * each one, which is what actually re-renders the Live Activity at seams
 * (app-side updates deliver but don't draw on continuously-presented
 * surfaces).
 *
 * No-ops when the endpoint isn't configured or the user isn't signed in —
 * the app-side Live Activity path still works without it.
 */

export type LaPushRegistration = {
  activityId: string
  token: string
  env: 'sandbox' | 'production'
}

async function postLa(body: Record<string, unknown>): Promise<void> {
  const endpoint = import.meta.env.VITE_LA_ENDPOINT as string | undefined
  if (!endpoint || !isFirebaseConfigured()) {
    console.warn('[laPush] skipped — VITE_LA_ENDPOINT or Firebase config missing')
    return
  }
  const idToken = await getFirebaseAuth().currentUser?.getIdToken()
  if (!idToken) return
  const resp = await fetch(`${endpoint}/schedule`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, idToken }),
  })
  if (!resp.ok) throw new Error(`la schedule → ${resp.status}`)
}

/**
 * Extras the scheduler needs to rotate onto a push-started successor
 * before the activity's ~8h expiry: the installation id the push-to-start
 * token is stored under, plus the token itself.
 */
export type LaPushExtras = {
  installationId?: string
  pushToStartToken?: string
}

/** Register (or refresh) the activity's push token + latest state. */
export function publishLiveActivityPush(
  registration: LaPushRegistration,
  state: string,
  extras: LaPushExtras = {},
): Promise<void> {
  return postLa({
    activityId: registration.activityId,
    token: registration.token,
    env: registration.env,
    state,
    ...extras,
  })
}

/** Mark the activity ended — future seam tasks no-op + an `end` push clears the card. */
export function endLiveActivityPush(activityId: string): Promise<void> {
  return postLa({ activityId, ended: true })
}
