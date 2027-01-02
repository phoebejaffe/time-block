import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addArchivedPlan,
  addArchiveFolder,
  archivedPlanCount,
  defaultPlanArchive,
  moveArchivedPlanToFolder,
  removeArchivedPlan,
  type ArchivedPlan,
  type PlanArchive,
} from '../lib/planArchive'
import { createBlockGroup, defaultPlan, type Plan } from '../lib/tasks'
import {
  canonicalSerialize,
  savePlanArchive,
  saveUserState,
  type ExecutionOwner,
} from '../lib/userDataSync'
import { commitExecutionTransition } from '../lib/executionSync'
import type { PushedEvent } from '../lib/pushedEvents'
import { useUserData } from './useUserData'

type ArchivePayload = { updatedAt: string; planArchive: PlanArchive } | null

let archiveOnData: ((payload: ArchivePayload) => void) | null = null
let userStateOnData: ((payload: unknown) => void) | null = null
let executionRunCounter = 0
let executionOnData:
  | ((payload: {
      exists: boolean
      revision: number
      activeRuns?: unknown
      active: unknown
      endFacts: unknown[]
      mirrorWriteId?: string
    }) => void)
  | null = null
let executionCommitOffline = false
type FakeExecutionRun = {
  runId: string
  groupId: string
  owner: {
    deviceId: string
    startedAt: string
    alarmDelivery?: string
  } & Record<string, unknown>
}
let executionRemoteState: {
  exists: boolean
  revision: number
  active: FakeExecutionRun | null
  activeRuns?: FakeExecutionRun[]
  endFacts: Array<Record<string, unknown>>
  mirrorWriteId?: string
} = {
  exists: false,
  revision: 0,
  active: null,
  activeRuns: undefined,
  endFacts: [],
}

vi.mock('firebase/auth', () => ({
  onAuthStateChanged: vi.fn(() => () => {}),
}))

vi.mock('../lib/firebase', () => ({
  isFirebaseConfigured: () => true,
  getFirebaseAuth: () => ({ currentUser: { uid: 'u1' } }),
}))

vi.mock('../lib/google', () => ({
  linkFirebaseFromGoogleSession: vi.fn(async () => true),
}))

vi.mock('../lib/userDataSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/userDataSync')>()
  return {
    ...actual,
    saveUserState: vi.fn(async () => {}),
    savePlanArchive: vi.fn(async () => {}),
    fetchPlanArchive: vi.fn(async () => null),
    migrateLegacyPlanArchive: vi.fn(async () => {}),
    subscribeUserState: vi.fn(
      (_uid: string, onData: (payload: unknown) => void) => {
        userStateOnData = onData
        return () => {}
      },
    ),
    subscribePlanArchive: vi.fn(
      (_uid: string, onData: (payload: ArchivePayload) => void) => {
        archiveOnData = onData
        return () => {}
      },
    ),
  }
})

vi.mock('../lib/executionSync', () => ({
  commitExecutionTransition: vi.fn(
    async (
      _uid: string,
      transition: {
        type: string
        target?: { runId: string; endedAt?: string }
        run?: {
          runId: string
          groupId: string
          owner: { deviceId: string; startedAt: string }
        }
        owner?: { deviceId: string; platform: 'ios' | 'web'; label: string }
        patch?: Record<string, unknown>
        endTarget?: { runId: string }
        endedAt?: string
      },
    ) => {
      if (executionCommitOffline) {
        // Simulates a device that never reaches the server: the outbox
        // entry stays queued and nothing commits.
        return new Promise(() => {})
      }
      let runs = [
        ...(executionRemoteState.activeRuns ??
          (executionRemoteState.active ? [executionRemoteState.active] : [])),
      ]
      const endFacts = [...executionRemoteState.endFacts]
      if (
        (transition.type === 'end' || transition.type === 'auto-end') &&
        transition.target
      ) {
        endFacts.push({
          runId: transition.target.runId,
          endedAt: transition.endedAt ?? '',
        })
        runs = runs.filter((run) => run.runId !== transition.target?.runId)
      } else if (transition.type === 'start' && transition.run) {
        const endTargets = [
          ...(transition.endTarget ? [transition.endTarget] : []),
          ...((
            transition as {
              endTargets?: Array<{ runId: string }>
            }
          ).endTargets ?? []),
        ]
        for (const target of endTargets) {
          endFacts.push({
            runId: target.runId,
            endedAt: transition.endedAt ?? '',
          })
        }
        runs = [
          ...runs.filter(
            (run) =>
              run.runId !== transition.run?.runId &&
              !endTargets.some((target) => target.runId === run.runId),
          ),
          transition.run,
        ]
      } else if (
        transition.type === 'owner-patch' &&
        transition.target &&
        transition.patch
      ) {
        runs = runs.map((run) =>
          run.runId === transition.target?.runId
            ? { ...run, owner: { ...run.owner, ...transition.patch } }
            : run,
        )
      } else if (
        transition.type === 'transfer-owner' &&
        transition.target &&
        transition.owner
      ) {
        runs = runs.map((run) => {
          if (run.runId !== transition.target?.runId) return run
          const carriedKeys = (
            run.owner as { disabledAlarmKeys?: string[] }
          ).disabledAlarmKeys
          const carriedMute = (
            run.owner as { muteAllForRun?: boolean }
          ).muteAllForRun
          return {
            ...run,
            owner: {
              ...transition.owner!,
              startedAt: run.owner.startedAt,
              alarmDelivery: 'unknown',
              ...(carriedKeys?.length
                ? { disabledAlarmKeys: [...carriedKeys] }
                : {}),
              ...(carriedMute === true ? { muteAllForRun: true } : {}),
            },
          }
        })
      }
      runs = runs.sort((a, b) =>
        `${a.owner.startedAt}${a.runId}` < `${b.owner.startedAt}${b.runId}`
          ? -1
          : 1,
      )
      const active = runs[0] ?? null
      const initialRevision = executionRemoteState.revision
      executionRemoteState = {
        exists: true,
        revision: initialRevision + 1,
        active,
        activeRuns: runs,
        endFacts,
        ...(executionRemoteState.mirrorWriteId
          ? { mirrorWriteId: executionRemoteState.mirrorWriteId }
          : {}),
      }
      return {
        outcome: 'committed',
        state: executionRemoteState,
        initialRevision,
      }
    },
  ),
  subscribeExecutionState: vi.fn(
    (
      _uid: string,
      onData: (payload: {
        exists: boolean
        revision: number
        activeRuns?: unknown
        active: unknown
        endFacts: unknown[]
      }) => void,
    ) => {
      executionOnData = onData
      onData(executionRemoteState)
      return () => {}
    },
  ),
  newExecutionRunId: vi.fn(() => `run-test-${++executionRunCounter}`),
  legacyExecutionRunId: (
    groupId: string,
    ownerDeviceId: string,
    startedAt: string,
  ) => `legacy:${groupId}:${ownerDeviceId}:${Date.parse(startedAt)}`,
  legacyExecutionFromUserDoc: (raw: unknown) => {
    const value = raw as {
      executingGroupId?: unknown
      executionRunId?: unknown
      executionOwner?: {
        deviceId: string
        startedAt: string
      }
    } | null
    if (!value || typeof value.executingGroupId !== 'string') return null
    const owner = value.executionOwner
    if (!owner) return null
    return {
      runId:
        typeof value.executionRunId === 'string' && value.executionRunId
          ? value.executionRunId
          : `legacy:${value.executingGroupId}:${owner.deviceId}:${Date.parse(owner.startedAt)}`,
      groupId: value.executingGroupId,
      owner,
    }
  },
  executionRefForRun: (run: {
    runId: string
    groupId: string
    owner: { deviceId: string; startedAt: string }
  }) => ({
    runId: run.runId,
    groupId: run.groupId,
    ownerDeviceId: run.owner.deviceId,
    startedAt: run.owner.startedAt,
  }),
  sameExecutionRun: (
    a: { runId?: string } | null | undefined,
    b: { runId?: string } | null | undefined,
  ) => Boolean(a?.runId && b?.runId && a.runId === b.runId),
  sameLegacyExecutionRunIdentity: (
    a: {
      runId: string
      groupId: string
      owner: { deviceId: string; startedAt: string }
    },
    b: {
      runId: string
      groupId: string
      owner: { deviceId: string; startedAt: string }
    },
  ) =>
    (a.runId === b.runId &&
      a.groupId === b.groupId &&
      a.owner.startedAt === b.owner.startedAt) ||
    (a.groupId === b.groupId &&
      a.owner.deviceId === b.owner.deviceId &&
      a.owner.startedAt === b.owner.startedAt),
  executionRunSortKey: (run: {
    runId: string
    owner: { startedAt: string }
  }) => `${run.owner.startedAt}${run.runId}`,
  trustedLegacyImportedRun: (
    run: {
      runId: string
      groupId: string
      owner: { deviceId: string; startedAt: string }
    },
    activeRuns: Array<{
      runId: string
      groupId: string
      owner: { startedAt: string }
    }>,
    endFacts: Array<{ runId: string; groupId: string; startedAt: string }>,
  ) => {
    const stale =
      activeRuns.some(
        (candidate) =>
          candidate.runId === run.runId &&
          (candidate.groupId !== run.groupId ||
            candidate.owner.startedAt !== run.owner.startedAt),
      ) ||
      endFacts.some(
        (fact) =>
          fact.runId === run.runId &&
          (fact.groupId !== run.groupId ||
            fact.startedAt !== run.owner.startedAt),
      )
    return stale
      ? {
          ...run,
          runId: `legacy:${run.groupId}:${run.owner.deviceId}:${Date.parse(run.owner.startedAt)}`,
        }
      : run
  },
  executionOwnerMirrorPatch: (
    current: Record<string, unknown>,
    mirrored: Record<string, unknown>,
  ) => {
    const patch: Record<string, unknown> = {}
    if (
      mirrored.alarmDelivery &&
      (mirrored.alarmDelivery !== current.alarmDelivery ||
        mirrored.deliveryUpdatedAt !== current.deliveryUpdatedAt)
    ) {
      patch.alarmDelivery = mirrored.alarmDelivery
      patch.deliveryUpdatedAt = mirrored.deliveryUpdatedAt
    }
    if (
      JSON.stringify(current.disabledAlarmKeys ?? []) !==
      JSON.stringify(mirrored.disabledAlarmKeys ?? [])
    ) {
      patch.disabledAlarmKeys = mirrored.disabledAlarmKeys ?? []
    }
    if ((current.muteAllForRun === true) !== (mirrored.muteAllForRun === true)) {
      patch.muteAllForRun = mirrored.muteAllForRun === true
    }
    return Object.keys(patch).length > 0 ? patch : null
  },
  patchExecutionOwner: (
    owner: Record<string, unknown>,
    patch: Record<string, unknown>,
  ) => ({ ...owner, ...patch }),
  executionOwnerAfterTransfer: (
    currentOwner: {
      startedAt: string
      disabledAlarmKeys?: string[]
      muteAllForRun?: boolean
    },
    nextOwner: { deviceId: string; platform: 'ios' | 'web'; label: string },
    controls: { disabledAlarmKeys?: string[]; muteAllForRun?: boolean } = {},
  ) => {
    const disabledAlarmKeys =
      controls.disabledAlarmKeys === undefined
        ? currentOwner.disabledAlarmKeys
        : controls.disabledAlarmKeys
    const muteAllForRun =
      controls.muteAllForRun === undefined
        ? currentOwner.muteAllForRun === true
        : controls.muteAllForRun
    return {
      deviceId: nextOwner.deviceId,
      platform: nextOwner.platform,
      label: nextOwner.label,
      startedAt: currentOwner.startedAt,
      alarmDelivery: 'unknown',
      ...(disabledAlarmKeys?.length
        ? { disabledAlarmKeys: [...disabledAlarmKeys] }
        : {}),
      ...(muteAllForRun ? { muteAllForRun: true } : {}),
    }
  },
}))

function archivedPlan(id: string): ArchivedPlan {
  return {
    id,
    tasks: [{ title: `Plan ${id}`, durationMinutes: 30 }],
    anchor: { kind: 'start', at: '2026-10-01T09:00:00.000Z' },
    archivedAt: '2026-10-01T08:00:00.000Z',
  }
}

function archiveWith(...plans: ArchivedPlan[]): PlanArchive {
  return plans.reduce(
    (archive, plan) => addArchivedPlan(archive, plan),
    defaultPlanArchive(),
  )
}

function planIds(archive: PlanArchive): string[] {
  return archive.folders.flatMap((f) => f.plans.map((p) => p.id)).sort()
}

function pushedEvent(eventId: string): PushedEvent {
  return {
    calendarId: 'cal',
    eventId,
    taskId: `task-${eventId}`,
    groupId: 'g1',
    dayKey: '2026-12-17',
    pushedAt: new Date().toISOString(),
  }
}

/** Every archive payload this session wrote to Firestore, in order. */
function pushedArchives(): PlanArchive[] {
  return vi.mocked(savePlanArchive).mock.calls.map((call) => call[1].planArchive)
}

function renderUserData(initialPlan: Plan = defaultPlan()) {
  let current!: ReturnType<typeof useUserData>
  let setPlanExternal!: (plan: Plan) => void
  let harnessPlan = initialPlan
  function Harness() {
    const [plan, setPlan] = useState(initialPlan)
    harnessPlan = plan
    setPlanExternal = setPlan
    current = useUserData({
      signedIn: true,
      plan,
      onRemotePlan: setPlan,
    })
    return null
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(createElement(Harness))
  })
  return {
    get current() {
      return current
    },
    get plan() {
      return harnessPlan
    },
    editPlan(plan: Plan) {
      act(() => setPlanExternal(plan))
    },
    unmount() {
      act(() => root.unmount())
      container.remove()
    },
  }
}

const roots: ReturnType<typeof renderUserData>[] = []

function view() {
  const v = renderUserData()
  roots.push(v)
  return v
}

beforeEach(() => {
  executionCommitOffline = false
  executionRunCounter = 0
  executionOnData = null
  archiveOnData = null
  userStateOnData = null
  executionRemoteState = {
    exists: false,
    revision: 0,
    active: null,
    activeRuns: undefined,
    endFacts: [],
  }
  localStorage.clear()
})

afterEach(() => {
  while (roots.length) roots.pop()!.unmount()
  vi.useRealTimers()
  vi.clearAllMocks()
})

async function flushPush() {
  await act(async () => {
    vi.advanceTimersByTime(2500)
  })
}

/** Load the archive fragment and deliver `remote` as the initial snapshot. */
async function loadRemoteArchive(
  v: ReturnType<typeof renderUserData>,
  remote: PlanArchive,
  updatedAt = '2026-10-01T00:00:00.000Z',
) {
  await act(async () => {
    const loading = v.current.ensurePlanArchiveLoaded()
    archiveOnData?.({ updatedAt, planArchive: remote })
    await loading
  })
}

describe('archive load and remote apply', () => {
  it('loads the remote archive on demand without pushing it back', async () => {
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(
      v,
      archiveWith(archivedPlan('a'), archivedPlan('b')),
    )

    expect(archivedPlanCount(v.current.planArchive)).toBe(2)

    await flushPush()
    expect(savePlanArchive).not.toHaveBeenCalled()
  })

  it('applies remote deletes even when the deleting device clock runs behind', async () => {
    // A shrunk remote is always an explicit delete on another device — only
    // allowDestructive writes can reduce plan/folder counts — so it must
    // apply whenever its content differs, or the delete never propagates
    // and our next push re-uploads the removed plan. `updatedAt` is stamped
    // from the writer's own clock, so a delete can legitimately arrive with
    // a timestamp behind what we last saw; it must still apply.
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(
      v,
      addArchiveFolder(
        archiveWith(
          archivedPlan('a'),
          archivedPlan('b'),
          archivedPlan('c'),
        ),
        'Phoebe',
      ),
    )

    act(() => {
      // Fewer plans AND fewer folders — an explicit delete + folder delete,
      // stamped behind the initial load's timestamp.
      archiveOnData?.({
        updatedAt: '2026-09-01T01:00:00.000Z',
        planArchive: archiveWith(archivedPlan('a')),
      })
    })
    expect(planIds(v.current.planArchive)).toEqual(['a'])
    expect(v.current.planArchive.folders).toHaveLength(1)

    act(() => {
      // A byte-identical re-delivery of that same delete is a no-op echo.
      archiveOnData?.({
        updatedAt: '2026-09-01T01:00:00.000Z',
        planArchive: archiveWith(archivedPlan('a')),
      })
    })
    expect(planIds(v.current.planArchive)).toEqual(['a'])

    // The next local edit pushes the post-delete archive — 'b'/'c' and the
    // named folder stay gone instead of being resurrected.
    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('new')),
      )
    })
    await flushPush()
    expect(planIds(pushedArchives().at(-1)!)).toEqual(['a', 'new'])
    expect(pushedArchives().at(-1)!.folders).toHaveLength(1)
  })

  it('ignores remote echoes whose content matches what we already hold', async () => {
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(v, archiveWith(archivedPlan('a')))
    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('b')),
      )
    })
    await flushPush()
    const pushed = pushedArchives().at(-1)!
    const before = v.current.planArchive
    const calls = pushedArchives().length

    act(() => {
      // Echo of our own write — same content, must not re-apply even when
      // the stamp is newer (a mirror-style write can bump only updatedAt).
      archiveOnData?.({
        updatedAt: '2026-11-01T00:00:00.000Z',
        planArchive: pushed,
      })
    })
    await flushPush()

    expect(v.current.planArchive).toBe(before)
    expect(pushedArchives()).toHaveLength(calls)
  })

  it('rejects a stale archive value that shrinks a just-applied remote archive', () => {
    const v = view()
    const remote = archiveWith(archivedPlan('a'), archivedPlan('b'))
    // Emit inside one act so no render flushes between the remote apply and
    // the stale value-form write.
    act(() => {
      void v.current.ensurePlanArchiveLoaded()
      archiveOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        planArchive: remote,
      })
    })
    act(() => {
      archiveOnData?.({
        updatedAt: '2026-10-01T01:00:00.000Z',
        planArchive: archiveWith(
          archivedPlan('a'),
          archivedPlan('b'),
          archivedPlan('c'),
          archivedPlan('d'),
        ),
      })
      // A value computed from the pre-remote render must not clobber the
      // fresher archive.
      v.current.replacePlanArchive(remote)
    })

    expect(archivedPlanCount(v.current.planArchive)).toBe(4)
  })
})

describe('field-scoped writes', () => {
  it('merges calendar sync results with rows received remotely during the sync', async () => {
    vi.useFakeTimers()
    const v = view()
    const base = [pushedEvent('base')]
    const remote = pushedEvent('remote')
    const local = pushedEvent('local')
    const now = Date.now()

    await act(async () => {
      userStateOnData?.({
        updatedAt: new Date(now - 2_000).toISOString(),
        plan: defaultPlan(),
        pushedEvents: base,
      })
    })
    const capturedBase = v.current.pushedEvents

    await act(async () => {
      userStateOnData?.({
        updatedAt: new Date(now - 1_000).toISOString(),
        plan: defaultPlan(),
        pushedEvents: [...base, remote],
      })
    })

    act(() => {
      v.current.applyCalendarSync(capturedBase, [...base, local], [])
    })

    expect(v.current.pushedEvents.map((event) => event.eventId).sort()).toEqual([
      'base',
      'local',
      'remote',
    ])
  })

  it('merges calendar delete results without dropping concurrent remote rows', async () => {
    vi.useFakeTimers()
    const v = view()
    const base = [pushedEvent('deleted')]
    const remote = pushedEvent('remote')
    const now = Date.now()

    await act(async () => {
      userStateOnData?.({
        updatedAt: new Date(now - 2_000).toISOString(),
        plan: defaultPlan(),
        pushedEvents: base,
      })
    })
    const capturedBase = v.current.pushedEvents

    await act(async () => {
      userStateOnData?.({
        updatedAt: new Date(now - 1_000).toISOString(),
        plan: defaultPlan(),
        pushedEvents: [...base, remote],
      })
    })

    act(() => {
      v.current.applyCalendarDelete(capturedBase, [], 'g1', '2026-12-17')
    })

    expect(v.current.pushedEvents).toEqual([remote])
  })

  it('flushes a pending edit on pagehide even if the visibility transition is missed', async () => {
    vi.useFakeTimers()
    const v = view()
    const initial = defaultPlan()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: initial,
      })
    })
    vi.mocked(saveUserState).mockClear()
    const edited: Plan = {
      groups: [
        {
          ...initial.groups[0]!,
          tasks: [{ id: 'task-1', title: 'Edited before close', durationMinutes: 30 }],
        },
      ],
    }

    v.editPlan(edited)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(saveUserState).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('pagehide'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(saveUserState).toHaveBeenCalledTimes(1)
    expect(vi.mocked(saveUserState).mock.calls.at(-1)?.[1]).toMatchObject({
      plan: edited,
    })
  })

  it('flushes calendar sync tracking without waiting for the sync debounce', async () => {
    vi.useFakeTimers()
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
        pushedEvents: [],
      })
    })
    vi.mocked(saveUserState).mockClear()

    act(() => {
      v.current.applyCalendarSync([], [pushedEvent('e1')], [])
    })
    // 50ms — well under the 2s debounce a normal edit would wait for.
    await act(async () => {
      vi.advanceTimersByTime(50)
    })

    expect(saveUserState).toHaveBeenCalledTimes(1)
    const write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(write.pushedEvents).toMatchObject([{ eventId: 'e1' }])
  })

  it('flushes calendar delete tracking without waiting for the sync debounce', async () => {
    vi.useFakeTimers()
    const v = view()
    const base = [pushedEvent('e1')]
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
        pushedEvents: base,
      })
    })
    vi.mocked(saveUserState).mockClear()

    act(() => {
      v.current.applyCalendarDelete(base, [], 'g1', '2026-12-17')
    })
    await act(async () => {
      vi.advanceTimersByTime(50)
    })

    expect(saveUserState).toHaveBeenCalledTimes(1)
    const write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(write.pushedEvents).toEqual([])
  })

  it('flushes an enabled auto-sync row together with calendar push tracking', async () => {
    vi.useFakeTimers()
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
        pushedEvents: [],
      })
    })
    vi.mocked(saveUserState).mockClear()

    act(() => {
      v.current.setCalendarAutoSyncEnabled('g1', '2026-12-17', true)
      v.current.applyCalendarSync([], [pushedEvent('e1')], [])
    })
    await act(async () => {
      vi.advanceTimersByTime(50)
    })

    expect(saveUserState).toHaveBeenCalledTimes(1)
    const write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(write.pushedEvents).toMatchObject([{ eventId: 'e1' }])
    expect(write.calendarAutoSyncs).toMatchObject([
      { groupId: 'g1', dayKey: '2026-12-17' },
    ])
  })

  it('removes the auto-sync row when calendar delete tracking is applied', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-10-01T00:00:00.000Z'))
    const v = view()
    const base = [pushedEvent('e1')]
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
        pushedEvents: base,
        calendarAutoSyncs: [
          {
            groupId: 'g1',
            dayKey: '2026-12-17',
            enabledAt: '2026-10-01T00:00:00.000Z',
          },
        ],
      })
    })
    expect(v.current.calendarAutoSyncs).toHaveLength(1)
    vi.mocked(saveUserState).mockClear()

    act(() => {
      v.current.applyCalendarDelete(base, [], 'g1', '2026-12-17')
    })
    await act(async () => {
      vi.advanceTimersByTime(50)
    })

    expect(v.current.calendarAutoSyncs).toEqual([])
    expect(saveUserState).toHaveBeenCalledTimes(1)
    const write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(write.calendarAutoSyncs).toEqual([])
  })

  it('writes only changed fields, so an incidental write cannot clobber plan data', async () => {
    vi.useFakeTimers()
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
      })
    })
    await flushPush()
    // Applying remote seeds the baseline — nothing changed, nothing writes.
    expect(saveUserState).not.toHaveBeenCalled()

    act(() => {
      v.current.markChangelogSeen()
    })
    await flushPush()
    let write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(Object.keys(write).sort()).toEqual(['changelogSeen', 'updatedAt'])

    // A no-op settings write is diffed out entirely — no push at all.
    const calls = vi.mocked(saveUserState).mock.calls.length
    act(() => {
      v.current.patchSettings({})
    })
    await flushPush()
    expect(vi.mocked(saveUserState).mock.calls).toHaveLength(calls)

    // A settings change writes just the settings field.
    act(() => {
      v.current.patchSettings({ quickUndoSeconds: 3 })
    })
    await flushPush()
    write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    expect(Object.keys(write).sort()).toEqual(['settings', 'updatedAt'])
  })

  it('keeps execution writes out of the ordinary sync and enqueues an exact end transition', async () => {
    vi.useFakeTimers()
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios',
      label: 'This iPhone',
      startedAt: '2026-10-01T00:00:00.000Z',
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
      })
    })
    expect(v.current.executingGroupId).toBe('g1')

    act(() => {
      v.current.clearExecution()
    })
    await flushPush()

    expect(v.current.executingGroupId).toBeNull()
    expect(commitExecutionTransition).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        type: 'end',
        target: expect.objectContaining({
          groupId: 'g1',
          ownerDeviceId: 'device-1',
          startedAt: owner.startedAt,
        }),
      }),
    )
    for (const call of vi.mocked(saveUserState).mock.calls) {
      const write = call[1] as Record<string, unknown>
      expect(write).not.toHaveProperty('executingGroupId')
      expect(write).not.toHaveProperty('executionOwner')
      expect(write).not.toHaveProperty('executionRunId')
    }
  })

  it('queues one device-agnostic auto-end intent per run without optimistic cleanup', async () => {
    vi.useFakeTimers()
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios',
      label: 'This iPhone',
      startedAt: '2026-10-01T00:00:00.000Z',
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
      })
    })
    expect(v.current.executingGroupId).toBe('g1')

    act(() => {
      v.current.autoEndExecution()
      v.current.autoEndExecution()
    })

    // Validation has not committed yet, so the visible run must not be
    // optimistically torn down from stale local state.
    expect(v.current.executingGroupId).toBe('g1')
    expect(commitExecutionTransition).toHaveBeenCalledTimes(1)
    expect(commitExecutionTransition).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        id: expect.stringMatching(/^auto-end-/),
        type: 'auto-end',
        target: expect.objectContaining({
          groupId: 'g1',
          ownerDeviceId: 'device-1',
          startedAt: owner.startedAt,
        }),
      }),
    )

    await flushPush()
    expect(v.current.executingGroupId).toBeNull()
    expect(
      JSON.parse(
        globalThis.localStorage.getItem('time-block:execution-outbox:v1') ?? '[]',
      ),
    ).toEqual([])
  })

  it('keeps a run visible when the execution snapshot beats the remote plan commit', async () => {
    vi.useFakeTimers()
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const run = {
      runId: 'run-cold-start',
      groupId: 'g1',
      owner,
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: run.runId,
        executionMirrorRevision: 2,
      })
      executionOnData?.({
        exists: true,
        revision: 2,
        active: run,
        endFacts: [],
      })
    })

    expect(v.current.executingGroupId).toBe('g1')
    expect(
      globalThis.localStorage.getItem('timeblock.appDiagnostics.v1') ?? '',
    ).not.toContain('execution-group-missing')
  })

  it('does not hide an authoritative run before the first user document arrives', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: {
        runId: 'run-before-userdoc',
        groupId: 'g1',
        owner,
      },
      endFacts: [],
    }
    const v = view()

    expect(v.current.executingGroupId).toBe('g1')

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-before-userdoc',
        executionMirrorRevision: 2,
      })
    })
    expect(v.current.executingGroupId).toBe('g1')
    expect(
      globalThis.localStorage.getItem('timeblock.appDiagnostics.v1') ?? '',
    ).not.toContain('execution-group-missing')
  })

  it('hides an authoritative run when the loaded plan no longer contains its group', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: {
        runId: 'run-missing-group',
        groupId: 'deleted-group',
        owner,
      },
      endFacts: [],
    }
    const v = view()

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [] },
        executingGroupId: 'deleted-group',
        executionOwner: owner,
        executionRunId: 'run-missing-group',
        executionMirrorRevision: 2,
      })
    })

    expect(v.current.executingGroupId).toBeNull()
    expect(
      globalThis.localStorage.getItem('timeblock.appDiagnostics.v1') ?? '',
    ).toContain('execution-group-missing')
  })

  it('starts alongside by default and retires explicit endTargets atomically', async () => {
    vi.useFakeTimers()
    const v = view()
    const group = createBlockGroup({ id: 'g1' })
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [group] },
      })
    })
    const ownerA = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const ownerB = {
      ...ownerA,
      startedAt: '2026-10-01T10:00:00.000Z',
    }
    const ownerC = {
      ...ownerA,
      startedAt: '2026-10-01T11:00:00.000Z',
    }

    act(() => {
      v.current.setExecution('g1', ownerA)
    })
    await flushPush()
    act(() => {
      v.current.setExecution('g1', ownerB)
    })
    await flushPush()

    expect(v.current.executionRuns.map((run) => run.runId)).toEqual([
      'run-test-1',
      'run-test-2',
    ])
    let transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(transitions[1]).toMatchObject({
      type: 'start',
      run: { runId: 'run-test-2', groupId: 'g1' },
    })
    expect(transitions[1]).not.toHaveProperty('endTarget')
    expect(transitions[1]).not.toHaveProperty('endTargets')

    const endTarget = {
      runId: 'run-test-2',
      groupId: 'g1',
      ownerDeviceId: ownerB.deviceId,
      startedAt: ownerB.startedAt,
    }
    act(() => {
      v.current.setExecution('g1', ownerC, { endTargets: [endTarget] })
    })
    await flushPush()

    expect(v.current.executionRuns.map((run) => run.runId)).toEqual([
      'run-test-1',
      'run-test-3',
    ])
    transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(transitions.at(-1)).toMatchObject({
      type: 'start',
      run: { runId: 'run-test-3', groupId: 'g1' },
      endTargets: [endTarget],
    })
  })

  it('exposes every authoritative run while the legacy scalar view follows the mirror', async () => {
    vi.useFakeTimers()
    const v = view()
    const groupA = createBlockGroup({ id: 'g1' })
    const groupB = createBlockGroup({ id: 'g2' })
    const runA = {
      runId: 'run-a',
      groupId: 'g1',
      owner: {
        deviceId: 'device-1',
        platform: 'ios',
        label: 'This iPhone',
        startedAt: '2026-10-01T09:00:00.000Z',
      },
    }
    const runB = {
      runId: 'run-b',
      groupId: 'g2',
      owner: {
        ...runA.owner,
        startedAt: '2026-10-01T10:00:00.000Z',
      },
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [groupA, groupB] },
        executingGroupId: 'g1',
        executionOwner: runA.owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
      executionOnData?.({
        exists: true,
        revision: 2,
        activeRuns: [runA, runB],
        active: runA,
        endFacts: [],
      })
    })

    expect(v.current.executionRuns.map((run) => run.runId)).toEqual([
      'run-a',
      'run-b',
    ])
    expect(v.current.executingGroupId).toBe('g1')
    expect(v.current.executionRunId).toBe('run-a')
  })

  it('suppresses only the targeted run for a pending end or terminal end fact', async () => {
    vi.useFakeTimers()
    const v = view()
    const groupA = createBlockGroup({ id: 'g1' })
    const groupB = createBlockGroup({ id: 'g2' })
    const runA = {
      runId: 'run-a',
      groupId: 'g1',
      owner: {
        deviceId: 'device-1',
        platform: 'ios',
        label: 'This iPhone',
        startedAt: '2026-10-01T09:00:00.000Z',
      },
    }
    const runB = {
      runId: 'run-b',
      groupId: 'g2',
      owner: {
        ...runA.owner,
        startedAt: '2026-10-01T10:00:00.000Z',
      },
    }
    const refA = {
      runId: 'run-a',
      groupId: 'g1',
      ownerDeviceId: 'device-1',
      startedAt: runA.owner.startedAt,
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [groupA, groupB] },
        executingGroupId: 'g1',
        executionOwner: runA.owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
      executionOnData?.({
        exists: true,
        revision: 2,
        activeRuns: [runA, runB],
        active: runA,
        endFacts: [],
      })
    })

    act(() => {
      v.current.clearExecution(refA)
    })
    expect(v.current.executionRuns.map((run) => run.runId)).toEqual(['run-b'])
    expect(v.current.executingGroupId).toBe('g2')

    await act(async () => {
      executionOnData?.({
        exists: true,
        revision: 3,
        activeRuns: [runA, runB],
        active: runA,
        endFacts: [{ ...refA, endedAt: '2026-10-01T11:00:00.000Z' }],
      })
    })
    expect(v.current.executionRuns.map((run) => run.runId)).toEqual(['run-b'])
  })

  it('patches and transfers the targeted run among several active runs', async () => {
    vi.useFakeTimers()
    const v = view()
    const groupA = createBlockGroup({ id: 'g1' })
    const groupB = createBlockGroup({ id: 'g2' })
    const runA = {
      runId: 'run-a',
      groupId: 'g1',
      owner: {
        deviceId: 'device-1',
        platform: 'ios',
        label: 'This iPhone',
        startedAt: '2026-10-01T09:00:00.000Z',
      },
    }
    const runB = {
      runId: 'run-b',
      groupId: 'g2',
      owner: {
        ...runA.owner,
        startedAt: '2026-10-01T10:00:00.000Z',
      },
    }
    const refB = {
      runId: 'run-b',
      groupId: 'g2',
      ownerDeviceId: 'device-1',
      startedAt: runB.owner.startedAt,
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [groupA, groupB] },
        executingGroupId: 'g1',
        executionOwner: runA.owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
      executionOnData?.({
        exists: true,
        revision: 2,
        activeRuns: [runA, runB],
        active: runA,
        endFacts: [],
      })
    })

    act(() => {
      v.current.setExecutionAlarmDelivery('device-1', 'alarmkit', refB)
    })
    expect(
      v.current.executionRuns.find((run) => run.runId === 'run-a')?.owner
        .alarmDelivery,
    ).toBeUndefined()
    expect(
      v.current.executionRuns.find((run) => run.runId === 'run-b')?.owner
        .alarmDelivery,
    ).toBe('alarmkit')

    act(() => {
      const outcome = v.current.transferExecutionOwner(
        { deviceId: 'device-2', platform: 'web', label: 'Browser' },
        refB,
      )
      expect(outcome).toBe('queued')
    })
    expect(v.current.executionTransfersPending).toEqual([
      expect.objectContaining({ runId: 'run-b' }),
    ])
    await flushPush()

    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(transitions.some((transition) =>
      transition.type === 'owner-patch' &&
      transition.target?.runId === 'run-b'
    )).toBe(true)
    expect(transitions.some((transition) =>
      transition.type === 'transfer-owner' &&
      transition.target?.runId === 'run-b'
    )).toBe(true)
  })

  it('keeps a pending end suppressing a stale mirrored start until the transition commits', async () => {
    vi.useFakeTimers()
    vi.mocked(commitExecutionTransition).mockRejectedValueOnce(
      new Error('offline'),
    )
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
      })
    })
    expect(v.current.executingGroupId).toBe('g1')

    act(() => {
      v.current.clearExecution()
    })
    await act(async () => {
      vi.advanceTimersByTime(0)
      await Promise.resolve()
    })

    expect(v.current.executingGroupId).toBeNull()
    const rawOutbox = globalThis.localStorage.getItem(
      'time-block:execution-outbox:v1',
    )
    expect(rawOutbox).toBeTruthy()
    expect(JSON.parse(rawOutbox!)).toEqual([
      expect.objectContaining({
        type: 'end',
        target: expect.objectContaining({ groupId: 'g1' }),
      }),
    ])

    // Even if the legacy mirror still contains the interrupted start, the
    // pending exact end wins locally instead of visibly resurrecting it.
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
      })
    })
    expect(v.current.executingGroupId).toBeNull()
  })
  it('suppresses a stale active run when the authoritative fragment already has its end fact', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const staleRun = {
      runId: 'run-ended',
      groupId: 'g1',
      owner,
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: staleRun,
      endFacts: [
        {
          runId: 'run-ended',
          groupId: 'g1',
          ownerDeviceId: owner.deviceId,
          startedAt: owner.startedAt,
          endedAt: '2026-10-01T10:00:00.000Z',
        },
      ],
    }
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-ended',
        executionMirrorRevision: 2,
      })
    })

    await act(async () => {
      executionOnData?.(executionRemoteState)
    })
    expect(v.current.executingGroupId).toBeNull()
    const calls = vi.mocked(commitExecutionTransition).mock.calls
    expect(calls.some((call) =>
      call[1].type === 'end' &&
      call[1].target?.runId === 'run-ended'
    )).toBe(true)
  })

  it('bases a new start on the first authoritative execution revision', async () => {
    vi.useFakeTimers()
    executionRemoteState = {
      exists: true,
      revision: 4,
      active: null,
      endFacts: [],
    }
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
      })
    })

    act(() => {
      v.current.setExecution('g1', owner)
    })
    await flushPush()

    expect(vi.mocked(commitExecutionTransition).mock.calls[0][1]).toMatchObject({
      type: 'start',
      baseRevision: 4,
    })
  })

  it('rebases a second start queued while the first start commit is in flight', async () => {
    vi.useFakeTimers()
    const v = view()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })] },
      })
    })

    const defaultImplementation = vi.mocked(commitExecutionTransition).getMockImplementation()
    let releaseFirstCommit!: () => void
    const firstCommitGate = new Promise<void>((resolve) => {
      releaseFirstCommit = resolve
    })
    vi.mocked(commitExecutionTransition).mockImplementationOnce(
      async (uid, transition) => {
        await firstCommitGate
        return defaultImplementation!(uid, transition)
      },
    )

    act(() => {
      v.current.setExecution('g1', owner)
    })
    act(() => {
      v.current.setExecution('g2', owner)
    })
    expect(vi.mocked(commitExecutionTransition)).toHaveBeenCalledTimes(1)

    releaseFirstCommit()
    await flushPush()

    const starts = vi.mocked(commitExecutionTransition).mock.calls
      .map((call) => call[1])
      .filter((transition) => transition.type === 'start')
    expect(starts).toHaveLength(2)
    expect(starts[0]).toMatchObject({ baseRevision: 0 })
    expect(starts[1]).toMatchObject({ baseRevision: 1 })
    expect(v.current.executionRuns).toHaveLength(2)
    expect(
      JSON.parse(
        globalThis.localStorage.getItem('time-block:execution-outbox:v1') ?? '[]',
      ),
    ).toEqual([])
  })

  it('imports a legacy mirror end into the authoritative transition log', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: { runId: 'run-a', groupId: 'g1', owner },
      endFacts: [],
    }
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
    })
    expect(v.current.executingGroupId).toBe('g1')

    // An old client knows only the mirror: it clears executingGroupId but
    // leaves executionMirrorRevision untouched. That same revision with
    // diverging contents is the legacy-write signal.
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: null,
        executionMirrorRevision: 2,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(
      transitions.some(
        (transition) =>
          transition.type === 'end' && transition.target?.runId === 'run-a',
      ),
    ).toBe(true)
    expect(v.current.executingGroupId).toBeNull()
  })

  it('preserves additional concurrent runs when importing a legacy mirror end', async () => {
    vi.useFakeTimers()
    const ownerA = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const ownerB = {
      ...ownerA,
      startedAt: '2026-10-01T10:00:00.000Z',
    }
    const runA = { runId: 'run-a', groupId: 'g1', owner: ownerA }
    const runB = { runId: 'run-b', groupId: 'g2', owner: ownerB }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: runA,
      activeRuns: [runA, runB],
      endFacts: [],
      mirrorWriteId: 'write-1',
    }
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: 'g1',
        executionOwner: ownerA,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
        executionMirrorWriteId: 'write-1',
      })
    })
    expect(v.current.executionRuns.map((run) => run.runId)).toEqual([
      'run-a',
      'run-b',
    ])

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: null,
        executionMirrorRevision: 3,
        executionMirrorWriteId: 'write-1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(
      transitions.some(
        (transition) =>
          transition.type === 'end' && transition.target?.runId === 'run-a',
      ),
    ).toBe(true)
    expect(v.current.executionRuns.map((run) => run.runId)).toEqual(['run-b'])
  })

  it('imports owner controls changed by a legacy mirror write', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: { runId: 'run-a', groupId: 'g1', owner },
      endFacts: [],
      mirrorWriteId: 'write-1',
    }
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
        executionMirrorWriteId: 'write-1',
      })
    })

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: {
          ...owner,
          disabledAlarmKeys: ['alarm-1'],
          muteAllForRun: true,
        },
        executionRunId: 'run-a',
        executionMirrorRevision: 3,
        executionMirrorWriteId: 'write-1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(
      transitions.some(
        (transition) =>
          transition.type === 'owner-patch' &&
          transition.target?.runId === 'run-a' &&
          transition.patch?.muteAllForRun === true &&
          JSON.stringify(transition.patch?.disabledAlarmKeys) ===
            JSON.stringify(['alarm-1']),
      ),
    ).toBe(true)
    expect(v.current.executionRuns[0]?.owner).toMatchObject({
      disabledAlarmKeys: ['alarm-1'],
      muteAllForRun: true,
    })
  })

  it('imports an ownership transfer changed by a legacy mirror write', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: { runId: 'run-a', groupId: 'g1', owner },
      endFacts: [],
      mirrorWriteId: 'write-1',
    }
    view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
        executionMirrorWriteId: 'write-1',
      })
    })

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: {
          ...owner,
          deviceId: 'device-2',
          label: 'Other iPhone',
          generation: 1,
        },
        executionRunId: 'run-a',
        executionMirrorRevision: 3,
        executionMirrorWriteId: 'write-1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const transfers = vi.mocked(commitExecutionTransition).mock.calls
      .map((call) => call[1])
      .filter((transition) => transition.type === 'transfer-owner')
    expect(transfers).toEqual([
      expect.objectContaining({
        target: expect.objectContaining({ runId: 'run-a' }),
        owner: expect.objectContaining({ deviceId: 'device-2' }),
        baseGeneration: 0,
      }),
    ])
  })

  it('preserves a valid legacy-generated run id when importing a mirror replacement', async () => {
    vi.useFakeTimers()
    const ownerA = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const ownerC = {
      ...ownerA,
      startedAt: '2026-10-01T10:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: { runId: 'run-a', groupId: 'g1', owner: ownerA },
      endFacts: [],
      mirrorWriteId: 'write-1',
    }
    view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: 'g1',
        executionOwner: ownerA,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
        executionMirrorWriteId: 'write-1',
      })
    })

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: 'g2',
        executionOwner: ownerC,
        executionRunId: 'run-c-legacy',
        executionMirrorRevision: 3,
        executionMirrorWriteId: 'write-1',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const starts = vi.mocked(commitExecutionTransition).mock.calls
      .map((call) => call[1])
      .filter((transition) => transition.type === 'start')
    expect(starts.at(-1)).toMatchObject({
      run: { runId: 'run-c-legacy', groupId: 'g2' },
      endTarget: { runId: 'run-a', groupId: 'g1' },
    })
  })

  it('derives a fresh legacy run id when importing a mirror replacement', async () => {
    vi.useFakeTimers()
    const ownerA = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    const ownerB = {
      ...ownerA,
      startedAt: '2026-10-01T10:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 2,
      active: { runId: 'run-a', groupId: 'g1', owner: ownerA },
      endFacts: [],
    }
    view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: 'g1',
        executionOwner: ownerA,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
    })

    // Old clients do not know executionRunId, so a legacy replacement can
    // accidentally leave run-a beside run-B's owner metadata. The imported
    // transition must derive B's identity from its owner triple instead of
    // reusing the stale id (which would make it look like ended run A).
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        plan: {
          groups: [createBlockGroup({ id: 'g1' }), createBlockGroup({ id: 'g2' })],
        },
        executingGroupId: 'g2',
        executionOwner: ownerB,
        executionRunId: 'run-a',
        executionMirrorRevision: 2,
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    const starts = vi.mocked(commitExecutionTransition).mock.calls
      .map((call) => call[1])
      .filter((transition) => transition.type === 'start')
    const expectedLegacyId = `legacy:g2:device-1:${Date.parse(ownerB.startedAt)}`
    expect(starts.at(-1)).toMatchObject({
      run: { runId: expectedLegacyId, groupId: 'g2' },
      endTarget: { runId: 'run-a', groupId: 'g1' },
    })
  })

  it('does not import a merely out-of-order mirror snapshot as a legacy write', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 1,
      active: { runId: 'run-a', groupId: 'g1', owner },
      endFacts: [],
    }
    view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-a',
        executionMirrorRevision: 1,
      })
    })

    // A new revision-2 end can arrive on the fragment listener before the
    // atomically-written mirror listener. The old revision-1 mirror must not
    // be mistaken for an old client's independent write.
    await act(async () => {
      executionOnData?.({
        exists: true,
        revision: 2,
        active: null,
        endFacts: [
          {
            runId: 'run-a',
            groupId: 'g1',
            ownerDeviceId: owner.deviceId,
            startedAt: owner.startedAt,
            endedAt: '2026-10-01T10:00:00.000Z',
          },
        ],
      })
      await Promise.resolve()
    })

    expect(vi.mocked(commitExecutionTransition)).not.toHaveBeenCalled()
    expect(
      globalThis.localStorage.getItem('time-block:execution-outbox:v1'),
    ).toBeNull()
  })

  it('does not suppress a newer same-group run with an older run end fact', async () => {
    vi.useFakeTimers()
    const owner = {
      deviceId: 'device-1',
      platform: 'ios' as const,
      label: 'This iPhone',
      startedAt: '2026-10-01T10:00:00.000Z',
    }
    executionRemoteState = {
      exists: true,
      revision: 3,
      active: { runId: 'run-new', groupId: 'g1', owner },
      endFacts: [
        {
          runId: 'run-old',
          groupId: 'g1',
          ownerDeviceId: owner.deviceId,
          startedAt: '2026-10-01T09:00:00.000Z',
          endedAt: '2026-10-01T09:30:00.000Z',
        },
      ],
    }
    const v = view()
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [createBlockGroup({ id: 'g1' })] },
        executingGroupId: 'g1',
        executionOwner: owner,
        executionRunId: 'run-new',
        executionMirrorRevision: 3,
      })
    })

    await act(async () => {
      executionOnData?.(executionRemoteState)
    })
    expect(v.current.executingGroupId).toBe('g1')
    expect(v.current.executionRunId).toBe('run-new')
  })
})

function hashesFor(fields: Record<string, unknown>): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const [key, value] of Object.entries(fields)) {
    hashes[key] = canonicalSerialize(value)
  }
  return hashes
}

describe('ownership transfer', () => {
  const ownerA = {
    deviceId: 'device-1',
    platform: 'ios' as const,
    label: 'Owner iPhone',
    startedAt: '2026-10-01T09:00:00.000Z',
  }
  const transferTarget = {
    deviceId: 'device-2',
    platform: 'ios' as const,
    label: 'Target iPad',
  }

  async function startRun(
    v: ReturnType<typeof view>,
    owner: ExecutionOwner = ownerA,
  ) {
    const group = createBlockGroup({ id: 'g1' })
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: { groups: [group] },
      })
    })
    act(() => {
      v.current.setExecution('g1', owner)
    })
    await flushPush()
    vi.mocked(commitExecutionTransition).mockClear()
  }

  it('stamps web delivery owner patches with the current ownership epoch', async () => {
    vi.useFakeTimers()
    const v = view()
    const webOwner = {
      deviceId: 'web-device-1',
      platform: 'web' as const,
      label: 'Web browser',
      startedAt: '2026-10-01T09:00:00.000Z',
    }
    await startRun(v, webOwner)
    expect(v.current.executionOwner?.generation).toBe(1)

    act(() => {
      v.current.setExecutionAlarmDelivery('web-device-1', 'partial')
    })

    const stored = JSON.parse(
      globalThis.localStorage.getItem('time-block:execution-outbox:v1') ?? '[]',
    )
    expect(stored.at(-1)).toMatchObject({
      type: 'owner-patch',
      generation: 1,
      patch: {
        alarmDelivery: 'partial',
        deliveryUpdatedAt: expect.any(String),
      },
    })

    await flushPush()
    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(transitions.at(-1)).toMatchObject({
      type: 'owner-patch',
      generation: 1,
      patch: expect.objectContaining({ alarmDelivery: 'partial' }),
    })
  })

  it('enqueues the substrate transition with the ownership epoch, without projecting ownership', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)
    act(() => {
      v.current.setExecutionRunControls('device-1', ['g1:t1:alarm-1'], true)
    })
    await flushPush()
    vi.mocked(commitExecutionTransition).mockClear()

    let outcome: string | undefined
    act(() => {
      outcome = v.current.transferExecutionOwner(transferTarget)
    })

    expect(outcome).toBe('queued')
    // No optimistic ownership: the owner record still names the committed
    // owner, because a queued transfer must not authorize alarm side effects
    // on the target. The transfer only shows as display-only pending state.
    expect(v.current.executionOwner?.deviceId).toBe('device-1')
    expect(v.current.executionTransferPending).toEqual({
      runId: expect.any(String),
      owner: transferTarget,
    })

    const stored = JSON.parse(
      globalThis.localStorage.getItem('time-block:execution-outbox:v1') ?? '[]',
    )
    expect(stored.at(-1)).toMatchObject({
      type: 'transfer-owner',
      baseGeneration: 1,
      target: expect.objectContaining({
        groupId: 'g1',
        ownerDeviceId: 'device-1',
        startedAt: ownerA.startedAt,
      }),
      owner: transferTarget,
    })

    await flushPush()
    const transitions = vi.mocked(commitExecutionTransition).mock.calls.map(
      (call) => call[1],
    )
    expect(transitions.at(-1)).toMatchObject({
      type: 'transfer-owner',
      baseGeneration: 1,
      owner: transferTarget,
    })
  })

  it('does not arm the target while the transfer is queued offline', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)
    // The commit never lands — the offline case. Ownership must stay exactly
    // where the committed snapshot put it, indefinitely.
    executionCommitOffline = true

    act(() => {
      v.current.transferExecutionOwner(transferTarget)
    })
    await flushPush()

    expect(v.current.executionOwner?.deviceId).toBe('device-1')
    expect(v.current.executionTransferPending?.owner).toEqual(transferTarget)
    expect(
      JSON.parse(
        globalThis.localStorage.getItem('time-block:execution-outbox:v1') ??
          '[]',
      ).some((entry: { type: string }) => entry.type === 'transfer-owner'),
    ).toBe(true)
  })

  it('adopts the transferred owner only once the commit lands', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)
    act(() => {
      v.current.setExecutionRunControls('device-1', ['g1:t1:alarm-1'], true)
    })
    await flushPush()
    vi.mocked(commitExecutionTransition).mockClear()

    act(() => {
      v.current.transferExecutionOwner(transferTarget)
    })
    expect(v.current.executionOwner?.deviceId).toBe('device-1')
    await flushPush()

    // Committed: the synced owner now names the target, delivery reset to
    // unknown, run-only controls carried, original startedAt preserved —
    // and the pending state is gone.
    expect(v.current.executionOwner).toMatchObject({
      deviceId: 'device-2',
      platform: 'ios',
      label: 'Target iPad',
      startedAt: ownerA.startedAt,
      alarmDelivery: 'unknown',
    })
    expect(v.current.executionTransferPending).toBeNull()
    expect(v.current.executionOwner?.disabledAlarmKeys).toEqual([
      'g1:t1:alarm-1',
    ])
    expect(v.current.executionOwner?.muteAllForRun).toBe(true)
  })

  it('does not enqueue a duplicate transfer for the same run and target', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)
    executionCommitOffline = true

    act(() => {
      v.current.transferExecutionOwner(transferTarget)
      v.current.transferExecutionOwner(transferTarget)
    })

    const stored = JSON.parse(
      globalThis.localStorage.getItem('time-block:execution-outbox:v1') ?? '[]',
    )
    expect(
      stored.filter(
        (entry: { type: string }) => entry.type === 'transfer-owner',
      ),
    ).toHaveLength(1)
  })

  it('rejects invalid input and inapplicable state without writing', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)

    let sameDevice: string | undefined
    let invalid: string | undefined
    act(() => {
      sameDevice = v.current.transferExecutionOwner({
        deviceId: 'device-1',
        platform: 'ios',
        label: 'Owner iPhone',
      })
      invalid = v.current.transferExecutionOwner({
        deviceId: '',
        platform: 'ios',
        label: 'Broken',
      })
    })
    expect(sameDevice).toBe('already-owner')
    expect(invalid).toBe('invalid-owner')
    expect(
      globalThis.localStorage.getItem('time-block:execution-outbox:v1'),
    ).toBeNull()

    act(() => {
      v.current.clearExecution()
    })
    await flushPush()
    let noRun: string | undefined
    act(() => {
      noRun = v.current.transferExecutionOwner(transferTarget)
    })
    expect(noRun).toBe('no-run')
  })

  it('surfaces a conflict as a user-visible sync error', async () => {
    vi.useFakeTimers()
    const v = view()
    await startRun(v)
    vi.mocked(commitExecutionTransition).mockResolvedValueOnce({
      outcome: 'conflict',
      reason: 'execution-owner-conflict',
      state: {
        exists: true,
        revision: executionRemoteState.revision + 1,
        active: executionRemoteState.active,
        endFacts: executionRemoteState.endFacts,
      },
    } as never)

    act(() => {
      v.current.transferExecutionOwner(transferTarget)
    })
    await flushPush()

    expect(v.current.syncError).toContain(
      'ownership of this run changed on another device',
    )
    // The conflict never armed the target: ownership is unchanged and the
    // pending transfer cleared with its outbox entry.
    expect(v.current.executionOwner?.deviceId).toBe('device-1')
    expect(v.current.executionTransferPending).toBeNull()
  })
})

describe('clock-skewed remote content', () => {
  it('applies a peer edit whose updatedAt is behind what we last saw', async () => {
    // Device clocks are unsynchronized. `updatedAt` is stamped by the
    // writing device, so a genuine peer edit can arrive stamped behind our
    // last write. The document only changes when someone writes to it, so
    // a content change is always news: gating on the writer's clock would
    // drop the edit, adopt its hashes as the baseline (masking it from
    // then on), and overwrite it with our stale value on the next push.
    vi.useFakeTimers()
    const v = view()
    const content = { plan: { groups: [createBlockGroup({ id: 'g1' })] } }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
    })

    const peerContent = {
      plan: {
        groups: [
          createBlockGroup({ id: 'g1' }),
          createBlockGroup({ id: 'g-peer' }),
        ],
      },
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-09-01T00:00:00.000Z',
        ...peerContent,
        fieldHashes: hashesFor(peerContent),
      })
      await Promise.resolve()
    })

    expect(v.plan.groups.map((g) => g.id)).toEqual(['g1', 'g-peer'])
  })

  it('still skips a byte-identical echo stamped with an older updatedAt', async () => {
    vi.useFakeTimers()
    const v = view()
    const content = { plan: { groups: [createBlockGroup({ id: 'g1' })] } }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
    })

    // An unsynced local edit must survive content-identical re-deliveries.
    v.editPlan({
      groups: [{ ...createBlockGroup({ id: 'g1' }), name: 'Unsynced edit' }],
    } as never)
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-09-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
      await Promise.resolve()
    })

    expect((v.plan.groups[0] as { name?: string }).name).toBe('Unsynced edit')
  })
})

describe('execution mirror echo freshness', () => {

  it('keeps the current plan and blocks writes for an invalid remote plan', async () => {
    vi.useFakeTimers()
    const v = view()
    const localPlan = v.plan
    const invalidContent = { plan: { notGroups: true } }

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...invalidContent,
        fieldHashes: hashesFor(invalidContent),
      })
      await Promise.resolve()
    })

    expect(v.plan).toBe(localPlan)
    expect(v.current.loading).toBe(true)
    expect(v.current.status).toBe('error')
    expect(v.current.syncError).toContain('synced plan is invalid')

    await flushPush()
    expect(saveUserState).not.toHaveBeenCalled()
  })

  it('does not overwrite unsaved plan edits when an execution-mirror echo arrives', async () => {
    vi.useFakeTimers()
    const v = view()
    const initialPlan = { groups: [createBlockGroup({ id: 'g1' })] }
    const content = {
      plan: initialPlan,
      settings: { quickUndoSeconds: 8 },
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
    })

    // The user edits the plan locally; the debounced push has not fired.
    const edited = {
      groups: [
        { ...createBlockGroup({ id: 'g1' }), name: 'Edited locally' },
        createBlockGroup({ id: 'g2' }),
      ],
    }
    v.editPlan(edited as never)

    // An execution transaction commits elsewhere in the app: the mirror
    // write bumps updatedAt, so the echo looks "newer" — but its content
    // fields are byte-identical to what the doc already held.
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:05:00.000Z',
        ...content,
        executingGroupId: 'g1',
        executionOwner: {
          deviceId: 'device-1',
          platform: 'ios',
          label: 'This iPhone',
          startedAt: '2026-10-01T00:04:00.000Z',
        },
        executionRunId: 'run-x',
        executionMirrorRevision: 4,
        fieldHashes: hashesFor(content),
      })
      await Promise.resolve()
    })

    // The local edit survives — applying the echo would have reimposed the
    // stale synced plan over it.
    expect((v.plan.groups[0] as { name?: string }).name).toBe('Edited locally')
    expect(v.plan.groups).toHaveLength(2)
    // The mirror state was still absorbed: execution is visible.
    expect(v.current.executingGroupId).toBe('g1')
  })

  it('still applies the echo when real content changed alongside the mirror', async () => {
    vi.useFakeTimers()
    const v = view()
    const content = { plan: { groups: [createBlockGroup({ id: 'g1' })] } }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
    })
    v.editPlan({
      groups: [{ ...createBlockGroup({ id: 'g1' }), name: 'Edited locally' }],
    } as never)

    // Another device genuinely edited the plan — last-write-wins applies,
    // exactly as before the content gate existed.
    const remoteContent = {
      plan: {
        groups: [
          createBlockGroup({ id: 'g1' }),
          createBlockGroup({ id: 'g-remote' }),
        ],
      },
    }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:05:00.000Z',
        ...remoteContent,
        executingGroupId: null,
        executionMirrorRevision: 4,
        fieldHashes: hashesFor(remoteContent),
      })
      await Promise.resolve()
    })

    expect(v.plan.groups.map((g) => g.id)).toEqual(['g1', 'g-remote'])
  })

  it('does not reapply the echo of our own push when a mirror echo follows it', async () => {
    vi.useFakeTimers()
    const v = view()
    const content = { plan: { groups: [createBlockGroup({ id: 'g1' })] } }
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        ...content,
        fieldHashes: hashesFor(content),
      })
    })

    // Local edit → debounced push commits. The push records what remote
    // now holds, so a later mirror echo containing exactly that content is
    // not mistaken for a fresh remote edit.
    v.editPlan({
      groups: [{ ...createBlockGroup({ id: 'g1' }), name: 'Pushed edit' }],
    } as never)
    await flushPush()
    const write = vi.mocked(saveUserState).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >
    const pushedContent = { plan: write.plan }

    // A further local edit, still unsynced.
    v.editPlan({
      groups: [{ ...createBlockGroup({ id: 'g1' }), name: 'Unsynced edit' }],
    } as never)

    // Mirror echo: updatedAt is newer than our push, content identical to
    // what we pushed. Before the optimistic hash update this looked like a
    // content change (the doc previously held the pre-push plan).
    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:10:00.000Z',
        ...pushedContent,
        executingGroupId: 'g1',
        executionOwner: {
          deviceId: 'device-1',
          platform: 'ios',
          label: 'This iPhone',
          startedAt: '2026-10-01T00:09:00.000Z',
        },
        executionRunId: 'run-y',
        executionMirrorRevision: 5,
        fieldHashes: hashesFor(pushedContent),
      })
      await Promise.resolve()
    })

    expect((v.plan.groups[0] as { name?: string }).name).toBe('Unsynced edit')
  })
})

describe('local archive edits', () => {
  it('does not advance archive freshness when a write fails', async () => {
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(v, archiveWith(archivedPlan('initial')))
    vi.mocked(savePlanArchive).mockRejectedValueOnce(new Error('offline'))

    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('local')),
      )
    })
    await flushPush()
    const failedWrite = vi.mocked(savePlanArchive).mock.calls.at(-1)![1]

    act(() => {
      archiveOnData?.({
        updatedAt: failedWrite.updatedAt,
        planArchive: archiveWith(archivedPlan('remote')),
      })
    })

    expect(planIds(v.current.planArchive)).toEqual(['remote'])
  })

  it('applies updates against the just-loaded remote archive, not the last render', async () => {
    // Regression: archiving from Home awaited ensurePlanArchiveLoaded() and
    // then mutated the render-time (empty) archive, dropping every remotely
    // archived plan, and the merged result was never pushed.
    vi.useFakeTimers()
    const v = view()

    await act(async () => {
      const loading = v.current.ensurePlanArchiveLoaded()
      archiveOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        planArchive: archiveWith(archivedPlan('a'), archivedPlan('b')),
      })
      // The post-await archive mutation runs in the same tick — before React
      // flushes the remote snapshot's render.
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('new')),
      )
      await loading
    })

    expect(planIds(v.current.planArchive)).toEqual(['a', 'b', 'new'])

    await flushPush()
    const pushed = pushedArchives().at(-1)!
    expect(planIds(pushed)).toEqual(['a', 'b', 'new'])
  })

  it('accumulates rapid consecutive updates without dropping any', async () => {
    const v = view()
    await loadRemoteArchive(v, archiveWith(archivedPlan('a')))

    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('b')),
      )
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('c')),
      )
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('d')),
      )
    })

    expect(planIds(v.current.planArchive)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('allows a destructive update to push the shrunk archive', async () => {
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(
      v,
      archiveWith(archivedPlan('a'), archivedPlan('b')),
    )
    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('new')),
      )
    })
    await flushPush()
    expect(planIds(pushedArchives().at(-1)!)).toEqual(['a', 'b', 'new'])

    // Undo of the archive: explicitly destructive, so the shrink must write.
    act(() => {
      v.current.replacePlanArchive(
        (current) => removeArchivedPlan(current, 'new').archive,
        { allowDestructive: true },
      )
    })
    await flushPush()

    expect(planIds(v.current.planArchive)).toEqual(['a', 'b'])
    expect(planIds(pushedArchives().at(-1)!)).toEqual(['a', 'b'])
  })

  it('rejects a non-destructive shrink even when the archive was already loaded', async () => {
    const v = view()
    await loadRemoteArchive(
      v,
      archiveWith(archivedPlan('a'), archivedPlan('b')),
    )
    const before = v.current.planArchive

    act(() => {
      v.current.replacePlanArchive(archiveWith(archivedPlan('a')))
    })

    expect(v.current.planArchive).toBe(before)
    expect(archivedPlanCount(v.current.planArchive)).toBe(2)
  })
})

describe('archive sync safety', () => {
  it('does not write an empty archive when the remote fragment is absent', async () => {
    // Opening the archive (or archiving) on a doc-less account must not push
    // an empty default over a fragment another device may have just written.
    vi.useFakeTimers()
    const v = view()
    await act(async () => {
      const loading = v.current.ensurePlanArchiveLoaded()
      archiveOnData?.(null)
      await loading
    })
    await flushPush()
    expect(savePlanArchive).not.toHaveBeenCalled()

    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('first')),
      )
    })
    await flushPush()
    expect(planIds(pushedArchives().at(-1)!)).toEqual(['first'])
  })

  it('migrates a legacy inline archive to the fragment without losing plans', async () => {
    const v = view()
    const legacy = archiveWith(archivedPlan('old-1'), archivedPlan('old-2'))

    await act(async () => {
      userStateOnData?.({
        updatedAt: '2026-10-01T00:00:00.000Z',
        plan: defaultPlan(),
        legacyPlanArchive: legacy,
      })
    })
    await act(async () => {
      const loading = v.current.ensurePlanArchiveLoaded()
      archiveOnData?.(null)
      await loading
    })

    expect(planIds(v.current.planArchive)).toEqual(['old-1', 'old-2'])
    expect(pushedArchives().at(-1)!.folders.flatMap((f) => f.plans).map((p) => p.id).sort()).toEqual([
      'old-1',
      'old-2',
    ])
  })

  it('never writes to the archive after reset (sign-out)', async () => {
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(
      v,
      archiveWith(archivedPlan('a'), archivedPlan('b')),
    )
    const calls = pushedArchives().length

    act(() => {
      v.current.reset()
    })
    await flushPush()

    expect(archivedPlanCount(v.current.planArchive)).toBe(0)
    expect(pushedArchives()).toHaveLength(calls)
  })

  it('keeps every known plan through the reported archive → folder → move flow', async () => {
    // Mirrors the bug report: two older archived plans, then a few new
    // archives are created and moved into a named folder. No push may ever
    // drop the pre-existing plans.
    vi.useFakeTimers()
    const v = view()
    await loadRemoteArchive(
      v,
      archiveWith(archivedPlan('old-1'), archivedPlan('old-2')),
    )

    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('p1')),
      )
    })
    await flushPush()
    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchivedPlan(current, archivedPlan('p2')),
      )
    })
    await flushPush()
    act(() => {
      v.current.replacePlanArchive((current) =>
        addArchiveFolder(current, 'Phoebe'),
      )
    })
    await flushPush()

    const folderId = v.current.planArchive.folders.find(
      (f) => f.name === 'Phoebe',
    )!.id
    act(() => {
      v.current.replacePlanArchive((current) =>
        moveArchivedPlanToFolder(current, 'p1', folderId),
      )
      v.current.replacePlanArchive((current) =>
        moveArchivedPlanToFolder(current, 'p2', folderId),
      )
    })
    await flushPush()

    // Every payload ever pushed still contains the two pre-existing plans.
    for (const pushed of pushedArchives()) {
      expect(planIds(pushed)).toEqual(
        expect.arrayContaining(['old-1', 'old-2']),
      )
    }
    const final = v.current.planArchive
    expect(planIds(final)).toEqual(['old-1', 'old-2', 'p1', 'p2'])
    const phoebe = final.folders.find((f) => f.name === 'Phoebe')!
    expect(phoebe.plans.map((p) => p.id)).toEqual(['p1', 'p2'])
  })
})
