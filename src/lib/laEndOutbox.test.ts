import { beforeEach, describe, expect, it } from 'vitest'
import {
  addPendingLiveActivityEnd,
  clearActiveLiveActivityRun,
  loadActiveLiveActivityRun,
  loadPendingLiveActivityEnds,
  pendingLiveActivityEndsForUid,
  incrementPendingLiveActivityEndAttempt,
  removePendingLiveActivityEnd,
  saveActiveLiveActivityRun,
} from './laEndOutbox'

describe('Live Activity end outbox', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('deduplicates run-scoped ends even when later attempts learn the activity id', () => {
    addPendingLiveActivityEnd({ runId: 'run-1' }, 'u1')
    addPendingLiveActivityEnd({ runId: 'run-1', activityId: 'activity-1' }, 'u1')

    // Replacement is intentional: the run identity is the durable scope and
    // the newer entry carries the most specific known activity id.
    expect(loadPendingLiveActivityEnds()).toEqual([
      expect.objectContaining({ runId: 'run-1', activityId: 'activity-1' }),
    ])
  })

  it('keeps activity-scoped predecessor retirements distinct from run ends', () => {
    addPendingLiveActivityEnd({ activityId: 'activity-1' }, 'u1')
    addPendingLiveActivityEnd({ runId: 'run-1', activityId: 'activity-1' }, 'u1')

    expect(loadPendingLiveActivityEnds()).toHaveLength(2)
  })

  it('removes only the exact durable scope that succeeded', () => {
    addPendingLiveActivityEnd({ activityId: 'activity-1' }, 'u1')
    addPendingLiveActivityEnd({ runId: 'run-1', activityId: 'activity-1' }, 'u1')
    removePendingLiveActivityEnd({ runId: 'run-1' })

    expect(loadPendingLiveActivityEnds()).toEqual([
      expect.objectContaining({ activityId: 'activity-1' }),
    ])
    expect(loadPendingLiveActivityEnds()[0].runId).toBeUndefined()
  })

  it('keeps cleanup-only and terminal legacy activity ends distinct', () => {
    addPendingLiveActivityEnd({ activityId: 'activity-1' }, 'u1')
    addPendingLiveActivityEnd({ activityId: 'activity-1', activityOnly: true }, 'u1')

    const ends = loadPendingLiveActivityEnds()
    expect(ends).toHaveLength(2)
    removePendingLiveActivityEnd({ activityId: 'activity-1', activityOnly: true })
    expect(loadPendingLiveActivityEnds()).toEqual([
      expect.objectContaining({ activityId: 'activity-1' }),
    ])
    expect(loadPendingLiveActivityEnds()[0].activityOnly).toBeUndefined()
  })

  it('persists durable non-acceptance attempt counts', () => {
    const target = { activityId: 'activity-1' }
    addPendingLiveActivityEnd(target, 'u1')

    expect(incrementPendingLiveActivityEndAttempt(target)).toBe(1)
    expect(incrementPendingLiveActivityEndAttempt(target)).toBe(2)
    expect(loadPendingLiveActivityEnds()[0].attempts).toBe(2)
  })

  it('scopes pending ends to the account that queued them', () => {
    addPendingLiveActivityEnd({ runId: 'run-a' }, 'user-a')
    addPendingLiveActivityEnd({ runId: 'run-b' }, 'user-b')

    expect(pendingLiveActivityEndsForUid('user-a')).toEqual([
      expect.objectContaining({ runId: 'run-a' }),
    ])
    expect(pendingLiveActivityEndsForUid('user-b')).toEqual([
      expect.objectContaining({ runId: 'run-b' }),
    ])
    // Signed out, nothing replays — entries wait for their own account.
    expect(pendingLiveActivityEndsForUid(null)).toEqual([])
    expect(pendingLiveActivityEndsForUid(undefined)).toEqual([])
    // Foreign entries stay dormant rather than being dropped.
    expect(loadPendingLiveActivityEnds()).toHaveLength(2)
  })

  it('drops entries that carry no account stamp', () => {
    globalThis.localStorage.setItem(
      'time-block:la-end-outbox:v1',
      JSON.stringify([{ activityId: 'activity-1', createdAt: '' }]),
    )
    expect(loadPendingLiveActivityEnds()).toEqual([])
  })

  it('preserves the current run association across activity rotation', () => {
    saveActiveLiveActivityRun('run-1', 'activity-1')
    saveActiveLiveActivityRun('run-1')
    expect(loadActiveLiveActivityRun()).toMatchObject({
      runId: 'run-1',
      activityId: 'activity-1',
    })

    saveActiveLiveActivityRun('run-2', 'activity-2')
    expect(loadActiveLiveActivityRun()).toMatchObject({
      runId: 'run-2',
      activityId: 'activity-2',
    })

    clearActiveLiveActivityRun('run-1')
    expect(loadActiveLiveActivityRun()?.runId).toBe('run-2')
    clearActiveLiveActivityRun('run-2')
    expect(loadActiveLiveActivityRun()).toBeNull()
  })

  it('keeps concurrent run associations independent', () => {
    saveActiveLiveActivityRun('run-1', 'activity-1')
    saveActiveLiveActivityRun('run-2', 'activity-2')

    expect(loadActiveLiveActivityRun('run-1')).toMatchObject({
      runId: 'run-1',
      activityId: 'activity-1',
    })
    expect(loadActiveLiveActivityRun('run-2')).toMatchObject({
      runId: 'run-2',
      activityId: 'activity-2',
    })

    saveActiveLiveActivityRun('run-1', 'activity-1b')
    expect(loadActiveLiveActivityRun('run-1')?.activityId).toBe('activity-1b')
    expect(loadActiveLiveActivityRun('run-2')?.activityId).toBe('activity-2')

    clearActiveLiveActivityRun('run-1')
    expect(loadActiveLiveActivityRun('run-1')).toBeNull()
    expect(loadActiveLiveActivityRun('run-2')?.activityId).toBe('activity-2')
  })
})
