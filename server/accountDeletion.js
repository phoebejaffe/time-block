export const TOMBSTONE_COLLECTION = 'accountDeletionTombstones'
export const TOMBSTONE_TTL_MS = 48 * 60 * 60 * 1000
export const RECENT_AUTH_WINDOW_SECONDS = 5 * 60
export const MAX_TASKS_PER_ACTIVITY = 250
export const MAX_TASKS_PER_DELETION = 2000
export const MAX_LA_DOCS_PER_COLLECTION = 1000
export const TASK_HORIZON_SECONDS = 30 * 24 * 60 * 60 - 60 * 60
const ACTIVITY_ID_RE = /^[A-Za-z0-9_-]{1,200}$/

export function hasRecentAuth(
  authTime,
  nowSeconds,
  windowSeconds = RECENT_AUTH_WINDOW_SECONDS,
) {
  return (
    typeof authTime === 'number' &&
    Number.isFinite(authTime) &&
    authTime <= nowSeconds &&
    nowSeconds - authTime <= windowSeconds
  )
}

export function taskNamesForAccount(
  queue,
  activities,
  horizonSeconds,
  offset = 0,
) {
  if (!queue) return { names: [], nextOffset: offset, hasMore: false }
  const seen = new Set()
  const names = []
  let skipped = 0
  let hasMore = false
  const addName = (name) => {
    if (seen.has(name)) return true
    seen.add(name)
    if (skipped < offset) {
      skipped += 1
      return true
    }
    if (names.length >= MAX_TASKS_PER_DELETION) {
      hasMore = true
      return false
    }
    names.push(name)
    return true
  }

  activitiesLoop: for (const doc of activities) {
    const activityId = doc.id
    const data = doc.data()
    if (!ACTIVITY_ID_RE.test(activityId)) continue

    const seams = Array.isArray(data.seams)
      ? data.seams
          .filter(
            (seam) =>
              Number.isSafeInteger(seam) &&
              seam > 0 &&
              seam <= horizonSeconds,
          )
          .slice(0, MAX_TASKS_PER_ACTIVITY)
      : []
    for (const seam of seams) {
      if (!addName(`${queue}/tasks/la-${activityId}-${seam}`)) break activitiesLoop
    }
    if (
      Number.isSafeInteger(data.endCheckAt) &&
      data.endCheckAt > 0
    ) {
      if (
        !addName(
          `${queue}/tasks/la-${activityId}-endcheck-${data.endCheckAt}`,
        )
      ) {
        break activitiesLoop
      }
    }
    if (Number.isSafeInteger(data.bornAt) && data.bornAt > 0) {
      if (!addName(`${queue}/tasks/la-${activityId}-rotate-${data.bornAt}`)) {
        break activitiesLoop
      }
    }
  }

  // Rotate tasks are armed only at publish time, named with the owning
  // activity's own bornAt — the activities loop above already derives them
  // correctly. (laRotate docs store the SUCCESSOR's birth, so a predecessor
  // task name can never be reconstructed from them; any rotate task whose
  // laPush doc is already gone no-ops to 204 when it fires and consumes
  // itself, so orphans self-clean.)
  return { names, nextOffset: offset + names.length, hasMore }
}

async function deleteDocs(db, docs) {
  for (let offset = 0; offset < docs.length; offset += 400) {
    const batch = db.batch()
    docs.slice(offset, offset + 400).forEach((doc) => batch.delete(doc.ref))
    await batch.commit()
  }
}

async function markStartDocsDeleting(db, docs) {
  for (let offset = 0; offset < docs.length; offset += 400) {
    const batch = db.batch()
    docs
      .slice(offset, offset + 400)
      .forEach((doc) => batch.set(doc.ref, { deleting: true }, { merge: true }))
    await batch.commit()
  }
}

async function ownedDocs(db, collection, uid) {
  const snapshot = await db
    .collection(collection)
    .where('uid', '==', uid)
    .limit(MAX_LA_DOCS_PER_COLLECTION + 1)
    .get()
  if (snapshot.docs.length > MAX_LA_DOCS_PER_COLLECTION) {
    throw new Error('live_activity_doc_bound_exceeded')
  }
  // No server-side orderBy (a composite index can't be assumed), so sort
  // in memory: task-cursor pagination across retry attempts is only stable
  // if every attempt enumerates the same docs in the same order.
  return snapshot.docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

async function deleteTaskNames(tasksClient, queue, names, concurrency = 10) {
  if (names.length === 0) return
  if (!queue || !tasksClient) throw new Error('task_queue_unavailable')
  if (names.length > MAX_TASKS_PER_DELETION) {
    throw new Error('task_cleanup_bound_exceeded')
  }

  for (let offset = 0; offset < names.length; offset += concurrency) {
    const results = await Promise.allSettled(
      names.slice(offset, offset + concurrency).map((name) =>
        tasksClient.deleteTask({ name }),
      ),
    )
    const failures = results.filter((result) => {
      if (result.status === 'fulfilled') return false
      // A task may have fired between listing its owned activity and deletion.
      return result.reason?.code !== 5
    })
    if (failures.length > 0) throw new Error('task_delete_failed')
  }
}

function unique(values) {
  return [...new Set(values)]
}

/**
 * Dependencies are injected so the destructive workflow can be tested
 * without connecting to Firebase, Cloud Tasks, or APNs.
 */
export function createAccountDeletionService({
  db,
  auth,
  bucket,
  tasksClient,
  queue,
  sendEndPush,
  deleteLinearTickets,
  deleteFieldValue,
  now = () => Date.now(),
}) {
  async function ensurePendingTombstone(uid) {
    const ref = db.collection(TOMBSTONE_COLLECTION).doc(uid)
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (snapshot.exists && snapshot.data()?.state === 'complete') return
      const timestamp = now()
      transaction.set(
        ref,
        {
          uid,
          state: 'pending',
          createdAt: snapshot.data()?.createdAt ?? new Date(timestamp),
          updatedAt: new Date(timestamp),
          // The task horizon is captured once for the whole deletion chain:
          // recomputing it per retry would shift the seam filter window and
          // reorder task derivation, invalidating the pagination cursor.
          taskHorizon:
            typeof snapshot.data()?.taskHorizon === 'number'
              ? snapshot.data().taskHorizon
              : Math.floor(timestamp / 1000) + TASK_HORIZON_SECONDS,
          ...(deleteFieldValue ? { expiresAt: deleteFieldValue } : {}),
        },
        { merge: true },
      )
    })
    return ref
  }

  async function markPending(ref, remaining, extra = {}) {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (snapshot.data()?.state === 'complete') return
      transaction.set(
        ref,
        {
          state: 'pending',
          remaining,
          updatedAt: new Date(now()),
          ...extra,
          ...(deleteFieldValue ? { expiresAt: deleteFieldValue } : {}),
        },
        { merge: true },
      )
    })
  }

  return async function deleteAccount(uid) {
    const tombstoneRef = await ensurePendingTombstone(uid)
    const initialTombstone = await tombstoneRef.get()
    if (initialTombstone.data()?.state === 'complete') {
      return { ok: true, remaining: [] }
    }

    let starts
    let rotations
    let activities
    let endedRuns
    let liveActivityInventoryFailed = false
    try {
      ;[starts, rotations, activities, endedRuns] = await Promise.all([
        ownedDocs(db, 'laStart', uid),
        ownedDocs(db, 'laRotate', uid),
        ownedDocs(db, 'laPush', uid),
        ownedDocs(db, 'laEndedRuns', uid),
      ])
    } catch {
      liveActivityInventoryFailed = true
    }

    let problemReports
    let problemReportInventoryFailed = false
    try {
      problemReports = await ownedDocs(db, 'problemReports', uid)
    } catch {
      problemReportInventoryFailed = true
    }

    if (liveActivityInventoryFailed || problemReportInventoryFailed) {
      const remaining = [
        ...(liveActivityInventoryFailed ? ['live-activity-data'] : []),
        ...(problemReportInventoryFailed ? ['problem-reports'] : []),
        'firebase-auth',
      ]
      await markPending(tombstoneRef, remaining)
      return { ok: false, remaining }
    }

    const remaining = []
    try {
      // Tombstone checks block writes immediately; this marker also lets a
      // device identify its account and locally end a push-started activity
      // that races deletion. Remove the credential after owned cleanup.
      await markStartDocsDeleting(db, starts)
    } catch {
      remaining.push('live-activity-start-tokens')
    }

    const failedEnds = new Set()
    for (let offset = 0; offset < activities.length; offset += 5) {
      await Promise.all(
        activities.slice(offset, offset + 5).map(async (doc) => {
          try {
            if (!(await sendEndPush(doc.data()))) failedEnds.add(doc.id)
          } catch {
            failedEnds.add(doc.id)
          }
        }),
      )
    }

    let taskCleanupFailed = false
    let taskPage
    try {
      const tombstone = initialTombstone.data() ?? {}
      const taskOffset =
        Number.isSafeInteger(tombstone.taskCursor) && tombstone.taskCursor >= 0
          ? tombstone.taskCursor
          : 0
      taskPage = taskNamesForAccount(
        queue,
        activities,
        typeof tombstone.taskHorizon === 'number'
          ? tombstone.taskHorizon
          : Math.floor(now() / 1000) + TASK_HORIZON_SECONDS,
        taskOffset,
      )
      await deleteTaskNames(tasksClient, queue, taskPage.names)
    } catch {
      taskCleanupFailed = true
      remaining.push('live-activity-tasks')
    }

    if (failedEnds.size > 0) remaining.push('live-activity-end-pushes')

    if (!taskCleanupFailed && taskPage?.hasMore) {
      const pending = unique([
        ...remaining,
        'live-activity-tasks',
        'firebase-auth',
      ])
      await markPending(tombstoneRef, pending, {
        taskCursor: taskPage.nextOffset,
      })
      return { ok: false, remaining: pending }
    }

    try {
      if (!taskCleanupFailed) {
        await deleteDocs(db, rotations)
        await deleteDocs(
          db,
          activities.filter((doc) => !failedEnds.has(doc.id)),
        )
        if (failedEnds.size === 0) await deleteDocs(db, endedRuns)
      }
    } catch {
      remaining.push('live-activity-data')
    }

    try {
      await bucket.deleteFiles({ prefix: `users/${uid}/sounds/` })
    } catch {
      remaining.push('storage-sounds')
    }

    // Linear tickets outlive their report docs (the docs TTL-expire after
    // seven days, the tickets do not), so they need explicit erasure. The
    // injected eraser also full-text-searches Linear for the uid embedded
    // in every ticket body, which keeps retries self-healing even after
    // the report docs below are gone. Run it BEFORE deleting those docs so
    // a first pass can feed freshly-filed tickets the search index may not
    // know yet. Independent of the Storage/Firestore cleanup: a Linear
    // outage must not strand local data, nor the reverse.
    if (deleteLinearTickets) {
      try {
        await deleteLinearTickets({
          uid,
          ticketIds: problemReports
            .map((doc) => doc.data()?.ticketId)
            .filter((id) => typeof id === 'string' && id),
        })
      } catch {
        remaining.push('linear-tickets')
      }
    }

    // Report attachments are create-only and never listed by clients;
    // delete the whole uid prefix so even orphaned uploads (report doc
    // write failed after the files landed) are wiped. The two deletions
    // are independent — a Storage outage must not strand the Firestore
    // records, nor the reverse.
    try {
      await bucket.deleteFiles({ prefix: `problemReports/${uid}/` })
    } catch {
      remaining.push('problem-reports')
    }

    try {
      await deleteDocs(db, problemReports)
    } catch {
      if (!remaining.includes('problem-reports')) {
        remaining.push('problem-reports')
      }
    }

    try {
      await db.recursiveDelete(db.collection('users').doc(uid))
    } catch {
      remaining.push('firestore-user-data')
    }

    if (remaining.length === 0) {
      try {
        await deleteDocs(db, starts)
      } catch {
        remaining.push('live-activity-start-tokens')
      }
    }

    if (remaining.length > 0) {
      const result = unique([...remaining, 'firebase-auth'])
      await markPending(tombstoneRef, result)
      return { ok: false, remaining: result }
    }

    try {
      await auth.deleteUser(uid)
    } catch (error) {
      if (error?.code !== 'auth/user-not-found') {
        const result = ['firebase-auth']
        await markPending(tombstoneRef, result)
        return { ok: false, remaining: result }
      }
    }

    await tombstoneRef.set(
      {
        state: 'complete',
        remaining: [],
        completedAt: new Date(now()),
        expiresAt: new Date(now() + TOMBSTONE_TTL_MS),
        ...(deleteFieldValue
          ? { taskCursor: deleteFieldValue, taskHorizon: deleteFieldValue }
          : {}),
      },
      { merge: true },
    )
    return { ok: true, remaining: [] }
  }
}

export function createAccountDeletionHandlers({
  admin,
  db,
  deleteAccount,
  checkReadiness,
  enabled = () => process.env.ACCOUNT_DELETION_ENABLED === 'true',
  now = () => Date.now(),
  logger = console,
}) {
  async function verifiedUid(req, res) {
    const token = req.body?.idToken
    if (typeof token !== 'string' || !token) {
      res.status(401).json({ error: 'bad_token' })
      return null
    }
    try {
      const claims = await admin.auth().verifyIdToken(token)
      return typeof claims.uid === 'string' && claims.uid ? claims : null
    } catch {
      res.status(401).json({ error: 'bad_token' })
      return null
    }
  }

  async function handlePreflight(req, res) {
    const claims = await verifiedUid(req, res)
    if (!claims) {
      if (!res.headersSent) res.status(401).json({ error: 'bad_token' })
      return
    }

    try {
      const ref = db.collection(TOMBSTONE_COLLECTION).doc(claims.uid)
      const snapshot = await ref.get()
      if (snapshot.data()?.state === 'complete') {
        res.json({ ready: true, completed: true, version: 1 })
        return
      }
      if (snapshot.exists) {
        res.json({ ready: true, pending: true, version: 1 })
        return
      }
      if (!enabled()) {
        // No tombstone exists (checked above), so this is a definitive
        // "nothing has started" — clients holding a false pending marker
        // may safely reset instead of locking behind a retry gate.
        res
          .status(503)
          .json({ ready: false, error: 'deletion_unavailable', pending: false })
        return
      }
      const readiness = await checkReadiness(claims.uid)
      if (!readiness.ready) {
        res.status(503).json({
          ready: false,
          error: 'deletion_unavailable',
          pending: false,
          blockers: readiness.blockers,
        })
        return
      }
      res.json({ ready: true, version: 1 })
    } catch {
      res.status(503).json({ ready: false, error: 'deletion_unavailable' })
    }
  }

  async function handleDelete(req, res) {
    const claims = await verifiedUid(req, res)
    if (!claims) {
      if (!res.headersSent) res.status(401).json({ error: 'bad_token' })
      return
    }

    try {
      const tombstone = await db
        .collection(TOMBSTONE_COLLECTION)
        .doc(claims.uid)
        .get()
      if (tombstone.data()?.state === 'complete') {
        res.json({ ok: true, alreadyComplete: true })
        return
      }
      if (!tombstone.exists) {
        if (!enabled()) {
          res.status(503).json({ error: 'deletion_unavailable' })
          return
        }
        if (
          !hasRecentAuth(claims.auth_time, Math.floor(now() / 1000))
        ) {
          res.status(403).json({ error: 'recent_auth_required' })
          return
        }
      }

      const result = await deleteAccount(claims.uid)
      if (!result.ok) {
        logger.warn(
          `account deletion incomplete uid8=${claims.uid.slice(0, 8)} remaining=${result.remaining.join(',')}`,
        )
        res.status(503).json({
          error: 'deletion_incomplete',
          remaining: result.remaining,
        })
        return
      }
      logger.info(`account deletion complete uid8=${claims.uid.slice(0, 8)}`)
      res.json({ ok: true })
    } catch (error) {
      logger.error(
        `account deletion failed uid8=${claims.uid.slice(0, 8)} error=${error?.code || 'internal'}`,
      )
      res.status(500).json({ error: 'deletion_failed' })
    }
  }

  return { handlePreflight, handleDelete }
}
