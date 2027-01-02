import { beforeEach, describe, expect, it } from 'vitest'
import {
  addExecutionOutboxEntry,
  executionOutboxForUid,
  loadExecutionOutbox,
  removeExecutionOutboxEntry,
  saveExecutionOutbox,
  type ExecutionOutboxEntry,
} from './executionOutbox'
import type { ExecutionRunRef } from './executionSync'

const STORAGE_KEY = 'time-block:execution-outbox:v1'

function makeRef(overrides: Partial<ExecutionRunRef> = {}): ExecutionRunRef {
  return {
    runId: 'run-1',
    groupId: 'group-1',
    ownerDeviceId: 'device-1',
    startedAt: '2026-07-18T09:00:00.000Z',
    ...overrides,
  }
}

function makeOwner() {
  return {
    deviceId: 'device-1',
    platform: 'web' as const,
    label: 'Web browser',
    startedAt: '2026-07-18T09:00:00.000Z',
  }
}

function startEntry(
  id: string,
  uid: string,
  overrides: Record<string, unknown> = {},
): ExecutionOutboxEntry {
  return {
    id,
    uid,
    createdAt: '2026-07-18T09:00:00.000Z',
    type: 'start',
    run: { runId: 'run-1', groupId: 'group-1', owner: makeOwner() },
    baseRevision: 0,
    ...overrides,
  } as ExecutionOutboxEntry
}

function endEntry(
  id: string,
  uid: string,
  overrides: Record<string, unknown> = {},
): ExecutionOutboxEntry {
  return {
    id,
    uid,
    createdAt: '2026-07-18T09:00:00.000Z',
    type: 'end',
    target: makeRef(),
    endedAt: '2026-07-18T10:00:00.000Z',
    ...overrides,
  } as ExecutionOutboxEntry
}

function autoEndEntry(
  id: string,
  uid: string,
  overrides: Record<string, unknown> = {},
): ExecutionOutboxEntry {
  return {
    id,
    uid,
    createdAt: '2026-07-18T11:00:00.000Z',
    type: 'auto-end',
    target: makeRef(),
    observedAt: '2026-07-18T11:00:00.000Z',
    ...overrides,
  } as ExecutionOutboxEntry
}

function patchEntry(
  id: string,
  uid: string,
  overrides: Record<string, unknown> = {},
): ExecutionOutboxEntry {
  return {
    id,
    uid,
    createdAt: '2026-07-18T09:00:00.000Z',
    type: 'owner-patch',
    target: makeRef(),
    patch: { muteAllForRun: true },
    ...overrides,
  } as ExecutionOutboxEntry
}


function transferEntry(
  id: string,
  uid: string,
  overrides: Record<string, unknown> = {},
): ExecutionOutboxEntry {
  return {
    id,
    uid,
    createdAt: '2026-07-18T09:00:00.000Z',
    type: 'transfer-owner',
    target: makeRef(),
    owner: {
      deviceId: 'device-2',
      platform: 'ios' as const,
      label: 'Test iPad',
    },
    ...overrides,
  } as ExecutionOutboxEntry
}

function seedRaw(entries: unknown[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
}

let store: Map<string, string>

beforeEach(() => {
  store = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      },
    },
  })
})

describe('loadExecutionOutbox', () => {
  it('returns an empty list when nothing is stored', () => {
    expect(loadExecutionOutbox()).toEqual([])
  })

  it('returns an empty list for corrupt JSON', () => {
    localStorage.setItem(STORAGE_KEY, '{not json')
    expect(loadExecutionOutbox()).toEqual([])
  })

  it('returns an empty list when the stored value is not an array', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ type: 'end' }))
    expect(loadExecutionOutbox()).toEqual([])
  })

  it('round-trips valid entries of all four kinds', () => {
    const entries = [
      startEntry('start-1', 'uid-A'),
      endEntry('end-1', 'uid-A'),
      autoEndEntry('auto-end-1', 'uid-A'),
      patchEntry('patch-1', 'uid-B'),
      transferEntry('transfer-1', 'uid-A'),
    ]
    saveExecutionOutbox(entries)
    expect(loadExecutionOutbox()).toEqual(entries)
  })

  it('drops entries missing a valid id, uid, or createdAt', () => {
    const valid = endEntry('end-1', 'uid-A')
    seedRaw([
      valid,
      { ...endEntry('x', 'uid-A'), id: '' },
      { ...endEntry('x', 'uid-A'), id: 7 },
      { ...endEntry('x', 'uid-A'), createdAt: 'not-a-date' },
      { ...endEntry('x', 'uid-A'), createdAt: 123 },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })

  it('drops entries with an unknown type', () => {
    seedRaw([{ ...endEntry('end-1', 'uid-A'), type: 'restart' }])
    expect(loadExecutionOutbox()).toEqual([])
  })

  it('drops end entries with a malformed target or endedAt', () => {
    const valid = endEntry('end-1', 'uid-A')
    seedRaw([
      valid,
      { ...endEntry('a', 'uid-A'), target: { runId: 'run-1' } },
      { ...endEntry('b', 'uid-A'), target: null },
      {
        ...endEntry('c', 'uid-A'),
        target: { ...makeRef(), startedAt: 'not-a-date' },
      },
      { ...endEntry('d', 'uid-A'), endedAt: 'not-a-date' },
      { ...endEntry('e', 'uid-A'), endedAt: undefined },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })


  it('drops auto-end entries with a malformed target or observedAt', () => {
    const valid = autoEndEntry('auto-end-1', 'uid-A')
    seedRaw([
      valid,
      { ...autoEndEntry('a', 'uid-A'), target: null },
      { ...autoEndEntry('b', 'uid-A'), observedAt: 'not-a-date' },
      { ...autoEndEntry('c', 'uid-A'), observedAt: undefined },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })

  it('drops start entries with a malformed run or baseRevision', () => {
    const valid = startEntry('start-1', 'uid-A')
    seedRaw([
      valid,
      { ...startEntry('a', 'uid-A'), run: null },
      { ...startEntry('b', 'uid-A'), run: { runId: 'run-1' } },
      {
        ...startEntry('c', 'uid-A'),
        run: { runId: 'run-1', groupId: 'group-1', owner: null },
      },
      {
        ...startEntry('d', 'uid-A'),
        run: {
          runId: 'run-1',
          groupId: 'group-1',
          // platform outside ios/web fails normalizeExecutionOwner
          owner: { ...makeOwner(), platform: 'android' },
        },
      },
      { ...startEntry('e', 'uid-A'), baseRevision: -1 },
      { ...startEntry('f', 'uid-A'), baseRevision: '3' },
      { ...startEntry('g', 'uid-A'), baseRevision: Number.NaN },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })

  it('drops owner-patch entries with a missing target or patch', () => {
    const valid = patchEntry('patch-1', 'uid-A')
    seedRaw([
      valid,
      { ...patchEntry('a', 'uid-A'), target: null },
      { ...patchEntry('b', 'uid-A'), patch: undefined },
      { ...patchEntry('c', 'uid-A'), patch: 'mute' },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })

  it('keeps owner-patch entries whose patch is an empty object', () => {
    const entry = patchEntry('patch-1', 'uid-A', { patch: {} })
    seedRaw([entry])
    expect(loadExecutionOutbox()).toEqual([
      {
        id: 'patch-1',
        uid: 'uid-A',
        createdAt: '2026-07-18T09:00:00.000Z',
        type: 'owner-patch',
        target: makeRef(),
        patch: {},
      },
    ])
  })

  it('normalizes owner-patch fields on load', () => {
    seedRaw([
      patchEntry('patch-1', 'uid-A', {
        patch: {
          alarmDelivery: 'alarmkit',
          deliveryUpdatedAt: '2026-07-18T09:05:00.000Z',
          disabledAlarmKeys: ['key-1', '', 5, 'key-2'],
          muteAllForRun: false,
          unexpected: 'dropped',
        },
      }),
    ])
    const [loaded] = loadExecutionOutbox()
    expect(loaded).toMatchObject({
      type: 'owner-patch',
      patch: {
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-07-18T09:05:00.000Z',
        disabledAlarmKeys: ['key-1', 'key-2'],
        muteAllForRun: false,
      },
    })
    expect(loaded).not.toHaveProperty('patch.unexpected')
  })

  it('round-trips transfer entries and normalizes their optional overrides', () => {
    seedRaw([
      transferEntry('transfer-1', 'uid-A', {
        disabledAlarmKeys: ['key-1', '', 7, 'key-2'],
        muteAllForRun: false,
      }),
    ])
    expect(loadExecutionOutbox()).toEqual([
      expect.objectContaining({
        type: 'transfer-owner',
        disabledAlarmKeys: ['key-1', 'key-2'],
        muteAllForRun: false,
      }),
    ])
  })

  it('drops malformed transfer entries', () => {
    const valid = transferEntry('transfer-valid', 'uid-A')
    seedRaw([
      valid,
      { ...transferEntry('a', 'uid-A'), target: null },
      { ...transferEntry('b', 'uid-A'), owner: null },
      {
        ...transferEntry('c', 'uid-A'),
        owner: { deviceId: 'device-2', platform: 'android', label: 'Phone' },
      },
      { ...transferEntry('d', 'uid-A'), disabledAlarmKeys: 'key-1' },
      { ...transferEntry('e', 'uid-A'), muteAllForRun: 'yes' },
    ])
    expect(loadExecutionOutbox()).toEqual([valid])
  })

  it('drops an invalid start-entry endTarget but keeps the entry', () => {
    seedRaw([
      startEntry('start-1', 'uid-A', {
        endTarget: { runId: 'only-run-id' },
      }),
    ])
    const [loaded] = loadExecutionOutbox()
    expect(loaded).toMatchObject({ id: 'start-1', type: 'start' })
    expect(loaded).not.toHaveProperty('endTarget')
  })
})

describe('saveExecutionOutbox', () => {
  it('truncates to the newest 20 entries', () => {
    const entries = Array.from({ length: 25 }, (_, i) =>
      endEntry(`end-${i}`, 'uid-A'),
    )
    saveExecutionOutbox(entries)
    const loaded = loadExecutionOutbox()
    expect(loaded).toHaveLength(20)
    // slice(-20) keeps the tail: end-5 … end-24, dropping the oldest five.
    expect(loaded[0]!.id).toBe('end-5')
    expect(loaded[19]!.id).toBe('end-24')
  })

  it('evicts owner patches before lifecycle transitions when bounded', () => {
    const entries = [
      endEntry('end-first', 'uid-A'),
      ...Array.from({ length: 19 }, (_, i) => patchEntry(`patch-${i}`, 'uid-A')),
      endEntry('end-last', 'uid-A'),
    ]
    expect(entries).toHaveLength(21)
    saveExecutionOutbox(entries)

    const loaded = loadExecutionOutbox()
    expect(loaded).toHaveLength(20)
    expect(loaded.some((entry) => entry.id === 'end-first')).toBe(true)
    expect(loaded.some((entry) => entry.id === 'end-last')).toBe(true)
    expect(loaded.some((entry) => entry.id === 'patch-0')).toBe(false)
  })

  it('removes the storage key when saving an empty list', () => {
    saveExecutionOutbox([endEntry('end-1', 'uid-A')])
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull()
    saveExecutionOutbox([])
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})

describe('addExecutionOutboxEntry', () => {
  it('appends new entries in order', () => {
    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    addExecutionOutboxEntry(endEntry('end-2', 'uid-A'))
    expect(loadExecutionOutbox().map((entry) => entry.id)).toEqual([
      'end-1',
      'end-2',
    ])
  })

  it('replaces an existing entry with the same id and moves it to the end', () => {
    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    addExecutionOutboxEntry(endEntry('end-2', 'uid-A'))
    const replacement = endEntry('end-1', 'uid-A', {
      endedAt: '2026-07-18T11:00:00.000Z',
    })
    const next = addExecutionOutboxEntry(replacement)
    expect(next.map((entry) => entry.id)).toEqual(['end-2', 'end-1'])
    expect(next).toHaveLength(2)
    expect(next[1]).toMatchObject({ endedAt: '2026-07-18T11:00:00.000Z' })
    expect(loadExecutionOutbox()).toEqual(next)
  })

  it('coalesces owner patches for the same run and generation', () => {
    addExecutionOutboxEntry(
      patchEntry('patch-1', 'uid-A', {
        patch: {
          alarmDelivery: 'alarmkit',
          deliveryUpdatedAt: '2026-07-18T09:05:00.000Z',
        },
      }),
    )
    addExecutionOutboxEntry(
      patchEntry('patch-2', 'uid-A', {
        patch: { disabledAlarmKeys: ['key-1'] },
      }),
    )

    const loaded = loadExecutionOutbox()
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({
      id: 'patch-2',
      patch: {
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-07-18T09:05:00.000Z',
        disabledAlarmKeys: ['key-1'],
      },
    })
  })

  it('does not coalesce owner patches across ownership generations', () => {
    addExecutionOutboxEntry(patchEntry('patch-1', 'uid-A', { generation: 1 }))
    addExecutionOutboxEntry(patchEntry('patch-2', 'uid-A', { generation: 2 }))
    expect(loadExecutionOutbox().map((entry) => entry.id)).toEqual([
      'patch-1',
      'patch-2',
    ])
  })

  it('keeps same-generation control patches ahead of a pending transfer', () => {
    addExecutionOutboxEntry(
      patchEntry('patch-1', 'uid-A', {
        generation: 1,
        patch: { disabledAlarmKeys: ['key-1'] },
      }),
    )
    addExecutionOutboxEntry(
      transferEntry('transfer-1', 'uid-A', { baseGeneration: 1 }),
    )
    addExecutionOutboxEntry(
      patchEntry('patch-2', 'uid-A', {
        generation: 1,
        patch: { muteAllForRun: true },
      }),
    )

    const loaded = loadExecutionOutbox()
    expect(loaded.map((entry) => entry.id)).toEqual([
      'patch-2',
      'transfer-1',
    ])
    expect(loaded[0]).toMatchObject({
      patch: {
        disabledAlarmKeys: ['key-1'],
        muteAllForRun: true,
      },
    })
  })

  it('does not move or coalesce patches across lifecycle entries', () => {
    addExecutionOutboxEntry(patchEntry('patch-1', 'uid-A', { generation: 1 }))
    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    addExecutionOutboxEntry(patchEntry('patch-2', 'uid-A', { generation: 1 }))

    expect(loadExecutionOutbox().map((entry) => entry.id)).toEqual([
      'patch-1',
      'end-1',
      'patch-2',
    ])
  })
})

describe('removeExecutionOutboxEntry', () => {
  it('removes only the matching entry', () => {
    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    addExecutionOutboxEntry(endEntry('end-2', 'uid-A'))
    removeExecutionOutboxEntry('end-1')
    expect(loadExecutionOutbox().map((entry) => entry.id)).toEqual(['end-2'])
  })

  it('removes the storage key when the last entry is removed', () => {
    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    removeExecutionOutboxEntry('end-1')
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})

describe('executionOutboxForUid', () => {
  it('returns only entries stamped with the requested uid', () => {
    addExecutionOutboxEntry(startEntry('start-A', 'uid-A'))
    addExecutionOutboxEntry(endEntry('end-B', 'uid-B'))
    addExecutionOutboxEntry(patchEntry('patch-A', 'uid-A'))

    expect(executionOutboxForUid('uid-A').map((entry) => entry.id)).toEqual([
      'start-A',
      'patch-A',
    ])
    expect(executionOutboxForUid('uid-B').map((entry) => entry.id)).toEqual([
      'end-B',
    ])
    expect(executionOutboxForUid('uid-C')).toEqual([])
  })

  it('never drains entries across accounts on a shared device', () => {
    // The shared-device invariant: uid-B signing in must not replay uid-A's
    // queued transitions, and vice versa.
    addExecutionOutboxEntry(startEntry('start-A', 'uid-A'))
    expect(executionOutboxForUid('uid-B')).toEqual([])
    // The other account's entries stay dormant in storage rather than
    // draining against the wrong signed-in account.
    expect(loadExecutionOutbox().map((entry) => entry.id)).toEqual(['start-A'])
  })

  it('drops legacy unstamped entries at load so they never drain for anyone', () => {
    // Pinned behavior: an entry written before uid stamping existed fails
    // validation (uid is a required non-empty string), so it is invisible to
    // every account — it neither drains nor stays drainable.
    const legacy = { ...endEntry('end-legacy', 'uid-A') } as Record<string, unknown>
    delete legacy.uid
    seedRaw([legacy, endEntry('end-1', 'uid-A')])

    expect(executionOutboxForUid('uid-A').map((entry) => entry.id)).toEqual([
      'end-1',
    ])
    expect(loadExecutionOutbox()).toHaveLength(1)
  })

  it('permanently scrubs unstamped legacy entries from storage on the next write', () => {
    // Pinned behavior: every mutation re-saves only the validated entries,
    // so once any add/remove happens the legacy entry is gone from storage
    // for good — no account can ever replay it.
    const legacy = { ...endEntry('end-legacy', 'uid-A') } as Record<string, unknown>
    delete legacy.uid
    seedRaw([legacy])

    addExecutionOutboxEntry(endEntry('end-1', 'uid-A'))
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as Array<{
      id: string
    }>
    expect(stored.map((entry) => entry.id)).toEqual(['end-1'])
  })
})
