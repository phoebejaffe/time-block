import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { RunAlarmsPeek } from './RunAlarmsPeek'

function alarm(key: string, fireAt: number): RunAlarmView {
  return {
    key,
    groupId: 'group',
    taskId: 'task',
    alarmId: key,
    fireAt,
    taskTitle: 'Block',
    name: '',
    alertTitle: 'Block',
    alertBody: '',
    effectiveSoundId: '',
    timingLabel: 'at start',
  }
}

function controller({
  allAlarms,
  upcomingAlarms,
}: {
  allAlarms: RunAlarmView[]
  upcomingAlarms: RunAlarmView[]
}): RunAlarmsController {
  return {
    isOwner: true,
    ownershipState: 'owner',
    delivery: 'alarmkit',
    capabilities: null,
    schedulingWarning: null,
    upcomingAlarms,
    enabledUpcomingAlarms: upcomingAlarms,
    allAlarms,
    enabledAllAlarms: allAlarms,
    disabledAlarmKeys: [],
    armRun: () => {},
    setDisabledForRun: () => {},
    setMutedForRun: () => {},
    cancelNow: () => {},
  }
}

function renderPeek(runAlarms: RunAlarmsController) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(
      <RunAlarmsPeek
        runAlarms={runAlarms}
        executionOwner={null}
        clockFormat="12h"
      />,
    )
  })
  return {
    container,
    cleanup() {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}

describe('RunAlarmsPeek visibility', () => {
  it('hides the collapsed bar when every alarm is already past', () => {
    const past = alarm('past', Date.now() - 60_000)
    const { container, cleanup } = renderPeek(
      controller({ allAlarms: [past], upcomingAlarms: [] }),
    )
    try {
      expect(container.textContent).not.toContain('0 alarms set')
      expect(container.querySelector('.run-alarms-peek')).toBeNull()
    } finally {
      cleanup()
    }
  })

  it('keeps a post-deadline alarm visible with its suppression reason', () => {
    const future = alarm('future', Date.now() + 60_000)
    const suppressed: RunAlarmView = {
      ...alarm('suppressed', Date.now() + 120_000),
      suppressedReason: 'after-auto-end',
    }
    const { container, cleanup } = renderPeek(
      controller({
        allAlarms: [future, suppressed],
        upcomingAlarms: [future, suppressed],
      }),
    )
    try {
      expect(container.textContent).toContain(
        "1 won’t ring — auto-end first",
      )

      const expand = container.querySelector<HTMLButtonElement>(
        'button[aria-expanded="false"]',
      )
      expect(expand).not.toBeNull()
      act(() => {
        expand?.click()
      })
      expect(container.textContent).toContain("Won’t ring — auto-end first")
      const unavailable = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Alarm unavailable because auto-end happens first"]',
      )
      expect(unavailable).not.toBeNull()
      expect(unavailable?.disabled).toBe(true)
    } finally {
      cleanup()
    }
  })

  it('shows the collapsed bar while upcoming alarms remain', () => {
    const future = alarm('future', Date.now() + 60_000)
    const { container, cleanup } = renderPeek(
      controller({ allAlarms: [future], upcomingAlarms: [future] }),
    )
    try {
      expect(container.textContent).toContain('1 alarm set:')
      expect(container.querySelector('.run-alarms-peek')).not.toBeNull()
    } finally {
      cleanup()
    }
  })
})
