import { useContext, useMemo, useState } from 'react'
import { CalendarView } from '../CalendarView'
import type { CalendarEvent, GoogleCalendar } from '../../lib/calendarApi'
import { startOfLocalDay } from '../../lib/tasks'
import { demoIso } from './demoUtils'
import { DemoHint, DemoResetButton } from './demoBits'
import { HelpPlanContext } from './helpPlanContext'
import { initialGroup } from './helpPlanData'

const DEMO_CALENDAR_ID = 'help-demo-calendar'
const DEMO_CALENDAR: GoogleCalendar = {
  id: DEMO_CALENDAR_ID,
  summary: 'Example calendar',
  backgroundColor: '#aab4ba',
  foregroundColor: '#ffffff',
  primary: true,
  accessRole: 'owner',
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
    backgroundColor: '#69757b',
    borderColor: '#4f5c62',
    editable: false,
    extendedProps: { source: 'google', calendarId: DEMO_CALENDAR_ID },
  }
}

/** The actual calendar grid with isolated plan and example calendar events. */
export function CalendarStackDemo() {
  const sharedPlan = useContext(HelpPlanContext)
  const [viewDate, setViewDate] = useState(() =>
    startOfLocalDay(new Date(sharedPlan?.group.anchor.at ?? Date.now())),
  )
  const events = useMemo(
    () => [
      calendarEvent(
        'help-bus',
        'Bus',
        demoIso(13, 32, viewDate),
        demoIso(13, 58, viewDate),
      ),
      calendarEvent(
        'help-standup',
        'Team standup',
        demoIso(14, 0, viewDate),
        demoIso(14, 30, viewDate),
      ),
    ],
    [viewDate],
  )

  function reset() {
    if (sharedPlan) {
      const group = initialGroup('build')
      sharedPlan.setGroup(group)
      setViewDate(startOfLocalDay(new Date(group.anchor.at)))
    }
  }

  if (!sharedPlan) {
    throw new Error('CalendarStackDemo must be inside HelpPlanDemoProvider')
  }

  const { group, setGroup } = sharedPlan

  return (
    <div className="help-demo help-calendar-demo">
      <DemoResetButton onReset={reset} />
      <CalendarView
        googleEvents={events}
        calendars={[DEMO_CALENDAR]}
        visibleCalendarIds={new Set([DEMO_CALENDAR_ID])}
        onToggleCalendar={() => {}}
        groups={[group]}
        viewDate={viewDate}
        onDatesSet={(start) => setViewDate(startOfLocalDay(start))}
        fitOnMount
        onAnchorCommit={(groupId, anchor) =>
          setGroup((current) =>
            current.id === groupId ? { ...current, anchor } : current,
          )
        }
        onTaskClick={() => {}}
      />
      <DemoHint>
        Drag the plan to compare it with the events already on your calendar
      </DemoHint>
    </div>
  )
}
