import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunAlarmScheduler } from './runAlarmScheduler'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'

const bridge = vi.hoisted(() => ({
  getDeviceIdentity: vi.fn(async () => ({
    deviceId: 'native-device',
    label: 'Test iPhone',
    platform: 'ios' as const,
  })),
  getAlarmCapabilities: vi.fn(async () => ({
    supported: true,
    authorization: 'authorized',
    delivery: 'alarmkit' as const,
    osVersion: '26.0.0',
  })),
  requestAlarmAuthorization: vi.fn(async () => ({
    supported: true,
    authorization: 'authorized',
    delivery: 'alarmkit' as const,
    osVersion: '26.0.0',
  })),
  syncAlarms: vi.fn(async (_options: { alarms: string }) => ({ scheduled: 1 })),
  cancelAlarms: vi.fn(async () => {}),
}))

vi.mock('./nativeBridge', () => ({
  TimeBlockBridge: bridge,
}))

vi.mock('./platform', () => ({
  isIOS: () => true,
}))

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    getPending: vi.fn(async () => ({ notifications: [] })),
    getDeliveredNotifications: vi.fn(async () => ({ notifications: [] })),
    cancel: vi.fn(async () => {}),
    schedule: vi.fn(async () => {}),
    removeDeliveredNotificationsById: vi.fn(async () => {}),
    checkPermissions: vi.fn(async () => ({ display: 'granted' })),
    requestPermissions: vi.fn(async () => ({ display: 'granted' })),
  },
}))

function groupWithFutureAlarm(): BlockGroup {
  return {
    id: 'group-1',
    anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
    tasks: [
      {
        id: 'task-1',
        title: 'Deep work',
        durationMinutes: 30,
        alarms: [{ id: 'alarm-1', pin: 'end', offsetMinutes: -5 }],
      },
    ],
  }
}

function owner(deviceId: string): ExecutionOwner {
  return {
    deviceId,
    platform: 'ios',
    label: 'Test iPhone',
    startedAt: '2026-10-01T09:59:00.000Z',
    alarmDelivery: 'unknown',
  }
}

async function flushOperations(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

describe('RunAlarmScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not abort an in-flight sync when alarmDelivery is published back into synced ownership', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const inputFor = (executionOwner: ExecutionOwner): Parameters<
      RunAlarmScheduler['setInput']
    >[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      defaultSoundId: 'chime',
      onDeliveryChange: (_deviceId, delivery) => {
        scheduler.setInput(
          inputFor({ ...executionOwner, alarmDelivery: delivery }),
        )
      },
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(349)
    expect(bridge.syncAlarms).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await flushOperations()

    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(
      bridge.syncAlarms.mock.calls[0]![0].alarms,
    ) as Array<Record<string, unknown>>
    expect(payload).toEqual([
      {
        key: 'group-1:task-1:alarm-1',
        fireAt: '2026-10-01T10:25:00.000Z',
        title: 'Deep work',
        body: 'Ends in 5 minutes',
        soundFile: 'timeblock-chime.caf',
        groupId: 'group-1',
        taskId: 'task-1',
      },
    ])
    scheduler.destroy()
  })
})
