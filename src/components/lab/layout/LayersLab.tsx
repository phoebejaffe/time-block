import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePlan } from '../../../hooks/usePlan'
import {
  calendarEventColors,
  contrastingTextColor,
  createBlockGroup,
  createTask,
  desaturateEventColors,
  formatDurationMinutes,
  fromLocalTimeValue,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  toLocalTimeValue,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './LayersLab.css'

/* ------------------------------------------------------------------ */
/* Shared mocks + helpers                                              */
/* ------------------------------------------------------------------ */

type PlanApi = ReturnType<typeof usePlan>

const DAY_START = 7 * 60
const DAY_END = 13 * 60

function todayAt(hours: number, minutes = 0): Date {
  const d = new Date()
  d.setHours(hours, minutes, 0, 0)
  return d
}

function minutesOf(d: Date): number {
  return d.getHours() * 60 + d.getMinutes()
}

function fmtTime(d: Date): string {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function fmtHour(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const ampm = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}${ampm}`
}

function seedGroup(): BlockGroup {
  return createBlockGroup({
    name: 'Morning plan',
    color: '#0f6e56',
    anchor: { kind: 'start', at: todayAt(9).toISOString() },
    tasks: [
      createTask({ title: 'Shower', durationMinutes: 20 }),
      createTask({ title: 'Coffee + email', durationMinutes: 25 }),
      createTask({ title: 'Deep work', durationMinutes: 90 }),
      createTask({ title: 'Admin + messages', durationMinutes: 30 }),
      createTask({ title: 'Lunch prep', durationMinutes: 25 }),
    ],
  })
}

function seedEveningGroup(): BlockGroup {
  return createBlockGroup({
    name: 'Evening plan',
    color: '#6b4fa0',
    anchor: { kind: 'start', at: todayAt(17, 30).toISOString() },
    tasks: [
      createTask({ title: 'Walk the dog', durationMinutes: 30 }),
      createTask({ title: 'Cook dinner', durationMinutes: 45 }),
      createTask({ title: 'Clean up', durationMinutes: 20 }),
      createTask({ title: 'Read', durationMinutes: 40 }),
    ],
  })
}

type MockEvent = {
  id: string
  title: string
  startMin: number
  endMin: number
}

const MOCK_EVENTS: MockEvent[] = [
  { id: 'e1', title: 'Team standup', startMin: 10 * 60 + 30, endMin: 10 * 60 + 45 },
  { id: 'e2', title: '1:1 with Maya', startMin: 11 * 60 + 30, endMin: 12 * 60 },
  { id: 'e3', title: 'Lunch — East Bay', startMin: 12 * 60 + 30, endMin: 13 * 60 + 15 },
]

const stripResolved = ({ start: _s, end: _e, ...task }: ResolvedTask): Task => task

/** Fresh in-memory plan seeded once per prototype section. */
function useSeededPlan(seed: () => BlockGroup[]): PlanApi {
  const plan = usePlan()
  const { replacePlan } = plan
  const seedRef = useRef(seed)
  useEffect(() => {
    replacePlan({ groups: seedRef.current() })
  }, [replacePlan])
  return plan
}

/**
 * A fake wall clock so run-mode demos work at any real hour. Ticks ~30×
 * real time (30 fake minutes per real second); `reset` snaps back.
 */
function useDemoClock(startHour = 9, startMinute = 52) {
  const [ms, setMs] = useState(() => todayAt(startHour, startMinute).getTime())
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => m + 30_000), 1000)
    return () => window.clearInterval(id)
  }, [])
  return {
    now: new Date(ms),
    reset: () => setMs(todayAt(startHour, startMinute).getTime()),
  }
}

function stackStats(resolved: ResolvedTask[], now: Date) {
  const active = resolved.filter((t) => !isTaskDisabled(t))
  const nowMs = now.getTime()
  const current = active.find(
    (t) => t.start.getTime() <= nowMs && nowMs < t.end.getTime(),
  )
  const next = active.find((t) => t.start.getTime() > nowMs)
  const stackEnd = active.at(-1)?.end
  const elapsedMin = current
    ? Math.max(0, Math.floor((nowMs - current.start.getTime()) / 60_000))
    : 0
  const remainMin = current
    ? Math.max(0, Math.ceil((current.end.getTime() - nowMs) / 60_000))
    : 0
  const progress = current
    ? Math.min(
        1,
        Math.max(
          0,
          (nowMs - current.start.getTime()) /
            Math.max(1, current.end.getTime() - current.start.getTime()),
        ),
      )
    : 0
  const stackProgress =
    active.length > 0 && active[0] && stackEnd
      ? Math.min(
          1,
          Math.max(
            0,
            (nowMs - active[0].start.getTime()) /
              Math.max(1, stackEnd.getTime() - active[0].start.getTime()),
          ),
        )
      : 0
  return { active, current, next, stackEnd, elapsedMin, remainMin, progress, stackProgress }
}

type StackSpec = { resolved: ResolvedTask[]; color?: string }

/** Fit a day range around whatever needs to be visible (events + stacks + now). */
function autoRange(
  stacks: StackSpec[],
  events: MockEvent[],
  now: Date | null,
): [number, number] {
  let lo = 24 * 60
  let hi = 0
  const include = (m: number) => {
    lo = Math.min(lo, m)
    hi = Math.max(hi, m)
  }
  for (const e of events) {
    include(e.startMin)
    include(e.endMin)
  }
  for (const s of stacks) {
    for (const t of s.resolved) {
      if (isTaskDisabled(t)) continue
      include(minutesOf(t.start))
      include(minutesOf(t.end))
    }
  }
  if (now) include(minutesOf(now))
  if (hi <= lo) {
    lo = DAY_START
    hi = DAY_END
  }
  lo = Math.max(0, Math.floor((lo - 30) / 60) * 60)
  hi = Math.min(24 * 60, Math.ceil((hi + 30) / 60) * 60)
  if (hi - lo < 180) hi = Math.min(24 * 60, lo + 180)
  return [lo, hi]
}

/* ------------------------------------------------------------------ */
/* Frame chrome                                                        */
/* ------------------------------------------------------------------ */

function LabSection({
  tag,
  title,
  hint,
  children,
}: {
  tag: string
  title: string
  hint: string
  children: ReactNode
}) {
  return (
    <section className="lab-section">
      <div className="lab-section-head">
        <span className="lab-tag">{tag}</span>
        <h2>{title}</h2>
      </div>
      <p className="lab-hint muted">{hint}</p>
      {children}
    </section>
  )
}

function Frame({
  label,
  chrome,
  height = 560,
  children,
}: {
  label: string
  chrome: string
  height?: number
  children: ReactNode
}) {
  return (
    <div className="layers-mock">
      <div className="layers-frame" style={{ height }}>
        <div className="layers-chrome">
          <span className="layers-chrome-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="layers-chrome-title muted">{chrome}</span>
        </div>
        <div className="layers-frame-body">{children}</div>
      </div>
      <p className="layers-frame-label muted">{label}</p>
    </div>
  )
}

function PhoneFrame({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="layers-mock">
      <div className="layers-phone">
        <div className="layers-phone-notch" aria-hidden />
        <div className="layers-phone-body">{children}</div>
      </div>
      <p className="layers-frame-label muted">{label}</p>
    </div>
  )
}

function ClockChip({ now, onReset }: { now: Date; onReset: () => void }) {
  return (
    <button
      type="button"
      className="layers-clockchip"
      title="Demo clock (ticks ~30×) — click to reset to 9:52"
      onClick={onReset}
    >
      ⏱ {fmtTime(now)} ⟲
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Mock day grid (calendar)                                            */
/* ------------------------------------------------------------------ */

function DayGrid({
  stacks = [],
  events = MOCK_EVENTS,
  now = null,
  compact = false,
}: {
  stacks?: StackSpec[]
  events?: MockEvent[]
  now?: Date | null
  compact?: boolean
}) {
  const [startMin, endMin] = autoRange(stacks, events, now)
  const span = endMin - startMin
  const pct = (m: number) => `${((m - startMin) / span) * 100}%`
  const pctH = (mins: number) => `${(mins / span) * 100}%`
  const hours: number[] = []
  for (let m = Math.ceil(startMin / 60) * 60; m <= endMin; m += 60) {
    hours.push(m)
  }
  return (
    <div className={compact ? 'layers-daygrid is-compact' : 'layers-daygrid'}>
      {hours.map((m) => (
        <div className="layers-hour" style={{ top: pct(m) }} key={m}>
          {!compact && <span className="layers-hour-label">{fmtHour(m)}</span>}
          <i className="layers-hour-line" />
        </div>
      ))}
      {!compact && (
        <>
          <span className="layers-lane-tag layers-lane-cal">Google Cal</span>
          <span className="layers-lane-tag layers-lane-plan">Plan</span>
        </>
      )}
      {events.map((e) => (
        <div
          key={e.id}
          className="layers-cal-event"
          style={{ top: pct(e.startMin), height: pctH(e.endMin - e.startMin) }}
        >
          <span className="layers-event-title">{e.title}</span>
        </div>
      ))}
      {stacks.map((stack) => {
        const base = calendarEventColors(stack.color)
        const muted = desaturateEventColors(base)
        return stack.resolved
          .filter((t) => !isTaskDisabled(t))
          .map((t) => {
            const spacer = isTaskEmpty(t) || isTaskDelay(t)
            const colors = spacer ? muted : base
            const isCurrent =
              now != null &&
              t.start.getTime() <= now.getTime() &&
              now.getTime() < t.end.getTime()
            return (
              <div
                key={t.id}
                className={[
                  'layers-plan-block',
                  spacer ? 'is-spacer' : '',
                  isCurrent ? 'is-current' : '',
                  t.done ? 'is-done' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{
                  top: pct(minutesOf(t.start)),
                  height: pctH(minutesOf(t.end) - minutesOf(t.start)),
                  background: colors.backgroundColor,
                  borderColor: colors.borderColor,
                  color: contrastingTextColor(colors.backgroundColor),
                }}
              >
                <span className="layers-event-title">
                  {isTaskDelay(t) ? '⏱ ' : ''}
                  {t.title}
                </span>
              </div>
            )
          })
      })}
      {now != null && (
        <div className="layers-nowline" style={{ top: pct(minutesOf(now)) }} />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Plan editor (inline rows) — the persistent, primary surface         */
/* ------------------------------------------------------------------ */

function PlanEditorList({
  plan,
  group,
  onStartRun,
}: {
  plan: PlanApi
  group: BlockGroup
  onStartRun?: () => void
}) {
  const resolved = resolveStack(group.tasks, group.anchor)
  return (
    <div className="layers-plan">
      <div className="layers-plan-head">
        <strong className="layers-plan-name">
          {group.name?.trim() || 'Untitled plan'}
        </strong>
        <label className="layers-anchor muted">
          {group.anchor.kind === 'start' ? 'Starts' : 'Ends'}
          <input
            type="time"
            className="layers-time-input"
            value={toLocalTimeValue(group.anchor.at)}
            onChange={(e) =>
              plan.setAnchor(group.id, {
                kind: group.anchor.kind,
                at: fromLocalTimeValue(e.target.value, group.anchor.at),
              })
            }
          />
        </label>
      </div>
      <ul className="layers-plist">
        {resolved.map((t, i) => (
          <li
            key={t.id}
            className={[
              'layers-prow',
              isTaskDisabled(t) ? 'is-disabled' : '',
              isTaskDelay(t) ? 'is-delay' : '',
              isTaskEmpty(t) && !isTaskDelay(t) ? 'is-spacer' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className="layers-prow-time muted">{fmtTime(t.start)}</span>
            <input
              className="layers-input"
              value={t.title}
              aria-label="Block title"
              onChange={(e) =>
                plan.updateTask(group.id, {
                  ...stripResolved(t),
                  title: e.target.value,
                })
              }
            />
            <span className="layers-stepper">
              <button
                type="button"
                aria-label="Shorter"
                onClick={() =>
                  plan.setTaskDuration(
                    group.id,
                    t.id,
                    Math.max(5, t.durationMinutes - 5),
                  )
                }
              >
                −
              </button>
              <span className="layers-stepper-val">
                {formatDurationMinutes(t.durationMinutes)}
              </span>
              <button
                type="button"
                aria-label="Longer"
                onClick={() =>
                  plan.setTaskDuration(group.id, t.id, t.durationMinutes + 5)
                }
              >
                +
              </button>
            </span>
            <span className="layers-prow-btns">
              <button
                type="button"
                title={isTaskDisabled(t) ? 'Enable block' : 'Disable block'}
                aria-label={isTaskDisabled(t) ? 'Enable block' : 'Disable block'}
                onClick={() =>
                  plan.updateTask(group.id, {
                    ...stripResolved(t),
                    disabled: !isTaskDisabled(t),
                  })
                }
              >
                ⦸
              </button>
              <button
                type="button"
                title="Move up"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => plan.reorderTasks(group.id, i, i - 1)}
              >
                ↑
              </button>
              <button
                type="button"
                title="Move down"
                aria-label="Move down"
                disabled={i === resolved.length - 1}
                onClick={() => plan.reorderTasks(group.id, i, i + 1)}
              >
                ↓
              </button>
              <button
                type="button"
                title="Delete block"
                aria-label="Delete block"
                onClick={() => plan.removeTask(group.id, t.id)}
              >
                ×
              </button>
            </span>
          </li>
        ))}
      </ul>
      <div className="layers-plan-foot">
        <button
          type="button"
          className="layers-add"
          onClick={() =>
            plan.addTask(group.id, {
              title: 'New block',
              durationMinutes: 30,
            })
          }
        >
          + Add block
        </button>
        {onStartRun && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onStartRun}
          >
            ▶ Start run
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The persistent plan surface: optional plan-switcher tabs in a top bar,
 * roomy editor beneath. `rightExtras` slots topbar actions (calendar
 * toggle, demo clock…).
 */
function PlanPrimary({
  plan,
  group,
  onSelectGroup,
  onStartRun,
  rightExtras,
  underSeg = false,
  hasStrip = false,
}: {
  plan: PlanApi
  group: BlockGroup
  onSelectGroup?: (groupId: string) => void
  onStartRun?: () => void
  rightExtras?: ReactNode
  /** Leave room for a floating segmented control (L4's stage). */
  underSeg?: boolean
  /** Leave room for the ambient run strip (L2/L3 while running). */
  hasStrip?: boolean
}) {
  const multi = plan.plan.groups.length > 1
  return (
    <div
      className={[
        'layers-surface',
        'layers-plan-surface',
        underSeg ? 'layers-under-seg' : '',
        hasStrip ? 'has-strip' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {(multi || rightExtras) && (
        <div className="layers-plan-topbar">
          {multi && onSelectGroup ? (
            <span className="layers-plantabs">
              {plan.plan.groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={
                    g.id === group.id ? 'layers-ptab is-on' : 'layers-ptab'
                  }
                  onClick={() => onSelectGroup(g.id)}
                >
                  {g.name?.trim() || 'Untitled'}
                </button>
              ))}
            </span>
          ) : (
            <span className="layers-plantabs" />
          )}
          {rightExtras && (
            <span className="layers-topbar-right">{rightExtras}</span>
          )}
        </div>
      )}
      <PlanEditorList plan={plan} group={group} onStartRun={onStartRun} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Focused single-block editor (progressive disclosure, one tap deep)  */
/* ------------------------------------------------------------------ */

function BlockEditorCard({
  task,
  onPatch,
  onRemove,
  onClose,
}: {
  task: Task
  onPatch: (patch: Partial<Omit<Task, 'id'>>) => void
  onRemove: () => void
  onClose: () => void
}) {
  return (
    <>
      <div className="layers-scrim is-on" onMouseDown={onClose} />
      <div
        className="layers-editor"
        role="dialog"
        aria-label={`Edit ${task.title}`}
      >
        <div className="layers-editor-head">
          <span className="layers-eyebrow">Edit block</span>
          <button
            type="button"
            className="layers-mini"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <input
          className="layers-input layers-editor-title"
          value={task.title}
          aria-label="Block title"
          onChange={(e) => onPatch({ title: e.target.value })}
        />
        <div className="layers-editor-dur">
          <button
            type="button"
            aria-label="Shorter"
            onClick={() =>
              onPatch({
                durationMinutes: Math.max(5, task.durationMinutes - 5),
              })
            }
          >
            −
          </button>
          <span className="layers-editor-dur-val">
            {formatDurationMinutes(task.durationMinutes)}
          </span>
          <button
            type="button"
            aria-label="Longer"
            onClick={() => onPatch({ durationMinutes: task.durationMinutes + 5 })}
          >
            +
          </button>
        </div>
        <div className="layers-chips">
          {[15, 25, 45, 60].map((m) => (
            <button
              key={m}
              type="button"
              className={
                task.durationMinutes === m
                  ? 'layers-chip is-on'
                  : 'layers-chip'
              }
              onClick={() => onPatch({ durationMinutes: m })}
            >
              {m}m
            </button>
          ))}
        </div>
        <div className="layers-editor-toggles">
          <button
            type="button"
            className={task.done ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
            onClick={() => onPatch({ done: !task.done })}
          >
            {task.done ? '✓ Done' : 'Mark done'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onPatch({ disabled: !isTaskDisabled(task) })}
          >
            {isTaskDisabled(task) ? 'Enable' : 'Skip'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm layers-danger"
            onClick={() => {
              onRemove()
              onClose()
            }}
          >
            Delete
          </button>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={onClose}
        >
          Done editing
        </button>
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Ambient run strip + elevated run surface — shared by L2, L3, L4     */
/* ------------------------------------------------------------------ */

function RunStrip({
  group,
  resolved,
  now,
  onOpen,
  onDelay,
  onEnd,
}: {
  group: BlockGroup
  resolved: ResolvedTask[]
  now: Date
  onOpen: () => void
  onDelay: () => void
  onEnd: () => void
}) {
  const { current, stackEnd, elapsedMin, progress } = stackStats(resolved, now)
  return (
    <div className="layers-strip" role="status">
      <button
        type="button"
        className="layers-strip-hit"
        title="Tap to open the run"
        onClick={onOpen}
      >
        <span className="layers-strip-dot" aria-hidden />
        <span className="layers-strip-title">
          {current ? current.title : group.name?.trim() || 'Running'}
        </span>
        <span className="layers-strip-meta muted">
          {current ? `${elapsedMin}m in` : 'running'}
          {stackEnd ? ` · ends ${fmtTime(stackEnd)}` : ''}
        </span>
      </button>
      <button
        type="button"
        className="btn btn-primary btn-sm layers-strip-btn"
        title="Insert a delay before the current block"
        onClick={onDelay}
      >
        ⏱ Delay
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-sm layers-strip-btn"
        onClick={onEnd}
      >
        End
      </button>
      <i
        className="layers-strip-fill"
        style={{ width: `${Math.round(progress * 100)}%` }}
        aria-hidden
      />
    </div>
  )
}

function RunSurface({
  plan,
  group,
  now,
  variant,
  onEnd,
  onMinimize,
  allowCalCompare = true,
}: {
  plan: PlanApi
  /** The group that's running — may differ from the plan being viewed. */
  group: BlockGroup
  now: Date
  /** focus = centered card over scrim; sheet = bottom sheet; flat = fills its stage. */
  variant: 'focus' | 'sheet' | 'flat'
  onEnd: () => void
  onMinimize?: () => void
  allowCalCompare?: boolean
}) {
  const resolved = resolveStack(group.tasks, group.anchor)
  const { active, current, next, elapsedMin, remainMin, progress } =
    stackStats(resolved, now)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showCal, setShowCal] = useState(false)
  const editing = editingId
    ? group.tasks.find((t) => t.id === editingId)
    : undefined

  return (
    <div className={`layers-run layers-run-${variant}`}>
      {variant !== 'flat' && (
        <div
          className="layers-scrim is-on"
          onMouseDown={onMinimize ?? onEnd}
        />
      )}
      <div className="layers-run-card">
        <header className="layers-run-head">
          <span className="layers-eyebrow">
            <span className="layers-strip-dot" aria-hidden /> Running —{' '}
            {group.name?.trim() || 'plan'}
          </span>
          <span className="layers-run-head-actions">
            {onMinimize && (
              <button
                type="button"
                className="layers-mini"
                title="Minimize to the status strip"
                onClick={onMinimize}
              >
                ⌄
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onEnd}
            >
              End run
            </button>
          </span>
        </header>

        <div className="layers-run-body">
          {showCal && (
            <div className="layers-run-cal">
              <DayGrid
                stacks={[{ resolved, color: group.color }]}
                now={now}
                compact
              />
            </div>
          )}
          <div className="layers-run-main">
            <div className="layers-now-block">
              <span className="layers-eyebrow">Now</span>
              {current ? (
                <>
                  <h3 className="layers-now-title">{current.title}</h3>
                  <p className="layers-now-meta muted">
                    {elapsedMin}m in · {remainMin}m left · ends{' '}
                    {fmtTime(current.end)}
                  </p>
                  <div className="layers-progress" aria-hidden>
                    <i style={{ width: `${Math.round(progress * 100)}%` }} />
                  </div>
                </>
              ) : (
                <>
                  <h3 className="layers-now-title">Between blocks</h3>
                  <p className="layers-now-meta muted">
                    {next
                      ? `Next up: ${next.title} at ${fmtTime(next.start)}`
                      : 'Nothing left in this run'}
                  </p>
                </>
              )}
            </div>

            {next && current && (
              <p className="layers-next muted">
                Next · <strong>{next.title}</strong> · {fmtTime(next.start)}
              </p>
            )}

            <ul className="layers-rlist">
              {active.map((t) => (
                <li
                  key={t.id}
                  className={[
                    'layers-rrow',
                    t.done ? 'is-done' : '',
                    isTaskDelay(t) ? 'is-delay' : '',
                    current?.id === t.id ? 'is-current' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {isTaskDelay(t) || isTaskEmpty(t) ? (
                    <span className="layers-rrow-mark" aria-hidden>
                      ⏱
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={
                        t.done
                          ? 'layers-done-circle is-done'
                          : 'layers-done-circle'
                      }
                      aria-label={t.done ? 'Mark not done' : 'Mark done'}
                      onClick={() =>
                        plan.updateTask(group.id, {
                          ...stripResolved(t),
                          done: !t.done,
                        })
                      }
                    >
                      {t.done ? '✓' : ''}
                    </button>
                  )}
                  <button
                    type="button"
                    className="layers-rrow-title"
                    title="Tap to edit this block"
                    onClick={() => setEditingId(t.id)}
                  >
                    {t.title}
                  </button>
                  <span className="layers-rrow-time muted">
                    {fmtTime(t.start)}–{fmtTime(t.end)}
                  </span>
                  <button
                    type="button"
                    className="layers-mini"
                    title="Edit block"
                    aria-label={`Edit ${t.title}`}
                    onClick={() => setEditingId(t.id)}
                  >
                    ✎
                  </button>
                </li>
              ))}
            </ul>
            <p className="layers-run-hint muted">
              Tap a block to edit · ✓ marks it done
            </p>
          </div>
        </div>

        <footer className="layers-run-foot">
          <button
            type="button"
            className="btn btn-primary layers-hero-delay"
            onClick={() => plan.insertGotDelayed(group.id, now, true)}
          >
            ⏱ I’m delayed
          </button>
          {allowCalCompare && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowCal((s) => !s)}
            >
              {showCal ? 'Hide calendar' : 'See on calendar'}
            </button>
          )}
        </footer>
      </div>

      {editing && (
        <BlockEditorCard
          task={editing}
          onPatch={(patch) =>
            plan.updateTask(group.id, { ...editing, ...patch } as Task)
          }
          onRemove={() => plan.removeTask(group.id, editing.id)}
          onClose={() => setEditingId(null)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* L1 — problem 1 only: plan is the base; the calendar is summoned     */
/* ------------------------------------------------------------------ */

function CalSheetHead({ onClose }: { onClose: () => void }) {
  return (
    <div className="layers-cal-head">
      <span className="layers-eyebrow">Calendar</span>
      <button
        type="button"
        className="layers-mini"
        aria-label="Hide calendar"
        onClick={onClose}
      >
        ×
      </button>
    </div>
  )
}

function L1CalendarOverlay() {
  const plan = useSeededPlan(() => [seedGroup()])
  const group = plan.plan.groups[0]
  const [open, setOpen] = useState(false)
  const [openPhone, setOpenPhone] = useState(false)

  if (!group) return null
  const stacks: StackSpec[] = [
    { resolved: resolveStack(group.tasks, group.anchor), color: group.color },
  ]

  return (
    <div className="layers-mocks">
      <Frame
        label="Desktop — plan is the base; calendar slides over, plan stays editable"
        chrome="time block — plan mode"
      >
        <PlanPrimary plan={plan} group={group} />
        <button
          type="button"
          className={open ? 'layers-edge-tab is-open' : 'layers-edge-tab'}
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          {open ? 'Calendar ▸' : '◂ Calendar'}
        </button>
        <aside className={open ? 'layers-calsheet is-open' : 'layers-calsheet'}>
          <CalSheetHead onClose={() => setOpen(false)} />
          <DayGrid stacks={stacks} />
        </aside>
      </Frame>

      <PhoneFrame label="Phone — calendar rises as a sheet; top rows stay editable">
        <PlanPrimary plan={plan} group={group} />
        <button
          type="button"
          className="layers-grabber"
          onClick={() => setOpenPhone((o) => !o)}
          aria-expanded={openPhone}
        >
          {openPhone ? '▾ Calendar' : '▴ Calendar'}
        </button>
        <aside
          className={
            openPhone
              ? 'layers-bsheet layers-bsheet-cal is-open'
              : 'layers-bsheet layers-bsheet-cal'
          }
        >
          <i className="layers-bsheet-handle" aria-hidden />
          <CalSheetHead onClose={() => setOpenPhone(false)} />
          <DayGrid stacks={stacks} compact />
        </aside>
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* L2 — problem 2 only: ambient run strip + elevated Now surface       */
/* ------------------------------------------------------------------ */

function L2RunDepth() {
  const plan = useSeededPlan(() => [seedGroup()])
  const group = plan.plan.groups[0]
  const { now, reset } = useDemoClock(9, 52)
  const [running, setRunning] = useState(false)
  const [open, setOpen] = useState(false)
  const [runningPhone, setRunningPhone] = useState(false)
  const [openPhone, setOpenPhone] = useState(false)

  if (!group) return null
  const resolved = resolveStack(group.tasks, group.anchor)

  const endRun = (desktop: boolean) => {
    if (desktop) {
      setRunning(false)
      setOpen(false)
    } else {
      setRunningPhone(false)
      setOpenPhone(false)
    }
  }

  return (
    <div className="layers-mocks">
      <Frame label="Desktop — strip rides over plan mode; delay is the hero" chrome="time block — plan mode">
        <PlanPrimary
          plan={plan}
          group={group}
          hasStrip={running}
          rightExtras={<ClockChip now={now} onReset={reset} />}
          onStartRun={running ? undefined : () => setRunning(true)}
        />
        {running && !open && (
          <RunStrip
            group={group}
            resolved={resolved}
            now={now}
            onOpen={() => setOpen(true)}
            onDelay={() => plan.insertGotDelayed(group.id, now, true)}
            onEnd={() => endRun(true)}
          />
        )}
        {running && open && (
          <RunSurface
            plan={plan}
            group={group}
            now={now}
            variant="focus"
            onEnd={() => endRun(true)}
            onMinimize={() => setOpen(false)}
          />
        )}
      </Frame>

      <PhoneFrame label="Phone — same strip; run sheet slides up">
        <PlanPrimary
          plan={plan}
          group={group}
          hasStrip={runningPhone}
          rightExtras={<ClockChip now={now} onReset={reset} />}
          onStartRun={runningPhone ? undefined : () => setRunningPhone(true)}
        />
        {runningPhone && !openPhone && (
          <RunStrip
            group={group}
            resolved={resolved}
            now={now}
            onOpen={() => setOpenPhone(true)}
            onDelay={() => plan.insertGotDelayed(group.id, now, true)}
            onEnd={() => endRun(false)}
          />
        )}
        {runningPhone && openPhone && (
          <RunSurface
            plan={plan}
            group={group}
            now={now}
            variant="sheet"
            onEnd={() => endRun(false)}
            onMinimize={() => setOpenPhone(false)}
          />
        )}
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* L3 — both: persistent plan w/ switcher, floating calendar island,   */
/*      run strip above whichever plan you're on                        */
/* ------------------------------------------------------------------ */

function L3LayeredApp() {
  const plan = useSeededPlan(() => [seedGroup(), seedEveningGroup()])
  const { now, reset } = useDemoClock(9, 52)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [calOpen, setCalOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const [runOpen, setRunOpen] = useState(false)
  const [activeIdP, setActiveIdP] = useState<string | null>(null)
  const [calOpenP, setCalOpenP] = useState(false)
  const [runningP, setRunningP] = useState(false)
  const [runOpenP, setRunOpenP] = useState(false)

  const groups = plan.plan.groups
  const runGroup = groups[0]
  const active = groups.find((g) => g.id === activeId) ?? groups[0]
  const activeP = groups.find((g) => g.id === activeIdP) ?? groups[0]
  if (!runGroup || !active || !activeP) return null

  const runResolved = resolveStack(runGroup.tasks, runGroup.anchor)
  const allStacks: StackSpec[] = groups
    .filter((g) => g.enabled !== false)
    .map((g) => ({
      resolved: resolveStack(g.tasks, g.anchor),
      color: g.color,
    }))

  const endRun = (desktop: boolean) => {
    if (desktop) {
      setRunning(false)
      setRunOpen(false)
    } else {
      setRunningP(false)
      setRunOpenP(false)
    }
  }

  return (
    <div className="layers-mocks">
      <Frame
        label="Desktop — plan base + switcher · calendar island · ambient run strip"
        chrome="time block"
      >
        <PlanPrimary
          plan={plan}
          group={active}
          onSelectGroup={setActiveId}
          hasStrip={running}
          rightExtras={
            <>
              <ClockChip now={now} onReset={reset} />
              <button
                type="button"
                className="btn btn-ghost btn-sm layers-caltoggle"
                aria-expanded={calOpen}
                onClick={() => setCalOpen((o) => !o)}
              >
                {calOpen ? 'Hide calendar' : '◈ Calendar'}
              </button>
            </>
          }
          onStartRun={
            !running && active.id === runGroup.id
              ? () => setRunning(true)
              : undefined
          }
        />
        {calOpen && (
          <aside className="layers-calisland">
            <div className="layers-cal-head">
              <span className="layers-eyebrow">Calendar</span>
              <button
                type="button"
                className="layers-mini"
                aria-label="Hide calendar"
                onClick={() => setCalOpen(false)}
              >
                ×
              </button>
            </div>
            <DayGrid stacks={allStacks} now={running ? now : null} />
          </aside>
        )}
        {running && !runOpen && (
          <RunStrip
            group={runGroup}
            resolved={runResolved}
            now={now}
            onOpen={() => setRunOpen(true)}
            onDelay={() => plan.insertGotDelayed(runGroup.id, now, true)}
            onEnd={() => endRun(true)}
          />
        )}
        {running && runOpen && (
          <RunSurface
            plan={plan}
            group={runGroup}
            now={now}
            variant="sheet"
            onEnd={() => endRun(true)}
            onMinimize={() => setRunOpen(false)}
          />
        )}
      </Frame>

      <PhoneFrame label="Phone — same stack; calendar as a floating sheet">
        <PlanPrimary
          plan={plan}
          group={activeP}
          onSelectGroup={setActiveIdP}
          hasStrip={runningP}
          rightExtras={
            <>
              <ClockChip now={now} onReset={reset} />
              <button
                type="button"
                className="btn btn-ghost btn-sm layers-caltoggle"
                aria-expanded={calOpenP}
                onClick={() => setCalOpenP((o) => !o)}
              >
                {calOpenP ? 'Hide' : '◈ Cal'}
              </button>
            </>
          }
          onStartRun={
            !runningP && activeP.id === runGroup.id
              ? () => setRunningP(true)
              : undefined
          }
        />
        {calOpenP && (
          <aside className="layers-calisland">
            <div className="layers-cal-head">
              <span className="layers-eyebrow">Calendar</span>
              <button
                type="button"
                className="layers-mini"
                aria-label="Hide calendar"
                onClick={() => setCalOpenP(false)}
              >
                ×
              </button>
            </div>
            <DayGrid stacks={allStacks} now={runningP ? now : null} compact />
          </aside>
        )}
        {runningP && !runOpenP && (
          <RunStrip
            group={runGroup}
            resolved={runResolved}
            now={now}
            onOpen={() => setRunOpenP(true)}
            onDelay={() => plan.insertGotDelayed(runGroup.id, now, true)}
            onEnd={() => endRun(false)}
          />
        )}
        {runningP && runOpenP && (
          <RunSurface
            plan={plan}
            group={runGroup}
            now={now}
            variant="sheet"
            onEnd={() => endRun(false)}
            onMinimize={() => setRunOpenP(false)}
          />
        )}
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* L4 — both: Plan/Now stage surfaces + live calendar peek that        */
/*      expands into an overlay; run status = 3px hairline             */
/* ------------------------------------------------------------------ */

type StageSurface = 'plan' | 'now'

function CalendarPeek({
  stacks,
  now,
  onOpen,
}: {
  stacks: StackSpec[]
  now: Date
  onOpen: () => void
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      className="layers-peek"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onOpen()
      }}
      title="Open the calendar overlay"
    >
      <span className="layers-peek-label muted">Calendar ▸</span>
      <span className="layers-peek-body">
        <DayGrid stacks={stacks} now={now} compact />
      </span>
    </div>
  )
}

function L4StagePeek() {
  const plan = useSeededPlan(() => [seedGroup(), seedEveningGroup()])
  const { now, reset } = useDemoClock(9, 52)
  const [surface, setSurface] = useState<StageSurface>('plan')
  const [running, setRunning] = useState(false)
  const [calOpen, setCalOpen] = useState(false)
  const [surfaceP, setSurfaceP] = useState<StageSurface>('plan')
  const [runningP, setRunningP] = useState(false)
  const [calOpenP, setCalOpenP] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [activeIdP, setActiveIdP] = useState<string | null>(null)

  const groups = plan.plan.groups
  const runGroup = groups[0]
  const active = groups.find((g) => g.id === activeId) ?? groups[0]
  const activeP = groups.find((g) => g.id === activeIdP) ?? groups[0]
  if (!runGroup || !active || !activeP) return null

  const runResolved = resolveStack(runGroup.tasks, runGroup.anchor)
  const allStacks: StackSpec[] = groups
    .filter((g) => g.enabled !== false)
    .map((g) => ({
      resolved: resolveStack(g.tasks, g.anchor),
      color: g.color,
    }))
  const { stackProgress } = stackStats(runResolved, now)

  const startRun = (desktop: boolean) => {
    if (desktop) {
      setRunning(true)
      setSurface('now')
    } else {
      setRunningP(true)
      setSurfaceP('now')
    }
  }

  const endRun = (desktop: boolean) => {
    if (desktop) {
      setRunning(false)
      setSurface('plan')
    } else {
      setRunningP(false)
      setSurfaceP('plan')
    }
  }

  const renderSeg = (
    surface: StageSurface,
    setSurfaceFn: (s: StageSurface) => void,
    isRunning: boolean,
    bottom: boolean,
  ) => (
    <nav
      className={bottom ? 'layers-seg layers-seg-bottom' : 'layers-seg'}
      aria-label="Surface"
    >
      {(['plan', 'now'] as const).map((s) => (
        <button
          key={s}
          type="button"
          className={
            [
              surface === s ? 'is-on' : '',
              s === 'now' && isRunning ? 'is-running' : '',
            ]
              .filter(Boolean)
              .join(' ') || undefined
          }
          disabled={s === 'now' && !isRunning}
          title={
            s === 'now' && !isRunning ? 'Start a run from the plan' : undefined
          }
          onClick={() => setSurfaceFn(s)}
        >
          {s === 'now' && isRunning && (
            <span className="layers-strip-dot" aria-hidden />
          )}
          {s === 'plan' ? 'Plan' : 'Now'}
        </button>
      ))}
    </nav>
  )

  return (
    <div className="layers-mocks">
      <Frame
        label="Desktop — Plan/Now stage; calendar expands from its live peek; run hairline"
        chrome="time block"
      >
        {running && (
          <i
            className="layers-hairline"
            style={{ width: `${Math.round(stackProgress * 100)}%` }}
            aria-hidden
          />
        )}
        {renderSeg(surface, setSurface, running, false)}
        {surface === 'now' ? (
          <RunSurface
            plan={plan}
            group={runGroup}
            now={now}
            variant="flat"
            onEnd={() => endRun(true)}
            allowCalCompare={false}
          />
        ) : (
          <PlanPrimary
            plan={plan}
            group={active}
            onSelectGroup={setActiveId}
            underSeg
            rightExtras={<ClockChip now={now} onReset={reset} />}
            onStartRun={
              !running && active.id === runGroup.id
                ? () => startRun(true)
                : undefined
            }
          />
        )}
        {calOpen ? (
          <aside className="layers-caloverlay">
            <div className="layers-cal-head">
              <span className="layers-eyebrow">Calendar</span>
              <button
                type="button"
                className="layers-mini"
                aria-label="Hide calendar"
                onClick={() => setCalOpen(false)}
              >
                ⌄
              </button>
            </div>
            <DayGrid stacks={allStacks} now={running ? now : null} />
          </aside>
        ) : (
          <CalendarPeek
            stacks={allStacks}
            now={now}
            onOpen={() => setCalOpen(true)}
          />
        )}
      </Frame>

      <PhoneFrame label="Phone — full-screen surfaces + bottom switcher + cal peek">
        {runningP && (
          <i
            className="layers-hairline"
            style={{ width: `${Math.round(stackProgress * 100)}%` }}
            aria-hidden
          />
        )}
        {surfaceP === 'now' ? (
          <RunSurface
            plan={plan}
            group={runGroup}
            now={now}
            variant="flat"
            onEnd={() => endRun(false)}
            allowCalCompare={false}
          />
        ) : (
          <PlanPrimary
            plan={plan}
            group={activeP}
            onSelectGroup={setActiveIdP}
            rightExtras={<ClockChip now={now} onReset={reset} />}
            onStartRun={
              !runningP && activeP.id === runGroup.id
                ? () => startRun(false)
                : undefined
            }
          />
        )}
        {calOpenP ? (
          <aside className="layers-caloverlay">
            <div className="layers-cal-head">
              <span className="layers-eyebrow">Calendar</span>
              <button
                type="button"
                className="layers-mini"
                aria-label="Hide calendar"
                onClick={() => setCalOpenP(false)}
              >
                ⌄
              </button>
            </div>
            <DayGrid stacks={allStacks} now={runningP ? now : null} compact />
          </aside>
        ) : (
          <CalendarPeek
            stacks={allStacks}
            now={now}
            onOpen={() => setCalOpenP(true)}
          />
        )}
        {renderSeg(surfaceP, setSurfaceP, runningP, true)}
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function LayersLab() {
  return (
    <>
      <p className="muted lab-hint">
        One lens across all four: <strong>ambient status + progressive
        disclosure</strong> — the <em>plan</em> is the persistent surface, the
        calendar is summoned over it (and stays open while you edit), a run is
        a slim ambient layer above whatever you're doing. The ⏱ chip is a fake
        clock (ticks ~30×) so run demos work at any real hour; click it to
        reset. Nothing here syncs.
      </p>

      <LabSection
        tag="L1"
        title="Plan-first — the calendar is a summoned sheet"
        hint="Problem 1 only. The plan is the persistent full-bleed surface; the calendar never owns permanent space. Click the '◂ Calendar' edge tab (desktop) or the bottom pill (phone) to slide the calendar in over the plan — it covers part of the list, which stays live and editable in the uncovered region. Toggle again to dismiss. Notice nothing reflows: the plan doesn't move."
      >
        <L1CalendarOverlay />
      </LabSection>

      <LabSection
        tag="L2"
        title="Run as a depth — ambient strip, 'I'm delayed' as the hero"
        hint="Problem 2 only. Start a run: plan mode stays exactly as it was, and a slim status strip rides across the top — delay is a primary button even there. Tap the strip to open the elevated Now surface: the big 'I'm delayed' is the loudest action; every row is one tap from its own edit popover; 'See on calendar' shows the running blocks against real events."
      >
        <L2RunDepth />
      </LabSection>

      <LabSection
        tag="L3"
        title="Layered app — persistent plan, floating calendar, run on top"
        hint="Both problems. The plan is the base layer with Morning/Evening switching in the top bar; '◈ Calendar' summons the calendar as a floating island (all plans + real events + now-line) that stays open while you edit. Start a run on Morning: the strip rides above whichever plan tab you're on — switch to Evening mid-run and keep editing it. Tap the strip for the run sheet."
      >
        <L3LayeredApp />
      </LabSection>

      <LabSection
        tag="L4"
        title="Stage + live calendar peek — Plan/Now surfaces, calendar expands on tap"
        hint="Both problems, different mechanism: one surface on stage (Plan | Now via the segmented control; 'Now' lights up while running). The calendar isn't a surface at all — it lives as a live thumbnail bottom-right; tap it and it expands into an overlay while the plan stays editable beside it. While running, a 3px hairline across the top carries run progress. Switch to Evening mid-run: the run doesn't own the app."
      >
        <L4StagePeek />
      </LabSection>
    </>
  )
}
