import { describe, expect, it, vi } from 'vitest'
import { selectDelay5TargetId } from './iosAlarms'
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
