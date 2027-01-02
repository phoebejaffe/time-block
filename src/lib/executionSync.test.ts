import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  commitExecutionTransition,
  executionRefForRun,
  legacyExecutionRunId,
  sameLegacyExecutionRunIdentity,
  subscribeExecutionState,
  type ExecutionActiveRun,
  type ExecutionRunRef,
} from './executionSync'
import type { ExecutionOwner } from './userDataSync'

const firestoreFake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  listeners: new Map<
    string,
    (snap: {
      data: () => Record<string, unknown> | undefined
      exists: () => boolean
    }) => void
  >(),
  deleteSentinel: { __delete: true },
}))

vi.mock('./firebase', () => ({
  getFirestoreDb: () => ({}),
}))

vi.mock('firebase/firestore', () => ({
  deleteField: vi.fn(() => firestoreFake.deleteSentinel),
  doc: vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') })),
  onSnapshot: vi.fn(
    (
      ref: { path: string },
      onData: (snap: {
        data: () => Record<string, unknown> | undefined
        exists: () => boolean
      }) => void,
    ) => {
      firestoreFake.listeners.set(ref.path, onData)
      return () => {
        firestoreFake.listeners.delete(ref.path)
      }
    },
  ),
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
        activeRuns?: ExecutionActiveRun[]
        active: ExecutionActiveRun | null
        endFacts: Array<ExecutionRunRef & { endedAt: string }>
      }
    | undefined
}

function userDoc(uid = 'u1') {
  return firestoreFake.docs.get(`users/${uid}`)
}

function emitFirestoreSnapshot(
  path: string,
  value: Record<string, unknown> | undefined,
) {
  firestoreFake.listeners.get(path)?.({
    data: () => value,
    exists: () => value !== undefined,
  })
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

describe('sameLegacyExecutionRunIdentity', () => {
  it('does not collapse two writer-generated run ids when their legacy triples collide', () => {
    const first = run('run-a')
    const second = run('run-b')
    expect(sameLegacyExecutionRunIdentity(first, second)).toBe(false)
  })

  it('uses the legacy triple only for a deterministically reconstructed missing id', () => {
    const current = run('run-a')
    const reconstructed = {
      ...current,
      runId: legacyExecutionRunId(
        current.groupId,
        current.owner.deviceId,
        current.owner.startedAt,
      ),
    }
    expect(sameLegacyExecutionRunIdentity(current, reconstructed)).toBe(true)
  })
})

describe('execution sync transitions', () => {
  beforeEach(() => {
    firestoreFake.docs.clear()
    firestoreFake.listeners.clear()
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
    const v2 = firestoreFake.docs.get('users/u1/fragments/executionV2') as {
      mirrorWriteId?: string
      legacyRevision?: number
    }
    expect(v2).toMatchObject({
      schemaVersion: 2,
      revision: 1,
      activeRuns: [started],
      active: started,
      legacyRevision: 1,
    })
    expect(typeof v2.mirrorWriteId).toBe('string')
    expect(userDoc()).toMatchObject({
      executionMirrorWriteId: v2.mirrorWriteId,
    })
  })

  it('keeps concurrent runs authoritative after a legacy client overwrites the fragment', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: null,
      endFacts: [
        {
          ...executionRefForRun(a),
          endedAt: '2026-10-01T11:00:00.000Z',
        },
      ],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'end',
      target: executionRefForRun(a),
      endedAt: '2026-10-01T11:00:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      'run-b',
    ])
    expect(
      firestoreFake.docs.get('users/u1/fragments/executionV2'),
    ).toMatchObject({
      activeRuns: [b],
      active: b,
    })
  })

  it('imports a legacy overwrite before committing an unrelated owner patch', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: null,
      endFacts: [
        {
          ...executionRefForRun(a),
          endedAt: '2026-10-01T11:00:00.000Z',
        },
      ],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(b),
      patch: { muteAllForRun: true },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([
      expect.objectContaining({
        runId: 'run-b',
        owner: expect.objectContaining({ muteAllForRun: true }),
      }),
    ])
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({
        runId: 'run-a',
        endedAt: '2026-10-01T11:00:00.000Z',
      }),
    ])
  })

  it('imports a legacy mirror replacement without ending unseen concurrent runs', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    const legacyC = run('run-c-legacy', 'group-3', '2026-10-01T11:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 2,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: legacyC,
      endFacts: [
        {
          ...executionRefForRun(a),
          endedAt: '2026-10-01T11:00:00.000Z',
        },
      ],
    })
    firestoreFake.docs.set('users/u1', {
      executingGroupId: legacyC.groupId,
      executionOwner: legacyC.owner,
      executionRunId: legacyC.runId,
      executionMirrorRevision: 3,
      executionMirrorWriteId: 'write-1',
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(b),
      patch: { muteAllForRun: true },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      'run-b',
      'run-c-legacy',
    ])
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).not.toContain(
      'run-a',
    )
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
  })

  it('imports a mirror-only legacy replacement before committing an unrelated owner patch', async () => {
    const a = run('run-a')
    const concurrent = run('run-c', 'group-2', '2026-10-01T10:00:00.000Z')
    const replacement = run('run-b-legacy', 'group-3', '2026-10-01T11:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 10,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      executingGroupId: replacement.groupId,
      executionOwner: replacement.owner,
      executionRunId: replacement.runId,
      executionMirrorRevision: 10,
      executionMirrorWriteId: 'write-1',
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(concurrent),
      patch: { muteAllForRun: true },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      'run-c',
      'run-b-legacy',
    ])
    expect(fragment()?.activeRuns).toEqual([
      expect.objectContaining({
        runId: 'run-c',
        owner: expect.objectContaining({ muteAllForRun: true }),
      }),
      expect.objectContaining({ runId: 'run-b-legacy' }),
    ])
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
  })

  it('commits a mirror-only legacy reconciliation even when the requested start conflicts', async () => {
    const a = run('run-a')
    const concurrent = run('run-c', 'group-2', '2026-10-01T10:00:00.000Z')
    const replacement = run('run-b-legacy', 'group-3', '2026-10-01T11:00:00.000Z')
    const staleStart = run('run-d', 'group-4', '2026-10-01T11:30:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 10,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      executingGroupId: replacement.groupId,
      executionOwner: replacement.owner,
      executionRunId: replacement.runId,
      executionMirrorRevision: 10,
      executionMirrorWriteId: 'write-1',
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: staleStart,
      baseRevision: 9,
    })

    expect(result).toMatchObject({
      outcome: 'conflict',
      reason: 'execution-revision-conflict',
      writeCommitted: true,
    })
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      'run-c',
      'run-b-legacy',
    ])
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).not.toContain(
      'run-d',
    )
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
  })

  it('does not import a mirror-only write carrying a stale write id', async () => {
    const a = run('run-a')
    const concurrent = run('run-c', 'group-2', '2026-10-01T10:00:00.000Z')
    const replacement = run('run-b-legacy', 'group-3', '2026-10-01T11:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 10,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 10,
      activeRuns: [a, concurrent],
      active: a,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      executingGroupId: replacement.groupId,
      executionOwner: replacement.owner,
      executionRunId: replacement.runId,
      executionMirrorRevision: 9,
      executionMirrorWriteId: 'write-0',
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(concurrent),
      patch: { muteAllForRun: true },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      'run-a',
      'run-c',
    ])
    expect(fragment()?.endFacts).toEqual([])
  })

  it('replaces a proven-stale legacy mirror run id with the deterministic triple id', async () => {
    const a = run('run-a')
    const staleReplacement = run('run-a', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 2,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: staleReplacement,
      endFacts: [
        {
          ...executionRefForRun(a),
          endedAt: '2026-10-01T10:00:00.000Z',
        },
      ],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(staleReplacement),
      patch: { muteAllForRun: true },
    })

    const importedId = legacyExecutionRunId(
      staleReplacement.groupId,
      staleReplacement.owner.deviceId,
      staleReplacement.owner.startedAt,
    )
    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns?.map((candidate) => candidate.runId)).toEqual([
      importedId,
    ])
  })

  it('imports a legacy ownership transfer without ending the run', async () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    const transferredA = {
      ...a,
      owner: {
        ...a.owner,
        deviceId: 'device-2',
        label: 'Other iPhone',
        alarmDelivery: 'unknown' as const,
        generation: 1,
      },
    }
    firestoreFake.docs.set('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
      legacyRevision: 2,
    })
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 3,
      active: transferredA,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(b),
      patch: { muteAllForRun: true },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([
      expect.objectContaining({
        runId: 'run-a',
        owner: expect.objectContaining({
          deviceId: 'device-2',
          generation: 1,
        }),
      }),
      expect.objectContaining({ runId: 'run-b' }),
    ])
    expect(fragment()?.endFacts).toEqual([])
  })

  it('subscribes to the v2 fragment when the legacy fragment has been overwritten', () => {
    const a = run('run-a')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    const snapshots: Array<{ activeRuns: ExecutionActiveRun[] }> = []
    const unsubscribe = subscribeExecutionState(
      'u1',
      (snapshot) => snapshots.push(snapshot),
      vi.fn(),
    )

    emitFirestoreSnapshot('users/u1/fragments/execution', {
      revision: 3,
      active: null,
      endFacts: [],
    })
    emitFirestoreSnapshot('users/u1/fragments/executionV2', {
      schemaVersion: 2,
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
      mirrorWriteId: 'write-1',
    })

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.activeRuns.map((candidate) => candidate.runId)).toEqual([
      'run-a',
      'run-b',
    ])
    unsubscribe()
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
    // The transition is semantically idempotent, but the commit still uses
    // the opportunity to migrate this pre-v2 document into dual-fragment
    // storage. That compatibility write advances only the legacy revision.
    expect(fragment()?.revision).toBe(2)
    expect(fragment()?.active).toEqual(a)
    expect(
      firestoreFake.docs.get('users/u1/fragments/executionV2'),
    ).toMatchObject({ revision: 1, active: a, legacyRevision: 2 })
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

  it('auto-ends a completed overlapping run fifteen minutes after completion', async () => {
    const target = run('run-a', 'group-1', '2026-10-01T10:00:00.000Z')
    const overlapping = run('run-b', 'group-2', '2026-10-01T10:10:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [target, overlapping],
      active: target,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      plan: {
        groups: [
          {
            id: 'group-1',
            tasks: [{ id: 'task-1', title: 'Work', durationMinutes: 30 }],
            anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z', pinned: true },
          },
          {
            id: 'group-2',
            tasks: [{ id: 'task-2', title: 'Overlap', durationMinutes: 60 }],
            anchor: { kind: 'start', at: '2026-10-01T10:15:00.000Z', pinned: true },
          },
        ],
      },
      settings: { executionAutoEndHours: 2 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(target))

    // Completion is 10:30; the overlap deadline is 10:45, long past at the
    // frozen noon transaction time even though the 2h backstop is not due.
    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([overlapping])
  })

  it('does not apply the fifteen-minute rule once the overlapping run already ended', async () => {
    const target = run('run-a', 'group-1', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [target],
      active: target,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      plan: {
        groups: [
          {
            id: 'group-1',
            tasks: [{ id: 'task-1', title: 'Work', durationMinutes: 30 }],
            anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z', pinned: true },
          },
          {
            id: 'group-2',
            tasks: [{ id: 'task-2', title: 'Overlap', durationMinutes: 60 }],
            anchor: { kind: 'start', at: '2026-10-01T10:15:00.000Z', pinned: true },
          },
        ],
      },
      settings: { executionAutoEndHours: 2 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(target))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-not-due')
    expect(fragment()?.activeRuns).toEqual([target])
  })

  it('does not apply the fifteen-minute rule to runs whose blocks only touch', async () => {
    const target = run('run-a', 'group-1', '2026-10-01T10:00:00.000Z')
    const adjacent = run('run-b', 'group-2', '2026-10-01T10:30:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [target, adjacent],
      active: target,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      plan: {
        groups: [
          {
            id: 'group-1',
            tasks: [{ id: 'task-1', title: 'Work', durationMinutes: 30 }],
            anchor: { kind: 'start', at: '2026-10-01T10:00:00.000Z', pinned: true },
          },
          {
            id: 'group-2',
            tasks: [{ id: 'task-2', title: 'Adjacent', durationMinutes: 60 }],
            anchor: { kind: 'start', at: '2026-10-01T10:30:00.000Z', pinned: true },
          },
        ],
      },
      settings: { executionAutoEndHours: 2 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(target))

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('auto-end-not-due')
    expect(fragment()?.activeRuns).toEqual([target, adjacent])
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
    firestoreFake.listeners.clear()
    vi.clearAllMocks()
  })

  // Post-generation world: new runs open at ownership epoch 1, and every
  // transfer/patch carries the epoch it was written against.
  function controlledRun(): ExecutionActiveRun {
    return {
      runId: 'run-a',
      groupId: 'group-1',
      owner: {
        ...owner('device-1'),
        generation: 1,
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-10-01T09:05:00.000Z',
        disabledAlarmKeys: ['group-1:task-1:alarm-1'],
        muteAllForRun: true,
      },
    }
  }

  function transferTo(
    a: ExecutionActiveRun,
    deviceId: string,
    label: string,
    baseGeneration = 1,
  ) {
    return {
      type: 'transfer-owner' as const,
      target: executionRefForRun(a),
      baseGeneration,
      owner: {
        deviceId,
        platform: 'ios' as const,
        label,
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

    const result = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad'),
    )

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
      generation: 2,
      disabledAlarmKeys: ['group-1:task-1:alarm-1'],
      muteAllForRun: true,
    })
    expect(userDoc()?.executionOwner).toEqual(fragment()?.active?.owner)
    expect(userDoc()?.executionRunId).toBe('run-a')
  })

  it('validates an auto-end notice after ownership transfer by stable run identity', async () => {
    const a = controlledRun()
    seedDueRun({ activeRun: a })
    const transfer = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad'),
    )
    expect(transfer.outcome).toBe('committed')
    expect(fragment()?.active?.owner.deviceId).toBe('device-2')

    // The noticing client may have captured the pre-transfer owner ref. The
    // stable runId is the execution identity, so validated cleanup still
    // applies to the same run rather than being mistaken for a different one.
    const result = await commitExecutionTransition('u1', autoEndTransition(a))

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active).toBeNull()
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
    const cleanedPlan = userDoc()!.plan as { groups: Array<Record<string, unknown>> }
    expect(cleanedPlan.groups[0]).toMatchObject({ enabled: false })
  })

  it('does not transfer ownership after validated auto-end has ended the run', async () => {
    const a = controlledRun()
    seedDueRun({ activeRun: a })
    const ended = await commitExecutionTransition('u1', autoEndTransition(a))
    expect(ended.outcome).toBe('committed')

    const result = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad'),
    )

    expect(result.outcome).toBe('conflict')
    expect(result.reason).toBe('execution-run-mismatch')
    expect(fragment()?.active).toBeNull()
    expect(fragment()?.endFacts).toHaveLength(1)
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
      baseGeneration: 1,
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
      generation: 2,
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
      baseGeneration: 1,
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

  it('conflicts a competing transfer that loses the race by one epoch', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    // Two target devices both observed epoch 1 and raced; device-2 committed
    // first, so device-3's entry must conflict rather than overtake.
    const winner = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Winning iPad', 1),
    )
    expect(winner.outcome).toBe('committed')
    const revisionAfterWin = fragment()?.revision

    const loser = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-3', 'Losing iPhone', 1),
    )

    expect(loser.outcome).toBe('conflict')
    expect(loser.reason).toBe('execution-owner-conflict')
    expect(fragment()?.revision).toBe(revisionAfterWin)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      generation: 2,
    })
  })

  it('treats a retried transfer as applied without rewinding confirmed delivery', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    const transfer = transferTo(a, 'device-2', 'Test iPad', 1)
    const first = await commitExecutionTransition('u1', transfer)
    expect(first.outcome).toBe('committed')

    const patchResult = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(first.state.active!),
      generation: 2,
      patch: {
        alarmDelivery: 'notifications',
        deliveryUpdatedAt: '2026-10-01T09:10:00.000Z',
      },
    })
    expect(patchResult.outcome).toBe('committed')
    const revisionAfterPatch = fragment()?.revision
    const retry = await commitExecutionTransition('u1', transfer)

    expect(retry.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(revisionAfterPatch)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      generation: 2,
      alarmDelivery: 'notifications',
      deliveryUpdatedAt: '2026-10-01T09:10:00.000Z',
    })
  })

  it('never rewinds a delayed transfer retry across an A-B-A round trip', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    // device-1 → device-2 commits (epoch 2), then device-2 → device-1
    // commits (epoch 3). The original transfer's delayed retry must not
    // reapply: ownership round-tripped and the epoch moved past it.
    const firstTransfer = transferTo(a, 'device-2', 'Test iPad', 1)
    const first = await commitExecutionTransition('u1', firstTransfer)
    expect(first.outcome).toBe('committed')

    const backTransfer = {
      type: 'transfer-owner' as const,
      target: executionRefForRun(first.state.active!),
      baseGeneration: 2,
      owner: {
        deviceId: 'device-1',
        platform: 'ios' as const,
        label: 'Test iPhone',
      },
    }
    const back = await commitExecutionTransition('u1', backTransfer)
    expect(back.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-1',
      generation: 3,
    })

    // device-1 confirms its delivery in the new epoch.
    await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(back.state.active!),
      generation: 3,
      patch: {
        alarmDelivery: 'alarmkit',
        deliveryUpdatedAt: '2026-10-01T09:20:00.000Z',
      },
    })
    const revisionBeforeRetry = fragment()?.revision
    const retry = await commitExecutionTransition('u1', firstTransfer)

    expect(retry.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(revisionBeforeRetry)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-1',
      generation: 3,
      alarmDelivery: 'alarmkit',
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
      generation: 1,
      patch: {
        alarmDelivery: 'alarmkit' as const,
        deliveryUpdatedAt: '2026-10-01T09:06:00.000Z',
      },
    }
    const transfer = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad'),
    )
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

  it('drops a delayed owner patch across an A-B-A round trip even though the device owns again', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    // device-1 writes a control patch inside epoch 1, then ownership moves
    // to device-2 and back. The patch names the right device again, but its
    // epoch is two transfers stale and must stay dropped.
    const delayedPatch = {
      type: 'owner-patch' as const,
      target: executionRefForRun(a),
      generation: 1,
      patch: {
        disabledAlarmKeys: ['group-1:task-1:alarm-1'],
        muteAllForRun: false,
      },
    }
    const first = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad', 1),
    )
    expect(first.outcome).toBe('committed')
    const back = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(first.state.active!),
      baseGeneration: 2,
      owner: {
        deviceId: 'device-1',
        platform: 'ios',
        label: 'Test iPhone',
      },
    })
    expect(back.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-1',
      generation: 3,
      muteAllForRun: true,
    })
    const revisionBeforePatch = fragment()?.revision

    const result = await commitExecutionTransition('u1', delayedPatch)

    expect(result.outcome).toBe('noop')
    expect(fragment()?.revision).toBe(revisionBeforePatch)
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-1',
      generation: 3,
      muteAllForRun: true,
    })
  })

  it('still applies the new owner patch written after the transfer', async () => {
    const a = controlledRun()
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    const transfer = await commitExecutionTransition(
      'u1',
      transferTo(a, 'device-2', 'Test iPad'),
    )
    expect(transfer.outcome).toBe('committed')

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(fragment()!.active!),
      generation: 2,
      patch: {
        alarmDelivery: 'partial',
        deliveryUpdatedAt: '2026-10-01T09:12:00.000Z',
      },
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      generation: 2,
      alarmDelivery: 'partial',
      deliveryUpdatedAt: '2026-10-01T09:12:00.000Z',
    })
  })

  it('treats legacy generation-less records as epoch 0 end to end', async () => {
    const legacyRun = controlledRun()
    delete legacyRun.owner.generation
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: legacyRun,
      endFacts: [],
    })

    // A legacy outbox patch (no generation field) still applies while the
    // legacy owner is current: both sides normalize to epoch 0.
    const legacyPatch = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(legacyRun),
      patch: { muteAllForRun: false },
    })
    expect(legacyPatch.outcome).toBe('committed')

    // A transfer written against the legacy owner applies and opens epoch 1.
    const transfer = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(legacyRun),
      owner: {
        deviceId: 'device-2',
        platform: 'ios',
        label: 'Test iPad',
      },
    })
    expect(transfer.outcome).toBe('committed')
    expect(fragment()?.active?.owner).toMatchObject({
      deviceId: 'device-2',
      generation: 1,
    })

    // Once the epoch advanced, a generation-less patch no longer applies —
    // the device fence alone would have caught this one too, but the epoch
    // equality is what makes it exact.
    const staleLegacyPatch = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(legacyRun),
      patch: { muteAllForRun: true },
    })
    expect(staleLegacyPatch.outcome).toBe('noop')
    expect(fragment()?.active?.owner).not.toHaveProperty('muteAllForRun')
  })
})

describe('multi-run execution state', () => {
  beforeEach(() => {
    firestoreFake.docs.clear()
    firestoreFake.listeners.clear()
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps two concurrent runs active and mirrors the earliest-started', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    await commitExecutionTransition('u1', {
      type: 'start',
      run: a,
      baseRevision: 0,
    })
    const second = await commitExecutionTransition('u1', {
      type: 'start',
      run: b,
      baseRevision: 1,
    })

    expect(second.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([a, b])
    expect(fragment()?.active).toEqual(a)
    expect(userDoc()).toMatchObject({
      executingGroupId: a.groupId,
      executionRunId: a.runId,
    })
  })

  it('ending one of two runs keeps the other and moves the mirror', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'end',
      target: executionRefForRun(a),
      endedAt: '2026-10-01T11:00:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([b])
    expect(fragment()?.active).toEqual(b)
    expect(userDoc()).toMatchObject({
      executingGroupId: b.groupId,
      executionRunId: b.runId,
    })
  })

  it('a start with plural endTargets retires several completed runs atomically', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T08:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T08:30:00.000Z')
    const c = run('run-c', 'group-3', '2026-10-01T09:00:00.000Z')
    const d = run('run-d', 'group-4', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 4,
      activeRuns: [a, b, c],
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: d,
      baseRevision: 4,
      endTargets: [executionRefForRun(a), executionRefForRun(b)],
      endedAt: '2026-10-01T10:01:00.000Z',
    })

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([c, d])
    expect(fragment()?.active).toEqual(c)
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a', endedAt: '2026-10-01T10:01:00.000Z' }),
      expect.objectContaining({ runId: 'run-b', endedAt: '2026-10-01T10:01:00.000Z' }),
    ])
  })

  it('owner patches apply to the targeted run among several', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'owner-patch',
      target: executionRefForRun(b),
      patch: { alarmDelivery: 'alarmkit' },
    })

    expect(result.outcome).toBe('committed')
    const runs = fragment()?.activeRuns ?? []
    expect(runs[0]?.owner.alarmDelivery).toBeUndefined()
    expect(runs[1]?.owner.alarmDelivery).toBe('alarmkit')
  })

  it('auto-end of one run leaves concurrent runs active', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      plan: executionPlan(),
      settings: { executionAutoEndHours: 2 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(a))

    expect(result.outcome).toBe('committed')
    expect(fragment()?.activeRuns).toEqual([b])
    expect(fragment()?.active).toEqual(b)
    expect(fragment()?.endFacts).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
  })

  it('auto-end no-ops when the targeted run is not among the active runs', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [b],
      active: b,
      endFacts: [],
    })
    firestoreFake.docs.set('users/u1', {
      plan: executionPlan(),
      settings: { executionAutoEndHours: 2 },
    })

    const result = await commitExecutionTransition('u1', autoEndTransition(a))

    expect(result.outcome).toBe('noop')
    expect(fragment()?.activeRuns).toEqual([b])
  })

  it('imports a legacy single-run document missing the activeRuns collection', async () => {
    const a = run('run-a')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 1,
      active: a,
      endFacts: [],
    })
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')

    const result = await commitExecutionTransition('u1', {
      type: 'start',
      run: b,
      baseRevision: 1,
    })

    expect(result.outcome).toBe('committed')
    // The legacy run survives the write: a single-run client's document is
    // imported into the collection rather than dropped.
    expect(fragment()?.activeRuns).toEqual([a, b])
  })

  it('a transfer-owner targets one run among several', async () => {
    const a = run('run-a', 'group-1', '2026-10-01T09:00:00.000Z')
    const b = run('run-b', 'group-2', '2026-10-01T10:00:00.000Z')
    firestoreFake.docs.set('users/u1/fragments/execution', {
      revision: 2,
      activeRuns: [a, b],
      active: a,
      endFacts: [],
    })

    const result = await commitExecutionTransition('u1', {
      type: 'transfer-owner',
      target: executionRefForRun(b),
      owner: { deviceId: 'device-2', platform: 'web', label: 'Browser' },
    })

    expect(result.outcome).toBe('committed')
    const runs = fragment()?.activeRuns ?? []
    expect(runs[0]?.owner.deviceId).toBe('device-1')
    expect(runs[1]?.owner.deviceId).toBe('device-2')
  })
})
