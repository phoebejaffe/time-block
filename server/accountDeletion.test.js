import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deleteUserAccount, isReauthFresh, DeletionError } from './accountDeletion.js'

// --- fakes ---------------------------------------------------------------

function fakeFirestore(seed = {}) {
  // seed: { collectionName: [{ id, data }] } — laEndedRuns ids carry the
  // uid:runId shape directly. Deletions are recorded in order.
  const deleted = []
  const collections = Object.fromEntries(
    Object.entries(seed).map(([name, docs]) => [name, docs.map((d) => ({ ...d }))]),
  )
  const recursiveDeleted = []
  const db = {
    deleted,
    recursiveDeleted,
    collection(name) {
      return {
        where(field, op, value) {
          const filters = [[field, op, value]]
          const chain = {
            where(f, o, v) {
              filters.push([f, o, v])
              return chain
            },
            async get() {
              const docs = (collections[name] || []).filter((doc) =>
                filters.every(([f, o, v]) => {
                  if (f === '__name__') {
                    if (o === '>=') return doc.id >= v
                    if (o === '<') return doc.id < v
                    return doc.id === v
                  }
                  return doc.data?.[f] === v
                }),
              )
              return {
                docs: docs.map((doc) => ({
                  id: doc.id,
                  data: () => doc.data,
                  ref: {
                    async delete() {
                      deleted.push(`${name}/${doc.id}`)
                      collections[name] = collections[name].filter((x) => x.id !== doc.id)
                    },
                  },
                })),
              }
            },
          }
          return chain
        },
      }
    },
    doc(path) {
      return { path }
    },
    async recursiveDelete(ref) {
      recursiveDeleted.push(ref.path)
    },
  }
  return db
}

function okRevokeFetch(calls) {
  return async (url) => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => ({}) }
  }
}

function makeDeps(overrides = {}) {
  const revokeCalls = []
  const deps = {
    db: fakeFirestore(),
    authAdmin: { async deleteUser() {} },
    storageBucket: { async deleteFiles() {} },
    tasksClient: { async listTasks() { return [[]] }, async deleteTask() {} },
    tasksQueuePath: 'projects/p/locations/r/queues/la-seams',
    fetchFn: okRevokeFetch(revokeCalls),
    log: () => {},
    ...overrides,
  }
  return { deps, revokeCalls }
}

const UID = 'user123abc'

// --- freshness -----------------------------------------------------------

test('isReauthFresh accepts a fresh token and rejects stale/future/nonsense', () => {
  const now = 1_000_000
  assert.equal(isReauthFresh(now - 60, now), true)
  assert.equal(isReauthFresh(now - 300, now), true)
  assert.equal(isReauthFresh(now - 301, now), false)
  assert.equal(isReauthFresh(now + 10, now), false)
  assert.equal(isReauthFresh(undefined, now), false)
  assert.equal(isReauthFresh(0, now), false)
})

// --- ordering ------------------------------------------------------------

test('happy path runs every step in the safe order', async () => {
  const order = []
  const db = fakeFirestore({
    laPush: [{ id: 'act1', data: { uid: UID } }],
    laStart: [{ id: 'inst1', data: { uid: UID } }],
    laRotate: [{ id: 'inst1', data: { uid: UID } }],
    laEndedRuns: [{ id: `${UID}:run1`, data: {} }],
  })
  const wrappedDb = new Proxy(db, {
    get(target, prop) {
      const orig = target[prop]
      if (prop === 'recursiveDelete') {
        return async (...a) => { order.push('firestoreUser'); return orig.apply(target, a) }
      }
      return typeof orig === 'function' ? orig.bind(target) : orig
    },
  })
  const deps = {
    db: wrappedDb,
    authAdmin: { async deleteUser() { order.push('authUser') } },
    storageBucket: { async deleteFiles() { order.push('storage') } },
    tasksClient: {
      async listTasks() {
        order.push('tasksList')
        return [[{ name: 'q/tasks/la-act1-1000' }, { name: 'q/tasks/la-other-1000' }]]
      },
      async deleteTask({ name }) {
        order.push(`taskDelete:${name}`)
      },
    },
    tasksQueuePath: 'q',
    fetchFn: async () => {
      order.push('revoke')
      return { ok: true, status: 200, json: async () => ({}) }
    },
    log: () => {},
  }

  const summary = await deleteUserAccount(deps, UID, 'rt')

  assert.equal(order[0], 'revoke')
  assert.ok(order.indexOf('revoke') < order.indexOf('tasksList'), 'revoke before tasks')
  assert.ok(order.indexOf('tasksList') < order.indexOf('storage'), 'la+tasks before storage')
  assert.ok(order.indexOf('storage') < order.indexOf('firestoreUser'), 'storage before firestore')
  assert.ok(order.indexOf('firestoreUser') < order.indexOf('authUser'), 'auth user deleted last')
  // Only the user's own activity task is deleted — never a neighbor's.
  assert.ok(order.includes('taskDelete:q/tasks/la-act1-1000'))
  assert.ok(!order.includes('taskDelete:q/tasks/la-other-1000'))
  assert.equal(summary.authUser, 'deleted')
  assert.equal(summary.googleToken, 'revoked')
  assert.equal(summary.liveActivity.laPush, 1)
  assert.equal(summary.liveActivity.laEndedRuns, 1)
})

test('la docs of other users are never touched', async () => {
  const db = fakeFirestore({
    laPush: [
      { id: 'mine', data: { uid: UID } },
      { id: 'theirs', data: { uid: 'someone-else' } },
    ],
    laEndedRuns: [
      { id: `${UID}:run1`, data: {} },
      { id: 'someone-else:run9', data: {} },
    ],
  })
  const { deps } = makeDeps({ db })
  await deleteUserAccount(deps, UID, '')
  assert.ok(db.deleted.includes('laPush/mine'))
  assert.ok(!db.deleted.includes('laPush/theirs'))
  assert.ok(!db.deleted.includes('laEndedRuns/someone-else:run9'))
})

// --- failure semantics ---------------------------------------------------

test('a failing token revocation aborts before any data is deleted', async () => {
  const db = fakeFirestore({ laPush: [{ id: 'act1', data: { uid: UID } }] })
  const storageTouched = []
  const { deps } = makeDeps({
    db,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({ error: 'backend_error' }) }),
    storageBucket: { async deleteFiles() { storageTouched.push(1) } },
  })
  await assert.rejects(deleteUserAccount(deps, UID, 'rt'), (err) => {
    assert.ok(err instanceof DeletionError)
    assert.equal(err.step, 'revoke_google_token')
    return true
  })
  assert.equal(db.deleted.length, 0)
  assert.equal(storageTouched.length, 0)
})

test('an already-invalid refresh token counts as done', async () => {
  const { deps } = makeDeps({
    fetchFn: async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_token' }) }),
  })
  const summary = await deleteUserAccount(deps, UID, 'rt')
  assert.equal(summary.googleToken, 'already_invalid')
})

test('a storage failure leaves firestore and auth untouched for retry', async () => {
  const authTouched = []
  const firestoreTouched = []
  const db = fakeFirestore()
  const origRecursive = db.recursiveDelete.bind(db)
  db.recursiveDelete = async (ref) => { firestoreTouched.push(1); return origRecursive(ref) }
  const { deps } = makeDeps({
    db,
    storageBucket: { async deleteFiles() { throw new Error('boom') } },
    authAdmin: { async deleteUser() { authTouched.push(1) } },
  })
  await assert.rejects(deleteUserAccount(deps, UID, ''), (err) => {
    assert.equal(err.step, 'storage')
    return true
  })
  assert.equal(firestoreTouched.length, 0)
  assert.equal(authTouched.length, 0)
})

test('auth/user-not-found is a successful completion, not an error', async () => {
  const err = new Error('no user')
  err.code = 'auth/user-not-found'
  const { deps } = makeDeps({
    authAdmin: { async deleteUser() { throw err } },
  })
  const summary = await deleteUserAccount(deps, UID, '')
  assert.equal(summary.authUser, 'already_deleted')
})

test('task listing failure is non-fatal — deletion continues', async () => {
  const authOrder = []
  const { deps } = makeDeps({
    tasksClient: { async listTasks() { throw new Error('tasks api down') } },
    authAdmin: { async deleteUser() { authOrder.push('authUser') } },
  })
  const summary = await deleteUserAccount(deps, UID, '')
  assert.equal(summary.cloudTasks, 0)
  assert.equal(summary.authUser, 'deleted')
  assert.deepEqual(authOrder, ['authUser'])
})

test('a second run after partial completion is a clean no-op finish', async () => {
  // Simulate the state after a retry where everything is already gone.
  const { deps } = makeDeps()
  const summary = await deleteUserAccount(deps, UID, '')
  assert.equal(summary.googleToken, 'absent')
  assert.equal(summary.authUser, 'deleted')
  assert.equal(summary.liveActivity.laPush, 0)
  assert.equal(summary.cloudTasks, 0)
})
