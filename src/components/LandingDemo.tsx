import { useMemo, useState } from 'react'
import { CalendarView } from './CalendarView'
import { FixedMenuPortalClassNameContext } from './fixedMenuPortalClassNameContext'
import { HelpBlockGroupDemo } from './help/HelpBlockGroupDemo'
import { HelpPlanContext } from './help/helpPlanContext'
import { demoIso } from './help/demoUtils'
import type { CalendarEvent, GoogleCalendar } from '../lib/calendarApi'
import {
  createBlockGroup,
  createTask,
  startOfLocalDay,
} from '../lib/tasks'
import './help/help.css'

const DEMO_CALENDAR_ID = 'landing-demo-calendar'
const DEMO_CALENDAR: GoogleCalendar = {
  id: DEMO_CALENDAR_ID,
  summary: 'Example calendar',
  backgroundColor: '#6f7f95',
  foregroundColor: '#ffffff',
  primary: true,
  accessRole: 'owner',
}
const DEMO_CALENDARS = [DEMO_CALENDAR]
const DEMO_VISIBLE_CALENDAR_IDS = new Set([DEMO_CALENDAR_ID])
const DEMO_FIT_TIME_RANGE = { startMinutes: 8 * 60 + 15, endMinutes: 13 * 60 }
const noop = () => {}

function landingDemoDay() {
  const exampleDay = new Date()
  exampleDay.setDate(exampleDay.getDate() + 1)
  return startOfLocalDay(exampleDay)
}

function createLandingGroup(exampleDay: Date) {
  return createBlockGroup({
    id: 'landing-demo-plan',
    name: 'Morning plan',
    anchor: { kind: 'end', at: demoIso(12, 0, exampleDay) },
    tasks: [
      createTask({ title: 'Long shower', durationMinutes: 45 }),
      createTask({ title: 'Deep work', durationMinutes: 90 }),
      createTask({ title: 'Errands', durationMinutes: 45 }),
    ],
  })
}

function calendarEvent(
  id: string,
  title: string,
  start: string,
  end: string,
): CalendarEvent {
  return {
    id,
    calendarId: DEMO_CALENDAR_ID,
    title,
    start,
    end,
    allDay: false,
    backgroundColor: '#6f7f95',
    borderColor: '#59697f',
    editable: false,
    extendedProps: { source: 'google', calendarId: DEMO_CALENDAR_ID },
  }
}

/** A small live instance of the real plan editor and calendar grid. */
export function LandingDemo() {
  const [demoDay, setDemoDay] = useState(landingDemoDay)
  const [group, setGroup] = useState(() => createLandingGroup(demoDay))
  const [viewDate, setViewDate] = useState(demoDay)
  const [resetVersion, setResetVersion] = useState(0)
  const events = useMemo(
    () => [
      calendarEvent(
        'landing-breakfast',
        'Breakfast with Sam',
        demoIso(8, 15, demoDay),
        demoIso(8, 45, demoDay),
      ),
      calendarEvent(
        'landing-lunch',
        'Lunch with Sam',
        demoIso(12, 15, demoDay),
        demoIso(13, 0, demoDay),
      ),
    ],
    [demoDay],
  )

  function reset() {
    const freshDay = landingDemoDay()
    setDemoDay(freshDay)
    setGroup(createLandingGroup(freshDay))
    setViewDate(freshDay)
    setResetVersion((current) => current + 1)
  }

  return (
    <FixedMenuPortalClassNameContext.Provider value="landing-light-theme">
      <HelpPlanContext.Provider value={{ group, setGroup, reset }}>
        <div className="landing-demo landing-light-theme">
          <div className="landing-demo-topbar">
            <span>Live demo — drag the plan or edit a block</span>
            <button type="button" onClick={reset}>
              Reset
            </button>
          </div>
          <div className="landing-demo-app">
            <aside className="landing-demo-plan" aria-label="Example plan editor">
              <HelpBlockGroupDemo kind="build" menuOverModal={false} />
            </aside>
            <div className="landing-demo-calendar" aria-label="Example calendar">
              <CalendarView
                key={resetVersion}
                googleEvents={events}
                calendars={DEMO_CALENDARS}
                visibleCalendarIds={DEMO_VISIBLE_CALENDAR_IDS}
                onToggleCalendar={noop}
                groups={[group]}
                viewDate={viewDate}
                onDatesSet={(start) => {
                  const next = startOfLocalDay(start)
                  setViewDate((current) =>
                    current.getTime() === next.getTime() ? current : next,
                  )
                }}
                fitOnMount
                fitTimeRange={DEMO_FIT_TIME_RANGE}
                onAnchorCommit={(groupId, anchor) =>
                  setGroup((current) =>
                    current.id === groupId ? { ...current, anchor } : current,
                  )
                }
                onTaskClick={noop}
              />
            </div>
          </div>
        </div>
      </HelpPlanContext.Provider>
    </FixedMenuPortalClassNameContext.Provider>
  )
}
