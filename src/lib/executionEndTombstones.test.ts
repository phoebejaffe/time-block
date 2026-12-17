import { beforeEach, describe, expect, it } from 'vitest'
import {
  executionMatchesEndTombstone,
  loadExecutionEndTombstones,
  recordExecutionEndTombstone,
} from './executionEndTombstones'
import type { ExecutionOwner } from './userDataSync'

function owner(deviceId = 'device-1', startedAt = '2026-10-01T09:00:00.000Z'): ExecutionOwner {
  return {
    deviceId,
    platform: 'ios',
    label: 'Test iPhone',
    startedAt,
  }
}

describe('execution end tombstones', () => {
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

  it('matches exactly one run instance', () => {
    const entry = recordExecutionEndTombstone({
      groupId: 'group-1',
      ownerDeviceId: 'device-1',
      startedAt: '2026-10-01T09:00:00.000Z',
      endedAt: '2026-10-01T17:00:00.000Z',
    })

    expect(executionMatchesEndTombstone(entry, 'group-1', owner())).toBe(true)
    expect(
      executionMatchesEndTombstone(
        entry,
        'group-1',
        owner('device-1', '2026-10-01T10:00:00.000Z'),
      ),
    ).toBe(false)
    expect(executionMatchesEndTombstone(entry, 'group-1', owner('device-2'))).toBe(false)
    expect(executionMatchesEndTombstone(entry, 'group-2', owner())).toBe(false)
    expect(executionMatchesEndTombstone(entry, null, owner())).toBe(false)
    expect(executionMatchesEndTombstone(entry, 'group-1', null)).toBe(false)
  })

  it('persists independent tombstones and replaces the same instance', () => {
    recordExecutionEndTombstone({
      groupId: 'group-1',
      ownerDeviceId: 'device-1',
      startedAt: '2026-10-01T09:00:00.000Z',
      endedAt: '2026-10-01T17:00:00.000Z',
    })
    recordExecutionEndTombstone({
      groupId: 'group-2',
      ownerDeviceId: 'device-1',
      startedAt: '2026-10-01T18:00:00.000Z',
      endedAt: '2026-10-01T19:00:00.000Z',
    })
    recordExecutionEndTombstone({
      groupId: 'group-1',
      ownerDeviceId: 'device-1',
      startedAt: '2026-10-01T09:00:00.000Z',
      endedAt: '2026-10-01T20:00:00.000Z',
    })

    const entries = loadExecutionEndTombstones()
    expect(entries).toHaveLength(2)
    expect(entries.find((entry) => entry.groupId === 'group-1')?.endedAt).toBe(
      '2026-10-01T20:00:00.000Z',
    )
  })
})
