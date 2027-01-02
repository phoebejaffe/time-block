import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalNotifications } from '@capacitor/local-notifications'
import {
  fallbackAlarmNotificationSchemas,
  cancelAllRunAlarms,
  cancelFallbackAlarmNotificationsWithKeyPrefix,
  cancelRunAlarmsWithKeyPrefix,
  reconcileFallbackAlarmNotifications,
  selectDelay5TargetId,
  syncFallbackAlarmNotifications,
  syncEmptyRunAlarmSurfaces,
  syncLibrarySoundsForAlarms,
  RUN_ALARM_NOTIFICATION_NAMESPACE,
  type RunAlarmView,
} from './iosAlarms'
import { TimeBlockBridge } from './nativeBridge'
import { setCustomSoundRegistry } from './customSounds'
import type { BlockGroup, Task } from './tasks'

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

vi.mock('./nativeBridge', () => ({
  TimeBlockBridge: {
    syncAlarms: vi.fn(async () => ({})),
    cancelAlarms: vi.fn(async () => {}),
    cancelAlarmsWithKeyPrefix: vi.fn(async () => {}),
    syncLibrarySounds: vi.fn(async () => {}),
  },
}))

function task(id: string, durationMinutes: number, extra: Partial<Task> = {}): Task {
  return { id, title: id, durationMinutes, ...extra }
}

function group(tasks: Task[]): Pick<BlockGroup, 'tasks' | 'anchor'> {
  return {
    tasks,
    anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
  }
}

function at(time: string): Date {
  return new Date(`2026-10-01T${time}:00.000Z`)
}

describe('selectDelay5TargetId', () => {
  it('selects the active non-disabled, not-done block', () => {
    expect(
      selectDelay5TargetId(group([task('a', 30), task('b', 30)]), at('10:10')),
    ).toBe('a')
    expect(
      selectDelay5TargetId(group([task('a', 30), task('b', 30)]), at('10:35')),
    ).toBe('b')
  })

  it('treats a just-ended block as overrunning within ten minutes', () => {
    const g = group([task('a', 30)])
    expect(selectDelay5TargetId(g, at('10:30'))).toBe('a')
    expect(selectDelay5TargetId(g, at('10:39'))).toBe('a')
  })

  it('uses the alarm fire time to choose the ending block at exact boundaries', () => {
    const g = group([task('a', 30), task('b', 30)])
    expect(selectDelay5TargetId(g, at('10:30'), undefined, at('10:30'))).toBe('a')
    expect(selectDelay5TargetId(g, at('10:31'), undefined, at('10:30'))).toBe('a')
  })

  it('uses the in-progress block for alarms whose fire time falls inside it', () => {
    const g = group([task('a', 30), task('b', 30)])
    expect(selectDelay5TargetId(g, at('10:35'), undefined, at('10:35'))).toBe('b')
  })

  it('returns null after the grace window or before the stack starts', () => {
    const g = group([task('a', 30)])
    expect(selectDelay5TargetId(g, at('10:41'))).toBeNull()
    expect(selectDelay5TargetId(g, at('09:59'))).toBeNull()
  })

  it('ignores done and disabled blocks', () => {
    expect(
      selectDelay5TargetId(
        group([task('done', 30, { done: true }), task('next', 30)]),
        at('10:35'),
      ),
    ).toBe('next')
    expect(
      selectDelay5TargetId(
        group([task('off', 30, { disabled: true }), task('next', 30)]),
        at('10:10'),
      ),
    ).toBe('next')
    expect(
      selectDelay5TargetId(group([task('done', 30, { done: true })]), at('10:35')),
    ).toBeNull()
  })
})

describe('cancelAllRunAlarms', () => {
  it('attempts both surfaces and reports a native cancellation failure', async () => {
    vi.mocked(TimeBlockBridge.cancelAlarms).mockRejectedValueOnce(
      new Error('AlarmKit unavailable'),
    )

    await expect(cancelAllRunAlarms()).rejects.toThrow(
      /native: Error: AlarmKit unavailable/,
    )
    expect(LocalNotifications.getPending).toHaveBeenCalled()
  })

  it('reports fallback cancellation failures after attempting native cleanup', async () => {
    vi.mocked(LocalNotifications.getPending).mockRejectedValueOnce(
      new Error('notification store unavailable'),
    )

    await expect(cancelAllRunAlarms()).rejects.toThrow(
      /notification: Error: notification store unavailable/,
    )
    expect(TimeBlockBridge.cancelAlarms).toHaveBeenCalled()
  })
})

describe('scoped run alarm cancellation', () => {
  it('cancels only fallback notifications whose delivery keys belong to the scope', async () => {
    const [first] = fallbackAlarmNotificationSchemas([
      runAlarm(100_000, { key: 'run-first:group-1:task-1:alarm-1' }),
    ])
    const [second] = fallbackAlarmNotificationSchemas([
      runAlarm(200_000, { key: 'run-second:group-2:task-2:alarm-2' }),
    ])
    const extra = (key: string, fireAt: number) => ({
      alarmNamespace: RUN_ALARM_NOTIFICATION_NAMESPACE,
      key,
      fireAt,
    })
    vi.mocked(LocalNotifications.getPending).mockResolvedValueOnce({
      notifications: [
        { id: first.id, title: 'first', body: '', extra: extra('run-first:group-1:task-1:alarm-1', 100_000) },
        { id: second.id, title: 'second', body: '', extra: extra('run-second:group-2:task-2:alarm-2', 200_000) },
      ],
    })
    vi.mocked(LocalNotifications.getDeliveredNotifications).mockResolvedValueOnce({
      notifications: [
        { id: first.id, title: 'first', body: '', extra: extra('run-first:group-1:task-1:alarm-1', 100_000) },
        { id: second.id, title: 'second', body: '', extra: extra('run-second:group-2:task-2:alarm-2', 200_000) },
      ],
    })

    await cancelFallbackAlarmNotificationsWithKeyPrefix('run-first:')

    expect(vi.mocked(LocalNotifications.cancel).mock.calls.at(-1)?.[0]).toEqual({
      notifications: [{ id: first.id }],
    })
    expect(
      vi.mocked(LocalNotifications.removeDeliveredNotificationsById).mock.calls.at(-1)?.[0],
    ).toEqual({ ids: [first.id] })
  })

  it('attempts native and fallback scoped cancellation and reports failures', async () => {
    vi.mocked(TimeBlockBridge.cancelAlarmsWithKeyPrefix).mockRejectedValueOnce(
      new Error('scoped native unavailable'),
    )

    await expect(cancelRunAlarmsWithKeyPrefix('run-first:')).rejects.toThrow(
      /native: Error: scoped native unavailable/,
    )
    expect(TimeBlockBridge.cancelAlarmsWithKeyPrefix).toHaveBeenCalledWith({
      keyPrefix: 'run-first:',
    })
    expect(LocalNotifications.getPending).toHaveBeenCalled()
  })
})

describe('syncEmptyRunAlarmSurfaces', () => {
  it('reports a failed surface so the scheduler can retry reconciliation', async () => {
    vi.mocked(TimeBlockBridge.syncAlarms).mockRejectedValueOnce(
      new Error('AlarmKit unavailable'),
    )

    await expect(syncEmptyRunAlarmSurfaces()).rejects.toThrow(
      /native: Error: AlarmKit unavailable/,
    )
  })
})


function runAlarm(fireAt: number, overrides: Partial<RunAlarmView> = {}): RunAlarmView {
  return {
    key: 'group-1:task-1:alarm-1',
    groupId: 'group-1',
    taskId: 'task-1',
    alarmId: 'alarm-1',
    fireAt,
    taskTitle: 'Deep work',
    alertTitle: 'Deep work',
    alertBody: 'Ends in 5 mins',
    effectiveSoundId: 'chime',
    timingLabel: '5 min before end',
    ...overrides,
  }
}

describe('fallback alarm notification reconciliation', () => {
  it('passes bundled sound filenames with their extension', () => {
    const [schema] = fallbackAlarmNotificationSchemas([runAlarm(1_000)])
    expect(schema.sound).toBe('timeblock-chime.caf')
    expect(schema.extra?.alarmNamespace).toBe(RUN_ALARM_NOTIFICATION_NAMESPACE)
    expect(schema.extra?.key).toBe('group-1:task-1:alarm-1')
  })

  it('does not cancel a pending alarm that just became due', () => {
    const fireAt = 100_000
    const [schema] = fallbackAlarmNotificationSchemas([runAlarm(fireAt)])
    const pending = [
      {
        id: schema.id,
        extra: {
          alarmNamespace: RUN_ALARM_NOTIFICATION_NAMESPACE,
          fingerprint: schema.extra?.fingerprint,
          fireAt,
        },
      },
    ]

    expect(
      reconcileFallbackAlarmNotifications(pending, [], fireAt + 30_000).cancel,
    ).toEqual([])
    expect(
      reconcileFallbackAlarmNotifications(pending, [], fireAt + 121_000).cancel,
    ).toEqual([schema.id])
  })

  it('cancels a replaced alarm even inside the grace window so it cannot double-fire', () => {
    const fireAt = 100_000
    const [schema] = fallbackAlarmNotificationSchemas([
      runAlarm(fireAt + 60_000, { effectiveSoundId: 'temple' }),
    ])
    const pending = [
      {
        id: schema.id,
        extra: {
          alarmNamespace: RUN_ALARM_NOTIFICATION_NAMESPACE,
          fingerprint: 'stale',
          fireAt,
        },
      },
    ]

    // The alarm was rescheduled after its old fire time — the stale twin
    // must not deliver alongside its replacement.
    const now = fireAt + 30_000
    expect(
      reconcileFallbackAlarmNotifications(pending, [schema], now).cancel,
    ).toEqual([schema.id])
    expect(
      reconcileFallbackAlarmNotifications(pending, [schema], now).schedule,
    ).toEqual([schema])
  })

  it('still cancels or replaces stale alarms before their fire time', () => {
    const fireAt = 100_000
    const [schema] = fallbackAlarmNotificationSchemas([runAlarm(fireAt)])
    const pending = [
      {
        id: schema.id,
        extra: {
          alarmNamespace: RUN_ALARM_NOTIFICATION_NAMESPACE,
          fingerprint: 'stale',
          fireAt,
        },
      },
    ]

    expect(
      reconcileFallbackAlarmNotifications(pending, [schema], fireAt - 1_000).cancel,
    ).toEqual([schema.id])
    expect(
      reconcileFallbackAlarmNotifications(pending, [schema], fireAt - 1_000).schedule,
    ).toEqual([schema])
  })

  it('clamps desired alarms to the pending-notification budget left by other alerts', async () => {
    const foreign = Array.from({ length: 60 }, (_, i) => ({
      id: 10_000 + i,
      title: `block-${i}`,
      body: '',
      extra: {},
    }))
    vi.mocked(LocalNotifications.getPending).mockResolvedValueOnce({
      notifications: foreign,
    })
    const alarms = Array.from({ length: 10 }, (_, i) =>
      runAlarm(1_000_000 + i * 60_000, { key: `k${i}`, alarmId: `a${i}` }),
    )

    const result = await syncFallbackAlarmNotifications(alarms)

    expect(result.scheduled).toBe(4)
    expect(result.warning).toBeTruthy()
    expect(
      vi.mocked(LocalNotifications.schedule).mock.calls.at(-1)?.[0]
        .notifications,
    ).toHaveLength(4)
  })
})

describe('syncLibrarySoundsForAlarms', () => {
  afterEach(() => {
    setCustomSoundRegistry({})
    vi.clearAllMocks()
  })

  it('installs referenced sounds but whitelists every registered sound against pruning', async () => {
    setCustomSoundRegistry({
      'custom-used': {
        label: 'Used',
        durationSeconds: 4,
        sizeBytes: 1_000,
        storagePath: 'users/u/sounds/custom-used.wav',
        downloadUrl: 'https://storage.example/used.wav?token=t',
        createdAt: '2026-10-01T00:00:00.000Z',
      },
      'custom-idle': {
        label: 'Idle',
        durationSeconds: 4,
        sizeBytes: 1_000,
        storagePath: 'users/u/sounds/custom-idle.wav',
        downloadUrl: 'https://storage.example/idle.wav?token=t',
        createdAt: '2026-10-02T00:00:00.000Z',
      },
    })

    await syncLibrarySoundsForAlarms([
      runAlarm(1_000, { effectiveSoundId: 'custom-used' }),
      runAlarm(2_000, { effectiveSoundId: 'chime' }),
    ])

    const call = vi.mocked(TimeBlockBridge.syncLibrarySounds).mock.calls.at(-1)![0]
    // Only the referenced custom sound needs installing.
    expect(JSON.parse(call.sounds)).toEqual([
      { name: 'custom-used.wav', url: 'https://storage.example/used.wav?token=t' },
    ])
    // …but both registered sounds are kept — an unreferenced file must not
    // churn through prune → re-download on the next reconcile.
    expect(JSON.parse(call.keep!).sort()).toEqual([
      'custom-idle.wav',
      'custom-used.wav',
    ])
  })

  it('sends an empty keep list when nothing is registered', async () => {
    setCustomSoundRegistry({})
    await syncLibrarySoundsForAlarms([
      runAlarm(1_000, { effectiveSoundId: 'chime' }),
    ])
    const call = vi.mocked(TimeBlockBridge.syncLibrarySounds).mock.calls.at(-1)![0]
    expect(JSON.parse(call.sounds)).toEqual([])
    expect(JSON.parse(call.keep!)).toEqual([])
  })
})
