import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { usePlan } from '../../../hooks/usePlan'
import { BlockGroupPanel } from '../../TaskSidebar'
import {
  DEFAULT_GROUP_COLOR,
  calendarEventColors,
  createBlockGroup,
  createTask,
  desaturateEventColors,
  formatDurationMinutes,
  fromLocalTimeValue,
  getStackEndStatus,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  stackDurationMinutes,
  toLocalTimeValue,
  toggleAnchorPreservingStack,
  type BlockGroup,
  type BlockLibrary,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import { resolveBlockAlarms } from '../../../lib/blockAlarms'
import './ShellD.css'

/* ------------------------------------------------------------------ */
/* Shared seeds, demo clock, run state                                 */
/* ------------------------------------------------------------------ */

const noop = () => {}
const EMPTY_LIBRARY: BlockLibrary = { updatedAt: '', categories: [] }
const DEFAULT_MINUTES = 30

function todayAt(hours: number, minutes = 0): Date {
  const d = new Date()
  d.setHours(hours, minutes, 0, 0)
  return d
}

function seedMorning(): BlockGroup {
  return createBlockGroup({
    name: 'Morning push',
    color: '#0f6e56',
    anchor: { kind: 'start', at: todayAt(9).toISOString() },
    tasks: [
      createTask({ title: 'Shower', durationMinutes: 20 }),
      createTask({ title: 'Coffee + email', durationMinutes: 25 }),
      createTask({
        title: 'Deep work',
        durationMinutes: 60,
        // Seeded alarms → red ring ticks while Deep work is current.
        alarms: [
          { id: 'seed-al-mid', pin: 'middle', offsetMinutes: 0 },
          { id: 'seed-al-end', pin: 'end', offsetMinutes: -10 },
        ],
      }),
      createTask({ title: 'Lunch', durationMinutes: 45 }),
      createTask({ title: 'Errands', durationMinutes: 30 }),
    ],
  })
}

function seedEvening(): BlockGroup {
  return createBlockGroup({
    name: 'Evening reset',
    color: '#6b4fa0',
    anchor: { kind: 'start', at: todayAt(17, 30).toISOString() },
    tasks: [
      createTask({ title: 'Walk', durationMinutes: 30 }),
      createTask({ title: 'Dinner', durationMinutes: 45 }),
      createTask({ title: 'Tidy + prep tomorrow', durationMinutes: 20 }),
    ],
  })
}

type CalEvent = { title: string; startMin: number; endMin: number }

const GRID_START_MIN = 7 * 60
const GRID_END_MIN = 20 * 60

const DAY_EVENTS: CalEvent[] = [
  { title: 'Standup', startMin: 9 * 60 + 30, endMin: 9 * 60 + 45 },
  { title: 'Focus hold', startMin: 10 * 60, endMin: 11 * 60 },
  { title: 'Dentist', startMin: 13 * 60, endMin: 14 * 60 },
  { title: '1:1 · Maya', startMin: 15 * 60 + 30, endMin: 16 * 60 },
]

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "9a" / "1p" — hour tick label. */
function fmtHourTick(min: number): string {
  const h = Math.floor(min / 60)
  return `${((h + 11) % 12) + 1}${h >= 12 ? 'p' : 'a'}`
}

/** "9:30a" — compact clock. */
function fmtClock(d: Date): string {
  const h = d.getHours()
  const m = d.getMinutes()
  const ap = h >= 12 ? 'p' : 'a'
  const hh = ((h + 11) % 12) + 1
  return m === 0 ? `${hh}${ap}` : `${hh}:${pad2(m)}${ap}`
}

/** "12:34" / "1:02:10" countdown. */
function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`
}

function fmtClockLong(d: Date): string {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes()
}

/**
 * A fake wall clock so run demos work at any real hour — ticks ~30× real
 * time (30 fake seconds per real second). `jumpTo`/`reset` reposition it.
 */
function useDemoClock(startHour = 8, startMinute = 58) {
  const [ms, setMs] = useState(() =>
    todayAt(startHour, startMinute).getTime(),
  )
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => m + 30_000), 1000)
    return () => window.clearInterval(id)
  }, [])
  return {
    now: ms,
    jumpTo: (t: number) => setMs(t),
    reset: () => setMs(todayAt(startHour, startMinute).getTime()),
  }
}

const stripResolved = ({
  start: _s,
  end: _e,
  ...task
}: ResolvedTask): Task => task

type PlanApi = ReturnType<typeof usePlan>

type RunState = {
  active: ResolvedTask[]
  current: ResolvedTask | null
  currentIdx: number
  next: ResolvedTask | null
  live: boolean
  finished: boolean
  doneCount: number
  msLeft: number
  progress: number
}

function useRunState(
  group: BlockGroup | null,
  nowMs: number,
): RunState | null {
  return useMemo(() => {
    if (!group) return null
    const resolved = resolveStack(group.tasks, group.anchor)
    const active = resolved.filter((t) => !isTaskDisabled(t))
    const inIdx = active.findIndex(
      (t) => t.start.getTime() <= nowMs && nowMs < t.end.getTime(),
    )
    const upcomingIdx = active.findIndex((t) => t.start.getTime() > nowMs)
    const currentIdx = inIdx >= 0 ? inIdx : upcomingIdx
    const current = currentIdx >= 0 ? (active[currentIdx] ?? null) : null
    const next = currentIdx >= 0 ? (active[currentIdx + 1] ?? null) : null
    const last = active.at(-1)
    const finished =
      active.length > 0 && last != null && last.end.getTime() <= nowMs
    const doneCount = active.filter(
      (t) => t.done === true || t.end.getTime() <= nowMs,
    ).length
    const msLeft = current
      ? (inIdx >= 0 ? current.end : current.start).getTime() - nowMs
      : 0
    const progress =
      current && inIdx >= 0
        ? Math.max(
            0,
            Math.min(
              1,
              (nowMs - current.start.getTime()) /
                Math.max(
                  1,
                  current.end.getTime() - current.start.getTime(),
                ),
            ),
          )
        : 0
    return {
      active,
      current,
      currentIdx,
      next,
      finished,
      live: inIdx >= 0,
      doneCount,
      msLeft,
      progress,
    }
  }, [group, nowMs])
}

/**
 * One shell instance = one real in-memory plan (two seeded groups) + one
 * demo clock + the run-session state the prototype manipulates.
 */
function useShellDemo() {
  const plan = usePlan()
  const { replacePlan } = plan
  const seeded = useRef(false)
  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    replacePlan({ groups: [seedMorning(), seedEvening()] })
  }, [replacePlan])

  const clock = useDemoClock(8, 58)
  const [runningId, setRunningId] = useState<string | null>(null)
  const [calOpen, setCalOpen] = useState(false)

  const startRun = (groupId: string) => {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    plan.beginExecution(groupId, new Date(clock.now))
    // Snap the demo clock to just before the stack so the run starts at
    // the top — "up next" for a beat, then live.
    const first = resolveStack(group.tasks, group.anchor).find(
      (t) => !isTaskDisabled(t),
    )
    if (first) clock.jumpTo(first.start.getTime() - 45_000)
    setRunningId(groupId)
  }

  const endRun = () => {
    if (runningId) plan.clearIntendedEndAt(runningId)
    setRunningId(null)
  }

  const runningGroup =
    plan.plan.groups.find((g) => g.id === runningId) ?? null
  const run = useRunState(runningGroup, clock.now)

  /** Fixed-size delay spacer before the current block (or appended). */
  const insertDelay = (minutes: number) => {
    if (!runningGroup) return
    const idx = run?.current
      ? runningGroup.tasks.findIndex((t) => t.id === run.current!.id)
      : -1
    plan.insertTasksAt(
      runningGroup.id,
      [{ title: 'Delay', durationMinutes: minutes, delay: true }],
      idx >= 0 ? idx : runningGroup.tasks.length,
    )
  }

  /** Real "I got delayed" — elapsed-sized spacer before the current block. */
  const gotDelayed = () => {
    if (!runningGroup) return
    plan.insertGotDelayed(runningGroup.id, new Date(clock.now), true)
  }

  const toggleDone = (t: Task) => {
    if (!runningGroup) return
    plan.updateTask(runningGroup.id, { ...t, done: !t.done })
  }

  const patchTask = (id: string, patch: Partial<Task>) => {
    if (!runningGroup) return
    const t = runningGroup.tasks.find((x) => x.id === id)
    if (!t) return
    plan.updateTask(runningGroup.id, { ...t, ...patch })
  }

  const removeTask = (id: string) => {
    if (!runningGroup) return
    plan.removeTask(runningGroup.id, id)
  }

  const allStacks = useMemo(
    () =>
      plan.plan.groups.map((g) => ({
        color: g.color,
        resolved: resolveStack(g.tasks, g.anchor).filter(
          (t) => !isTaskDisabled(t),
        ),
      })),
    [plan.plan.groups],
  )

  return {
    plan,
    clock,
    calOpen,
    setCalOpen,
    runningId,
    runningGroup,
    run,
    startRun,
    endRun,
    insertDelay,
    gotDelayed,
    toggleDone,
    patchTask,
    removeTask,
    allStacks,
  }
}

type ShellDemo = ReturnType<typeof useShellDemo>

/* ------------------------------------------------------------------ */
/* Frame chrome + lab section                                          */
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

function DesktopFrame({ children }: { children: ReactNode }) {
  return (
    <div className="r2d-mock">
      <div className="r2d-frame">
        <div className="r2d-chrome">
          <span className="r2d-chrome-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className="r2d-chrome-title muted">Time Block</span>
        </div>
        <div className="r2d-frame-body">{children}</div>
      </div>
      <p className="r2d-frame-label muted">Desktop / wide</p>
    </div>
  )
}

function PhoneFrame({ children }: { children: ReactNode }) {
  return (
    <div className="r2d-mock">
      <div className="r2d-phone">
        <div className="r2d-phone-notch" aria-hidden />
        <div className="r2d-phone-body">{children}</div>
        <div className="r2d-phone-home" aria-hidden />
      </div>
      <p className="r2d-frame-label muted">Phone · 375px</p>
    </div>
  )
}

function ClockChip({ now, onReset }: { now: number; onReset: () => void }) {
  return (
    <button
      type="button"
      className="r2d-clockchip"
      title="Demo clock (ticks ~30×) — click to restart at 8:58"
      onClick={onReset}
    >
      ⏱ {fmtClockLong(new Date(now))} ⟲
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Mock day grid (summoned calendar)                                   */
/* ------------------------------------------------------------------ */

type StackSpec = { resolved: ResolvedTask[]; color?: string }

function MockDayGrid({
  stacks,
  nowMs,
  events = DAY_EVENTS,
}: {
  stacks: StackSpec[]
  events?: CalEvent[]
  nowMs: number
}) {
  const span = GRID_END_MIN - GRID_START_MIN
  const pct = (min: number) =>
    Math.max(0, Math.min(100, ((min - GRID_START_MIN) / span) * 100))
  const ticks: number[] = []
  for (let m = GRID_START_MIN; m <= GRID_END_MIN; m += 60) ticks.push(m)
  const nowMin = minutesOfDay(new Date(nowMs))
  return (
    <div className="r2d-grid">
      {ticks.map((min) => (
        <div
          key={min}
          className="r2d-grid-tick"
          style={{ top: `${pct(min)}%` }}
        >
          <span>{fmtHourTick(min)}</span>
        </div>
      ))}
      {events.map((ev) => (
        <div
          key={`${ev.title}-${ev.startMin}`}
          className="r2d-grid-event"
          style={{
            top: `${pct(ev.startMin)}%`,
            height: `${Math.max(1.6, pct(ev.endMin) - pct(ev.startMin))}%`,
          }}
        >
          {ev.title}
        </div>
      ))}
      {stacks.map((stack, si) => {
        const base = calendarEventColors(stack.color)
        const muted = desaturateEventColors(base)
        return stack.resolved.map((t) => {
          const top = pct(minutesOfDay(t.start))
          const height = Math.max(
            1.2,
            pct(minutesOfDay(t.end)) - top,
          )
          const past = t.end.getTime() <= nowMs
          const spacer = isTaskEmpty(t) || isTaskDelay(t)
          const colors = spacer ? muted : base
          const isCurrent =
            t.start.getTime() <= nowMs && nowMs < t.end.getTime()
          return (
            <div
              key={`${si}-${t.id}`}
              className={[
                'r2d-grid-block',
                spacer ? 'is-spacer' : '',
                past ? 'is-past' : '',
                isCurrent ? 'is-current' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              style={{
                top: `${top}%`,
                height: `${height}%`,
                left: `${56 + si * 22}%`,
                width: '20%',
                background: colors.backgroundColor,
                borderColor: colors.borderColor,
              }}
            >
              <span>
                {isTaskDelay(t) ? '⏱ ' : ''}
                {t.title}
              </span>
              <em>{fmtClock(t.start)}</em>
            </div>
          )
        })
      })}
      {nowMin > GRID_START_MIN && nowMin < GRID_END_MIN && (
        <div
          className="r2d-nowline"
          style={{ top: `${pct(nowMin)}%` }}
        />
      )}
    </div>
  )
}

function CalendarPop({
  stacks,
  nowMs,
  onClose,
}: {
  stacks: StackSpec[]
  nowMs: number
  onClose: () => void
}) {
  return (
    <aside className="r2d-calpop" aria-label="Today’s calendar">
      <div className="r2d-calpop-head">
        <span className="r2d-calpop-title">Today</span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close calendar"
        >
          ×
        </button>
      </div>
      <MockDayGrid stacks={stacks} nowMs={nowMs} />
    </aside>
  )
}

/* ------------------------------------------------------------------ */
/* Plan column — the real BlockGroupPanel for non-running groups       */
/* ------------------------------------------------------------------ */

function GroupPanelCard({
  plan,
  group,
  runningId,
  nowMs,
  onStartRun,
}: {
  plan: PlanApi
  group: BlockGroup
  runningId: string | null
  nowMs: number
  onStartRun: (groupId: string) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  return (
    <BlockGroupPanel
      group={group}
      collapsedLabel={group.name?.trim() || 'Plan'}
      canDeleteGroup={false}
      canMoveGroupUp={false}
      canMoveGroupDown={false}
      busy={false}
      mode="planning"
      pushedEvents={[]}
      pushSnapshots={[]}
      editingId={editingId}
      onEditingIdChange={setEditingId}
      onInsertTask={(task, index) =>
        plan.insertTaskAt(group.id, task, index)
      }
      onUpdate={(task) => plan.updateTask(group.id, task)}
      onRemove={(id) => plan.removeTask(group.id, id)}
      onReorder={(from, to) => plan.reorderTasks(group.id, from, to)}
      onAnchorChange={(anchor) => plan.setAnchor(group.id, anchor)}
      onDeleteGroup={noop}
      onDuplicateGroup={noop}
      onArchiveGroup={noop}
      onMoveGroupUp={noop}
      onMoveGroupDown={noop}
      onSaveCheckpoint={() => plan.saveCheckpoint(group.id)}
      onRevertToCheckpoint={() => plan.revertToCheckpoint(group.id)}
      onGotDelayed={() =>
        plan.insertGotDelayed(group.id, new Date(nowMs), true)
      }
      onSetGroupEnabled={(enabled) =>
        plan.setGroupEnabled(group.id, enabled)
      }
      onOpenCommit={noop}
      onDeleteFromCalendar={noop}
      onTaskEditPreview={noop}
      onOpenName={noop}
      onSetGroupColor={(color) => plan.setGroupColor(group.id, color)}
      blockLibrary={EMPTY_LIBRARY}
      onAddFromLibrary={(inputs, index) =>
        plan.insertTasksAt(group.id, inputs, index ?? group.tasks.length)
      }
      onAddToLibrary={noop}
      timeStepMinutes={5}
      defaultBlockMinutes={DEFAULT_MINUTES}
      isExecutingPlan={runningId === group.id}
      canExecutePlan={runningId !== group.id}
      onExecutePlan={() => onStartRun(group.id)}
    />
  )
}

/**
 * Header + scrollable stack of plan panels + summoned calendar.
 * `renderGroup` lets a prototype substitute its own costume for a group
 * (D2 swaps the running group's panel for an inline run card).
 */
function PlanSurface({
  demo,
  renderGroup,
}: {
  demo: ShellDemo
  renderGroup?: (group: BlockGroup) => ReactNode
}) {
  return (
    <>
      <div className="r2d-topbar">
        <span className="r2d-topbar-title">Plans</span>
        <span className="r2d-topbar-right">
          <ClockChip now={demo.clock.now} onReset={demo.clock.reset} />
          <button
            type="button"
            className="r2d-caltoggle"
            aria-pressed={demo.calOpen}
            onClick={() => demo.setCalOpen((o) => !o)}
          >
            ◷ Calendar
          </button>
        </span>
      </div>
      <div className="r2d-plans">
        {demo.plan.plan.groups.map((g) =>
          renderGroup ? (
            <div key={g.id} className="r2d-planslot">
              {renderGroup(g)}
            </div>
          ) : (
            <GroupPanelCard
              key={g.id}
              plan={demo.plan}
              group={g}
              runningId={demo.runningId}
              nowMs={demo.clock.now}
              onStartRun={demo.startRun}
            />
          ),
        )}
      </div>
      {demo.calOpen && (
        <CalendarPop
          stacks={demo.allStacks}
          nowMs={demo.clock.now}
          onClose={() => demo.setCalOpen(false)}
        />
      )}
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Live-Activity primitives (near-black surfaces, accent-driven)       */
/* ------------------------------------------------------------------ */

function accentStyle(group: BlockGroup): CSSProperties {
  return {
    '--r2d-accent': group.color ?? DEFAULT_GROUP_COLOR,
  } as CSSProperties
}

function LiveDot() {
  return <span className="r2d-livedot" aria-hidden />
}

/**
 * The Live Activity's clock-style ring: a circular sweep that fills
 * CLOCKWISE FROM 12 O'CLOCK through the CURRENT BLOCK's elapsed fraction
 * (not the whole run), tinted block.color ?? group color, countdown
 * centered. Between blocks the track ring sits empty and the center text
 * counts down to the next block's start; red radial ticks mark the
 * angles where run alarms fire inside the current block.
 */
function BlockRing({
  group,
  run,
  nowMs,
  size = 46,
  timer = true,
}: {
  group: BlockGroup
  run: RunState
  nowMs: number
  size?: number
  timer?: boolean
}) {
  const current = run.current
  const live = run.live && current != null
  const accent =
    (live ? current.color : undefined) ??
    group.color ??
    DEFAULT_GROUP_COLOR

  const cx = size / 2
  const stroke = Math.max(2.5, size / 15)
  const r = (size - stroke) / 2 - 0.5
  const frac = run.finished ? 1 : live ? run.progress : 0

  // Alarms firing inside the current block → radial ticks at sweep angle.
  const ticks = useMemo(() => {
    if (!live || !current) return []
    const start = current.start.getTime()
    const dur = Math.max(1, current.end.getTime() - start)
    return resolveBlockAlarms(group, { includePast: true })
      .filter((a) => a.taskId === current.id && a.fireAt >= start && a.fireAt <= start + dur)
      .map((a) => ({
        key: a.key,
        deg: ((a.fireAt - start) / dur) * 360,
        fired: a.fireAt <= nowMs,
      }))
  }, [group, live, current, nowMs])

  return (
    <span
      className="r2d-ring"
      style={
        {
          width: size,
          height: size,
          '--r2d-ringc': accent,
        } as CSSProperties
      }
      role="img"
      aria-label={
        run.finished
          ? 'Plan complete'
          : live
            ? `${current.title}: ${Math.round(run.progress * 100)}% elapsed`
            : current
              ? `Next block in ${fmtLeft(run.msLeft)}`
              : 'No block'
      }
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        aria-hidden
      >
        <circle
          className="r2d-ring-track"
          cx={cx}
          cy={cx}
          r={r}
          fill="none"
          strokeWidth={stroke}
        />
        {frac > 0 && (
          <circle
            className="r2d-ring-fill"
            cx={cx}
            cy={cx}
            r={r}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            pathLength={1}
            transform={`rotate(-90 ${cx} ${cx})`}
            style={{
              strokeDasharray: 1,
              strokeDashoffset: 1 - frac,
            }}
          />
        )}
        {ticks.map((t) => (
          <line
            key={t.key}
            className={`r2d-ring-tick${t.fired ? ' is-fired' : ''}`}
            x1={cx}
            y1={stroke * 0.2}
            x2={cx}
            y2={stroke * 0.2 + Math.max(3, size * 0.13)}
            strokeWidth={Math.max(1.4, size * 0.035)}
            transform={`rotate(${t.deg} ${cx} ${cx})`}
          />
        ))}
      </svg>
      {timer && (
        <span
          className="r2d-ring-label"
          style={{ fontSize: Math.max(8, size * 0.205) }}
        >
          {run.finished ? '✓' : current ? fmtLeft(run.msLeft) : '—'}
        </span>
      )}
    </span>
  )
}

/**
 * Whole-run segmented progress bar — one segment per block, and like the
 * Live Activity's PlanBar, small red tick marks inside each segment at
 * the fractional position where that block's alarms fire (fired =
 * ~50% opacity, pending = solid red — the ring's convention).
 */
function SegmentedBar({
  run,
  group,
  nowMs,
}: {
  run: RunState
  group: BlockGroup
  nowMs: number
}) {
  const total = run.active.reduce(
    (s, t) =>
      s + Math.max(1, t.end.getTime() - t.start.getTime()) / 60_000,
    0,
  )
  const alarms = useMemo(
    () => resolveBlockAlarms(group, { includePast: true }),
    [group],
  )
  if (total <= 0) return null
  return (
    <div
      className="r2d-segbar"
      role="progressbar"
      aria-label="Plan progress"
      aria-valuemin={0}
      aria-valuemax={run.active.length}
      aria-valuenow={run.doneCount}
    >
      {run.active.map((t) => {
        const dur = Math.max(
          0.25,
          (t.end.getTime() - t.start.getTime()) / 60_000,
        )
        const startMs = t.start.getTime()
        const endMs = t.end.getTime()
        const span = Math.max(1, endMs - startMs)
        const frac =
          nowMs >= endMs
            ? 1
            : nowMs <= startMs
              ? 0
              : (nowMs - startMs) / span
        const ticks = alarms.filter(
          (a) =>
            a.taskId === t.id && a.fireAt >= startMs && a.fireAt < endMs,
        )
        return (
          <div
            key={t.id}
            className="r2d-seg"
            style={
              {
                flexGrow: dur,
                '--r2d-segc': t.color ?? group.color ?? DEFAULT_GROUP_COLOR,
              } as CSSProperties
            }
          >
            <i
              className="r2d-seg-fill"
              style={{ transform: `scaleX(${frac})` }}
            />
            {ticks.map((a) => (
              <i
                key={a.key}
                className={`r2d-seg-tick${
                  a.fireAt <= nowMs ? ' is-fired' : ''
                }`}
                style={{
                  left: `${((a.fireAt - startMs) / span) * 100}%`,
                }}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}

/** The loud delay affordance — main tap inserts an elapsed-sized delay. */
function DelayCluster({
  onGotDelayed,
  onFixedDelay,
}: {
  onGotDelayed: () => void
  onFixedDelay: (minutes: number) => void
}) {
  return (
    <div className="r2d-delay">
      <button
        type="button"
        className="r2d-delay-main"
        onClick={onGotDelayed}
        title="Insert a delay sized to how long this block has already run"
      >
        ⏱ Running late
      </button>
      <button
        type="button"
        className="r2d-delay-sub"
        onClick={() => onFixedDelay(5)}
        title="Push the rest of the run 5 minutes"
      >
        +5
      </button>
      <button
        type="button"
        className="r2d-delay-sub"
        onClick={() => onFixedDelay(15)}
        title="Push the rest of the run 15 minutes"
      >
        +15
      </button>
    </div>
  )
}

function runHeadline(run: RunState): string {
  if (run.finished) return 'DONE'
  return run.live ? 'NOW' : 'UP NEXT'
}

function runTitle(run: RunState): string {
  const current = run.current
  if (run.finished || !current) return 'Plan complete'
  return run.live ? current.title : `Up next: ${current.title}`
}

/** LA glance card — ring left, current block + sub-line right. */
function RingGlance({
  group,
  run,
  nowMs,
  ringSize = 62,
}: {
  group: BlockGroup
  run: RunState
  nowMs: number
  ringSize?: number
}) {
  const current = run.current
  return (
    <div className="r2d-la" style={accentStyle(group)}>
      <div className="r2d-la-head">
        <LiveDot />
        <span className="r2d-kicker">{runHeadline(run)}</span>
        <span className="r2d-la-plan">{group.name || 'Plan'}</span>
        <span className="r2d-la-count-pill">
          {run.doneCount}/{run.active.length}
        </span>
      </div>
      {run.finished || !current ? (
        <h3 className="r2d-la-title">Plan complete</h3>
      ) : (
        <>
          <div className="r2d-la-ringrow">
            <BlockRing
              group={group}
              run={run}
              nowMs={nowMs}
              size={ringSize}
            />
            <span className="r2d-la-ringtext">
              <h3 className="r2d-la-title">{current.title}</h3>
              <p className="r2d-la-sub">
                {run.live
                  ? `until ${fmtClock(current.end)}`
                  : `starts ${fmtClock(current.start)}`}
                {run.next
                  ? ` · next: ${run.next.title} ${fmtClock(run.next.start)}`
                  : ' · last block'}
              </p>
            </span>
          </div>
          <SegmentedBar run={run} group={group} nowMs={nowMs} />
        </>
      )}
    </div>
  )
}

/** Full edit list — title/duration/skip/done/delete, one tap deep. */
function RunEditList({
  group,
  onPatch,
  onRemove,
  onToggleDone,
}: {
  group: BlockGroup
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onToggleDone: (t: Task) => void
}) {
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  return (
    <ul className="r2d-editlist">
      {resolved.map((t) => (
        <li
          key={t.id}
          className={`r2d-editrow${isTaskDisabled(t) ? ' is-off' : ''}`}
        >
          <button
            type="button"
            className={`r2d-done${t.done ? ' is-done' : ''}`}
            onClick={() => onToggleDone(stripResolved(t))}
            aria-label={t.done ? 'Mark not done' : 'Mark done'}
          >
            {t.done ? '✓' : ''}
          </button>
          <span className="r2d-editrow-time">
            {isTaskDisabled(t) ? '—' : fmtClock(t.start)}
          </span>
          <input
            className="r2d-editrow-title"
            value={t.title}
            onChange={(e) => onPatch(t.id, { title: e.target.value })}
            aria-label="Block title"
          />
          <span className="r2d-stepper">
            <button
              type="button"
              aria-label="5 minutes shorter"
              onClick={() =>
                onPatch(t.id, {
                  durationMinutes: Math.max(5, t.durationMinutes - 5),
                })
              }
            >
              −
            </button>
            <b>{formatDurationMinutes(t.durationMinutes)}</b>
            <button
              type="button"
              aria-label="5 minutes longer"
              onClick={() =>
                onPatch(t.id, {
                  durationMinutes: t.durationMinutes + 5,
                })
              }
            >
              +
            </button>
          </span>
          <button
            type="button"
            className="r2d-skip"
            onClick={() => onPatch(t.id, { disabled: !t.disabled })}
          >
            {isTaskDisabled(t) ? 'Restore' : 'Skip'}
          </button>
          <button
            type="button"
            className="r2d-rowx"
            onClick={() => onRemove(t.id)}
            aria-label={`Remove ${t.title}`}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  )
}

/* ------------------------------------------------------------------ */
/* D1 — Tray + ring: C1's bottom tray wearing the Live Activity ring   */
/* ------------------------------------------------------------------ */

function RingTrayDemo({ compact }: { compact?: boolean }) {
  const demo = useShellDemo()
  const [sheetOpen, setSheetOpen] = useState(false)
  const { run, runningGroup, clock } = demo
  const current = run?.current

  const endRun = () => {
    demo.endRun()
    setSheetOpen(false)
  }

  return (
    <div className={`r2d-app${compact ? ' r2d-compact' : ''}`}>
      <div className="r2d-planarea r2d-planarea-tray">
        <PlanSurface demo={demo} />
      </div>

      {runningGroup && run && (
        <>
          {/* Mini-player tray — text flows left→right into the ring. */}
          <div className="r2d-tray" style={accentStyle(runningGroup)}>
            <span className="r2d-tray-mid">
              <button
                type="button"
                className="r2d-tray-hit r2d-tray-hit-col"
                onClick={() => setSheetOpen(true)}
                aria-label="Open the run"
              >
                <span className="r2d-tray-linerow">
                  <b className="r2d-tray-title">{runTitle(run)}</b>
                  <span className="r2d-tray-until">
                    {run.finished
                      ? '✓'
                      : run.live && current
                        ? `until ${fmtClock(current.end)}`
                        : current
                          ? `at ${fmtClock(current.start)}`
                          : ''}
                  </span>
                </span>
                <SegmentedBar
                  run={run}
                  group={runningGroup}
                  nowMs={clock.now}
                />
              </button>
              <span className="r2d-tray-foot">
                <button
                  type="button"
                  className="r2d-tray-next"
                  onClick={() => setSheetOpen(true)}
                  aria-label="Open the run"
                >
                  {run.finished
                    ? 'Tap to wrap up'
                    : run.next
                      ? `next: ${run.next.title} · ${formatDurationMinutes(run.next.durationMinutes)}`
                      : 'last block'}
                </button>
                <span className="r2d-tray-chips">
                  <button
                    type="button"
                    className="r2d-chipbtn"
                    title="Got delayed — insert a spacer sized to how long this block has already run"
                    onClick={demo.gotDelayed}
                  >
                    ⏱ Late
                  </button>
                  <button
                    type="button"
                    className="r2d-chipbtn"
                    title="Insert a 5-minute delay block"
                    onClick={() => demo.insertDelay(5)}
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    className="r2d-chipbtn"
                    title="Insert a 15-minute delay block"
                    onClick={() => demo.insertDelay(15)}
                  >
                    +15
                  </button>
                </span>
              </span>
            </span>
            <BlockRing
              group={runningGroup}
              run={run}
              nowMs={clock.now}
              size={compact ? 42 : 48}
            />
          </div>

          {sheetOpen && (
            <>
              <div
                className="r2d-scrim"
                onMouseDown={() => setSheetOpen(false)}
              />
              <div
                className="r2d-sheet"
                role="dialog"
                aria-label="Run in progress"
                style={accentStyle(runningGroup)}
              >
                <div className="r2d-sheet-grab" aria-hidden />
                <RingGlance
                  group={runningGroup}
                  run={run}
                  nowMs={clock.now}
                  ringSize={compact ? 56 : 64}
                />
                <DelayCluster
                  onGotDelayed={demo.gotDelayed}
                  onFixedDelay={demo.insertDelay}
                />
                <div className="r2d-sheet-scroll">
                  <RunEditList
                    group={runningGroup}
                    onPatch={demo.patchTask}
                    onRemove={demo.removeTask}
                    onToggleDone={demo.toggleDone}
                  />
                </div>
                <div className="r2d-sheet-foot">
                  <button
                    type="button"
                    className="r2d-ghostbtn"
                    onClick={() => setSheetOpen(false)}
                  >
                    Keep planning ↓
                  </button>
                  <button
                    type="button"
                    className="r2d-endbtn"
                    onClick={endRun}
                  >
                    End run
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* D2 — No run screen: run state is a costume on the real plan card    */
/* ------------------------------------------------------------------ */

/**
 * The running group rendered by the REAL BlockGroupPanel in execution
 * mode — every row keeps plan-list grammar (tap → full edit form, drag
 * to reorder, color/disable/··· affordances, Custom + Library add row)
 * plus real per-block done toggles. The costume wrapper hides the
 * panel's own anchor/status/action rows (CSS) and supplies the run
 * additions as frame chrome: ▶ Started anchor row, loud delay, and a
 * live Ends~/late footer. Now-cursor: the panel's `task-card-current`
 * tracks real wall-clock time, so the demo marks the current row via
 * `data-now-index` ↔ `data-task-index` pairs in CSS instead.
 */
function RunCostumePanel({
  plan,
  group,
  nowMs,
}: {
  plan: PlanApi
  group: BlockGroup
  nowMs: number
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  return (
    <BlockGroupPanel
      group={group}
      collapsedLabel={group.name?.trim() || 'Plan'}
      canDeleteGroup={false}
      canMoveGroupUp={false}
      canMoveGroupDown={false}
      busy={false}
      mode="execution"
      pushedEvents={[]}
      pushSnapshots={[]}
      editingId={editingId}
      onEditingIdChange={setEditingId}
      onInsertTask={(task, index) =>
        plan.insertTaskAt(group.id, task, index)
      }
      onUpdate={(task) => plan.updateTask(group.id, task)}
      onRemove={(id) => plan.removeTask(group.id, id)}
      onReorder={(from, to) => plan.reorderTasks(group.id, from, to)}
      onAnchorChange={(anchor) => plan.setAnchor(group.id, anchor)}
      onDeleteGroup={noop}
      onDuplicateGroup={noop}
      onArchiveGroup={noop}
      onMoveGroupUp={noop}
      onMoveGroupDown={noop}
      onSaveCheckpoint={() => plan.saveCheckpoint(group.id)}
      onRevertToCheckpoint={() => plan.revertToCheckpoint(group.id)}
      onGotDelayed={() =>
        plan.insertGotDelayed(group.id, new Date(nowMs), true)
      }
      onIntendedEndChange={(iso) =>
        plan.setIntendedEndAt(group.id, iso)
      }
      onSetGroupEnabled={(enabled) =>
        plan.setGroupEnabled(group.id, enabled)
      }
      onOpenCommit={noop}
      onDeleteFromCalendar={noop}
      onTaskEditPreview={noop}
      onOpenName={noop}
      onSetGroupColor={(color) => plan.setGroupColor(group.id, color)}
      blockLibrary={EMPTY_LIBRARY}
      onAddFromLibrary={(inputs, index) =>
        plan.insertTasksAt(group.id, inputs, index ?? group.tasks.length)
      }
      onAddToLibrary={noop}
      timeStepMinutes={5}
      defaultBlockMinutes={DEFAULT_MINUTES}
      isExecutingPlan
    />
  )
}

/**
 * The costumed running group — a real plan card wearing run state.
 * Header: live dot, kicker, name, done count, block ring, End run.
 * Anchor row: "▶ Started" treatment over the ordinary, still-working
 * Starts⇄Ends toggle + editable time. Rows: the real panel. Footer:
 * loud delay + live Ends~/status chip + editable intended-end target.
 */
function CostumedRunGroup({
  demo,
  group,
  run,
  nowMs,
  flash,
  cardRef,
}: {
  demo: ShellDemo
  group: BlockGroup
  run: RunState
  nowMs: number
  flash: boolean
  cardRef: (el: HTMLDivElement | null) => void
}) {
  const anchor = group.anchor
  // Raw-list index of the "you are here" block — the live one, or the
  // next upcoming one between blocks. -1 once the stack has finished.
  const nowIndex = run.current
    ? group.tasks.findIndex((t) => t.id === run.current!.id)
    : -1
  const status = useMemo(() => getStackEndStatus(group), [group])
  const active = useMemo(
    () =>
      resolveStack(group.tasks, anchor).filter(
        (t) => !isTaskDisabled(t),
      ),
    [group, anchor],
  )
  const first = active[0]
  const last = active.at(-1)

  return (
    <div
      ref={cardRef}
      className={`r2d-runskin${flash ? ' is-flash' : ''}`}
      style={accentStyle(group)}
      data-now-index={nowIndex}
      data-anchor-kind={anchor.kind}
      role="group"
      aria-label={`${group.name || 'Plan'} — running`}
    >
      <div className="r2d-runskin-head">
        <LiveDot />
        <span className="r2d-kicker">{runHeadline(run)}</span>
        <b className="r2d-runskin-name">{group.name || 'Plan'}</b>
        <span className="r2d-la-count-pill">
          {run.doneCount}/{run.active.length}
        </span>
        <BlockRing
          group={group}
          run={run}
          nowMs={nowMs}
          size={42}
        />
        <button
          type="button"
          className="r2d-endbtn"
          onClick={demo.endRun}
        >
          End run
        </button>
      </div>

      {/* The anchor keeps working mid-run — kind toggle + editable
          time — it just wears the "in progress" treatment. */}
      <div className="r2d-anchor">
        <span className="r2d-anchor-kicker">
          {anchor.kind === 'start' ? '▶ Started' : '◀ Ends'}
        </span>
        <div className="segmented segmented-sm segmented-single">
          <button
            type="button"
            className="active"
            aria-pressed={anchor.kind === 'end'}
            title="Flip between start-anchored and end-anchored — the stack keeps its times"
            onClick={() =>
              demo.plan.setAnchor(
                group.id,
                toggleAnchorPreservingStack(
                  anchor,
                  stackDurationMinutes(group.tasks),
                ),
              )
            }
          >
            {anchor.kind === 'start' ? 'Starts' : 'Ends'}
          </button>
        </div>
        <span className="r2d-anchor-at muted">at</span>
        <input
          className="r2d-anchor-time"
          type="time"
          step={300}
          aria-label={
            anchor.kind === 'start'
              ? 'Run start time'
              : 'Run end time'
          }
          value={toLocalTimeValue(anchor.at)}
          onChange={(e) => {
            const next = fromLocalTimeValue(e.target.value, anchor.at)
            if (next !== anchor.at) {
              demo.plan.setAnchor(group.id, { ...anchor, at: next })
            }
          }}
        />
        {first && last && (
          <span className="r2d-anchor-range muted">
            {fmtClock(first.start)}–{fmtClock(last.end)}
          </span>
        )}
      </div>

      <RunCostumePanel plan={demo.plan} group={group} nowMs={nowMs} />

      <DelayCluster
        onGotDelayed={demo.gotDelayed}
        onFixedDelay={demo.insertDelay}
      />

      <div className="r2d-runstatus" role="status">
        <span className="r2d-runstatus-ends">
          {run.finished ? 'Ended' : 'Ends'} ~
          {fmtClock(status?.actualEnd ?? last?.end ?? new Date(nowMs))}
        </span>
        {status && (
          <span
            className={`r2d-chip${
              status.kind === 'late'
                ? ' is-late'
                : status.kind === 'early'
                  ? ' is-early'
                  : ' is-ok'
            }`}
          >
            {status.kind === 'late'
              ? `${status.delayedMinutes}m late`
              : status.kind === 'early'
                ? `${status.earlyMinutes}m early`
                : 'on time'}
          </span>
        )}
        {group.intendedEndAt && (
          <label className="r2d-goal">
            <span className="muted">target</span>
            <input
              type="time"
              step={300}
              aria-label="Intended end time"
              value={toLocalTimeValue(group.intendedEndAt)}
              onChange={(e) =>
                demo.plan.setIntendedEndAt(
                  group.id,
                  fromLocalTimeValue(
                    e.target.value,
                    group.intendedEndAt!,
                  ),
                )
              }
            />
          </label>
        )}
      </div>
    </div>
  )
}

function CostumedPlanDemo({ compact }: { compact?: boolean }) {
  const demo = useShellDemo()
  const { run, runningGroup, clock } = demo
  const runCardEl = useRef<HTMLDivElement | null>(null)
  const flashTimer = useRef<number | undefined>(undefined)
  const [flash, setFlash] = useState(false)

  useEffect(
    () => () => window.clearTimeout(flashTimer.current),
    [],
  )

  /** The tray is only a mirror — tapping jumps to the costumed group. */
  const jumpToRun = () => {
    runCardEl.current?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    })
    setFlash(true)
    window.clearTimeout(flashTimer.current)
    flashTimer.current = window.setTimeout(() => setFlash(false), 1600)
  }

  const renderGroup = (g: BlockGroup): ReactNode =>
    g.id === demo.runningId && run ? (
      <CostumedRunGroup
        demo={demo}
        group={g}
        run={run}
        nowMs={clock.now}
        flash={flash}
        cardRef={(el) => {
          runCardEl.current = el
        }}
      />
    ) : (
      <GroupPanelCard
        plan={demo.plan}
        group={g}
        runningId={demo.runningId}
        nowMs={clock.now}
        onStartRun={demo.startRun}
      />
    )

  return (
    <div className={`r2d-app${compact ? ' r2d-compact' : ''}`}>
      <div className="r2d-planarea r2d-planarea-tray">
        <PlanSurface demo={demo} renderGroup={renderGroup} />
      </div>

      {runningGroup && run && (
        <div
          className="r2d-tray r2d-tray-mirror"
          style={accentStyle(runningGroup)}
        >
          <button
            type="button"
            className="r2d-tray-hit"
            onClick={jumpToRun}
            aria-label="Jump to the running plan"
            title="Jump to the running plan"
          >
            <BlockRing
              group={runningGroup}
              run={run}
              nowMs={clock.now}
              size={compact ? 38 : 42}
            />
            <span className="r2d-tray-mid">
              <span className="r2d-tray-linerow">
                <b className="r2d-tray-title">{runTitle(run)}</b>
                <span className="r2d-tray-until">
                  {run.finished
                    ? '✓'
                    : run.live && run.current
                      ? `until ${fmtClock(run.current.end)}`
                      : run.current
                        ? `at ${fmtClock(run.current.start)}`
                        : ''}
                </span>
              </span>
              <span className="r2d-tray-next">
                {runningGroup.name || 'Plan'} · tap to jump to it ↗
              </span>
            </span>
          </button>
          <button
            type="button"
            className="r2d-delay-loud"
            onClick={demo.gotDelayed}
          >
            ⏱ Late
          </button>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The lab                                                             */
/* ------------------------------------------------------------------ */

export function ShellD() {
  return (
    <>
      <LabSection
        tag="D1"
        title="Tray + ring — the bottom tray, glanceable like the lock screen"
        hint="Hit “Start plan” on Morning push. The C1 tray docks at the bottom: text flows left→right into the Live Activity ring on the right — it sweeps clockwise from 12 o'clock through the current block only (not the whole run), countdown centered; between blocks it sits empty counting down to the next start. Red ticks mark alarms both on the ring and inside each bar segment (“Deep work” has two seeded). The running group wears the app's real .block-group-running treatment in the list. Tap the tray for the edit half-sheet; ⏱ Late / +5 / +15 sit as quiet chips under the bar."
      >
        <div className="r2d-frames">
          <DesktopFrame>
            <RingTrayDemo />
          </DesktopFrame>
          <PhoneFrame>
            <RingTrayDemo compact />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="D2"
        title="No run screen — the plan card itself puts on the costume"
        hint="Run mode = attributes layered onto the normal, fully editable plan list, not a screen. Start Morning push: it's the same real panel — tap a row for the full edit form, drag to reorder, ··· menus, Custom/Library add — wearing run state: a “▶ Started” anchor row that still edits + flips Starts⇄Ends, real done toggles per block (struck + collapsed; cleared on End, like the app), a now-bar pinned to the current row's edge, the loud inline delay dropping real spacers, and a live “Ends ~11:47a” + on-time/late chip with an editable target. The bottom bar is only an ambient mirror — tap it to scroll to + flash the running card. Zero run views."
      >
        <div className="r2d-frames">
          <DesktopFrame>
            <CostumedPlanDemo />
          </DesktopFrame>
          <PhoneFrame>
            <CostumedPlanDemo compact />
          </PhoneFrame>
        </div>
      </LabSection>
    </>
  )
}
