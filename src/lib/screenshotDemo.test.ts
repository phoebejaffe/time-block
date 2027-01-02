import { describe, expect, it } from 'vitest'
import {
  buildScreenshotDemoCalendarData,
  buildScreenshotDemoPlan,
  buildScreenshotDemoUserSeed,
  installScreenshotDemoClock,
  parseScreenshotDemoStep,
  resetScreenshotDemoConfigurationForTests,
  SCREENSHOT_DEMO_EDIT_TASK_ID,
  SCREENSHOT_DEMO_RUN_GROUP_ID,
} from './screenshotDemo'
import { resolveStack } from './tasks'

const BASE = new Date('2027-01-15T08:20:00')

describe('screenshot demo mode data', () => {
  it('accepts only known capture steps', () => {
    expect(parseScreenshotDemoStep('home')).toBe('home')
    expect(parseScreenshotDemoStep('edit')).toBe('edit')
    expect(parseScreenshotDemoStep('run')).toBe('run')
    expect(parseScreenshotDemoStep('library')).toBe('library')
    expect(parseScreenshotDemoStep('settings')).toBe('settings')
    expect(parseScreenshotDemoStep('bogus')).toBe('home')
    expect(parseScreenshotDemoStep(undefined)).toBe('home')
  })

  it('freezes empty Date construction and Date.now at the capture base time', () => {
    const base = new Date('2027-01-15T08:20:00')
    installScreenshotDemoClock(base)
    try {
      expect(Date.now()).toBe(base.getTime())
      expect(new Date().getTime()).toBe(base.getTime())
      expect(new Date('2027-01-15T10:00:00').getTime()).toBe(
        Date.parse('2027-01-15T10:00:00'),
      )
    } finally {
      resetScreenshotDemoConfigurationForTests()
    }
    expect(Date.now()).not.toBe(base.getTime())
  })

  it('builds a plan whose demo edit target resolves around the capture time', () => {
    const plan = buildScreenshotDemoPlan(BASE, 'edit')
    const group = plan.groups.find((candidate) => candidate.id === SCREENSHOT_DEMO_RUN_GROUP_ID)
    expect(group).toBeDefined()
    const resolved = resolveStack(group!.tasks, group!.anchor)
    const editTask = resolved.find((task) => task.id === SCREENSHOT_DEMO_EDIT_TASK_ID)
    expect(editTask).toBeDefined()
    expect(editTask!.start.getTime()).toBeLessThanOrEqual(BASE.getTime())
    expect(editTask!.end.getTime()).toBeGreaterThan(BASE.getTime())
  })

  it('pins and marks progress on the running-plan capture only', () => {
    const runPlan = buildScreenshotDemoPlan(BASE, 'run')
    const runGroup = runPlan.groups.find((group) => group.id === SCREENSHOT_DEMO_RUN_GROUP_ID)
    expect(runGroup?.anchor.pinned).toBe(true)
    expect(runGroup?.intendedEndAt).toBeTruthy()
    expect(runGroup?.tasks.some((task) => task.done)).toBe(true)

    const homePlan = buildScreenshotDemoPlan(BASE, 'home')
    const homeGroup = homePlan.groups.find((group) => group.id === SCREENSHOT_DEMO_RUN_GROUP_ID)
    expect(homeGroup?.anchor.pinned).not.toBe(true)
    expect(homeGroup?.tasks.some((task) => task.done)).toBe(false)
  })

  it('seeds visible fake calendars with events around the capture time', () => {
    const { calendars, events } = buildScreenshotDemoCalendarData(BASE)
    expect(calendars.length).toBeGreaterThanOrEqual(2)
    expect(events.length).toBeGreaterThanOrEqual(3)
    expect(
      events.some((event) => {
        const start = Date.parse(event.start)
        return start >= BASE.getTime() && start <= BASE.getTime() + 2 * 60 * 60 * 1000
      }),
    ).toBe(true)
    for (const event of events) {
      expect(calendars.some((calendar) => calendar.id === event.calendarId)).toBe(true)
    }
  })

  it('seeds execution ownership only for the running-plan capture', () => {
    const runSeed = buildScreenshotDemoUserSeed(BASE, 'run')
    expect(runSeed.executingGroupId).toBe(SCREENSHOT_DEMO_RUN_GROUP_ID)
    expect(runSeed.executionOwner).toMatchObject({ platform: 'web' })
    expect(runSeed.executionRunId).toBeTruthy()

    const homeSeed = buildScreenshotDemoUserSeed(BASE, 'home')
    expect(homeSeed.executingGroupId).toBeNull()
    expect(homeSeed.executionOwner).toBeNull()
    expect(homeSeed.executionRunId).toBeNull()
    expect(homeSeed.settings.visibleCalendarIds).toEqual(
      expect.arrayContaining(['demo-calendar-personal', 'demo-calendar-work']),
    )
  })
})
