import { useMemo, useRef, useState } from 'react'
import {
  createTask,
  resolveStack,
  type StackAnchor,
  type Task,
} from '../../lib/tasks'
import { demoIso, demoTime, nextDemoId, shiftIsoMinutes } from './demoUtils'
import { DemoHint, DemoResetButton } from './demoBits'

const GRID_START_HOUR = 6
const GRID_END_HOUR = 10
const GRID_MINUTES = (GRID_END_HOUR - GRID_START_HOUR) * 60

type GoogleEvent = {
  id: string
  title: string
  startMinutes: number // minutes since midnight
  endMinutes: number
}

const GOOGLE_EVENTS: GoogleEvent[] = [
  { id: 'demo-ev-bus', title: 'Bus', startMinutes: 8 * 60 + 32, endMinutes: 8 * 60 + 58 },
  { id: 'demo-ev-standup', title: 'Team standup', startMinutes: 9 * 60, endMinutes: 9 * 60 + 30 },
]

function initialTasks(): Task[] {
  return [
    createTask({ id: nextDemoId(), title: 'Wake up & stretch', durationMinutes: 10 }),
    createTask({ id: nextDemoId(), title: 'Shower', durationMinutes: 15 }),
    createTask({ id: nextDemoId(), title: 'Breakfast', durationMinutes: 20 }),
    createTask({ id: nextDemoId(), title: 'Pack bag', durationMinutes: 10 }),
  ]
}

function initialAnchor(): StackAnchor {
  return { kind: 'end', at: demoIso(8, 15) }
}

function minutesSinceGridStart(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() - GRID_START_HOUR * 60
}

/**
 * The day grid in miniature: your blocks drawn as real lengths beside
 * actual calendar events. Dragging the stack slides the whole plan.
 */
export function CalendarStackDemo() {
  const [tasks] = useState<Task[]>(initialTasks)
  const [anchor, setAnchor] = useState<StackAnchor>(initialAnchor)
  const [dragging, setDragging] = useState(false)
  const lanesRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    startY: number
    originAnchor: string
    lastDelta: number
  } | null>(null)

  const resolved = useMemo(() => resolveStack(tasks, anchor), [tasks, anchor])
  const stackEnd = resolved.at(-1)?.end
  const busMinutes = 8 * 60 + 32
  const catchesBus =
    stackEnd != null &&
    stackEnd.getHours() * 60 + stackEnd.getMinutes() <= busMinutes

  function reset() {
    setAnchor(initialAnchor())
    cancelDrag()
  }

  function cancelDrag() {
    dragRef.current = null
    setDragging(false)
  }

  function minutesToPixels(): number {
    const height = lanesRef.current?.getBoundingClientRect().height ?? 240
    return height / GRID_MINUTES
  }

  function beginStackDrag(e: React.PointerEvent) {
    if (e.button !== 0) return
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      originAnchor: anchor.at,
      lastDelta: 0,
    }

    function onMove(ev: PointerEvent) {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      ev.preventDefault()
      setDragging(true)
      const dy = ev.clientY - drag.startY
      const rawMinutes = dy / minutesToPixels()
      const snapped = Math.round(rawMinutes / 5) * 5
      if (snapped === drag.lastDelta) return
      drag.lastDelta = snapped
      setAnchor((current) => ({
        ...current,
        at: shiftIsoMinutes(drag.originAnchor, snapped),
      }))
    }

    function onUp(ev: PointerEvent) {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      cancelDrag()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  function pct(minutesSinceStart: number): string {
    return `${(minutesSinceStart / GRID_MINUTES) * 100}%`
  }

  const hourMarks = []
  for (let h = GRID_START_HOUR; h <= GRID_END_HOUR; h += 1) {
    hourMarks.push(h)
  }

  return (
    <div className="help-demo">
      <DemoResetButton onReset={reset} />
      <div className="help-cal-demo">
        <div className="help-cal-grid">
          <div className="help-cal-hours">
            {hourMarks.slice(1, -1).map((h) => {
              const label = `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`
              return (
                <span
                  key={h}
                  className="help-cal-hour-label"
                  style={{ top: pct((h - GRID_START_HOUR) * 60) }}
                >
                  {label}
                </span>
              )
            })}
          </div>
          <div className="help-cal-lanes" ref={lanesRef}>
            {hourMarks.map((h) => (
              <div
                key={h}
                className="help-cal-hour-line"
                style={{ top: pct((h - GRID_START_HOUR) * 60) }}
              />
            ))}
            {GOOGLE_EVENTS.map((event) => {
              const top = event.startMinutes - GRID_START_HOUR * 60
              const height = event.endMinutes - event.startMinutes
              return (
                <div
                  key={event.id}
                  className="help-cal-event help-cal-event-google"
                  style={{
                    top: pct(top),
                    height: `calc(${pct(height)} - 2px)`,
                    left: '4%',
                    width: '44%',
                  }}
                >
                  <span className="help-cal-block-title">{event.title}</span>
                </div>
              )
            })}
            <div
              className={['help-cal-stack', dragging ? 'is-dragging' : '']
                .filter(Boolean)
                .join(' ')}
              style={{ left: '52%', width: '44%', top: 0, bottom: 0 }}
              onPointerDown={beginStackDrag}
            >
              {resolved.map((task) => {
                const top = minutesSinceGridStart(task.start)
                const height =
                  (task.end.getTime() - task.start.getTime()) / 60_000
                if (top + height < 0 || top > GRID_MINUTES) return null
                return (
                  <div
                    key={task.id}
                    className="help-cal-block"
                    style={{
                      top: pct(Math.max(0, top)),
                      height: `calc(${pct(height)} - 2px)`,
                    }}
                  >
                    <span className="help-cal-block-title">{task.title}</span>
                    {height >= 20 && (
                      <span className="help-cal-block-time">
                        {demoTime(task.start)}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
        <DemoHint>
          Drag your stack up or down —{' '}
          {stackEnd != null &&
            (catchesBus
              ? `it wraps up at ${demoTime(stackEnd)}, in time for the 8:32 bus`
              : `it now ends ${demoTime(stackEnd)} — too late for the 8:32 bus`)}
        </DemoHint>
      </div>
    </div>
  )
}
