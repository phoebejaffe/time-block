import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import type { RunAlarmsController } from '../hooks/useRunAlarms'
import type { RunAlarmView } from '../lib/iosAlarms'
import { RunAlarmsPeek } from './RunAlarmsPeek'

const actEnvironment = globalThis as {
  IS_REACT_ACT_ENVIRONMENT?: boolean
}
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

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
