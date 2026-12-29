import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createAccountDeletionHandlers,
  createAccountDeletionService,
  hasRecentAuth,
  taskNamesForAccount,
  TASK_HORIZON_SECONDS,
  TOMBSTONE_COLLECTION,
  TOMBSTONE_TTL_MS,
} from './accountDeletion.js'

const DELETE_FIELD = Symbol('delete-field')
const NOW = Date.parse('2026-12-17T12:00:00Z')
const NOW_SECONDS = Math.floor(NOW / 1000)

class FakeDb {
  constructor(seed = {}) {
    this.docs = new Map(Object.entries(seed))
    this.events = []
  }

  doc(path) {
    const id = path.split('/').at(-1)
    return {
      id,
      path,
      get: async () => {
        const value = this.docs.get(path)
        return { exists: value != null, data: () => value }
      },
      create: async (value) => {
        if (this.docs.has(path)) {
          const error = new Error('already exists')
          error.code = 6
          throw error
        }
        this.docs.set(path, value)
        this.events.push(`create:${path}`)
      },
      set: async (value, options = {}) => {
        const current = options.merge ? this.docs.get(path) ?? {} : {}
        const next = { ...current }
        for (const [key, field] of Object.entries(value)) {
          if (field === DELETE_FIELD) delete next[key]
          else next[key] = field
        }
        this.docs.set(path, next)
        this.events.push(`set:${path}`)
      },
      delete: async () => {
        this.docs.delete(path)
        this.events.push(`delete:${path}`)
      },
    }
  }

  collection(name) {
    return {
      doc: (id) => this.doc(`${name}/${id}`),
      where: (field, operator, value) => {
        const query = {
          limit: () => query,
        get: async () => ({
          docs: [...this.docs.entries()]
            .filter(
              ([path, data]) =>
                path.startsWith(`${name}/`) &&
                operator === '==' &&
                data?.[field] === value,
            )
            .map(([path, data]) => ({
              id: path.split('/').at(-1),
              ref: this.doc(path),
              data: () => data,
            })),
        }),
        }
        return query
      },
    }
  }

  batch() {
    const operations = []
    return {
      delete: (ref) => operations.push({ type: 'delete', ref }),
      set: (ref, value, options) =>
        operations.push({ type: 'set', ref, value, options }),
      commit: async () => {
        for (const operation of operations) {
          if (operation.type === 'delete') {
            this.docs.delete(operation.ref.path)
            this.events.push(`delete:${operation.ref.path}`)
          } else {
            await operation.ref.set(operation.value, operation.options)
            this.events.push(`batch-set:${operation.ref.path}`)
          }
        }
      },
    }
  }

  async runTransaction(callback) {
    return callback({
      get: (ref) => ref.get(),
      set: (ref, value, options) => ref.set(value, options),
    })
  }

  async recursiveDelete(ref) {
    this.events.push(`recursiveDelete:${ref.path}`)
    if (this.failRecursiveDelete) throw new Error('firestore unavailable')
    for (const path of this.docs.keys()) {
      if (path === ref.path || path.startsWith(`${ref.path}/`)) {
        this.docs.delete(path)
      }
    }
  }
}

function ownedDoc(db, collection, id, uid, data = {}) {
  const path = `${collection}/${id}`
  db.docs.set(path, { uid, ...data })
}

function makeService(db, overrides = {}) {
  const deletedUsers = []
  const deletedFiles = []
  const deletedTasks = []
  const endPushes = []
  const auth = {
    deleteUser: async (uid) => {
      deletedUsers.push(uid)
      if (overrides.failAuth) {
        const error = new Error('auth unavailable')
        error.code = 'auth/internal-error'
        throw error
      }
    },
  }
  const bucket = {
    deleteFiles: async (options) => {
      deletedFiles.push(options.prefix)
      if (overrides.failStorage) throw new Error('storage unavailable')
    },
  }
  const tasksClient = {
    deleteTask: async ({ name }) => {
      deletedTasks.push(name)
      if (overrides.failTask?.(name)) {
        const error = new Error('task API unavailable')
        error.code = 7
        throw error
      }
      if (overrides.taskAlreadyGone?.(name)) {
        const error = new Error('task already ran')
        error.code = 5
        throw error
      }
    },
  }
  const service = createAccountDeletionService({
    db,
    auth,
    bucket,
    tasksClient,
    queue: 'projects/test/locations/us-west1/queues/la-seams',
    deleteFieldValue: DELETE_FIELD,
    sendEndPush: async (data) => {
      endPushes.push(data.uid)
      db.events.push(`apns:${data.uid}`)
      return overrides.endPush?.(data) ?? true
    },
    ...(overrides.deleteLinearTickets
      ? { deleteLinearTickets: overrides.deleteLinearTickets }
      : {}),
    now: () => NOW,
  })
  return { service, auth, bucket, tasksClient, deletedUsers, deletedFiles, deletedTasks, endPushes }
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    headersSent: false,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      this.headersSent = true
      return this
    },
  }
}

test('recent-auth validation rejects missing, stale, and future auth times', () => {
  assert.equal(hasRecentAuth(NOW_SECONDS, NOW_SECONDS), true)
  assert.equal(hasRecentAuth(NOW_SECONDS - 301, NOW_SECONDS), false)
  assert.equal(hasRecentAuth(undefined, NOW_SECONDS), false)
  assert.equal(hasRecentAuth(NOW_SECONDS + 1, NOW_SECONDS), false)
})

test('task names are derived only from owned activity records and bounded seams', () => {
  const page = taskNamesForAccount(
    'projects/test/queues/la',
    [
      {
        id: 'activity-A',
        data: () => ({
          seams: [
            NOW_SECONDS - 5,
            NOW_SECONDS + 5,
            NOW_SECONDS + 900_000_000,
          ],
          bornAt: NOW_SECONDS - 60,
          endCheckAt: NOW_SECONDS - 1,
        }),
      },
    ],
    NOW_SECONDS + TASK_HORIZON_SECONDS,
  )
  assert.deepEqual(page, {
    names: [
      `projects/test/queues/la/tasks/la-activity-A-${NOW_SECONDS - 5}`,
      `projects/test/queues/la/tasks/la-activity-A-${NOW_SECONDS + 5}`,
      `projects/test/queues/la/tasks/la-activity-A-endcheck-${NOW_SECONDS - 1}`,
      `projects/test/queues/la/tasks/la-activity-A-rotate-${NOW_SECONDS - 60}`,
    ],
    nextOffset: 4,
    hasMore: false,
  })
  assert.equal(page.names.some((name) => name.includes('activity-B')), false)
})

test('task cleanup paginates a task set above the per-request limit', () => {
  const activities = Array.from({ length: 9 }, (_, activityIndex) => ({
    id: `activity-${activityIndex}`,
    data: () => ({
      seams: Array.from(
        { length: 250 },
        (_, seamIndex) => NOW_SECONDS + seamIndex + activityIndex * 1000,
      ),
    }),
  }))
  const first = taskNamesForAccount(
    'projects/test/queues/la',
    activities,
    NOW_SECONDS + TASK_HORIZON_SECONDS,
  )
  const second = taskNamesForAccount(
    'projects/test/queues/la',
    activities,
    NOW_SECONDS + TASK_HORIZON_SECONDS,
    first.nextOffset,
  )
  assert.equal(first.names.length, 2000)
  assert.equal(first.hasMore, true)
  assert.equal(first.nextOffset, 2000)
  assert.equal(second.names.length, 250)
  assert.equal(second.hasMore, false)
  assert.equal(
    second.names.some((name) => first.names.includes(name)),
    false,
  )
})

test('successful deletion orders owned cleanup before Auth and starts TTL only after completion', async () => {
  const db = new FakeDb({
    'users/user-A': { uid: 'user-A', plan: [] },
  })
  ownedDoc(db, 'laStart', 'install-A', 'user-A')
  ownedDoc(db, 'laRotate', 'install-A', 'user-A', {
    predecessorId: 'activity-A',
    bornAt: NOW_SECONDS - 60,
  })
  ownedDoc(db, 'laPush', 'activity-A', 'user-A', {
    seams: [NOW_SECONDS + 30],
    bornAt: NOW_SECONDS - 60,
    state: '{}',
  })
  ownedDoc(db, 'laPush', 'activity-B', 'user-B', {
    seams: [NOW_SECONDS + 30],
  })
  ownedDoc(db, 'laEndedRuns', 'user-A:run-A', 'user-A')
  ownedDoc(db, 'problemReports', 'report-A', 'user-A')
  ownedDoc(db, 'problemReports', 'report-B', 'user-B')
  const { service, deletedUsers, deletedFiles, deletedTasks } = makeService(db)

  const result = await service('user-A')
  assert.deepEqual(result, { ok: true, remaining: [] })
  assert.deepEqual(deletedUsers, ['user-A'])
  assert.deepEqual(deletedFiles, [
    'users/user-A/sounds/',
    'problemReports/user-A/',
  ])
  assert.ok(
    deletedTasks.includes(
      `projects/test/locations/us-west1/queues/la-seams/tasks/la-activity-A-${NOW_SECONDS + 30}`,
    ),
  )
  assert.equal(db.docs.has('laPush/activity-B'), true)
  assert.equal(db.docs.has('laPush/activity-A'), false)
  assert.equal(db.docs.has('problemReports/report-A'), false)
  assert.equal(db.docs.has('problemReports/report-B'), true)
  assert.equal(db.docs.has('users/user-A'), false)
  const tombstone = db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`)
  assert.equal(tombstone.state, 'complete')
  assert.equal(tombstone.expiresAt.getTime(), NOW + TOMBSTONE_TTL_MS)
  assert.equal(Object.hasOwn(tombstone, 'taskCursor'), false)
  assert.ok(
    db.events.indexOf('batch-set:laStart/install-A') <
      db.events.indexOf('apns:user-A'),
  )
  assert.ok(
    db.events.indexOf('recursiveDelete:users/user-A') <
      db.events.indexOf('delete:laStart/install-A'),
  )
})

test('pending tombstones never expire and failed activity ends remain retryable', async () => {
  const db = new FakeDb()
  ownedDoc(db, 'laPush', 'activity-A', 'user-A', {
    seams: [],
    state: '{}',
  })
  const first = makeService(db, { endPush: () => false })
  const result = await first.service('user-A')

  assert.deepEqual(result, {
    ok: false,
    remaining: ['live-activity-end-pushes', 'firebase-auth'],
  })
  const tombstone = db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`)
  assert.equal(tombstone.state, 'pending')
  assert.equal(Object.hasOwn(tombstone, 'expiresAt'), false)
  assert.equal(db.docs.has('laPush/activity-A'), true)
  assert.deepEqual(first.deletedUsers, [])

  const retry = makeService(db)
  assert.deepEqual(await retry.service('user-A'), { ok: true, remaining: [] })
  assert.equal(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`).state, 'complete')
})

test('task API failure preserves activity records and does not delete Auth', async () => {
  const db = new FakeDb()
  ownedDoc(db, 'laPush', 'activity-A', 'user-A', {
    seams: [NOW_SECONDS + 10],
  })
  const { service, deletedUsers } = makeService(db, {
    failTask: () => true,
  })

  const result = await service('user-A')
  assert.deepEqual(result, {
    ok: false,
    remaining: ['live-activity-tasks', 'firebase-auth'],
  })
  assert.equal(db.docs.has('laPush/activity-A'), true)
  assert.deepEqual(deletedUsers, [])
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )
})

test('task cleanup cursor makes bounded progress across deletion retries', async () => {
  const db = new FakeDb()
  for (let activityIndex = 0; activityIndex < 9; activityIndex += 1) {
    ownedDoc(db, 'laPush', `activity-${activityIndex}`, 'user-A', {
      seams: Array.from(
        { length: 250 },
        (_, seamIndex) => NOW_SECONDS + seamIndex + activityIndex * 1000,
      ),
    })
  }
  const first = makeService(db)
  const firstResult = await first.service('user-A')
  assert.deepEqual(firstResult, {
    ok: false,
    remaining: ['live-activity-tasks', 'firebase-auth'],
  })
  assert.equal(first.deletedTasks.length, 2000)
  assert.deepEqual(first.deletedUsers, [])
  assert.equal(db.docs.has('laPush/activity-0'), true)
  assert.equal(
    db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`).taskCursor,
    2000,
  )

  const retry = makeService(db)
  assert.deepEqual(await retry.service('user-A'), {
    ok: true,
    remaining: [],
  })
  assert.equal(retry.deletedTasks.length, 250)
  assert.equal(
    retry.deletedTasks.some((name) => first.deletedTasks.includes(name)),
    false,
  )
  assert.deepEqual(retry.deletedUsers, ['user-A'])
})

test('Storage failure leaves a non-expiring tombstone and keeps Auth', async () => {
  const db = new FakeDb()
  const { service, deletedUsers } = makeService(db, { failStorage: true })

  const result = await service('user-A')
  assert.deepEqual(result, {
    ok: false,
    remaining: ['storage-sounds', 'problem-reports', 'firebase-auth'],
  })
  assert.deepEqual(deletedUsers, [])
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )
})

test('recursive Firestore deletion failure leaves a non-expiring tombstone', async () => {
  const db = new FakeDb({ 'users/user-A': { uid: 'user-A' } })
  db.failRecursiveDelete = true
  const { service, deletedUsers } = makeService(db)

  const result = await service('user-A')
  assert.deepEqual(result, {
    ok: false,
    remaining: ['firestore-user-data', 'firebase-auth'],
  })
  assert.deepEqual(deletedUsers, [])
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )
})

test('problem-report inventory above the per-collection bound stays pending', async () => {
  const db = new FakeDb()
  for (let index = 0; index < 1001; index += 1) {
    ownedDoc(db, 'problemReports', `report-${index}`, 'user-A')
  }
  const { service, deletedUsers } = makeService(db)

  assert.deepEqual(await service('user-A'), {
    ok: false,
    remaining: ['problem-reports', 'firebase-auth'],
  })
  assert.deepEqual(deletedUsers, [])
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )
})

test('Live Activity inventory above the per-collection bound stays pending', async () => {
  const db = new FakeDb()
  for (let index = 0; index < 1001; index += 1) {
    ownedDoc(db, 'laPush', `activity-${index}`, 'user-A')
  }
  const { service, deletedUsers } = makeService(db)

  assert.deepEqual(await service('user-A'), {
    ok: false,
    remaining: ['live-activity-data', 'firebase-auth'],
  })
  assert.deepEqual(deletedUsers, [])
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )
})

test('Auth deletion failure is retryable after all other data is removed', async () => {
  const db = new FakeDb()
  const first = makeService(db, { failAuth: true })

  const result = await first.service('user-A')
  assert.deepEqual(result, { ok: false, remaining: ['firebase-auth'] })
  assert.equal(
    Object.hasOwn(db.docs.get(`${TOMBSTONE_COLLECTION}/user-A`), 'expiresAt'),
    false,
  )

  const retry = makeService(db)
  assert.deepEqual(await retry.service('user-A'), { ok: true, remaining: [] })
})

test('preflight is read-only and disabled state does not start deletion', async () => {
  const db = new FakeDb()
  let deletionCalls = 0
  let readinessCalls = 0
  const handlers = createAccountDeletionHandlers({
    admin: {
      auth: () => ({
        verifyIdToken: async () => ({ uid: 'user-A', auth_time: NOW_SECONDS }),
      }),
    },
    db,
    deleteAccount: async () => {
      deletionCalls += 1
      return { ok: true, remaining: [] }
    },
    checkReadiness: async () => {
      readinessCalls += 1
      return { ready: true, blockers: [] }
    },
    enabled: () => false,
    now: () => NOW,
  })

  const preflight = responseRecorder()
  await handlers.handlePreflight({ body: { idToken: 'token' } }, preflight)
  assert.equal(preflight.statusCode, 503)
  assert.equal(preflight.body.pending, false)
  assert.equal(db.docs.size, 0)
  assert.equal(readinessCalls, 0)

  const deletion = responseRecorder()
  await handlers.handleDelete({ body: { idToken: 'token', uid: 'user-B' } }, deletion)
  assert.equal(deletion.statusCode, 503)
  assert.equal(deletionCalls, 0)
  assert.equal(db.docs.size, 0)
})

test('delete handler derives uid from verified token and allows pending retries when disabled', async () => {
  const db = new FakeDb({
    [`${TOMBSTONE_COLLECTION}/user-A`]: {
      uid: 'user-A',
      state: 'pending',
    },
  })
  let deletedUid = null
  const handlers = createAccountDeletionHandlers({
    admin: {
      auth: () => ({
        verifyIdToken: async () => ({
          uid: 'user-A',
          auth_time: NOW_SECONDS - 3600,
        }),
      }),
    },
    db,
    deleteAccount: async (uid) => {
      deletedUid = uid
      return { ok: true, remaining: [] }
    },
    checkReadiness: async () => ({ ready: true, blockers: [] }),
    enabled: () => false,
    now: () => NOW,
    logger: { info() {}, warn() {}, error() {} },
  })
  const response = responseRecorder()

  await handlers.handleDelete(
    { body: { idToken: 'token', uid: 'user-B' } },
    response,
  )
  assert.equal(response.statusCode, 200)
  assert.equal(deletedUid, 'user-A')
})

test('new deletion starts require recent authentication', async () => {
  const db = new FakeDb()
  let deletionCalls = 0
  const handlers = createAccountDeletionHandlers({
    admin: {
      auth: () => ({
        verifyIdToken: async () => ({
          uid: 'user-A',
          auth_time: NOW_SECONDS - 600,
        }),
      }),
    },
    db,
    deleteAccount: async () => {
      deletionCalls += 1
      return { ok: true, remaining: [] }
    },
    checkReadiness: async () => ({ ready: true, blockers: [] }),
    enabled: () => true,
    now: () => NOW,
  })
  const response = responseRecorder()

  await handlers.handleDelete({ body: { idToken: 'token' } }, response)
  assert.equal(response.statusCode, 403)
  assert.equal(response.body.error, 'recent_auth_required')
  assert.equal(deletionCalls, 0)
  assert.equal(db.docs.size, 0)
})

test('completed tombstones are idempotent and do not re-run destructive stages', async () => {
  const db = new FakeDb({
    [`${TOMBSTONE_COLLECTION}/user-A`]: {
      uid: 'user-A',
      state: 'complete',
    },
  })
  let deletionCalls = 0
  const handlers = createAccountDeletionHandlers({
    admin: {
      auth: () => ({
        verifyIdToken: async () => ({ uid: 'user-A', auth_time: 1 }),
      }),
    },
    db,
    deleteAccount: async () => {
      deletionCalls += 1
      return { ok: true, remaining: [] }
    },
    checkReadiness: async () => ({ ready: false, blockers: [] }),
    enabled: () => false,
    now: () => NOW,
  })
  const response = responseRecorder()

  await handlers.handleDelete({ body: { idToken: 'token' } }, response)
  assert.equal(response.statusCode, 200)
  assert.equal(response.body.alreadyComplete, true)
  assert.equal(deletionCalls, 0)
})

test('readiness-blocked preflight is definitively not started, but internal errors stay ambiguous', async () => {
  const makeHandlers = (checkReadiness) =>
    createAccountDeletionHandlers({
      admin: {
        auth: () => ({
          verifyIdToken: async () => ({ uid: 'user-A', auth_time: NOW_SECONDS }),
        }),
      },
      db: new FakeDb(),
      deleteAccount: async () => ({ ok: true, remaining: [] }),
      checkReadiness,
      enabled: () => true,
      now: () => NOW,
    })

  const blocked = responseRecorder()
  await makeHandlers(async () => ({ ready: false, blockers: ['cloud-tasks'] }))
    .handlePreflight({ body: { idToken: 'token' } }, blocked)
  assert.equal(blocked.statusCode, 503)
  assert.equal(blocked.body.pending, false)

  // A readiness lookup crash lands in the catch-all: the client must treat
  // it as ambiguous (no pending field) rather than proof nothing started.
  const crashed = responseRecorder()
  await makeHandlers(async () => {
    throw new Error('cloud tasks unreachable')
  }).handlePreflight({ body: { idToken: 'token' } }, crashed)
  assert.equal(crashed.statusCode, 503)
  assert.equal(Object.hasOwn(crashed.body, 'pending'), false)
})

test('linear ticket erasure receives the uid and surviving report ticketIds', async () => {
  const db = new FakeDb()
  ownedDoc(db, 'problemReports', 'report-A', 'user-A', { ticketId: 'TB-11' })
  ownedDoc(db, 'problemReports', 'report-B', 'user-A')
  ownedDoc(db, 'problemReports', 'report-C', 'user-B', { ticketId: 'TB-12' })
  const calls = []
  const { service, deletedUsers } = makeService(db, {
    deleteLinearTickets: async (args) => {
      calls.push(args)
    },
  })

  const result = await service('user-A')
  assert.deepEqual(result, { ok: true, remaining: [] })
  assert.deepEqual(deletedUsers, ['user-A'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].uid, 'user-A')
  assert.deepEqual(calls[0].ticketIds, ['TB-11'])
})

test('linear erasure failure blocks completion and retries converge', async () => {
  const db = new FakeDb()
  ownedDoc(db, 'problemReports', 'report-A', 'user-A', { ticketId: 'TB-11' })
  let fail = true
  const calls = []
  const first = makeService(db, {
    deleteLinearTickets: async (args) => {
      calls.push(args)
      if (fail) throw new Error('linear unavailable')
    },
  })

  const result = await first.service('user-A')
  assert.equal(result.ok, false)
  assert.ok(result.remaining.includes('linear-tickets'))
  assert.ok(result.remaining.includes('firebase-auth'))

  // Report docs are independent of Linear cleanup: they are already gone,
  // so the retry leans on the eraser's uid search rather than ticketIds.
  assert.equal(db.docs.has('problemReports/report-A'), false)

  fail = false
  const retry = makeService(db, {
    deleteLinearTickets: async (args) => {
      calls.push(args)
    },
  })
  const second = await retry.service('user-A')
  assert.deepEqual(second, { ok: true, remaining: [] })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].ticketIds, [])
})
