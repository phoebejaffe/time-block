import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunAlarmScheduler } from './runAlarmScheduler'
import { getLocalDeviceIdentity } from './deviceIdentity'
import type { RunAlarmRecord } from './alarmRunStorage'
import type { RunAlarmSchedulerPlatform } from './runAlarmPlatform'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'

const alarmStorage = vi.hoisted(() => ({
  record: null as {
    groupId: string
    startedAt: string
    ownerDeviceId: string
    disabledAlarmKeys: string[]
    muteAllForRun?: boolean
    authorizationRequested?: boolean
  } | null,
}))

const bridge = vi.hoisted(() => ({
  appendDiag: vi.fn(async () => {}),
  readDiag: vi.fn(async () => ({ text: '' })),
  clearDiag: vi.fn(async () => {}),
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
  syncAlarms: vi.fn(
    async (
      _options: { alarms: string },
    ): Promise<{ scheduled?: number; warning?: string }> => ({ scheduled: 1 }),
  ),
  cancelAlarms: vi.fn(async () => {}),
}))

vi.mock('./alarmRunStorage', () => ({
  clearRunAlarmRecord: vi.fn(() => {
    alarmStorage.record = null
  }),
  loadRunAlarmRecord: vi.fn(() => alarmStorage.record),
  saveRunAlarmRecord: vi.fn((record: NonNullable<typeof alarmStorage.record>) => {
    alarmStorage.record = record
  }),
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

function groupWithTwoFutureAlarms(): BlockGroup {
  return {
    id: 'group-1',
    anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
    tasks: [
      {
        id: 'task-1',
        title: 'Deep work',
        durationMinutes: 30,
        alarms: [
          { id: 'alarm-1', pin: 'end', offsetMinutes: -5 },
          { id: 'alarm-2', pin: 'start', offsetMinutes: 10 },
        ],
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
    bridge.syncAlarms.mockResolvedValue({ scheduled: 1 })
    alarmStorage.record = null
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not trigger a redundant sync when delivery is published to the owner', async () => {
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
      ownershipReady: true,
      defaultSoundId: 'chime',
      onDeliveryChange: (_deviceId, delivery) => {
        scheduler.setInput(
          inputFor({ ...executionOwner, alarmDelivery: delivery }),
        )
      },
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(0)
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
        body: 'Ends in 5 mins',
        soundFile: 'timeblock-chime.caf',
        groupId: 'group-1',
        taskId: 'task-1',
      },
    ])
    scheduler.destroy()
  })

  it('keeps post-deadline alarms visible but never schedules them natively', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group: BlockGroup = {
      id: 'group-1',
      anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
      tasks: [
        {
          id: 'task-1',
          title: 'Deep work',
          durationMinutes: 30,
          alarms: [
            { id: 'inside', pin: 'end', offsetMinutes: 30 },
            { id: 'beyond', pin: 'end', offsetMinutes: 61 },
          ],
        },
      ],
    }

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
      autoEndAfterMs: 60 * 60_000,
    })
    await vi.advanceTimersByTimeAsync(0)
    await flushOperations()

    const snap = scheduler.getSnapshot()
    expect(snap.upcomingAlarms.map((alarm) => alarm.alarmId)).toEqual([
      'inside',
      'beyond',
    ])
    expect(snap.upcomingAlarms[1]).toMatchObject({
      suppressedReason: 'after-auto-end',
    })
    expect(snap.enabledUpcomingAlarms.map((alarm) => alarm.alarmId)).toEqual([
      'inside',
    ])

    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
    const payload = JSON.parse(
      bridge.syncAlarms.mock.calls[0]![0].alarms,
    ) as Array<Record<string, unknown>>
    expect(payload).toHaveLength(1)
    expect(payload[0]).toMatchObject({
      key: 'group-1:task-1:inside',
      fireAt: '2026-10-01T11:00:00.000Z',
    })
    scheduler.destroy()
  })

  it('keeps an existing run while synced ownership is unresolved', async () => {
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    alarmStorage.record = {
      groupId: group.id,
      startedAt: localOwner.startedAt,
      ownerDeviceId: localOwner.deviceId,
      disabledAlarmKeys: [],
    }

    const reloaded = new RunAlarmScheduler(true)
    reloaded.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: false,
      syncLoading: false,
      ownershipReady: false,
      defaultSoundId: 'chime',
    })
    await flushOperations()

    expect(alarmStorage.record).not.toBeNull()
    expect(bridge.cancelAlarms).not.toHaveBeenCalled()

    reloaded.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
    expect(bridge.cancelAlarms).not.toHaveBeenCalled()
    reloaded.destroy()
  })

  it('clears an existing run after session restoration confirms sign-out', async () => {
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    alarmStorage.record = {
      groupId: group.id,
      startedAt: localOwner.startedAt,
      ownerDeviceId: localOwner.deviceId,
      disabledAlarmKeys: [],
    }

    const scheduler = new RunAlarmScheduler(true)
    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: false,
      syncLoading: false,
      ownershipReady: false,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    expect(alarmStorage.record).not.toBeNull()
    expect(bridge.cancelAlarms).not.toHaveBeenCalled()

    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: false,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()

    expect(alarmStorage.record).toBeNull()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)
    scheduler.destroy()
  })

  it('does not clear a newly armed run after device identity is already ready', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(scheduler.getSnapshot().isOwner).toBe(true)
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
    expect(bridge.cancelAlarms).not.toHaveBeenCalled()
    scheduler.destroy()
  })

  it('disarms instead of republishing ownership when the owner field is missing', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const inputFor = (
      executionOwner: ExecutionOwner | null,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(scheduler.getSnapshot().isOwner).toBe(true)

    scheduler.setInput(inputFor(null))
    await flushOperations()

    expect(alarmStorage.record).toBeNull()
    expect(bridge.cancelAlarms).toHaveBeenCalled()
    expect(scheduler.getSnapshot().isOwner).toBe(false)
    scheduler.destroy()
  })

  it('clears the run when a different synced owner contradicts the record', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const inputFor = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(scheduler.getSnapshot().isOwner).toBe(true)

    scheduler.setInput(inputFor(owner('other-device')))
    await flushOperations()

    expect(alarmStorage.record).toBeNull()
    expect(bridge.cancelAlarms).toHaveBeenCalled()
    expect(scheduler.getSnapshot().isOwner).toBe(false)
    scheduler.destroy()
  })

  it('recovers ownership when the same synced owner returns after a transient loss', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithTwoFutureAlarms()
    const inputFor = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)

    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    expect(alarmStorage.record).toBeNull()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)

    scheduler.setInput(
      inputFor({
        ...localOwner,
        disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      }),
    )
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(alarmStorage.record).toMatchObject({
      groupId: group.id,
      startedAt: localOwner.startedAt,
      ownerDeviceId: localOwner.deviceId,
      ownerLabel: localOwner.label,
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
    })
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(2)
    const payload = JSON.parse(
      bridge.syncAlarms.mock.calls.at(-1)![0].alarms,
    ) as Array<Record<string, unknown>>
    expect(payload.map((alarm) => alarm.key)).toEqual(['group-1:task-1:alarm-2'])
    scheduler.destroy()
  })

  it('carries the synced blanket mute into recovered ownership', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = {
      ...owner('native-device'),
      muteAllForRun: true,
    }
    const group = groupWithTwoFutureAlarms()

    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()

    expect(alarmStorage.record?.muteAllForRun).toBe(true)
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    expect(scheduler.getSnapshot().enabledUpcomingAlarms).toEqual([])
    scheduler.destroy()
  })

  it('does not let a failed abandonment cancel retry alarms after ownership recovers', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const activeInput = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(activeInput(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)

    bridge.cancelAlarms.mockRejectedValueOnce(new Error('cancel failed'))
    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)

    scheduler.setInput(activeInput(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    scheduler.destroy()
  })

  it('does not retry a cancel that fails after ownership has recovered', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const activeInput = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(activeInput(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)

    let rejectCancel: ((reason?: unknown) => void) | undefined
    bridge.cancelAlarms.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCancel = reject
        }),
    )
    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)

    scheduler.setInput(activeInput(localOwner))
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    if (!rejectCancel) throw new Error('cancel operation did not start')
    rejectCancel(new Error('cancel failed'))
    await flushOperations()

    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    scheduler.destroy()
  })

  it('re-arms alarms after a pending cancellation succeeds following ownership recovery', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const activeInput = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(activeInput(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)

    let resolveCancel: (() => void) | undefined
    bridge.cancelAlarms.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCancel = resolve
        }),
    )
    scheduler.setInput({
      group: undefined,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)

    scheduler.setInput(activeInput(localOwner))
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)

    if (!resolveCancel) throw new Error('cancel operation did not start')
    resolveCancel()
    await flushOperations()

    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(2)
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    scheduler.destroy()
  })

  it('keeps the last-known delivery and retries after a transient sync error', async () => {
    bridge.syncAlarms
      .mockRejectedValueOnce(new Error('bridge hiccup'))
      .mockResolvedValueOnce({ scheduled: 1 })
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const deliveries: string[] = []
    const inputFor = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
      onDeliveryChange: (_deviceId, delivery) => {
        deliveries.push(delivery)
        scheduler.setInput(
          inputFor({ ...executionOwner, alarmDelivery: delivery }),
        )
      },
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
    expect(scheduler.getSnapshot().delivery).toBe('unknown')
    expect(scheduler.getSnapshot().schedulingWarning).toBe('bridge hiccup')
    expect(deliveries).toEqual([])

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(2)
    expect(deliveries).toEqual(['alarmkit'])
    expect(scheduler.getSnapshot().delivery).toBe('alarmkit')
    expect(scheduler.getSnapshot().schedulingWarning).toBeNull()
    scheduler.destroy()
  })

  it('stops retrying after three consecutive failures', async () => {
    bridge.syncAlarms.mockRejectedValue(new Error('down'))
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const deliveries: string[] = []
    scheduler.armRun(group.id, localOwner)
    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
      onDeliveryChange: (_deviceId, delivery) => {
        deliveries.push(delivery)
      },
    })

    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(60_000)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(4)

    await vi.advanceTimersByTimeAsync(120_000)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(4)
    expect(deliveries).toEqual([])
    scheduler.destroy()
  })

  it('retries alarm cancellation after the local run is cleared', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    scheduler.armRun(group.id, localOwner)
    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    bridge.cancelAlarms.mockRejectedValueOnce(new Error('cancel failed'))
    scheduler.cancelNow()
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(1)
    scheduler.setInput({
      group,
      executingGroupId: null,
      executionOwner: null,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    expect(bridge.cancelAlarms).toHaveBeenCalledTimes(2)
    scheduler.destroy()
  })

  it('restores the retry budget when the input changes', async () => {
    bridge.syncAlarms.mockRejectedValue(new Error('down'))
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const inputFor = (
      defaultSoundId: string,
    ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
      group,
      executingGroupId: group.id,
      executionOwner: localOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId,
    })
    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor('chime'))

    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(60_000)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(4)

    // A mid-run change is a new scheduling intent — it must retry the
    // reconcile rather than staying exhausted.
    scheduler.setInput(inputFor('temple'))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(5)

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(15_000)
    await flushOperations()
    await vi.advanceTimersByTimeAsync(60_000)
    await flushOperations()
    expect(bridge.syncAlarms).toHaveBeenCalledTimes(8)
    scheduler.destroy()
  })

  it.each([
    { scheduled: 0, expectedDelivery: 'unavailable' as const },
    { scheduled: 1, expectedDelivery: 'partial' as const },
  ])(
    'reports native scheduling warnings as $expectedDelivery',
    async ({ scheduled, expectedDelivery }) => {
      bridge.syncAlarms.mockResolvedValue({
        scheduled,
        warning: 'AlarmKit limit reached',
      })
      const scheduler = new RunAlarmScheduler(true)
      const localOwner = owner('native-device')
      const group = groupWithFutureAlarm()
      const inputFor = (
        executionOwner: ExecutionOwner,
      ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
        group,
        executingGroupId: group.id,
        executionOwner,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
        onDeliveryChange: (_deviceId, delivery) => {
          scheduler.setInput(
            inputFor({ ...executionOwner, alarmDelivery: delivery }),
          )
        },
      })

      scheduler.setInput({
        group: undefined,
        executingGroupId: null,
        executionOwner: null,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
      })
      await flushOperations()
      scheduler.armRun(group.id, localOwner)
      scheduler.setInput(inputFor(localOwner))
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      expect(scheduler.getSnapshot().delivery).toBe(expectedDelivery)
      expect(scheduler.getSnapshot().schedulingWarning).toBe(
        'AlarmKit limit reached',
      )
      expect(bridge.syncAlarms).toHaveBeenCalledTimes(1)
      scheduler.destroy()
    },
  )

  describe('mute all for run', () => {
    async function armTwoAlarmRun() {
      const scheduler = new RunAlarmScheduler(true)
      const localOwner = owner('native-device')
      const group = groupWithTwoFutureAlarms()
      scheduler.armRun(group.id, localOwner)
      scheduler.setInput({
        group,
        executingGroupId: group.id,
        executionOwner: localOwner,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
      })
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()
      return scheduler
    }

    function lastSyncedPayload(): Array<Record<string, unknown>> {
      const call = bridge.syncAlarms.mock.calls.at(-1)!
      return JSON.parse(call[0].alarms) as Array<Record<string, unknown>>
    }

    it('mutes every alarm and clears the scheduled set', async () => {
      const scheduler = await armTwoAlarmRun()
      expect(lastSyncedPayload()).toHaveLength(2)

      scheduler.setMutedForRun(true)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      expect(lastSyncedPayload()).toEqual([])
      expect(scheduler.getSnapshot().enabledUpcomingAlarms).toHaveLength(0)
      expect(scheduler.getSnapshot().disabledAlarmKeys).toEqual(
        expect.arrayContaining([
          'group-1:task-1:alarm-1',
          'group-1:task-1:alarm-2',
        ]),
      )
      expect(alarmStorage.record?.muteAllForRun).toBe(true)
      scheduler.destroy()
    })

    it('restores per-key mutes when unmuted', async () => {
      const scheduler = await armTwoAlarmRun()
      scheduler.setDisabledForRun('group-1:task-1:alarm-1', true)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      scheduler.setMutedForRun(true)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()
      expect(lastSyncedPayload()).toEqual([])

      scheduler.setMutedForRun(false)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      const payload = lastSyncedPayload()
      expect(payload).toHaveLength(1)
      expect(payload[0]!.key).toBe('group-1:task-1:alarm-2')
      expect(alarmStorage.record?.muteAllForRun).toBeUndefined()
      expect(alarmStorage.record?.disabledAlarmKeys).toEqual([
        'group-1:task-1:alarm-1',
      ])
      scheduler.destroy()
    })

    it('un-mutes only the tapped alarm while muted', async () => {
      const scheduler = await armTwoAlarmRun()
      scheduler.setMutedForRun(true)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()
      expect(lastSyncedPayload()).toEqual([])

      scheduler.setDisabledForRun('group-1:task-1:alarm-2', false)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      const payload = lastSyncedPayload()
      expect(payload).toHaveLength(1)
      expect(payload[0]!.key).toBe('group-1:task-1:alarm-2')
      expect(alarmStorage.record?.muteAllForRun).toBeUndefined()
      expect(alarmStorage.record?.disabledAlarmKeys).toEqual([
        'group-1:task-1:alarm-1',
      ])
      scheduler.destroy()
    })
  })

  it('adopts a transferred-in owner and reconstructs its local run controls', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const transferredOwner: ExecutionOwner = {
      ...owner('native-device'),
      alarmDelivery: 'unknown',
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
    }
    const group = groupWithTwoFutureAlarms()

    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: transferredOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await flushOperations()
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(alarmStorage.record).toMatchObject({
      groupId: group.id,
      ownerDeviceId: 'native-device',
      startedAt: transferredOwner.startedAt,
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
    })
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    const payload = JSON.parse(
      bridge.syncAlarms.mock.calls.at(-1)![0].alarms,
    ) as Array<{ key: string }>
    expect(payload.map((alarm) => alarm.key)).toEqual([
      'group-1:task-1:alarm-2',
    ])
    scheduler.destroy()
  })

  it('publishes the new owner delivery state after transferred-in adoption schedules', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const transferredOwner: ExecutionOwner = {
      ...owner('native-device'),
      alarmDelivery: 'unknown',
    }
    const group = groupWithFutureAlarm()
    const deliveries: Array<[string, string]> = []

    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: transferredOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
      onDeliveryChange: (deviceId, delivery) => {
        deliveries.push([deviceId, delivery])
      },
    })
    await flushOperations()
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(scheduler.getSnapshot().isOwner).toBe(true)
    expect(bridge.syncAlarms).toHaveBeenCalled()
    // The transfer reset delivery to unknown; once the adopting device
    // schedules, it publishes the declarative result for other devices.
    expect(deliveries).toContainEqual(['native-device', 'alarmkit'])
    scheduler.destroy()
  })

  it('routes ownership and delivery through an injected platform adapter', async () => {
    let stored: RunAlarmRecord | null = null
    const prepareDelivery = vi.fn(async () => ({
      delivery: 'notifications' as const,
      capabilities: null,
    }))
    const sync = vi.fn(async () => ({
      delivery: 'notifications' as const,
      capabilities: null,
      warning: null,
    }))
    const platform: RunAlarmSchedulerPlatform = {
      ownerPlatform: 'web',
      canOwn: true,
      requiresResolvedDeviceIdentity: false,
      ownershipStore: {
        load: () => stored,
        save: (record) => {
          stored = record
        },
        clear: () => {
          stored = null
        },
      },
      delivery: {
        prepareDelivery,
        syncEmpty: vi.fn(async () => {}),
        sync,
        cancelAll: vi.fn(async () => {}),
      },
    }
    const scheduler = new RunAlarmScheduler(platform)
    const group = groupWithFutureAlarm()
    const webOwner: ExecutionOwner = {
      deviceId: getLocalDeviceIdentity().deviceId,
      platform: 'web',
      label: 'Web browser',
      startedAt: '2026-10-01T09:59:00.000Z',
      alarmDelivery: 'unknown',
    }

    scheduler.armRun(group.id, webOwner, group)
    scheduler.setInput({
      group,
      executingGroupId: group.id,
      executionOwner: webOwner,
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(0)
    await flushOperations()

    expect(stored).toMatchObject({
      groupId: group.id,
      ownerDeviceId: webOwner.deviceId,
      startedAt: webOwner.startedAt,
    })
    expect(prepareDelivery).toHaveBeenCalled()
    expect(sync).toHaveBeenCalled()
    expect(bridge.syncAlarms).not.toHaveBeenCalled()
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    scheduler.destroy()
  })

  it('keeps a hard cancellation pending until its transient failure retry succeeds', async () => {
    let stored: RunAlarmRecord | null = null
    let cancelAttempts = 0
    const platform: RunAlarmSchedulerPlatform = {
      ownerPlatform: 'web',
      canOwn: true,
      requiresResolvedDeviceIdentity: false,
      ownershipStore: {
        load: () => stored,
        save: (record) => {
          stored = record
        },
        clear: () => {
          stored = null
        },
      },
      delivery: {
        prepareDelivery: vi.fn(async () => ({
          delivery: 'notifications' as const,
          capabilities: null,
        })),
        syncEmpty: vi.fn(async () => {}),
        sync: vi.fn(async () => ({
          delivery: 'notifications' as const,
          capabilities: null,
          warning: null,
        })),
        cancelAll: vi.fn(async () => {
          cancelAttempts += 1
          if (cancelAttempts === 1) throw new Error('transient cancel failure')
        }),
      },
    }
    const scheduler = new RunAlarmScheduler(platform)

    scheduler.cancelNow()
    expect(scheduler.hasPendingCancellation()).toBe(true)
    await flushOperations()
    expect(scheduler.hasPendingCancellation()).toBe(true)
    expect(cancelAttempts).toBe(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await flushOperations()

    expect(cancelAttempts).toBe(2)
    expect(scheduler.hasPendingCancellation()).toBe(false)
    scheduler.destroy()
  })

  describe('synced run controls', () => {
    it('publishes the disabled keys and mute flag when they change', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const localOwner = owner('native-device')
      const group = groupWithTwoFutureAlarms()
      const onRunControlsChange = vi.fn()
      const inputFor = (
        executionOwner: ExecutionOwner,
      ): Parameters<RunAlarmScheduler['setInput']>[0] => ({
        group,
        executingGroupId: group.id,
        executionOwner,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
        onRunControlsChange,
      })

      scheduler.armRun(group.id, localOwner)
      scheduler.setInput(inputFor(localOwner))
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      scheduler.setDisabledForRun('group-1:task-1:alarm-1', true)
      expect(onRunControlsChange).toHaveBeenLastCalledWith(
        'native-device',
        ['group-1:task-1:alarm-1'],
        false,
      )

      scheduler.setMutedForRun(true)
      expect(onRunControlsChange).toHaveBeenLastCalledWith(
        'native-device',
        ['group-1:task-1:alarm-1'],
        true,
      )

      // Un-muting publishes again — a stale muted mirror must not linger.
      scheduler.setMutedForRun(false)
      expect(onRunControlsChange).toHaveBeenLastCalledWith(
        'native-device',
        ['group-1:task-1:alarm-1'],
        false,
      )
      scheduler.destroy()
    })

    it('does not publish controls it does not own', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const onRunControlsChange = vi.fn()
      scheduler.setInput({
        group: groupWithTwoFutureAlarms(),
        executingGroupId: 'group-1',
        executionOwner: owner('other-device'),
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
        onRunControlsChange,
      })
      await flushOperations()

      // A non-owner's mutators are no-ops — nothing may be published.
      scheduler.setDisabledForRun('group-1:task-1:alarm-1', true)
      scheduler.setMutedForRun(true)
      expect(onRunControlsChange).not.toHaveBeenCalled()
      scheduler.destroy()
    })

    it('renders the synced controls on a non-owner device', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const remoteOwner: ExecutionOwner = {
        ...owner('other-device'),
        disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      }
      scheduler.setInput({
        group: groupWithTwoFutureAlarms(),
        executingGroupId: 'group-1',
        executionOwner: remoteOwner,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
      })
      await flushOperations()

      const snap = scheduler.getSnapshot()
      expect(snap.isOwner).toBe(false)
      expect(snap.upcomingAlarms).toHaveLength(2)
      expect(snap.disabledAlarmKeys).toEqual(['group-1:task-1:alarm-1'])
      expect(snap.enabledUpcomingAlarms.map((alarm) => alarm.key)).toEqual([
        'group-1:task-1:alarm-2',
      ])
      scheduler.destroy()
    })

    it('emits when a non-owner receives synced control changes', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const baseInput = {
        group: groupWithTwoFutureAlarms(),
        executingGroupId: 'group-1',
        executionOwner: owner('other-device'),
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
      }
      scheduler.setInput(baseInput)
      await flushOperations()
      let notifications = 0
      scheduler.subscribe(() => {
        notifications += 1
      })

      scheduler.setInput({
        ...baseInput,
        executionOwner: {
          ...baseInput.executionOwner,
          disabledAlarmKeys: ['group-1:task-1:alarm-1'],
        },
      })

      expect(notifications).toBeGreaterThan(0)
      expect(scheduler.getSnapshot().disabledAlarmKeys).toEqual([
        'group-1:task-1:alarm-1',
      ])
      scheduler.destroy()
    })

    it('expands a synced blanket mute over locally resolved alarms', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const remoteOwner: ExecutionOwner = {
        ...owner('other-device'),
        muteAllForRun: true,
      }
      scheduler.setInput({
        group: groupWithTwoFutureAlarms(),
        executingGroupId: 'group-1',
        executionOwner: remoteOwner,
        signedIn: true,
        syncLoading: false,
        ownershipReady: true,
        defaultSoundId: 'chime',
      })
      await flushOperations()

      const snap = scheduler.getSnapshot()
      expect(snap.enabledUpcomingAlarms).toHaveLength(0)
      expect(snap.disabledAlarmKeys).toEqual(
        expect.arrayContaining([
          'group-1:task-1:alarm-1',
          'group-1:task-1:alarm-2',
        ]),
      )
      scheduler.destroy()
    })

  })
})
