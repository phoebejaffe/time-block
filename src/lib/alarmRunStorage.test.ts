import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearRunAlarmRecord,
  loadRunAlarmRecord,
  normalizeRunAlarmRecord,
  saveRunAlarmRecord,
  type RunAlarmRecord,
} from './alarmRunStorage'

const STORAGE_KEY = 'time-block:run-alarms:v1'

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

function makeRecord(overrides: Partial<RunAlarmRecord> = {}): RunAlarmRecord {
  return {
    groupId: 'group-1',
    startedAt: '2026-07-18T09:00:00.000Z',
    ownerDeviceId: 'device-1',
    disabledAlarmKeys: [],
    ...overrides,
  }
}

describe('normalizeRunAlarmRecord', () => {
  it('rejects non-objects and missing or empty required fields', () => {
    expect(normalizeRunAlarmRecord(null)).toBeNull()
    expect(normalizeRunAlarmRecord(undefined)).toBeNull()
    expect(normalizeRunAlarmRecord('record')).toBeNull()
    expect(normalizeRunAlarmRecord({})).toBeNull()
    expect(normalizeRunAlarmRecord({ groupId: '', startedAt: 'x', ownerDeviceId: 'x' })).toBeNull()
    expect(normalizeRunAlarmRecord({ groupId: 'g', startedAt: '', ownerDeviceId: 'x' })).toBeNull()
    expect(normalizeRunAlarmRecord({ groupId: 'g', startedAt: 'x', ownerDeviceId: '' })).toBeNull()
    expect(normalizeRunAlarmRecord({ groupId: 7, startedAt: 'x', ownerDeviceId: 'x' })).toBeNull()
  })

  it('keeps the required fields and drops unknown extras', () => {
    const normalized = normalizeRunAlarmRecord({
      groupId: 'group-1',
      startedAt: '2026-07-18T09:00:00.000Z',
      ownerDeviceId: 'device-1',
      futureField: 'not part of the record',
    })
    expect(normalized).toEqual({
      groupId: 'group-1',
      startedAt: '2026-07-18T09:00:00.000Z',
      ownerDeviceId: 'device-1',
      disabledAlarmKeys: [],
    })
  })

  it('filters disabledAlarmKeys down to non-empty strings', () => {
    expect(
      normalizeRunAlarmRecord({
        ...makeRecord(),
        disabledAlarmKeys: ['key-1', '', 5, null, 'key-2'],
      })!.disabledAlarmKeys,
    ).toEqual(['key-1', 'key-2'])
  })

  it('defaults disabledAlarmKeys to an empty list when absent or not an array', () => {
    expect(normalizeRunAlarmRecord({ ...makeRecord(), disabledAlarmKeys: undefined })!.disabledAlarmKeys).toEqual([])
    expect(
      normalizeRunAlarmRecord({ ...makeRecord(), disabledAlarmKeys: 'key-1' as unknown as string[] })!
        .disabledAlarmKeys,
    ).toEqual([])
  })

  it('keeps optional flags only in their affirmative form', () => {
    const affirmative = normalizeRunAlarmRecord({
      ...makeRecord(),
      ownerLabel: 'This iPhone',
      muteAllForRun: true,
      authorizationRequested: true,
    })
    expect(affirmative).toMatchObject({
      ownerLabel: 'This iPhone',
      muteAllForRun: true,
      authorizationRequested: true,
    })

    // False/absent optionals are omitted entirely rather than preserved.
    const negative = normalizeRunAlarmRecord({
      ...makeRecord(),
      ownerLabel: '',
      muteAllForRun: false,
      authorizationRequested: false,
    })!
    expect(negative).not.toHaveProperty('ownerLabel')
    expect(negative).not.toHaveProperty('muteAllForRun')
    expect(negative).not.toHaveProperty('authorizationRequested')
  })
})

describe('run alarm record storage', () => {
  it('round-trips a saved record', () => {
    const record = makeRecord({
      ownerLabel: 'This iPhone',
      disabledAlarmKeys: ['alarm-1', 'alarm-2'],
      muteAllForRun: true,
      authorizationRequested: true,
    })
    saveRunAlarmRecord(record)
    expect(loadRunAlarmRecord()).toEqual(record)
  })

  it('returns null when nothing is stored', () => {
    expect(loadRunAlarmRecord()).toBeNull()
  })

  it('returns null for corrupt JSON in storage', () => {
    localStorage.setItem(STORAGE_KEY, '{oops')
    expect(loadRunAlarmRecord()).toBeNull()
  })

  it('normalizes stale stored shapes on load', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        groupId: 'group-1',
        startedAt: '2026-07-18T09:00:00.000Z',
        ownerDeviceId: 'device-1',
        disabledAlarmKeys: ['key-1', 7],
        muteAllForRun: false,
      }),
    )
    const loaded = loadRunAlarmRecord()
    expect(loaded).toEqual({
      groupId: 'group-1',
      startedAt: '2026-07-18T09:00:00.000Z',
      ownerDeviceId: 'device-1',
      disabledAlarmKeys: ['key-1'],
    })
  })

  it('returns null when the stored record is malformed beyond repair', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ groupId: 'group-1' }))
    expect(loadRunAlarmRecord()).toBeNull()
  })

  it('clears the stored record', () => {
    saveRunAlarmRecord(makeRecord())
    clearRunAlarmRecord()
    expect(loadRunAlarmRecord()).toBeNull()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})
