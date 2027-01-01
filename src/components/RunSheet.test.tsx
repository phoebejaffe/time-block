import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { RunAlarmView } from '../lib/iosAlarms'
import type { BlockGroup } from '../lib/tasks'
import { RunSheetContent } from './RunSheet'

describe('RunSheetContent', () => {
  it('closes from the X beside the plan time range', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            onClose={onClose}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const close = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close run details"]',
      )
      expect(close).not.toBeNull()
      expect(
        close?.previousElementSibling?.classList.contains(
          'run-sheet-plan-meta',
        ),
      ).toBe(true)

      act(() => {
        close?.click()
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('shows an explicit plan-start countdown before the first block begins', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: Array.from({ length: 5 }, (_, index) => ({
        id: `task-${index + 1}`,
        title: `Block ${index + 1}`,
        durationMinutes: 15,
      })),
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
        root.render(
          <RunSheetContent
            group={group}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const currentRow = container.querySelector('.run-sheet-summary-current')
      expect(
        currentRow?.querySelector('.run-sheet-hero-title')?.textContent,
      ).toMatch(/^Plan starting in \d{2}:\d{2}$/)
      expect(
        currentRow?.querySelector('.run-sheet-summary-time')?.textContent?.trim(),
      ).toBe('')

      const rows = Array.from(
        container.querySelectorAll('.run-sheet-summary-row'),
      ).map((row) => row.textContent)
      expect(rows).toHaveLength(4)
      expect(rows[0]).toContain('Block 1')
      expect(rows[1]).toContain('Block 2')
      expect(rows[2]).toContain('Block 3')
      expect(rows[3]).toContain('Block 4')
      expect(container.textContent).not.toContain('Block 5')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('keeps the first block visible in summary mode before the plan starts', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: Array.from({ length: 5 }, (_, index) => ({
        id: `task-${index + 1}`,
        title: `Block ${index + 1}`,
        durationMinutes: 15,
      })),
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
        root.render(
          <RunSheetContent
            group={group}
            summary
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const currentRow = container.querySelector('.run-sheet-summary-current')
      expect(
        currentRow?.querySelector('.run-sheet-hero-title')?.textContent,
      ).toMatch(/^Plan starting in \d{2}:\d{2}$/)

      const rows = Array.from(
        container.querySelectorAll('.run-sheet-summary-row'),
      ).map((row) => row.textContent)
      expect(rows).toHaveLength(4)
      expect(rows[0]).toContain('Block 1')
      expect(rows[1]).toContain('Block 2')
      expect(rows[2]).toContain('Block 3')
      expect(rows[3]).toContain('Block 4')
      expect(container.textContent).not.toContain('Block 5')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it.each([
    { summary: false, expected: 'Your plan is complete!' },
    { summary: true, expected: 'Plan complete' },
  ])(
    'uses form-factor completion copy in the expanded sheet',
    ({ summary, expected }) => {
      const group: BlockGroup = {
        id: 'group',
        name: 'Morning plan',
        tasks: Array.from({ length: 3 }, (_, index) => ({
          id: `task-${index + 1}`,
          title: `Block ${index + 1}`,
          durationMinutes: 15,
        })),
        anchor: {
          kind: 'start',
          at: new Date(Date.now() - 50 * 60_000).toISOString(),
        },
      }
      const container = document.createElement('div')
      document.body.appendChild(container)
      const root = createRoot(container)

      try {
        act(() => {
          root.render(
            <RunSheetContent
              group={group}
              summary={summary}
              onClose={() => {}}
              onEnd={() => {}}
              onGotDelayed={() => {}}
            />,
          )
        })

        expect(
          container.querySelector('.run-sheet-summary-current .run-sheet-hero-title')
            ?.textContent,
        ).toBe(expected)
      } finally {
        act(() => {
          root.unmount()
        })
        container.remove()
      }
    },
  )

  it('summary mode shows two previous and four upcoming blocks without the full list', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: Array.from({ length: 7 }, (_, index) => ({
        id: `task-${index + 1}`,
        title: `Block ${index + 1}`,
        durationMinutes: 15,
      })),
      anchor: {
        kind: 'start',
        at: new Date(Date.now() - 40 * 60_000).toISOString(),
      },
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            summary
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      expect(container.querySelector('.run-sheet-list')).toBeNull()
      expect(container.textContent).not.toContain('of 7 complete')
      const currentRow = container.querySelector('.run-sheet-summary-current')
      expect(currentRow?.textContent).toContain('Block 3')
      expect(currentRow?.querySelector('.run-sheet-eyebrow')).toBeNull()
      expect(currentRow?.querySelector('.run-sheet-hero-meta')).toBeNull()
      expect(
        currentRow?.querySelector('.run-sheet-summary-time')?.textContent,
      ).toMatch(/\d{1,2}:\d{2}/)

      const rowElements = Array.from(
        container.querySelectorAll('.run-sheet-summary-row'),
      )
      const rows = rowElements.map((row) => row.textContent)
      expect(rows).toHaveLength(6)
      expect(rows[0]).toContain('Block 1')
      expect(rows[1]).toContain('Block 2')
      expect(rows[2]).toContain('Block 4')
      expect(rows[3]).toContain('Block 5')
      expect(rows[4]).toContain('Block 6')
      expect(rows[5]).toContain('Block 7')
      expect(
        rowElements.map((row) =>
          [1, 2, 3, 4].find((distance) =>
            row.classList.contains(`is-distance-${distance}`),
          ),
        ),
      ).toEqual([2, 1, 1, 2, 3, 4])
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('desktop uses a wider compact agenda without a block list', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: Array.from({ length: 9 }, (_, index) => ({
        id: `task-${index + 1}`,
        title: `Block ${index + 1}`,
        durationMinutes: 15,
      })),
      anchor: {
        kind: 'start',
        at: new Date(Date.now() - 40 * 60_000).toISOString(),
      },
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const hero = container.querySelector('.run-sheet-hero')
      expect(hero).not.toBeNull()
      expect(hero?.querySelector('.run-sheet-summary-current')?.textContent).toContain(
        'Block 3',
      )
      expect(hero?.querySelector('.run-sheet-eyebrow')).toBeNull()
      expect(hero?.querySelector('.run-sheet-hero-meta')).toBeNull()
      expect(container.textContent).not.toContain('of 9 complete')

      const rowElements = Array.from(
        hero?.querySelectorAll('.run-sheet-summary-row') ?? [],
      )
      const rows = rowElements.map((row) => row.textContent)
      expect(rows).toHaveLength(6)
      expect(rows[0]).toContain('Block 1')
      expect(rows[1]).toContain('Block 2')
      expect(rows[2]).toContain('Block 4')
      expect(rows[3]).toContain('Block 5')
      expect(rows[4]).toContain('Block 6')
      expect(rows[5]).toContain('Block 7')
      expect(
        rowElements.map((row) =>
          [1, 2, 3, 4].find((distance) =>
            row.classList.contains(`is-distance-${distance}`),
          ),
        ),
      ).toEqual([2, 1, 1, 2, 3, 4])
      expect(container.textContent).not.toContain('Block 8')
      expect(container.textContent).not.toContain('Block 9')

      expect(container.querySelector('.run-sheet-content')?.classList.contains('is-summary')).toBe(
        false,
      )
      expect(hero?.querySelector('.run-sheet-blocks')).toBeNull()
      expect(container.querySelector('.run-sheet-list')).toBeNull()
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('collapses when the top of the sheet is tapped', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            onClose={onClose}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const collapse = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Collapse run details"]',
      )
      expect(collapse).not.toBeNull()
      act(() => {
        collapse?.click()
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('shows post-deadline alarms as unavailable without mute controls', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const alarm: RunAlarmView = {
      key: 'group:task:alarm',
      groupId: 'group',
      taskId: 'task',
      alarmId: 'alarm',
      fireAt: Date.now() + 10 * 60_000,
      taskTitle: 'Focus',
      name: '',
      alertTitle: 'Focus',
      alertBody: '',
      effectiveSoundId: '',
      timingLabel: '5 min before',
      suppressedReason: 'after-auto-end',
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            alarms={[alarm]}
            alarmControls={{
              onSetAlarmDisabled: () => {},
              onSetAllAlarmsMuted: () => {},
            }}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      expect(container.textContent).toContain("Won’t ring — auto-end first")
      expect(
        container.querySelector('button[aria-label="Mute all alarms for this run"]'),
      ).toBeNull()
      const unavailable = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Focus alarm unavailable because auto-end happens first"]',
      )
      expect(unavailable).not.toBeNull()
      expect(unavailable?.disabled).toBe(true)
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('mutes all alarms or one alarm from the expanded sheet', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const alarm: RunAlarmView = {
      key: 'group:task:alarm',
      groupId: 'group',
      taskId: 'task',
      alarmId: 'alarm',
      fireAt: Date.now() + 10 * 60_000,
      taskTitle: 'Focus',
      name: '',
      alertTitle: 'Focus',
      alertBody: '',
      effectiveSoundId: '',
      timingLabel: '5 min before',
    }
    const onSetAlarmDisabled = vi.fn()
    const onSetAllAlarmsMuted = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            alarms={[alarm]}
            alarmControls={{
              onSetAlarmDisabled,
              onSetAllAlarmsMuted,
            }}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const muteAll = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Mute all alarms for this run"]',
      )
      const muteOne = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Mute Focus alarm for this run"]',
      )
      expect(muteAll).not.toBeNull()
      expect(muteOne).not.toBeNull()

      act(() => {
        muteAll?.click()
        muteOne?.click()
      })
      expect(onSetAllAlarmsMuted).toHaveBeenCalledWith(true)
      expect(onSetAlarmDisabled).toHaveBeenCalledWith('group:task:alarm', true)
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })
  it('shows an alarm icon beside the ownership notice when future alarms remain', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const alarm: RunAlarmView = {
      key: 'group:task:alarm',
      groupId: 'group',
      taskId: 'task',
      alarmId: 'alarm',
      fireAt: Date.now() + 10 * 60_000,
      taskTitle: 'Focus',
      name: '',
      alertTitle: 'Focus',
      alertBody: '',
      effectiveSoundId: '',
      timingLabel: '5 min before',
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            alarms={[alarm]}
            alarmNotice="Alarms are armed on the web browser, but this iPhone will be more reliable."
            moveAlarms={{
              label: 'Move alarms to this iPhone',
              busy: false,
              run: () => {},
            }}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      const notice = container.querySelector('.run-sheet-alarm-notice')
      expect(notice?.querySelector('svg')).not.toBeNull()
      expect(notice?.textContent).toContain('Alarms are armed on the web browser')
      expect(container.querySelector('.run-sheet-alarms-head')).toBeNull()
      expect(container.textContent).toContain('Move alarms to this iPhone')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

  it('hides ownership notice and transfer action when no future alarms remain', () => {
    const group: BlockGroup = {
      id: 'group',
      name: 'Morning plan',
      tasks: [{ id: 'task', title: 'Focus', durationMinutes: 30 }],
      anchor: { kind: 'start', at: new Date().toISOString() },
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)

    try {
      act(() => {
        root.render(
          <RunSheetContent
            group={group}
            alarms={[]}
            alarmNotice="Alarms are armed on the web browser, but this iPhone will be more reliable."
            moveAlarms={{
              label: 'Move alarms to this iPhone',
              busy: false,
              run: () => {},
            }}
            onClose={() => {}}
            onEnd={() => {}}
            onGotDelayed={() => {}}
          />,
        )
      })

      expect(container.querySelector('.run-sheet-alarms')).toBeNull()
      expect(container.textContent).not.toContain('Alarms are armed on the web browser')
      expect(container.textContent).not.toContain('Move alarms to this iPhone')
    } finally {
      act(() => {
        root.unmount()
      })
      container.remove()
    }
  })

})
