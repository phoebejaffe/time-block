import { beforeEach, describe, expect, it, vi } from 'vitest'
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
      patch: { alarmDelivery: 'alarmkit', muteAllForRun: true },
    })
    expect(applied.outcome).toBe('committed')
    expect(fragment()?.active?.owner.alarmDelivery).toBe('alarmkit')
    expect(fragment()?.active?.owner.muteAllForRun).toBe(true)
    expect(userDoc()?.executionOwner).toMatchObject({
      alarmDelivery: 'alarmkit',
      muteAllForRun: true,
    })
  })
})
