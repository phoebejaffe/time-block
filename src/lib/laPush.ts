import { getFirebaseAuth, isFirebaseConfigured } from './firebase'
import { logDiagnostic } from './appDiagnostics'
import { laEndpoint } from './laEndpoint'

/**
 * Client for the `la` backend function (server/) — the APNs seam-push
 * scheduler. The app publishes the live activity's per-activity push token
 * and current serialized state; the function recomputes block-boundary
 * push times from the baked blocks and fires a priority-10 APNs update at
 * each one, which is what actually re-renders the Live Activity at seams
 * (app-side updates deliver but don't draw on continuously-presented
 * surfaces).
 *
 * Throws when the backend can't be addressed — a missing endpoint must
 * never be mistaken for a durable publish/end acknowledgement.
 */

export type LaPushRegistration = {
  activityId: string
  token: string
  env: 'sandbox' | 'production'
  /** Immutable run lineage, when the emitting native build provides it. */
  runId?: string
}

async function postLa(
  body: Record<string, unknown>,
): Promise<Record<string, unknown> | undefined> {
  const endpoint = laEndpoint()
  if (!endpoint || !isFirebaseConfigured()) {
    const reason = !endpoint ? 'no-endpoint' : 'no-firebase'
    console.warn('[laPush] unavailable — VITE_LA_ENDPOINT or Firebase config missing')
    logDiagnostic('la', 'post-skip', { reason })
    const err = new Error(
      reason === 'no-endpoint'
        ? 'la backend unavailable: missing endpoint'
        : 'la backend unavailable: Firebase is not configured',
    ) as Error & { code?: string }
    err.code = reason === 'no-endpoint' ? 'la-endpoint-missing' : 'la-firebase-missing'
    throw err
  }
  // Both the id-token fetch and the POST get timeouts — a suspended
  // mid-flight request can otherwise pend forever (no rejection → no
  // retry → the sync spinner never clears).
  const idToken = await Promise.race([
    getFirebaseAuth().currentUser?.getIdToken() ?? Promise.resolve(undefined),
    new Promise<undefined>((_resolve, reject) =>
      setTimeout(() => reject(new Error('idToken timeout')), 10_000),
    ),
  ])
  if (!idToken) {
    // A missing id token means auth hasn't restored yet — that's a
    // retryable failure, not a successful publish.
    logDiagnostic('la', 'post-skip', { reason: 'no-idtoken' })
    throw new Error('la publish skipped: no id token')
  }
  const resp = await fetch(`${endpoint}/schedule`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, idToken }),
    signal: AbortSignal.timeout(12_000),
  })
  if (!resp.ok) {
    const err = new Error(`la schedule → ${resp.status}`) as Error & {
      status?: number
    }
    err.status = resp.status
    throw err
  }
  return (await resp.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined
}

/**
 * Extras the scheduler needs to rotate onto a push-started successor
 * before the activity's ~8h expiry: the installation id the push-to-start
 * token is stored under, plus the token itself.
 */
export type LaPushExtras = {
  installationId?: string
  pushToStartToken?: string
  runId?: string
}

/**
 * Register (or refresh) the activity's push token + latest state.
 * `deadToken` is set when the server's immediate push already 410'd —
 * the posted credential is revoked (the activity hit the ~8h wall), so
 * the caller should stop aiming publishes at it.
 */
export async function publishLiveActivityPush(
  registration: LaPushRegistration,
  state: string,
  extras: LaPushExtras = {},
): Promise<{ deadToken: boolean; endedRun?: true }> {
  const body = await postLa({
    activityId: registration.activityId,
    token: registration.token,
    env: registration.env,
    state,
    ...extras,
  })
  return {
    deadToken: body?.deadToken === true,
    ...(body?.endedRun === true ? { endedRun: true as const } : {}),
  }
}

/** Mark the activity/run ended — future seam tasks no-op + end pushes clear cards. */
export async function endLiveActivityPush(
  target:
    | string
    | { activityId?: string; runId?: string; activityOnly?: boolean },
): Promise<void> {
  const body = typeof target === 'string' ? { activityId: target } : target
  let response: Record<string, unknown> | undefined
  try {
    response = await postLa({ ...body, ended: true })
  } catch (err) {
    // 410 only ever means account_deleting on this route: deletion itself
    // end-pushes and deletes every owned activity, so the end is durably
    // handled and the outbox entry must drop rather than retry forever.
    // (Current servers accept ends as no-op successes outright; this covers
    // version skew while an older server is still live.)
    if (
      err &&
      typeof err === 'object' &&
      'status' in err &&
      err.status === 410
    ) {
      return
    }
    throw err
  }
  if (response?.endedAccepted === false) {
    const err = new Error('la end was not durably accepted') as Error & {
      code?: string
    }
    err.code = 'la-end-not-accepted'
    throw err
  }
}
