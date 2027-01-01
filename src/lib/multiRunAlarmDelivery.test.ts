import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createCoordinatedIOSRunAlarmDeliveryFactory } from './multiRunAlarmDelivery'
import type { RunAlarmView } from './iosAlarms'

const iosAlarmMocks = vi.hoisted(() => ({
  cancelAllRunAlarms: vi.fn(async () => {}),
  cancelRunAlarmsWithKeyPrefix: vi.fn(async () => {}),
  scopedRunAlarmDeliveryKey: (scope: string, key: string) => `run:${scope}:${key}`,
  scopedRunAlarmDeliveryPrefix: (scope: string) => `run:${scope}:`,
  syncEmptyRunAlarmSurfaces: vi.fn(async () => {}),
  syncFallbackAlarmNotifications: vi.fn(async () => ({ scheduled: 0, warning: null })),
  syncNativeRunAlarms: vi.fn(async () => ({ scheduled: 0, warning: null })),
}))

vi.mock('./iosAlarms', () => iosAlarmMocks)

vi.mock('./nativeBridge', () => ({
  TimeBlockBridge: {
    getAlarmCapabilities: vi.fn(),
    requestAlarmAuthorization: vi.fn(),
  },
}))

function alarm(key: string, fireAt = Date.now() + 60_000): RunAlarmView {
  return {
    key,
    groupId: key.split(':')[0]!,
    taskId: `${key}-task`,
    alarmId: `${key}-alarm`,
    fireAt,
    taskTitle: key,
    alertTitle: key,
    alertBody: 'Starts now',
    effectiveSoundId: 'chime',
    timingLabel: 'at start',
  }
}

const alarmkit = {
  delivery: 'alarmkit' as const,
  capabilities: null,
}

describe('coordinated iOS run alarm delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('publishes the union of active run alarm sets', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const first = factory('run-first')
    const second = factory('run-second')

    await first.sync([alarm('first-a')], alarmkit)
    await second.sync([alarm('second-a')], alarmkit)

    expect(iosAlarmMocks.syncNativeRunAlarms).toHaveBeenLastCalledWith([
      expect.objectContaining({ key: 'run:run-first:first-a' }),
      expect.objectContaining({ key: 'run:run-second:second-a' }),
    ])
  })

  it('scoped-cancels the retired run and republishes surviving runs', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const first = factory('run-first')
    const second = factory('run-second')
    await first.sync([alarm('first-a')], alarmkit)
    await second.sync([alarm('second-a')], alarmkit)
    iosAlarmMocks.syncNativeRunAlarms.mockClear()

    await first.cancelAll()

    expect(iosAlarmMocks.cancelRunAlarmsWithKeyPrefix).toHaveBeenCalledWith(
      'run:run-first:',
    )
    expect(iosAlarmMocks.cancelAllRunAlarms).not.toHaveBeenCalled()
    expect(iosAlarmMocks.syncNativeRunAlarms).toHaveBeenLastCalledWith([
      expect.objectContaining({ key: 'run:run-second:second-a' }),
    ])
  })

  it('does not empty native surfaces while another run still has alarms', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const emptyRun = factory('run-empty')
    const activeRun = factory('run-active')
    await activeRun.sync([alarm('active-a')], alarmkit)
    iosAlarmMocks.syncNativeRunAlarms.mockClear()

    await emptyRun.syncEmpty()

    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).not.toHaveBeenCalled()
    expect(iosAlarmMocks.syncNativeRunAlarms).toHaveBeenLastCalledWith([
      expect.objectContaining({ key: 'run:run-active:active-a' }),
    ])
  })

  it('uses the global empty reconciliation only when no run has desired alarms', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const onlyRun = factory('run-only')
    await onlyRun.sync([alarm('only-a')], alarmkit)

    await onlyRun.syncEmpty()

    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).toHaveBeenCalledTimes(1)
  })

  it('waits for every startup scope before using the global empty reconciliation', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const emptyRun = factory('run-empty')
    const startingRun = factory('run-starting')

    await emptyRun.syncEmpty()

    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).not.toHaveBeenCalled()

    await startingRun.sync([alarm('starting-a')], alarmkit)

    expect(iosAlarmMocks.syncNativeRunAlarms).toHaveBeenLastCalledWith([
      expect.objectContaining({ key: 'run:run-starting:starting-a' }),
    ])
    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).not.toHaveBeenCalled()
  })

  it('uses the global empty reconciliation after every startup scope has reconciled', async () => {
    const factory = createCoordinatedIOSRunAlarmDeliveryFactory()
    const first = factory('run-first')
    const second = factory('run-second')

    await first.syncEmpty()
    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).not.toHaveBeenCalled()

    await second.syncEmpty()
    expect(iosAlarmMocks.syncEmptyRunAlarmSurfaces).toHaveBeenCalledTimes(1)
  })

})
