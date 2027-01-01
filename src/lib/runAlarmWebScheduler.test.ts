import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loadRunAlarmRecord,
  saveRunAlarmRecord,
  clearRunAlarmRecord,
} from './alarmRunStorage'
import { getLocalDeviceIdentity } from './deviceIdentity'
import type { RunAlarmDeliveryLeadership } from './runAlarmLeadership'
import type { RunAlarmSchedulerPlatform } from './runAlarmPlatform'
import { RunAlarmScheduler } from './runAlarmScheduler'
import type { BlockGroup } from './tasks'
import type { ExecutionOwner } from './userDataSync'
import { createWebRunAlarmDeliveryAdapter } from './webRunAlarmDelivery'

vi.mock('./platform', () => ({
  isIOS: () => false,
}))

function groupWithFutureAlarm(id = 'group-1'): BlockGroup {
  return {
    id,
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

function groupWithAlarmsAroundAutoEnd(): BlockGroup {
  return {
    id: 'group-1',
    anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z' },
    tasks: [
      {
        id: 'task-1',
        title: 'Deep work',
        durationMinutes: 30,
        alarms: [
          { id: 'before-deadline', pin: 'end', offsetMinutes: -5 },
          { id: 'at-deadline', pin: 'end', offsetMinutes: 0 },
          { id: 'after-deadline', pin: 'end', offsetMinutes: 1 },
        ],
      },
    ],
  }
}

function webOwner(): ExecutionOwner {
  const identity = getLocalDeviceIdentity()
  return {
    deviceId: identity.deviceId,
    platform: 'web',
    label: 'Web browser',
    startedAt: '2026-10-01T09:59:00.000Z',
    alarmDelivery: 'unknown',
  }
}

async function flushOperations(): Promise<void> {
  for (let index = 0; index < 14; index += 1) await Promise.resolve()
}

function controlledLeadership(initialLeader: boolean) {
  let leader = initialLeader
  const listeners = new Set<() => void>()
  const leadership: RunAlarmDeliveryLeadership = {
    isLeader: () => leader,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    stop: () => listeners.clear(),
  }
  return {
    leadership,
    setLeader(next: boolean) {
      if (leader === next) return
      leader = next
      for (const listener of listeners) listener()
    },
  }
}

function webPlatform(leadership: RunAlarmDeliveryLeadership) {
  const adapter = createWebRunAlarmDeliveryAdapter()
  const delivery = {
    prepareDelivery: vi.fn(adapter.prepareDelivery),
    syncEmpty: vi.fn(adapter.syncEmpty),
    emptyDeliveryResult: vi.fn(adapter.emptyDeliveryResult),
    sync: vi.fn(adapter.sync),
    cancelAll: vi.fn(adapter.cancelAll),
  }
  const platform: RunAlarmSchedulerPlatform = {
    ownerPlatform: 'web',
    canOwn: true,
    requiresResolvedDeviceIdentity: false,
    ownershipStore: {
      load: loadRunAlarmRecord,
      save: saveRunAlarmRecord,
      clear: clearRunAlarmRecord,
    },
    delivery,
    leadership,
    requestDeliveryPermission: vi.fn(async () => true),
  }
  return { platform, delivery }
}

function inputFor(
  group: BlockGroup,
  owner: ExecutionOwner,
  overrides: Partial<Parameters<RunAlarmScheduler['setInput']>[0]> = {},
): Parameters<RunAlarmScheduler['setInput']>[0] {
  return {
    group,
    executingGroupId: group.id,
    executionOwner: owner,
    signedIn: true,
    syncLoading: false,
    ownershipReady: true,
    defaultSoundId: 'chime',
    ...overrides,
  }
}

describe('web run alarm scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))
    localStorage.clear()
    vi.stubGlobal('Notification', undefined)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
    vi.useRealTimers()
  })

  it('adopts web ownership, persists it, and recovers scheduling after reload', async () => {
    const owner = webOwner()
    const group = groupWithFutureAlarm()
    const firstLeadership = controlledLeadership(true)
    const first = webPlatform(firstLeadership.leadership)
    const firstScheduler = new RunAlarmScheduler(first.platform)

    firstScheduler.setInput(inputFor(group, owner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(loadRunAlarmRecord()).toMatchObject({
      groupId: group.id,
      ownerDeviceId: owner.deviceId,
      startedAt: owner.startedAt,
    })
    expect(first.delivery.sync).toHaveBeenCalledTimes(1)
    expect(firstScheduler.getSnapshot().isOwner).toBe(true)
    firstScheduler.destroy()

    const secondLeadership = controlledLeadership(true)
    const second = webPlatform(secondLeadership.leadership)
    const reloaded = new RunAlarmScheduler(second.platform)
    reloaded.setInput(inputFor(group, owner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(loadRunAlarmRecord()).toMatchObject({
      groupId: group.id,
      ownerDeviceId: owner.deviceId,
      startedAt: owner.startedAt,
    })
    expect(second.delivery.sync).toHaveBeenCalledTimes(1)
    expect(reloaded.getSnapshot().isOwner).toBe(true)
    reloaded.destroy()
  })

  it('publishes declarative web delivery once and does not republish its echo', async () => {
    const owner = webOwner()
    const group = groupWithFutureAlarm()
    const leadership = controlledLeadership(true)
    const { platform, delivery } = webPlatform(leadership.leadership)
    const scheduler = new RunAlarmScheduler(platform)
    const deliveries: string[] = []
    const inputWithEcho = (
      executionOwner: ExecutionOwner,
    ): Parameters<RunAlarmScheduler['setInput']>[0] =>
      inputFor(group, executionOwner, {
        onDeliveryChange: (_deviceId, next) => {
          deliveries.push(next)
          scheduler.setInput(
            inputWithEcho({
              ...executionOwner,
              alarmDelivery: next as ExecutionOwner['alarmDelivery'],
            }),
          )
        },
      })

    scheduler.armRun(group.id, owner, group)
    scheduler.setInput(inputWithEcho(owner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(delivery.sync).toHaveBeenCalledTimes(1)
    expect(deliveries).toEqual(['partial'])
    expect(scheduler.getSnapshot().delivery).toBe('partial')
    scheduler.destroy()
  })

  it('publishes unavailable rather than armed capability when no future alarms remain', async () => {
    vi.setSystemTime(new Date('2026-10-01T11:00:00.000Z'))
    const owner = webOwner()
    const group = groupWithFutureAlarm()
    const leadership = controlledLeadership(true)
    const { platform, delivery } = webPlatform(leadership.leadership)
    const scheduler = new RunAlarmScheduler(platform)
    const deliveries: string[] = []

    scheduler.armRun(group.id, owner, group)
    scheduler.setInput(
      inputFor(group, owner, {
        onDeliveryChange: (_deviceId, next) => deliveries.push(next),
      }),
    )
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(delivery.syncEmpty).toHaveBeenCalled()
    expect(delivery.sync).not.toHaveBeenCalled()
    expect(deliveries).toEqual(['unavailable'])
    expect(scheduler.getSnapshot().delivery).toBe('unavailable')
    scheduler.destroy()
  })


  it('re-reconciles after a contextual delivery-permission decision', async () => {
    const owner = webOwner()
    const group = groupWithFutureAlarm()
    const leadership = controlledLeadership(true)
    const { platform, delivery } = webPlatform(leadership.leadership)
    const scheduler = new RunAlarmScheduler(platform)

    scheduler.armRun(group.id, owner, group)
    scheduler.setInput(inputFor(group, owner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(delivery.sync).toHaveBeenCalledTimes(1)

    expect(await scheduler.requestDeliveryPermission()).toBe(true)
    expect(platform.requestDeliveryPermission).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()
    expect(delivery.sync).toHaveBeenCalledTimes(2)
    scheduler.destroy()
  })

  it('does not duplicate scheduling across two tabs and moves delivery with leadership', async () => {
    const owner = webOwner()
    const group = groupWithFutureAlarm()
    const leaderA = controlledLeadership(true)
    const leaderB = controlledLeadership(false)
    const tabA = webPlatform(leaderA.leadership)
    const tabB = webPlatform(leaderB.leadership)
    const schedulerA = new RunAlarmScheduler(tabA.platform)
    const schedulerB = new RunAlarmScheduler(tabB.platform)

    schedulerA.armRun(group.id, owner, group)
    schedulerA.setInput(inputFor(group, owner))
    schedulerB.setInput(inputFor(group, owner))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(tabA.delivery.sync).toHaveBeenCalledTimes(1)
    expect(tabB.delivery.sync).not.toHaveBeenCalled()
    expect(schedulerA.getSnapshot().isDeliveryLeader).toBe(true)
    expect(schedulerB.getSnapshot().isDeliveryLeader).toBe(false)

    leaderA.setLeader(false)
    leaderB.setLeader(true)
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    expect(tabA.delivery.cancelAll).toHaveBeenCalled()
    expect(tabB.delivery.sync).toHaveBeenCalledTimes(1)
    expect(schedulerA.getSnapshot().isDeliveryLeader).toBe(false)
    expect(schedulerB.getSnapshot().isDeliveryLeader).toBe(true)
    schedulerA.destroy()
    schedulerB.destroy()
  })

  it('suppresses alarms strictly after the auto-end deadline while arming earlier and exact-deadline alarms', async () => {
    const owner = webOwner()
    const group = groupWithAlarmsAroundAutoEnd()
    const leadership = controlledLeadership(true)
    const { platform, delivery } = webPlatform(leadership.leadership)
    const scheduler = new RunAlarmScheduler(platform)

    scheduler.armRun(group.id, owner, group)
    scheduler.setInput(inputFor(group, owner, { autoEndAfterMs: 0 }))
    await vi.advanceTimersByTimeAsync(350)
    await flushOperations()

    const suppressedKey = 'group-1:task-1:after-deadline'
    expect(scheduler.getSnapshot().autoEndSuppressedAlarmKeys).toEqual([
      suppressedKey,
    ])
    expect(scheduler.getSnapshot().upcomingAlarms.map((alarm) => alarm.key)).toEqual([
      'group-1:task-1:before-deadline',
      'group-1:task-1:at-deadline',
      suppressedKey,
    ])
    expect(scheduler.getSnapshot().enabledUpcomingAlarms.map((alarm) => alarm.key)).toEqual([
      'group-1:task-1:before-deadline',
      'group-1:task-1:at-deadline',
    ])
    expect(delivery.sync).toHaveBeenCalledTimes(1)
    expect(delivery.sync.mock.calls[0]![0].map((alarm) => alarm.key)).toEqual([
      'group-1:task-1:before-deadline',
      'group-1:task-1:at-deadline',
    ])
    scheduler.destroy()
  })
})
