import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  commitExecutionTransition,
  executionRefForRun,
  legacyExecutionRunId,
  type ExecutionActiveRun,
  type ExecutionRunRef,
} from './executionSync'
import type { ExecutionOwner } from './userDataSync'

const firestoreFake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  deleteSentinel: { __delete: true },
}))

vi.mock('./firebase', () => ({
  getFirestoreDb: () => ({}),
}))

vi.mock('firebase/firestore', () => ({
  deleteField: vi.fn(() => firestoreFake.deleteSentinel),
  doc: vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') })),
  onSnapshot: vi.fn(() => () => {}),
  runTransaction: vi.fn(
    async (_db: unknown, update: (transaction: {
      get: (ref: { path: string }) => Promise<{
        exists: () => boolean
        data: () => Record<string, unknown> | undefined
      }>
      set: (
        ref: { path: string },
        value: Record<string, unknown>,
        options?: { merge?: boolean },
      ) => void
    }) => Promise<unknown>) => {
      const transaction = {
        async get(ref: { path: string }) {
          return {
            exists: () => firestoreFake.docs.has(ref.path),
            data: () => firestoreFake.docs.get(ref.path),
          }
        },
        set(
          ref: { path: string },
          value: Record<string, unknown>,
          options?: { merge?: boolean },
        ) {
          firestoreFake.docs.set(
            ref.path,
            options?.merge
              ? { ...firestoreFake.docs.get(ref.path), ...value }
              : value,
          )
        },
      }
      return update(transaction)
    },
  ),
}))

function owner(deviceId = 'device-1', startedAt = '2026-10-01T09:00:00.000Z'): ExecutionOwner {
  return {
    deviceId,
    platform: 'ios',
    label: 'Test iPhone',
    startedAt,
  }
}

function run(runId: string, groupId = 'group-1', startedAt = '2026-10-01T09:00:00.000Z'): ExecutionActiveRun {
  return { runId, groupId, owner: owner('device-1', startedAt) }
}

function fragment(uid = 'u1') {
  return firestoreFake.docs.get(`users/${uid}/fragments/execution`) as
    | {
        revision: number
        active: ExecutionActiveRun | null
        endFacts: Array<ExecutionRunRef & { endedAt: string }>
      }
    | undefined
}

function userDoc(uid = 'u1') {
  return firestoreFake.docs.get(`users/${uid}`)
}

function executionPlan({
  groupId = 'group-1',
  tasks = [
    { id: 'task-1', title: 'Work', durationMinutes: 30 },
  ],
  groupFields = {},
}: {
  groupId?: string
  tasks?: Array<Record<string, unknown>>
  groupFields?: Record<string, unknown>
} = {}) {
  return {
    groups: [
      {
        id: groupId,
        tasks,
        anchor: { kind: 'start', at: '2026-10-01T09:00:00.000Z', pinned: true },
        futurePlanField: { preserved: true },
        ...groupFields,
      },
    ],
    futureTopLevelField: 'preserved',
  }
}

function seedDueRun({
  activeRun = run('run-a'),
  plan = executionPlan(),
  settings = { executionAutoEndHours: 2 },
}: {
  activeRun?: ExecutionActiveRun
  plan?: unknown
  settings?: Record<string, unknown>
} = {}) {
  firestoreFake.docs.set('users/u1/fragments/execution', {
    revision: 3,
    active: activeRun,
    endFacts: [],
  })
  firestoreFake.docs.set('users/u1', {
    plan,
    settings,
    executingGroupId: activeRun.groupId,
    executionOwner: activeRun.owner,
    executionRunId: activeRun.runId,
    executionMirrorRevision: 3,
  })
  return activeRun
}

function autoEndTransition(activeRun: ExecutionActiveRun) {
  return {
    type: 'auto-end' as const,
    target: executionRefForRun(activeRun),
    observedAt: '2026-10-01T11:35:00.000Z',
  }
}

describe('legacyExecutionRunId', () => {
  it('stays inside the backend safe id charset', () => {
    expect(
      legacyExecutionRunId('group:with:separators', 'device-1', '2026-10-01T09:00:00.000Z'),
    ).toMatch(/^[A-Za-z0-9_-]{1,200}$/)
  })
})

describe('execution sync transitions', () => {
  beforeEach(() => {
    firestoreFake.docs.clear()
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('atomically writes a start to the fragment and legacy mirror', async () => {
    const started = run('run-a')
    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: started,
      baseRevision: 0,
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()).toMatchObject({
      revision: 1,
      active: started,
      endFacts: [],
    })
    expect(userDoc()).toMatchObject({
      executingGroupId: started.groupId,
      executionOwner: started.owner,
      executionRunId: started.runId,
      executionMirrorRevision: 1,
    })
  })

  it('end-A cannot clear active run B', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-1', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      active: b,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'end',
      target: executionRefForRun(a),
      endedAt: '2026-10-01T11:00:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toEqual(b)
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
    expect(userDoc()).toMatchObject({
      executingGroupId: b.groupId,
      executionRunId: b.runId,
    })
  })

  it('replacement writes end-A and start-B as one transition', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: b,
      baseRevision: 1,
      endTarget: executionRefForRun(a),
      endedAt: '2026-10-01T10:05:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.revision).toBe(2)
    expect(fragment()?.active).toEqual(b)
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({
        runId: 'run-a',
        groupId: a.groupId,
        endedAt: '2026-10-01T10:05:00.000Z',
      }),
    ])
  })

  it('fences a stale start after the same run was ended', async () => {
    const a = run('run-a')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      active: null,
      endFacts: [
        {
          ...executionRefForRun(a),
          endedAt: '2026-10-01T10:00:00.000Z',
        },
      ],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: a,
      baseRevision: 0,
    })

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('run-already-ended')
    expect(fragment()?.active).toBeNull()
    expect(userDoc()).toBeUndefined()
  })

  it('fences a replacement start whose base revision is stale', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: b,
      baseRevision: 1,
      endTarget: executionRefForRun(a),
      endedAt: '2026-10-01T10:05:00.000Z',
    })

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('execution-revision-conflict')
    expect(fragment()?.active).toEqual(a)
    expect(fragment()?.endFacts).toEqual([])
  })

  it('treats a repeated committed start as idempotent', async () => {
    const a = run('run-a')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: a,
      baseRevision: 0,
    })

    expect(result.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(1)
    expect(fragment()?.active).toEqual(a)
  })

  it('migrates a legacy mirrored run into the fragment when it ends', async () => {
    const legacyOwner = owner()
    const legacyRunId = legacyExecutionRunId(
      'group-1',
      legacyOwner.deviceId,
      legacyOwner.startedAt,
    )
    firestoreFake.docs.set('users/u1', {
      executingGroupId: 'group-1',
      executionOwner: legacyOwner,
    })

    const result = await commitExecutionTransition('u1', {
      type: 'end',
      target: {
        runId: legacyRunId,
        groupId: 'group-1',
        ownerDeviceId: legacyOwner.deviceId,
        startedAt: legacyOwner.startedAt,
      },
      endedAt: '2026-10-01T17:00:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toBeNull()
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: legacyRunId }),
    ])
    expect(userDoc()?.executingGroupId).toBeNull()
    expect(userDoc()?.executionOwner).toBe(firestoreFake.deleteSentinel)
  })

  it('owner patches apply only to the exact matching run', async () => {
    const a = run('run-a')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })

    const stale = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(run('run-other')),
      patch: { alarmDelivery: 'alarmkit' },
    })
    expect(stale.outcome).toBe('noop')
    expect(fragment()?.active?.owner.alarmDelivery).toBeUndefined()

    const applied = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(a),
      patch: {
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-10-01T10:30:00.000Z',
        muteAllForRun: true,
      },
    })
    expect(applied.outcome).toBe('committed')
    expect(fragment()?.active?.owner.alarmDelivery).toBe('alarmkit')
    expect(fragment()?.active?.owner.deliveryUpdatedAt).toBe(
      '2026-10-01T10:30:00.000Z',
    )
    expect(fragment()?.active?.owner.muteAllForRun).toBe(true)
    expect(userDoc()?.executionOwner).toMatchObject({
      alarmDelivery: 'alarmkit',
      deliveryUpdatedAt: '2026-10-01T10:30:00.000Z',
      muteAllForRun: true,
    })
  })

  it('validates and commits auto-end for any observer, cleaning run-only state from the latest plan', async () => {
    const activeRun = seedDueRun({
      activeRun: run('run-a', 'group-1', '2026-10-01T09:00:00.000Z'),
      plan: executionPlan({
        tasks: [
          {
            id: 'task-1',
            title: 'Work',
            durationMinutes: 30,
            done: true,
            futureTaskField: 'preserved',
          },
        ],
        groupFields: { intendedEndAt: '2026-10-01T09:30:00.000Z' },
      }),
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toBeNull()
    expect(fragment()?.endFacts).toHaveLength(1)
    const nextPlan = (userDoc()?.plan as {
      futureTopLevelField: string
      groups: Array<Record<string, unknown>>
    })
    expect(nextPlan.futureTopLevelField).toBe('preserved')
    expect(nextPlan.groups[0]).toMatchObject({
      id: 'group-1',
      enabled: false,
      futurePlanField: { preserved: true },
    })
    expect(nextPlan.groups[0]).not.toHaveProperty('intendedEndAt')
    expect(nextPlan.groups[0]?.tasks).toEqual([
      expect.objectContaining({ id: 'task-1', futureTaskField: 'preserved' }),
    ])
    const firstTask = (nextPlan.groups[0]!.tasks as Array<Record<string, unknown>>)[0]
    expect(firstTask).not.toHaveProperty('done')
  })

  it('ignores trailing disabled blocks when recomputing the auto-end deadline', async () => {
    const activeRun = seedDueRun({
      plan: executionPlan({
        tasks: [
          { id: 'active', title: 'Active', durationMinutes: 30 },
          { id: 'disabled-tail', title: 'Disabled tail', durationMinutes: 240, disabled: true },
        ],
      }),
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toBeNull()
  })

  it('rejects a stale auto-end notice after the synced plan is extended', async () => {
    const activeRun = seedDueRun({
      plan: executionPlan({
        tasks: [{ id: 'long', title: 'Extended work', durationMinutes: 240 }],
      }),
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-not-due')
    expect(fragment()?.active).toEqual(activeRun)
    expect(fragment()?.endFacts).toEqual([])
    expect(userDoc()).toMatchObject({ executingGroupId: activeRun.groupId })
  })

  it('rejects a stale notice when a trailing block is re-enabled', async () => {
    const activeRun = seedDueRun({
      plan: executionPlan({
        tasks: [
          { id: 'active', title: 'Active', durationMinutes: 30 },
          { id: 'tail', title: 'Re-enabled tail', durationMinutes: 240 },
        ],
      }),
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-not-due')
    expect(fragment()?.active).toEqual(activeRun)
  })

  it('rejects an offline replay when synced settings moved the deadline later', async () => {
    const activeRun = seedDueRun({
      settings: { executionAutoEndHours: 4 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-not-due')
    expect(fragment()?.active).toEqual(activeRun)
  })

  it('auto-end migrates a legacy mirrored run into the fragment', async () => {
    const legacyOwner = owner()
    const legacyRunId = legacyExecutionRunId(
      'group-1',
      legacyOwner.deviceId,
      legacyOwner.startedAt,
    )
    firestoreFake.docs.set('users/u1', {
      plan: executionPlan(),
      settings: { executionAutoEndHours: 2 },
      executingGroupId: 'group-1',
      executionOwner: legacyOwner,
    })

    const result = await commitExecutionTransition('u1', {
      type: 'auto-end',
      target: {
        runId: legacyRunId,
        groupId: 'group-1',
        ownerDeviceId: legacyOwner.deviceId,
        startedAt: legacyOwner.startedAt,
      },
      observedAt: '2026-10-01T11:35:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toBeNull()
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: legacyRunId }),
    ])
    expect(userDoc()?.executingGroupId).toBeNull()
    expect(userDoc()?.executionOwner).toBe(firestoreFake.deleteSentinel)
    const legacyPlan = userDoc()!.plan as { groups: Array<Record<string, unknown>> }
    expect(legacyPlan.groups[0]).toMatchObject({ enabled: false })
  })

  it('makes simultaneous auto-end observers idempotent through one end fact', async () => {
    const activeRun = seedDueRun()

    const first = await commitExecutionTransition('u1', autoEndTransition(activeRun))
    const second = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(first.outcome).toBe('committed')
    expect(second.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(4)
    expect(fragment()?.endFacts).toHaveLength(1)
    expect(fragment()?.active).toBeNull()
  })

  it('lets a non-owner observer auto-end and collapse the run after validation', async () => {
    const activeRun = seedDueRun()
    expect(activeRun.owner.deviceId).toBe('device-1')
    // There is no observer identity in the transition: any client may notice,
    // while the transaction decides whether the notice is currently valid.

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('committed')
    const cleanedPlan = userDoc()!.plan as { groups: Array<Record<string, unknown>> }
    expect(cleanedPlan.groups[0]).toMatchObject({ enabled: false })
  })

  it('does not auto-end when the latest synced plan has no active blocks', async () => {
    const activeRun = seedDueRun({
      plan: executionPlan({
        tasks: [{ id: 'disabled', title: 'Disabled', durationMinutes: 30, disabled: true }],
      }),
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(activeRun))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-no-active-blocks')
    expect(fragment()?.active).toEqual(activeRun)
  })

  it('auto-end no-ops when a different run is already active', async () => {
    const staleTarget = run('run-old')
    const current = run('run-new', 'group-1', '2026-10-01T10:00:00.000Z')
    seedDueRun({ activeRun: current })

    const result = await commitExecutionTransition('u1', autoEndTransition(staleTarget))

    expect(result.outcome).toBe('noop')
    expect(fragment()?.active).toEqual(current)
    expect(fragment()?.endFacts).toEqual([])
  })

})


describe('same-run ownership transfer', () => {
  beforeEach(() => {
    firestoreFake.docs.clear()
    vi.clearAllMocks()
  })

  function controlledRun(): ExecutionActiveRun {
    return {
      runId: 'run-a',
      groupId: 'group-1',
      owner: {
        ...owner('device-1'),
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
        disabledAlarmKeys: ['group-1:task-1:alarm-1'],
        muteAllForRun: true,
      },
    }
  }

  it('preserves run identity and carries run-only controls while resetting delivery', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 4,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-2',
        platform: 'ios',
        label: 'Test iPad',
      },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.revision).toBe(5)
    expect(fragment()?.active?.runId).toBe('run-a')
    expect(fragment()?.active?.groupId).toBe('group-1')
    expect(fragment()?.active?.owner).toEqual({
      deviceId: 'device-2',
      platform: 'ios',
      label: 'Test iPad',
      startedAt: a.owner.startedAt,
      alarmDelivery: 'unknown',
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      muteAllForRun: true,
    })
    expect(userDoc()?.executionOwner).toEqual(fragment()?.active?.owner)
    expect(userDoc()?.executionRunId).toBe('run-a')
  })

  it('honors explicit run-control overrides instead of carrying them', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-2',
        platform: 'web',
        label: 'Second browser',
      },
      disabledAlarmKeys: [],
      muteAllForRun: false,
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      platform: 'web',
      alarmDelivery: 'unknown',
    })
    expect(fragment()?.active?.owner).not.toHaveProperty('disabledAlarmKeys')
    expect(fragment()?.active?.owner).not.toHaveProperty('muteAllForRun')
  })

  it('conflicts when the active run does not match the target run', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: { ...executionRefForRun(a), runId: 'run-other' },
      owner: {
        deviceId: 'device-2',
        platform: 'ios',
        label: 'Test iPad',
      },
    })

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('execution-run-mismatch')
    expect(fragment()?.active).toEqual(a)
    expect(fragment()?.revision).toBe(3)
  })

  it('conflicts instead of overtaking the run after another owner transferred it', async () => {
    const a = controlledRun()
    const current: ExecutionActiveRun = {
      ...a,
      owner: {
        ...a.owner,
        deviceId: 'device-2',
        label: 'Current iPad',
      },
    }
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 6,
      active: current,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-3',
        platform: 'ios',
        label: 'Third iPhone',
      },
    })

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('execution-owner-conflict')
    expect(fragment()?.active).toEqual(current)
    expect(fragment()?.revision).toBe(6)
  })

  it('treats a retried transfer as applied without rewinding confirmed delivery', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    const transfer = {
      type: 'transfer-owner' as const,
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-2',
        platform: 'ios' as const,
        label: 'Test iPad',
      },
    }
    const first = await commitExecutionTransition('u1', transfer)
    expect(first.outcome).toBe('committed')

    await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(first.state.active!),
      patch: {
        alarmDelivery: 'notifications',
        deliveryUpdatedAt: '2026-10-01T09:10:00.000Z',
      },
    })
    const revisionAfterPatch = fragment()?.revision
    const retry = await commitExecutionTransition('u1', transfer)

    expect(retry.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(revisionAfterPatch)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      alarmDelivery: 'notifications',
      deliveryUpdatedAt: '2026-10-01T09:10:00.000Z',
    })
  })

  it('drops an in-flight owner patch written by the previous owner', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    // The previous owner queued a delivery patch while it still owned the
    // run; the transfer commits before that patch drains.
    const stalePatch = {
      type: 'owner-patch' as const,
      target: executionRefForRun(a),
      patch: {
        alarmDelivery: 'alarmkit' as const,
        deliveryUpdatedAt: '2026-10-01T09:06:00.000Z',
      },
    }
    const transfer = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-2',
        platform: 'ios',
        label: 'Test iPad',
      },
    })
    expect(transfer.outcome).toBe('committed')
    const revisionAfterTransfer = fragment()?.revision

    const result = await commitExecutionTransition('u1', stalePatch)

    expect(result.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(revisionAfterTransfer)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      alarmDelivery: 'unknown',
    })
    expect(fragment()?.active?.owner).not.toHaveProperty('deliveryUpdatedAt')
  })

  it('still applies the new owner patch written after the transfer', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    const transfer = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(a),
      owner: {
        deviceId: 'device-2',
        platform: 'ios',
        label: 'Test iPad',
      },
    })
    expect(transfer.outcome).toBe('committed')

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(fragment()!.active!),
      patch: {
        alarmDelivery: 'partial',
        deliveryUpdatedAt: '2026-10-01T09:12:00.000Z',
      },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      alarmDelivery: 'partial',
      deliveryUpdatedAt: '2026-10-01T09:12:00.000Z',
    })
  })
})
