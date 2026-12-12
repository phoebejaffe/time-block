import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunAlarmScheduler } from './runAlarmScheduler'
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
        body: 'Ends in 5 mins',
        soundFile: 'timeblock-chime.caf',
        groupId: 'group-1',
        taskId: 'task-1',
      },
    ])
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

  it('republishes ownership when a sync drops the owner field mid-run', async () => {
    const scheduler = new RunAlarmScheduler(true)
    const localOwner = owner('native-device')
    const group = groupWithFutureAlarm()
    const onOwnershipRestore = vi.fn()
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
      onOwnershipRestore,
    })

    scheduler.armRun(group.id, localOwner)
    scheduler.setInput(inputFor(localOwner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(scheduler.getSnapshot().isOwner).toBe(true)

    // A legacy/interrupted sync drops the field while the group still runs.
    scheduler.setInput(inputFor(null))
    await flushOperations()

    expect(alarmStorage.record).not.toBeNull()
    expect(bridge.cancelAlarms).not.toHaveBeenCalled()
    expect(onOwnershipRestore).toHaveBeenCalledWith(
      group.id,
      expect.objectContaining({
        deviceId: localOwner.deviceId,
        startedAt: localOwner.startedAt,
        label: localOwner.label,
        platform: 'ios',
      }),
    )
    expect(scheduler.getSnapshot().isOwner).toBe(true)

    // Repeated identical owner-less inputs can't silently disarm either.
    scheduler.setInput(inputFor(null))
    await flushOperations()
    expect(scheduler.getSnapshot().isOwner).toBe(true)
    expect(alarmStorage.record).not.toBeNull()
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

    it('carries run controls when republishing a dropped owner field', async () => {
      const scheduler = new RunAlarmScheduler(true)
      const localOwner = owner('native-device')
      const group = groupWithTwoFutureAlarms()
      const onOwnershipRestore = vi.fn()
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
        onOwnershipRestore,
      })

      scheduler.armRun(group.id, localOwner)
      scheduler.setInput(inputFor(localOwner))
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      scheduler.setDisabledForRun('group-1:task-1:alarm-1', true)
      scheduler.setMutedForRun(true)
      await vi.advanceTimersByTimeAsync(350)
      await flushOperations()

      // The synced field vanishes mid-run — the rebuilt owner must not
      // silently unmute the mirrored controls on every other device.
      scheduler.setInput(inputFor(null))
      await flushOperations()

      expect(onOwnershipRestore).toHaveBeenCalledWith(
        group.id,
        expect.objectContaining({
          disabledAlarmKeys: ['group-1:task-1:alarm-1'],
          muteAllForRun: true,
        }),
      )
      scheduler.destroy()
    })
  })
})
