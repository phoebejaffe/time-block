import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { RunSnapshot } from '../hooks/useRunSnapshot'
import type { BlockGroup, ResolvedTask, Task } from '../lib/tasks'
import { RunTray, RunTraySegments } from './RunTray'

const START = new Date('2026-01-01T09:00:00')

function atMinute(minute: number): Date {
  return new Date(START.getTime() + minute * 60_000)
}

function resolved(task: Task, startMinute: number): ResolvedTask {
  return {
    ...task,
    start: atMinute(startMinute),
    end: atMinute(startMinute + task.durationMinutes),
  }
}

describe('RunTray compact agenda', () => {
  it('capitalizes Up next before the first block begins', () => {
    const group: BlockGroup = {
      id: 'group',
      tasks: [{ id: 'task', title: 'First', durationMinutes: 30 }],
      anchor: {
        kind: 'start',
        at: new Date(Date.now() + 10 * 60_000).toISOString(),
      },
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => {
        root.render(<RunTray group={group} onOpen={() => {}} />)
      })

      expect(container.querySelector('.run-tray-title')?.textContent).toBe(
        'Up next · First',
      )
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('shows only the next upcoming block and no delayed action', () => {
    const start = new Date(Date.now() - 10 * 60_000)
    const tasks: Task[] = ['Current', 'Next', 'Hidden one', 'Hidden two'].map(
      (title, index) => ({
        id: `task-${index}`,
        title,
        durationMinutes: 30,
      }),
    )
    const group: BlockGroup = {
      id: 'group',
      tasks,
      anchor: { kind: 'start', at: start.toISOString() },
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => {
        root.render(<RunTray group={group} onOpen={() => {}} />)
      })

      const upcomingRows = container.querySelectorAll(
        '.run-tray-queue .run-tray-queue-row',
      )
      expect(upcomingRows).toHaveLength(1)
      expect(upcomingRows[0]!.textContent).toContain('Next')
      expect(container.textContent).not.toContain('Hidden one')
      expect(container.textContent).not.toContain('Hidden two')
      expect(container.textContent).not.toContain("I'm delayed")
      expect(container.textContent).not.toContain('I’m delayed')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})

describe('RunTraySegments alarm overlay', () => {
  it('positions alarms by fire time across the bar instead of clipping them inside their block', () => {
    const first: Task = {
      id: 'first',
      title: 'First',
      durationMinutes: 30,
    }
    const second: Task = {
      id: 'second',
      title: 'Second',
      durationMinutes: 30,
      alarms: [{ id: 'alarm', pin: 'start', offsetMinutes: -5 }],
    }
    const group: BlockGroup = {
      id: 'group',
      tasks: [first, second],
      anchor: { kind: 'start', at: START.toISOString() },
    }
    const active = [resolved(first, 0), resolved(second, 30)]
    const run: RunSnapshot = {
      active,
      current: active[0]!,
      next: active[1]!,
      live: true,
      finished: false,
      doneCount: 0,
      msLeft: 15 * 60_000,
      progress: 0.5,
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      act(() => {
        root.render(
          <RunTraySegments
            group={group}
            run={run}
            nowMs={atMinute(15).getTime()}
          />,
        )
      })

      expect(container.querySelector('.run-tray-seg .run-tray-seg-tick')).toBeNull()
      const ticks = container.querySelectorAll(
        '.run-tray-seg-alarms > .run-tray-seg-tick',
      )
      expect(ticks).toHaveLength(1)
      /* The alarm belongs to the second block but fires five minutes before
         it starts, inside the first block's share of the whole-run scale. */
      expect(ticks[0]!.getAttribute('style')).toContain('left: calc(41.666')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
})
