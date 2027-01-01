import { describe, expect, it } from 'vitest'
import {
  adoptedRunAlarmRecord,
  canAdoptRunAlarmOwnership,
  runAlarmOwnershipMatches,
  type RunAlarmOwnershipContext,
} from './runAlarmOwnership'
import type { ExecutionOwner } from './userDataSync'

function owner(overrides: Partial<ExecutionOwner> = {}): ExecutionOwner {
  return {
    deviceId: 'device-1',
    platform: 'ios',
    label: 'Test device',
    startedAt: '2026-10-01T09:00:00.000Z',
    ...overrides,
  }
}

function context(overrides: Partial<RunAlarmOwnershipContext> = {}): RunAlarmOwnershipContext {
  const syncedOwner = owner()
  return {
    canOwn: true,
    ownerPlatform: 'ios',
    requiresResolvedDeviceIdentity: true,
    identityReady: true,
    ownershipReady: true,
    signedIn: true,
    syncLoading: false,
    groupId: 'group-1',
    executingGroupId: 'group-1',
    executionOwner: syncedOwner,
    localDeviceIds: ['device-1'],
    record: null,
    ...overrides,
  }
}

describe('run alarm ownership substrate', () => {
  it('reconstructs adoption records with original run timing and run-only controls', () => {
    const syncedOwner = owner({
      deviceId: 'device-2',
      label: 'Transferred device',
      alarmDelivery: 'unknown',
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      muteAllForRun: true,
    })

    expect(adoptedRunAlarmRecord('group-1', syncedOwner)).toEqual({
      groupId: 'group-1',
      startedAt: '2026-10-01T09:00:00.000Z',
      ownerDeviceId: 'device-2',
      ownerLabel: 'Transferred device',
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      muteAllForRun: true,
    })
  })

  it('allows adoption when the synced owner points at this device', () => {
    expect(canAdoptRunAlarmOwnership(context())).toBe(true)
    expect(
      canAdoptRunAlarmOwnership(
        context({ executionOwner: owner({ deviceId: 'other-device' }) }),
      ),
    ).toBe(false)
    expect(
      canAdoptRunAlarmOwnership(
        context({ executionOwner: owner({ platform: 'web' }) }),
      ),
    ).toBe(false)
    expect(canAdoptRunAlarmOwnership(context({ ownershipReady: false }))).toBe(false)
  })

  it('matches ownership only for the same run triple on a local device', () => {
    const syncedOwner = owner()
    const record = adoptedRunAlarmRecord('group-1', syncedOwner)
    expect(runAlarmOwnershipMatches(context({ record }))).toBe(true)
    expect(
      runAlarmOwnershipMatches(
        context({
          record,
          executionOwner: owner({ startedAt: '2026-10-01T09:01:00.000Z' }),
        }),
      ),
    ).toBe(false)
    expect(
      runAlarmOwnershipMatches(
        context({ record, executionOwner: owner({ deviceId: 'device-2' }) }),
      ),
    ).toBe(false)
  })
})
