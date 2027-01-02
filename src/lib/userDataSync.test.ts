import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalSerialize,
  contentFieldHashes,
  subscribeUserState,
  SYNC_DOC_KEYS,
  SYNC_CONTENT_HASH_KEYS,
  type SyncPayload,
  type UserStateSnapshot,
} from './userDataSync'
import { defaultBlockLibrary, defaultPlan } from './tasks'
import { defaultUserSettings } from './userSettings'
import { monthKeyOf } from './billing'

const NOW = '2026-10-01T09:00:00.000Z'
// Auto-sync rows are retention-pruned against wall clock, so raw fixtures
// need a current timestamp even though most of this file uses fixed NOW.
const AUTO_SYNC_ENABLED_AT = new Date().toISOString()

const firestoreFake = vi.hoisted(() => ({
  listeners: new Map<
    string,
    Array<{
      onData: (snap: { exists(): boolean; data(): unknown }) => void
      onError: (err: unknown) => void
    }>
  >(),
}))

vi.mock('./firebase', () => ({
  getFirestoreDb: () => ({}),
}))

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') })),
  getDoc: vi.fn(async () => ({
    exists: () => false,
    data: () => undefined,
  })),
  setDoc: vi.fn(async () => {}),
  onSnapshot: vi.fn(
    (
      ref: { path: string },
      onData: (snap: { exists(): boolean; data(): unknown }) => void,
      onError: (err: unknown) => void,
    ) => {
      const listener = { onData, onError }
      const list = firestoreFake.listeners.get(ref.path) ?? []
      list.push(listener)
      firestoreFake.listeners.set(ref.path, list)
      return () => {
        const index = list.indexOf(listener)
        if (index >= 0) list.splice(index, 1)
      }
    },
  ),
}))

/** A raw `users/{uid}` doc with every field populated (plus an unknown one). */
function rawUserDoc(): Record<string, unknown> {
  return {
    updatedAt: NOW,
    plan: { groups: [{ id: 'g1', tasks: [] }] },
    blockLibrary: {
      categories: [
        {
          id: 'c1',
          name: 'Morning',
          blocks: [{ id: 'b1', title: 'Gym', durationMinutes: 60 }],
        },
      ],
      updatedAt: NOW,
    },
    targetCalendarId: 'cal@group.calendar.google.com',
    pushedEvents: [
      {
        calendarId: 'cal',
        eventId: 'e1',
        taskId: 't1',
        groupId: 'g1',
        dayKey: '2026-10-01',
        pushedAt: new Date().toISOString(),
      },
      { bogus: true }, // dropped by normalizePushedEvents
    ],
    pushSnapshots: [
      {
        calendarId: 'cal',
        groupId: 'g1',
        dayKey: '2026-10-01',
        fingerprint: 'fp',
        savedAt: new Date().toISOString(),
      },
    ],
    calendarAutoSyncs: [
      {
        groupId: 'g1',
        dayKey: '2026-10-01',
        enabledAt: AUTO_SYNC_ENABLED_AT,
      },
      { bogus: true }, // dropped by normalizeCalendarAutoSyncs
    ],
    executingGroupId: 'g1',
    executionOwner: {
      deviceId: 'dev-1',
      platform: 'ios',
      label: 'Test iPhone',
      startedAt: NOW,
    },
    executionRunId: 'run-1',
    executionMirrorRevision: 3.9,
    executionMirrorWriteId: 'write-1',
    savedCalendarUsers: [
      { id: 'u1', name: 'Ada', email: 'ada@example.com' },
      { id: 'u2', name: 'Bad', email: 'not-an-email' }, // dropped
    ],
    settings: { ...defaultUserSettings(), timeStepMinutes: 15 },
    usage: { monthKey: monthKeyOf(new Date()), runs: 4 },
    billing: { pro: true },
    customSounds: {
      'custom-bell': {
        label: 'Bell',
        durationSeconds: 2,
        sizeBytes: 123,
        storagePath: 'sounds/bell.wav',
        downloadUrl: 'https://example.com/bell.wav',
        createdAt: NOW,
      },
    },
    changelogSeen: 'fp-123',
    planArchive: { folders: [{ id: 'f1', name: 'Legacy' }] },
    // Unknown field — must never be hashed or shaped into the payload.
    mysteryField: { nested: true },
  }
}

function emitUserDoc(data: Record<string, unknown> | null, uid = 'u1') {
  const snap = {
    exists: () => data != null,
    data: () => data ?? undefined,
  }
  for (const listener of firestoreFake.listeners.get(`users/${uid}`) ?? []) {
    listener.onData(snap)
  }
}

function emitUserDocError(err: unknown, uid = 'u1') {
  for (const listener of firestoreFake.listeners.get(`users/${uid}`) ?? []) {
    listener.onError(err)
  }
}

function subscribe(uid = 'u1') {
  const payloads: Array<UserStateSnapshot | null> = []
  const errors: Error[] = []
  const unsubscribe = subscribeUserState(
    uid,
    (payload) => payloads.push(payload),
    (err) => errors.push(err),
  )
  return { payloads, errors, unsubscribe }
}

describe('canonicalSerialize', () => {
  it('is deterministic across object key insertion order', () => {
    const a = { one: 1, two: 'x', three: true }
    const b = { three: true, two: 'x', one: 1 }
    expect(canonicalSerialize(a)).toBe(canonicalSerialize(b))
    expect(canonicalSerialize(a)).toBe(
      '{"one":1,"three":true,"two":"x"}',
    )
  })

  it('sorts keys recursively inside nested objects and array items', () => {
    expect(
      canonicalSerialize({ z: { b: 1, a: [{ y: 2, x: 1 }] }, a: 0 }),
    ).toBe(canonicalSerialize({ a: 0, z: { a: [{ x: 1, y: 2 }], b: 1 } }))
  })

  it('preserves array order — ordering is content', () => {
    expect(canonicalSerialize([1, 2])).not.toBe(canonicalSerialize([2, 1]))
  })

  it('serializes primitives like JSON', () => {
    expect(canonicalSerialize('s')).toBe('"s"')
    expect(canonicalSerialize(3.5)).toBe('3.5')
    expect(canonicalSerialize(true)).toBe('true')
    expect(canonicalSerialize(0)).toBe('0')
  })

  it('serializes null and undefined identically — Firestore drops undefined', () => {
    // A field written as undefined comes back absent/null after a Firestore
    // round-trip; both forms must hash the same or every echo looks dirty.
    expect(canonicalSerialize(null)).toBe('null')
    expect(canonicalSerialize(undefined)).toBe('null')
    expect(canonicalSerialize({ a: undefined })).toBe('{"a":null}')
    expect(canonicalSerialize([undefined])).toBe('[null]')
  })

  it('is stable across repeated calls', () => {
    const value = { b: [3, { d: 4, c: 'x' }], a: null }
    expect(canonicalSerialize(value)).toBe(canonicalSerialize(value))
    expect(canonicalSerialize(value)).toBe('{"a":null,"b":[3,{"c":"x","d":4}]}')
  })
})

describe('contentFieldHashes', () => {
  it('hashes each present content key with the canonical serializer', () => {
    const data = {
      plan: { groups: [] },
      settings: { timeStepMinutes: 15 },
      changelogSeen: 'fp-1',
    }
    const hashes = contentFieldHashes(data)
    expect(Object.keys(hashes).sort()).toEqual([
      'changelogSeen',
      'plan',
      'settings',
    ])
    expect(hashes.plan).toBe(canonicalSerialize(data.plan))
    expect(hashes.settings).toBe(canonicalSerialize(data.settings))
    expect(hashes.changelogSeen).toBe(canonicalSerialize('fp-1'))
  })

  it('omits absent keys instead of hashing a default', () => {
    expect(contentFieldHashes({})).toEqual({})
    expect(contentFieldHashes({ plan: { groups: [] } })).toEqual({
      plan: canonicalSerialize({ groups: [] }),
    })
  })

  it('ignores unknown fields and non-content synced keys', () => {
    const hashes = contentFieldHashes({
      plan: { groups: [] },
      updatedAt: NOW,
      executingGroupId: 'g1',
      executionOwner: { deviceId: 'd' },
      executionRunId: 'r1',
      executionMirrorRevision: 2,
      fieldHashes: { plan: 'stale' },
      mysteryField: 'untracked',
    })
    expect(Object.keys(hashes)).toEqual(['plan'])
  })

  it('produces identical hashes when only the execution mirror changes', () => {
    // This is the mirror-echo invariant in action: execution transactions
    // rewrite executingGroupId/executionOwner/executionRunId/
    // executionMirrorRevision/updatedAt without touching user content, and
    // the listener must be able to tell such an echo apart from a real edit.
    const base = rawUserDoc()
    const mirrorOnly = {
      ...base,
      updatedAt: '2026-10-02T00:00:00.000Z',
      executingGroupId: 'g9',
      executionOwner: {
        deviceId: 'other-device',
        platform: 'web',
        label: 'Web browser',
        startedAt: '2026-10-01T09:30:00.000Z',
      },
      executionRunId: 'run-2',
      executionMirrorRevision: 7,
    }
    expect(contentFieldHashes(mirrorOnly)).toEqual(contentFieldHashes(base))

    const contentEdit = {
      ...base,
      settings: { ...defaultUserSettings(), timeStepMinutes: 1 },
    }
    const editHashes = contentFieldHashes(contentEdit)
    expect(editHashes.settings).not.toBe(contentFieldHashes(base).settings)
    // Untouched fields still hash identically.
    expect(editHashes.plan).toBe(contentFieldHashes(base).plan)
  })
})

/**
 * The push and content hash must use the same shared key set, including the
 * legacy inline-archive key and excluding execution mirror fields/updatedAt.
 */
describe('SYNC_CONTENT_HASH_KEYS ↔ pushed field set invariant', () => {
  // updatedAt + the execution mirror fields: present on the doc and in
  // SyncPayload, but deliberately excluded from content hashing.
  const NON_CONTENT_KEYS = [
    'updatedAt',
    'executingGroupId',
    'executionOwner',
    'executionRunId',
    'executionMirrorRevision',
    'executionMirrorWriteId',
  ]

  // Every SyncPayload field populated — Object.keys enumerates the synced
  // field set, so adding a field to SyncPayload surfaces in this test.
  const FULL_SYNC_PAYLOAD: SyncPayload = {
    updatedAt: NOW,
    plan: defaultPlan(),
    blockLibrary: defaultBlockLibrary(),
    targetCalendarId: 'cal',
    pushedEvents: [
      {
        calendarId: 'cal',
        eventId: 'e1',
        taskId: 't1',
        groupId: 'g1',
        dayKey: '2026-10-01',
        pushedAt: NOW,
      },
    ],
    pushSnapshots: [
      {
        calendarId: 'cal',
        groupId: 'g1',
        dayKey: '2026-10-01',
        fingerprint: 'fp',
        savedAt: NOW,
      },
    ],
    calendarAutoSyncs: [
      {
        groupId: 'g1',
        dayKey: '2026-10-01',
        enabledAt: NOW,
      },
    ],
    executingGroupId: 'g1',
    executionOwner: {
      deviceId: 'dev-1',
      platform: 'web',
      label: 'Web browser',
      startedAt: NOW,
    },
    executionRunId: 'run-1',
    executionMirrorRevision: 1,
    executionMirrorWriteId: 'write-1',
    savedCalendarUsers: [
      { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    ],
    settings: defaultUserSettings(),
    usage: { monthKey: '2026-10', runs: 1 },
    billing: { pro: true },
    customSounds: {},
    changelogSeen: 'fp',
  }

  it('uses the same canonical keys for writes and content hashing', () => {
    expect(SYNC_CONTENT_HASH_KEYS).toBe(SYNC_DOC_KEYS)
    expect([...SYNC_CONTENT_HASH_KEYS].sort()).toEqual(
      [...SYNC_DOC_KEYS].sort(),
    )
  })

  it('covers every SyncPayload field except updatedAt and the execution mirror', () => {
    const expected = [
      ...Object.keys(FULL_SYNC_PAYLOAD).filter(
        (key) => !NON_CONTENT_KEYS.includes(key),
      ),
      // Legacy inline-archive key lives outside SyncPayload (it surfaces as
      // legacyPlanArchive on the snapshot) but is still tracked content.
      'planArchive',
    ].sort()
    expect([...SYNC_CONTENT_HASH_KEYS].sort()).toEqual(expected)
  })

  it('never includes updatedAt or the execution mirror fields, and has no duplicates', () => {
    for (const key of NON_CONTENT_KEYS) {
      expect(SYNC_CONTENT_HASH_KEYS).not.toContain(key)
    }
    expect(new Set(SYNC_CONTENT_HASH_KEYS).size).toBe(
      SYNC_CONTENT_HASH_KEYS.length,
    )
  })
})

describe('subscribeUserState', () => {
  beforeEach(() => {
    firestoreFake.listeners.clear()
  })

  it('subscribes to the users/{uid} doc', () => {
    subscribe('u-42')
    expect(firestoreFake.listeners.has('users/u-42')).toBe(true)
  })

  it('emits null when the user doc does not exist', () => {
    const s = subscribe()
    emitUserDoc(null)
    expect(s.payloads).toEqual([null])
  })

  it.each<[string, Record<string, unknown>]>([
    ['missing updatedAt', { plan: { groups: [] } }],
    ['malformed updatedAt', { updatedAt: { seconds: 1 }, plan: { groups: [] } }],
    ['invalid updatedAt', { updatedAt: 'not-a-date', plan: { groups: [] } }],
    ['missing plan', { updatedAt: NOW }],
    ['null plan', { updatedAt: NOW, plan: null }],
  ])('reports a malformed doc as an error (%s), not a missing account', (_label, doc) => {
    const s = subscribe()
    emitUserDoc(doc)
    expect(s.payloads).toEqual([])
    expect(s.errors).toHaveLength(1)
    expect(s.errors[0]).toBeInstanceOf(Error)
  })

  it('shapes a full raw doc into a normalized payload with field hashes', () => {
    const s = subscribe()
    const raw = rawUserDoc()
    emitUserDoc(raw)

    expect(s.payloads).toHaveLength(1)
    const payload = s.payloads[0]!

    // Pass-through fields.
    expect(payload.updatedAt).toBe(NOW)
    expect(payload.plan).toBe(raw.plan) // trusted raw, not normalized
    expect(payload.targetCalendarId).toBe('cal@group.calendar.google.com')
    expect(payload.changelogSeen).toBe('fp-123')
    expect(payload.legacyPlanArchive).toBe(raw.planArchive)

    // Normalized fields.
    expect(payload.blockLibrary).toEqual({
      categories: [
        {
          id: 'c1',
          name: 'Morning',
          blocks: [{ id: 'b1', title: 'Gym', durationMinutes: 60 }],
        },
      ],
      updatedAt: NOW,
    })
    expect(payload.pushedEvents).toHaveLength(1)
    expect(payload.pushedEvents[0]).toMatchObject({ eventId: 'e1' })
    expect(payload.pushSnapshots).toHaveLength(1)
    expect(payload.calendarAutoSyncs).toEqual([
      { groupId: 'g1', dayKey: '2026-10-01', enabledAt: AUTO_SYNC_ENABLED_AT },
    ])
    expect(payload.savedCalendarUsers).toEqual([
      { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    ])
    expect(payload.settings).toEqual({
      ...defaultUserSettings(),
      timeStepMinutes: 15,
    })
    expect(payload.usage).toEqual({ monthKey: monthKeyOf(new Date()), runs: 4 })
    expect(payload.billing).toEqual({ pro: true })
    expect(payload.customSounds).toEqual({
      'custom-bell': {
        label: 'Bell',
        durationSeconds: 2,
        sizeBytes: 123,
        storagePath: 'sounds/bell.wav',
        downloadUrl: 'https://example.com/bell.wav',
        createdAt: NOW,
      },
    })

    // Execution mirror fields.
    expect(payload.executingGroupId).toBe('g1')
    expect(payload.executionOwner).toEqual(raw.executionOwner)
    expect(payload.executionRunId).toBe('run-1')
    expect(payload.executionMirrorRevision).toBe(3) // 3.9 floored
    expect(payload.executionMirrorWriteId).toBe('write-1')

    // fieldHashes: every content key present in the raw doc, hashed from the
    // raw (pre-normalization) stored value.
    expect(payload.fieldHashes).toEqual(contentFieldHashes(raw))
    expect(Object.keys(payload.fieldHashes!).sort()).toEqual(
      [...SYNC_CONTENT_HASH_KEYS].sort(),
    )
    expect(payload.fieldHashes).not.toHaveProperty('updatedAt')
    expect(payload.fieldHashes).not.toHaveProperty('executingGroupId')
    expect(payload.fieldHashes).not.toHaveProperty('executionOwner')
    expect(payload.fieldHashes).not.toHaveProperty('executionRunId')
    expect(payload.fieldHashes).not.toHaveProperty('executionMirrorRevision')
    expect(payload.fieldHashes).not.toHaveProperty('executionMirrorWriteId')
    expect(payload.fieldHashes).not.toHaveProperty('mysteryField')
  })

  it('fills defaults for absent optional fields', () => {
    const s = subscribe()
    emitUserDoc({ updatedAt: NOW, plan: { groups: [] } })

    const payload = s.payloads[0]!
    expect(
      payload.blockLibrary.categories.map((category) => category.name),
    ).toEqual(['Morning', 'Work', 'Evening'])
    expect(payload.targetCalendarId).toBe('')
    expect(payload.pushedEvents).toEqual([])
    expect(payload.pushSnapshots).toEqual([])
    expect(payload.calendarAutoSyncs).toEqual([])
    expect(payload.executingGroupId).toBeNull()
    expect('executionOwner' in payload).toBe(false)
    expect('executionRunId' in payload).toBe(false)
    expect('executionMirrorRevision' in payload).toBe(false)
    expect('executionMirrorWriteId' in payload).toBe(false)
    expect(payload.savedCalendarUsers).toEqual([])
    expect(payload.settings).toEqual(defaultUserSettings())
    expect(payload.usage).toEqual({
      monthKey: monthKeyOf(new Date()),
      runs: 0,
    })
    expect(payload.billing).toEqual({})
    expect(payload.customSounds).toEqual({})
    expect(payload.changelogSeen).toBe('')
    expect(payload.legacyPlanArchive).toBeUndefined()
    // Only `plan` is a present content key — nothing else is hashed.
    expect(payload.fieldHashes).toEqual({
      plan: canonicalSerialize({ groups: [] }),
    })
  })

  it('drops malformed execution fields and clamps the mirror revision', () => {
    const s = subscribe()
    const base = { updatedAt: NOW, plan: { groups: [] } }

    emitUserDoc({
      ...base,
      executingGroupId: 42,
      executionOwner: { bogus: true },
      executionRunId: '',
      executionMirrorRevision: 'nope',
      executionMirrorWriteId: 42,
    })
    let payload = s.payloads[0]!
    expect(payload.executingGroupId).toBeNull()
    expect('executionOwner' in payload).toBe(false)
    expect('executionRunId' in payload).toBe(false)
    expect('executionMirrorRevision' in payload).toBe(false)
    expect('executionMirrorWriteId' in payload).toBe(false)

    emitUserDoc({
      ...base,
      executingGroupId: '',
      executionMirrorRevision: Number.POSITIVE_INFINITY,
    })
    payload = s.payloads[1]!
    expect(payload.executingGroupId).toBeNull()
    expect('executionMirrorRevision' in payload).toBe(false)

    // A negative-but-finite revision floors then clamps to 0.
    emitUserDoc({ ...base, executionMirrorRevision: -1.5 })
    payload = s.payloads[2]!
    expect(payload.executionMirrorRevision).toBe(0)
  })

  it('produces identical fieldHashes when only the execution mirror changes', () => {
    const s = subscribe()
    const base = rawUserDoc()
    emitUserDoc(base)
    emitUserDoc({
      ...base,
      updatedAt: '2026-10-02T00:00:00.000Z',
      executingGroupId: 'g9',
      executionMirrorRevision: 99,
      executionMirrorWriteId: 'write-2',
    })

    const [first, second] = s.payloads
    expect(first!.fieldHashes).toEqual(second!.fieldHashes)
  })

  it('forwards listener errors as Error objects', () => {
    const s = subscribe()
    emitUserDocError(new Error('boom'))
    emitUserDocError('string failure')

    expect(s.errors).toHaveLength(2)
    expect(s.errors[0].message).toBe('boom')
    expect(s.errors[1]).toBeInstanceOf(Error)
    expect(s.errors[1].message).toBe('string failure')
  })

  it('stops delivering snapshots after unsubscribe', () => {
    const s = subscribe()
    s.unsubscribe()
    emitUserDoc(rawUserDoc())
    expect(s.payloads).toEqual([])
  })
})
