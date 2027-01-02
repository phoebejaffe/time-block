import type { CalendarEvent, GoogleCalendar } from './calendarApi'
import { getLocalDeviceIdentity } from './deviceIdentity'
import {
  addArchivedPlan,
  defaultPlanArchive,
  type PlanArchive,
} from './planArchive'
import {
  SCREENSHOT_DEMO_CONTENT,
  type ScreenshotDemoTaskContent,
} from './screenshotDemoContent'
import {
  createBlockGroup,
  createCheckpoint,
  createSavedBlock,
  createTask,
  prepareGroupForExecution,
  type BlockGroup,
  type BlockLibrary,
  type Plan,
} from './tasks'
import { defaultUserSettings, type UserSettings } from './userSettings'
import type { ExecutionOwner } from './userDataSync'

export const SCREENSHOT_DEMO_RUN_GROUP_ID =
  SCREENSHOT_DEMO_CONTENT.plans.morning.id
export const SCREENSHOT_DEMO_EDIT_TASK_ID = 'demo-task-breakfast'
export const SCREENSHOT_DEMO_PERSONAL_CALENDAR_ID =
  SCREENSHOT_DEMO_CONTENT.calendars.personal.id
export const SCREENSHOT_DEMO_WORK_CALENDAR_ID =
  SCREENSHOT_DEMO_CONTENT.calendars.work.id

const STEPS = ['home', 'edit', 'run', 'library', 'settings'] as const
export type ScreenshotDemoStep = (typeof STEPS)[number]

let configuredStep: ScreenshotDemoStep = 'home'
let configuredBaseTime: string | null = null
let fallbackBaseTime: Date | null = null
let installedNativeDate: DateConstructor | null = null
let frozenTimeMs = 0

export function installScreenshotDemoClock(base: Date): void {
  frozenTimeMs = base.getTime()
  if (installedNativeDate) return

  const NativeDate = globalThis.Date
  const FrozenDate = function (this: unknown, ...args: unknown[]) {
    return args.length === 0
      ? Reflect.construct(NativeDate, [frozenTimeMs])
      : Reflect.construct(NativeDate, args)
  } as unknown as DateConstructor
  Object.setPrototypeOf(FrozenDate, NativeDate)
  const mutableFrozenDate = FrozenDate as unknown as { prototype: Date }
  mutableFrozenDate.prototype = NativeDate.prototype
  FrozenDate.now = () => frozenTimeMs
  globalThis.Date = FrozenDate
  installedNativeDate = NativeDate
}

export function parseScreenshotDemoStep(value: unknown): ScreenshotDemoStep {
  return STEPS.includes(value as ScreenshotDemoStep)
    ? (value as ScreenshotDemoStep)
    : 'home'
}

export function isScreenshotDemoMode(): boolean {
  return import.meta.env.VITE_SCREENSHOT_DEMO === 'true'
}

export function configureScreenshotDemo(config: {
  step?: unknown
  baseTime?: string | null
}): void {
  configuredStep = parseScreenshotDemoStep(config.step)
  configuredBaseTime =
    typeof config.baseTime === 'string' && config.baseTime.trim()
      ? config.baseTime
      : null
  fallbackBaseTime = null
  if (isScreenshotDemoMode()) {
    installScreenshotDemoClock(screenshotDemoBaseTime())
  }
}

export function screenshotDemoStep(): ScreenshotDemoStep {
  return configuredStep
}

export function screenshotDemoBaseTime(): Date {
  if (configuredBaseTime) {
    const parsed = new Date(configuredBaseTime)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  if (!fallbackBaseTime) fallbackBaseTime = new Date()
  return new Date(fallbackBaseTime)
}

export function resetScreenshotDemoConfigurationForTests(): void {
  configuredStep = 'home'
  configuredBaseTime = null
  fallbackBaseTime = null
  if (installedNativeDate) {
    globalThis.Date = installedNativeDate
    installedNativeDate = null
  }
}

function plusMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000)
}

function iso(date: Date): string {
  return date.toISOString()
}

function demoTask(task: ScreenshotDemoTaskContent, running: boolean) {
  return createTask({
    id: `demo-task-${task.key}`,
    title: task.title,
    durationMinutes: task.durationMinutes,
    ...(task.note ? { note: task.note } : {}),
    ...(task.location ? { location: task.location } : {}),
    ...(task.color ? { color: task.color } : {}),
    ...(task.empty ? { empty: true } : {}),
    ...(running && task.doneWhenRunning ? { done: true } : {}),
    ...(task.alarm
      ? {
          alarms: [
            {
              id: `demo-alarm-${task.key}`,
              pin: 'end' as const,
              offsetMinutes: task.alarm.offsetMinutes,
              soundId: task.alarm.soundId,
              name: task.alarm.name,
            },
          ],
        }
      : {}),
  })
}

function morningGroup(base: Date, step: ScreenshotDemoStep): BlockGroup {
  const running = step === 'run'
  const content = SCREENSHOT_DEMO_CONTENT.plans.morning
  const tasks = content.tasks.map((task) => demoTask(task, running))
  const start = plusMinutes(base, content.anchor.minutesFromBase)
  const group = createBlockGroup({
    id: content.id,
    name: content.name,
    color: content.color,
    anchor: { kind: content.anchor.kind, at: iso(start) },
    tasks,
    checkpoint: createCheckpoint(tasks, {
      kind: content.anchor.kind,
      at: iso(start),
    }),
  })
  return running ? prepareGroupForExecution(group, base) : group
}

function weekendGroup(base: Date): BlockGroup {
  const content = SCREENSHOT_DEMO_CONTENT.plans.weekend
  return createBlockGroup({
    id: content.id,
    name: content.name,
    color: content.color,
    enabled: content.enabled,
    anchor: {
      kind: content.anchor.kind,
      at: iso(plusMinutes(base, content.anchor.minutesFromBase)),
    },
    tasks: content.tasks.map((task) => demoTask(task, false)),
  })
}

function eveningGroup(base: Date): BlockGroup {
  const content = SCREENSHOT_DEMO_CONTENT.plans.evening
  return createBlockGroup({
    id: content.id,
    name: content.name,
    color: content.color,
    enabled: content.enabled,
    anchor: {
      kind: content.anchor.kind,
      at: iso(plusMinutes(base, content.anchor.minutesFromBase)),
    },
    tasks: content.tasks.map((task) => demoTask(task, false)),
  })
}

export function buildScreenshotDemoPlan(
  base: Date,
  step: ScreenshotDemoStep,
): Plan {
  return {
    groups: [morningGroup(base, step), weekendGroup(base), eveningGroup(base)],
  }
}

function demoCalendars(): GoogleCalendar[] {
  const { personal, work } = SCREENSHOT_DEMO_CONTENT.calendars
  return [
    {
      id: personal.id,
      summary: personal.summary,
      backgroundColor: personal.backgroundColor,
      foregroundColor: personal.foregroundColor,
      primary: true,
      selected: true,
      accessRole: 'owner',
    },
    {
      id: work.id,
      summary: work.summary,
      backgroundColor: work.backgroundColor,
      foregroundColor: work.foregroundColor,
      selected: true,
      accessRole: 'writer',
    },
  ]
}

function timedEvent(
  calendar: GoogleCalendar,
  id: string,
  title: string,
  start: Date,
  end: Date,
): CalendarEvent {
  return {
    id,
    calendarId: calendar.id,
    title,
    start: iso(start),
    end: iso(end),
    allDay: false,
    backgroundColor: calendar.backgroundColor,
    borderColor: calendar.backgroundColor,
    editable: false,
    extendedProps: {
      source: 'google',
      calendarId: calendar.id,
    },
  }
}

export function buildScreenshotDemoCalendarData(base: Date): {
  calendars: GoogleCalendar[]
  events: CalendarEvent[]
} {
  const calendars = demoCalendars()
  const events = SCREENSHOT_DEMO_CONTENT.events.map((event) => {
    const calendarKey = SCREENSHOT_DEMO_CONTENT.calendars[event.calendar].id
    const calendar = calendars.find((candidate) => candidate.id === calendarKey)!
    return timedEvent(
      calendar,
      `demo-event-${event.key}`,
      event.title,
      plusMinutes(base, event.startMinutesFromBase),
      plusMinutes(base, event.endMinutesFromBase),
    )
  })
  return { calendars, events }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'block'
}

function buildScreenshotDemoLibrary(base: Date): BlockLibrary {
  return {
    categories: SCREENSHOT_DEMO_CONTENT.libraryCategories.map(
      (category, categoryIndex) => ({
        id: `demo-library-category-${categoryIndex + 1}`,
        name: category.name,
        blocks: category.blocks.map((block) =>
          createSavedBlock({
            id: `demo-library-${slugify(category.name)}-${slugify(block.title)}`,
            title: block.title,
            durationMinutes: block.durationMinutes,
          }),
        ),
      }),
    ),
    updatedAt: iso(base),
  }
}

export type ScreenshotDemoUserSeed = {
  blockLibrary: BlockLibrary
  planArchive: PlanArchive
  settings: UserSettings
  targetCalendarId: string
  executingGroupId: string | null
  executionOwner: ExecutionOwner | null
  executionRunId: string | null
}

export function buildScreenshotDemoUserSeed(
  base: Date,
  step: ScreenshotDemoStep,
): ScreenshotDemoUserSeed {
  const archivedAt = iso(plusMinutes(base, -24 * 60))
  const archive = SCREENSHOT_DEMO_CONTENT.archive
  const planArchive = addArchivedPlan(defaultPlanArchive(), {
    id: archive.id,
    name: archive.name,
    tasks: archive.tasks,
    anchor: { kind: 'start', at: archivedAt },
    archivedAt,
  })
  const running = step === 'run'
  const identity = getLocalDeviceIdentity()
  return {
    blockLibrary: buildScreenshotDemoLibrary(base),
    planArchive,
    settings: {
      ...defaultUserSettings(),
      clockFormat: SCREENSHOT_DEMO_CONTENT.settings.clockFormat,
      visibleCalendarIds: [
        SCREENSHOT_DEMO_PERSONAL_CALENDAR_ID,
        SCREENSHOT_DEMO_WORK_CALENDAR_ID,
      ],
    },
    targetCalendarId: SCREENSHOT_DEMO_PERSONAL_CALENDAR_ID,
    executingGroupId: running ? SCREENSHOT_DEMO_RUN_GROUP_ID : null,
    executionOwner: running
      ? {
          deviceId: identity.deviceId,
          platform: identity.platform,
          label: identity.label,
          startedAt: iso(plusMinutes(base, -30)),
          ...(identity.platform === 'ios'
            ? { alarmDelivery: 'unknown' as const }
            : {}),
        }
      : null,
    executionRunId: running ? 'screenshot-demo-run' : null,
  }
}
