import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiRunAlarmScheduler } from './multiRunAlarmScheduler'
import { getLocalDeviceIdentity } from './deviceIdentity'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'
import type { ExecutionRunRef } from './executionSync'

function group(id: string): BlockGroup {
  return {
    id,
    anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
    tasks: [
      {
        id: `${id}-task`,
        title: `${id} block`,
        durationMinutes: 30,
        alarms: [{ id: `${id}-alarm`, pin: 'end', offsetMinutes: -5 }],
      },
    ],
  }
}

function owner(startedAt: string): ExecutionOwner {
  const identity = getLocalDeviceIdentity()
  return {
    deviceId: identity.deviceId,
    platform: 'web',
    label: 'Web browser',
    startedAt,
    alarmDelivery: 'unknown',
  }
}

function target(groupId: string, runId: string, runOwner: ExecutionOwner): ExecutionRunRef {
  return {
    runId,
    groupId,
    ownerDeviceId: runOwner.deviceId,
    startedAt: runOwner.startedAt,
  }
}

async function flushOperations(): Promise<void> {
  for (let index = 0; index < 14; index += 1) await Promise.resolve()
}

describe('MultiRunAlarmScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))
    localStorage.clear()
    sessionStorage.clear()
    vi.stubGlobal('Notification', undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
    sessionStorage.clear()
    vi.useRealTimers()
  })

  it('keeps run controls and persisted ownership scoped per run', async () => {
    const firstGroup = group('group-first')
    const secondGroup = group('group-second')
    // Keep this ownership test out of exact-instant collision semantics.
    secondGroup.tasks[0]!.alarms![0]!.offsetMinutes = -10
    const firstOwner = owner('2026-10-01T09:55:00.000Z')
    const secondOwner = owner('2026-10-01T09:58:00.000Z')
    const firstTarget = target(firstGroup.id, 'run-first', firstOwner)
    const secondTarget = target(secondGroup.id, 'run-second', secondOwner)
    const pool = new MultiRunAlarmScheduler(false)

    pool.setInput({
      runs: [
        { target: firstTarget, owner: firstOwner, group: firstGroup },
        { target: secondTarget, owner: secondOwner, group: secondGroup },
      ],
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(1_200)
    await flushOperations()

    const snapshot = pool.getSnapshot().byRunId
    expect(snapshot['run-first']?.isOwner).toBe(true)
    expect(snapshot['run-second']?.isOwner).toBe(true)
    expect(snapshot['run-first']?.upcomingAlarms.map((alarm) => alarm.key)).toEqual([
      'group-first:group-first-task:group-first-alarm',
    ])
    expect(snapshot['run-second']?.upcomingAlarms.map((alarm) => alarm.key)).toEqual([
      'group-second:group-second-task:group-second-alarm',
    ])
    expect(localStorage.getItem('time-block:run-alarms:v1:run-first')).toBeTruthy()
    expect(localStorage.getItem('time-block:run-alarms:v1:run-second')).toBeTruthy()

    pool.setDisabledForRun(
      'run-first',
      'group-first:group-first-task:group-first-alarm',
      true,
    )
    expect(pool.getSnapshot().byRunId['run-first']?.disabledAlarmKeys).toEqual([
      'group-first:group-first-task:group-first-alarm',
    ])
    expect(pool.getSnapshot().byRunId['run-second']?.disabledAlarmKeys).toEqual([])

    pool.setInput({
      runs: [{ target: secondTarget, owner: secondOwner, group: secondGroup }],
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(0)
    await flushOperations()

    expect(pool.getSnapshot().byRunId['run-first']).toBeUndefined()
    expect(pool.getSnapshot().byRunId['run-second']?.isOwner).toBe(true)
    expect(localStorage.getItem('time-block:run-alarms:v1:run-first')).toBeNull()
    expect(localStorage.getItem('time-block:run-alarms:v1:run-second')).toBeTruthy()
    pool.destroy()
  })

  it('suppresses exact-instant alarms across concurrent runs by deterministic key order', async () => {
    const firstGroup = group('group-first')
    const secondGroup = group('group-second')
    const firstOwner = owner('2026-10-01T09:55:00.000Z')
    const secondOwner = owner('2026-10-01T09:58:00.000Z')
    const pool = new MultiRunAlarmScheduler(false)

    pool.setInput({
      runs: [
        {
          target: target(firstGroup.id, 'run-first', firstOwner),
          owner: firstOwner,
          group: firstGroup,
        },
        {
          target: target(secondGroup.id, 'run-second', secondOwner),
          owner: secondOwner,
          group: secondGroup,
        },
      ],
      signedIn: true,
      syncLoading: false,
      ownershipReady: true,
      defaultSoundId: 'chime',
    })
    await vi.advanceTimersByTimeAsync(1_200)
    await flushOperations()

    expect(
      pool.getSnapshot().byRunId['run-first']?.upcomingAlarms.map((alarm) => alarm.key),
    ).toEqual(['group-first:group-first-task:group-first-alarm'])
    expect(pool.getSnapshot().byRunId['run-second']?.upcomingAlarms).toEqual([])
    pool.destroy()
  })

})
