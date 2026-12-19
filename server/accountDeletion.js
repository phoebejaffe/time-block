// Ordered, idempotent account-deletion orchestration. Every dependency is
// injected so the whole sequence is testable without GCP. The ordering is
// the safety contract: anything fatal aborts before later steps run, every
// step is safe to re-run, and the Firebase Auth user — the only thing that
// lets the owner retry — is deleted last.
//
//   1. revoke the Google refresh token the client sent (best-effort per
//      Google semantics: already-invalid counts as done; transient failure
//      aborts before any data is touched, since wiping the token's only
//      record first would make a later revocation impossible)
//   2. delete Live Activity state (laPush/laStart/laRotate by uid field,
//      laEndedRuns by uid: document-id prefix)
//   3. delete queued Cloud Tasks for the user's activities — best-effort,
//      because the la worker already no-ops once the laPush doc is gone
//   4. delete Storage objects under users/{uid}/ (custom alarm sounds)
//   5. delete users/{uid} recursively (sync doc + fragments subcollection)
//   6. delete the Firebase Auth user — last, and user-not-found counts as
//      success so a lost response after a successful delete still retries
//      clean

export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

const LA_UID_COLLECTIONS = ['laPush', 'laStart', 'laRotate']

export class DeletionError extends Error {
  constructor(step, cause) {
    super(`deletion step failed: ${step}`)
    this.step = step
    this.cause = cause
  }
}

export function isReauthFresh(authTimeSeconds, nowSeconds, maxAgeSeconds = 300) {
  return (
    Number.isFinite(authTimeSeconds) &&
    authTimeSeconds > 0 &&
    nowSeconds - authTimeSeconds >= 0 &&
    nowSeconds - authTimeSeconds <= maxAgeSeconds
  )
}

async function revokeGoogleToken(fetchFn, token) {
  if (!token) return 'absent'
  const resp = await fetchFn(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  if (resp.ok) return 'revoked'
  const data = await resp.json().catch(() => ({}))
  // invalid_token means the grant is already gone — the desired end state.
  if (data.error === 'invalid_token') return 'already_invalid'
  throw new DeletionError('revoke_google_token', new Error(`revoke → ${resp.status}`))
}

async function deleteByUidField(db, collection, uid) {
  const snap = await db.collection(collection).where('uid', '==', uid).get()
  const refs = snap.docs.map((d) => d.ref)
  for (const ref of refs) await ref.delete()
  return refs.length
}

async function deleteEndedRuns(db, uid) {
  // Doc ids are `${uid}:${runId}`; ';' is the byte after ':', so this is a
  // pure prefix scan without parsing anything back apart.
  const snap = await db
    .collection('laEndedRuns')
    .where('__name__', '>=', `${uid}:`)
    .where('__name__', '<', `${uid};`)
    .get()
  for (const d of snap.docs) await d.ref.delete()
  return snap.docs.length
}

async function deleteLiveActivityState(db, uid) {
  const counts = {}
  const activityIds = []
  for (const collection of LA_UID_COLLECTIONS) {
    if (collection === 'laPush') {
      const snap = await db.collection(collection).where('uid', '==', uid).get()
      for (const d of snap.docs) {
        activityIds.push(d.id)
        await d.ref.delete()
      }
      counts[collection] = snap.docs.length
    } else {
      counts[collection] = await deleteByUidField(db, collection, uid)
    }
  }
  counts.laEndedRuns = await deleteEndedRuns(db, uid)
  return { counts, activityIds }
}

async function deleteQueuedTasks(tasksClient, queuePath, activityIds, log) {
  if (!activityIds.length) return 0
  // Task names are la-{activityId}-*; the queue is small, so list-and-filter
  // beats trying to reconstruct exact seam timestamps. Failures here are
  // non-fatal: orphaned tasks fire against deleted laPush docs and the la
  // worker already no-ops on a missing doc.
  let tasks
  try {
    ;[tasks] = await tasksClient.listTasks({ parent: queuePath })
  } catch (err) {
    log(`task list failed — orphaned tasks will no-op inertly: ${err.message}`)
    return 0
  }
  let deleted = 0
  for (const task of tasks || []) {
    const matches = activityIds.some((id) => task.name.includes(`/tasks/la-${id}-`))
    if (!matches) continue
    try {
      await tasksClient.deleteTask({ name: task.name })
      deleted += 1
    } catch (err) {
      log(`task delete failed for ${task.name}: ${err.message}`)
    }
  }
  return deleted
}

export async function deleteUserAccount(deps, uid, refreshToken) {
  const { db, authAdmin, storageBucket, tasksClient, tasksQueuePath, fetchFn, log = () => {} } = deps
  const summary = {}

  summary.googleToken = await revokeGoogleToken(fetchFn, refreshToken)

  let activityIds = []
  try {
    const la = await deleteLiveActivityState(db, uid)
    summary.liveActivity = la.counts
    activityIds = la.activityIds
  } catch (err) {
    throw new DeletionError('live_activity_state', err)
  }

  summary.cloudTasks = await deleteQueuedTasks(tasksClient, tasksQueuePath, activityIds, log)

  try {
    await storageBucket.deleteFiles({ prefix: `users/${uid}/` })
    summary.storage = 'cleared'
  } catch (err) {
    throw new DeletionError('storage', err)
  }

  try {
    await db.recursiveDelete(db.doc(`users/${uid}`))
    summary.firestoreUser = 'cleared'
  } catch (err) {
    throw new DeletionError('firestore_user', err)
  }

  try {
    await authAdmin.deleteUser(uid)
    summary.authUser = 'deleted'
  } catch (err) {
    if (err?.code === 'auth/user-not-found') {
      summary.authUser = 'already_deleted'
    } else {
      throw new DeletionError('auth_user', err)
    }
  }

  return summary
}
