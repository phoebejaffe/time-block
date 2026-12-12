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
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  resolveStack,
  type BlockGroup,
  type BlockLibrary,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './ShellC.css'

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
      createTask({ title: 'Deep work', durationMinutes: 60 }),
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
      [
        {
          title: 'Delay',
          durationMinutes: minutes,
          delay: true,
        },
      ],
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

function DesktopFrame({
  children,
}: {
  children: ReactNode
}) {
  return (
    <div className="r2c-mock">
      <div className="r2c-frame">
        <div className="r2c-chrome">
          <span className="r2c-chrome-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className="r2c-chrome-title muted">Time Block</span>
        </div>
        <div className="r2c-frame-body">{children}</div>
      </div>
      <p className="r2c-frame-label muted">Desktop / wide</p>
    </div>
  )
}

function PhoneFrame({
  children,
}: {
  children: ReactNode
}) {
  return (
    <div className="r2c-mock">
      <div className="r2c-phone">
        <div className="r2c-phone-notch" aria-hidden />
        <div className="r2c-phone-body">{children}</div>
        <div className="r2c-phone-home" aria-hidden />
      </div>
      <p className="r2c-frame-label muted">Phone · 375px</p>
    </div>
  )
}

function ClockChip({
  now,
  onReset,
}: {
  now: number
  onReset: () => void
}) {
  return (
    <button
      type="button"
      className="r2c-clockchip"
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
    <div className="r2c-grid">
      {ticks.map((min) => (
        <div
          key={min}
          className="r2c-grid-tick"
          style={{ top: `${pct(min)}%` }}
        >
          <span>{fmtHourTick(min)}</span>
        </div>
      ))}
      {events.map((ev) => (
        <div
          key={`${ev.title}-${ev.startMin}`}
          className="r2c-grid-event"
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
                'r2c-grid-block',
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
              <span>{isTaskDelay(t) ? '⏱ ' : ''}{t.title}</span>
              <em>{fmtClock(t.start)}</em>
            </div>
          )
        })
      })}
      {nowMin > GRID_START_MIN && nowMin < GRID_END_MIN && (
        <div
          className="r2c-nowline"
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
    <aside className="r2c-calpop" aria-label="Today’s calendar">
      <div className="r2c-calpop-head">
        <span className="r2c-calpop-title">Today</span>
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
/* Plan column — the real BlockGroupPanel, stacked like the app        */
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

/** Header + scrollable stack of real plan panels + summoned calendar. */
function PlanSurface({
  demo,
}: {
  demo: ShellDemo
}) {
  return (
    <>
      <div className="r2c-topbar">
        <span className="r2c-topbar-title">Plans</span>
        <span className="r2c-topbar-right">
          <ClockChip now={demo.clock.now} onReset={demo.clock.reset} />
          <button
            type="button"
            className="r2c-caltoggle"
            aria-pressed={demo.calOpen}
            onClick={() => demo.setCalOpen((o) => !o)}
          >
            ◷ Calendar
          </button>
        </span>
      </div>
      <div className="r2c-plans">
        {demo.plan.plan.groups.map((g) => (
          <GroupPanelCard
            key={g.id}
            plan={demo.plan}
            group={g}
            runningId={demo.runningId}
            nowMs={demo.clock.now}
            onStartRun={demo.startRun}
          />
        ))}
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
/* Live-Activity-styled run pieces (near-black card, accent-driven)    */
/* ------------------------------------------------------------------ */

function accentStyle(group: BlockGroup): CSSProperties {
  return {
    '--r2c-accent': group.color ?? DEFAULT_GROUP_COLOR,
  } as CSSProperties
}

function LiveDot() {
  return <span className="r2c-livedot" aria-hidden />
}

/** Whole-run segmented progress bar — one segment per block. */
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
  if (total <= 0) return null
  return (
    <div
      className="r2c-segbar"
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
        const frac =
          nowMs >= t.end.getTime()
            ? 1
            : nowMs <= t.start.getTime()
              ? 0
              : (nowMs - t.start.getTime()) /
                Math.max(1, t.end.getTime() - t.start.getTime())
        return (
          <div
            key={t.id}
            className="r2c-seg"
            style={
              {
                flexGrow: dur,
                '--r2c-segc': t.color ?? group.color ?? DEFAULT_GROUP_COLOR,
              } as CSSProperties
            }
          >
            <i className="r2c-seg-fill" style={{ transform: `scaleX(${frac})` }} />
          </div>
        )
      })}
    </div>
  )
}

/**
 * The LA glance card — near-black surface; group accent drives the live
 * dot, the lightened current fill and the muted upcoming track.
 */
function RunGlance({
  group,
  run,
  nowMs,
  compact,
}: {
  group: BlockGroup
  run: RunState
  nowMs: number
  compact?: boolean
}) {
  const current = run.current
  return (
    <div className="r2c-la" style={accentStyle(group)}>
      <div className="r2c-la-head">
        <LiveDot />
        <span className="r2c-kicker">
          {run.finished ? 'DONE' : run.live ? 'NOW' : 'UP NEXT'}
        </span>
        <span className="r2c-la-plan">{group.name || 'Plan'}</span>
        <span className="r2c-la-count-pill">
          {run.doneCount}/{run.active.length}
        </span>
      </div>
      {run.finished || !current ? (
        <h3 className="r2c-la-title">Plan complete</h3>
      ) : (
        <>
          <div className="r2c-la-nowrow">
            <h3 className="r2c-la-title">{current.title}</h3>
            <span
              className={`r2c-count${compact ? ' r2c-count-sm' : ''}`}
            >
              {fmtLeft(run.msLeft)}
            </span>
          </div>
          <SegmentedBar run={run} group={group} nowMs={nowMs} />
          <p className="r2c-la-sub">
            {run.live
              ? `until ${fmtClock(current.end)}`
              : `starts ${fmtClock(current.start)}`}
            {run.next
              ? ` · next: ${run.next.title} ${fmtClock(run.next.start)}`
              : ' · last block'}
          </p>
        </>
      )}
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
    <div className="r2c-delay">
      <button
        type="button"
        className="r2c-delay-main"
        onClick={onGotDelayed}
        title="Insert a delay sized to how long this block has already run"
      >
        ⏱ Running late
      </button>
      <button
        type="button"
        className="r2c-delay-sub"
        onClick={() => onFixedDelay(5)}
        title="Push the rest of the run 5 minutes"
      >
        +5
      </button>
      <button
        type="button"
        className="r2c-delay-sub"
        onClick={() => onFixedDelay(15)}
        title="Push the rest of the run 15 minutes"
      >
        +15
      </button>
    </div>
  )
}

/** Condensed queue — remaining blocks, tap a row to toggle done. */
function RunQueue({
  run,
  group,
  onToggleDone,
}: {
  run: RunState
  group: BlockGroup
  onToggleDone: (t: Task) => void
}) {
  return (
    <ul className="r2c-queue" style={accentStyle(group)}>
      {run.active.map((t, i) => {
        const isNow = i === run.currentIdx && !run.finished
        const done = t.done === true
        return (
          <li key={t.id}>
            <button
              type="button"
              className={[
                'r2c-queue-row',
                isNow ? 'is-now' : '',
                done ? 'is-done' : '',
                t.delay ? 'is-delay' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => onToggleDone(t)}
              title={done ? 'Mark not done' : 'Mark done'}
            >
              <span className="r2c-queue-check" aria-hidden>
                {done ? '✓' : ''}
              </span>
              <span className="r2c-queue-time">
                {fmtClock(t.start)}
              </span>
              <span className="r2c-queue-title">
                {isTaskDelay(t) ? '⏱ ' : ''}
                {t.title}
              </span>
              <span className="r2c-queue-dur">
                {formatDurationMinutes(t.durationMinutes)}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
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
    <ul className="r2c-editlist">
      {resolved.map((t) => (
        <li
          key={t.id}
          className={`r2c-editrow${isTaskDisabled(t) ? ' is-off' : ''}`}
        >
          <button
            type="button"
            className={`r2c-done${t.done ? ' is-done' : ''}`}
            onClick={() => onToggleDone(stripResolved(t))}
            aria-label={t.done ? 'Mark not done' : 'Mark done'}
          >
            {t.done ? '✓' : ''}
          </button>
          <span className="r2c-editrow-time">
            {isTaskDisabled(t) ? '—' : fmtClock(t.start)}
          </span>
          <input
            className="r2c-editrow-title"
            value={t.title}
            onChange={(e) => onPatch(t.id, { title: e.target.value })}
            aria-label="Block title"
          />
          <span className="r2c-stepper">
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
            className="r2c-skip"
            onClick={() => onPatch(t.id, { disabled: !t.disabled })}
          >
            {isTaskDisabled(t) ? 'Restore' : 'Skip'}
          </button>
          <button
            type="button"
            className="r2c-rowx"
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
/* C1 — Bottom tray                                                    */
/* ------------------------------------------------------------------ */

function TrayDemo({ compact }: { compact?: boolean }) {
  const demo = useShellDemo()
  const [sheetOpen, setSheetOpen] = useState(false)
  const { run, runningGroup, clock } = demo
  const current = run?.current

  const endRun = () => {
    demo.endRun()
    setSheetOpen(false)
  }

  return (
    <div className={`r2c-app${compact ? ' r2c-compact' : ''}`}>
      <div className="r2c-planarea r2c-planarea-tray">
        <PlanSurface demo={demo} />
      </div>

      {runningGroup && run && (
        <>
          {/* Mini-player tray — the whole thing is the "raise" button. */}
          <div
            className="r2c-tray"
            style={accentStyle(runningGroup)}
          >
            <button
              type="button"
              className="r2c-tray-hit"
              onClick={() => setSheetOpen(true)}
              aria-label="Open the run"
            >
              <LiveDot />
              <span className="r2c-tray-mid">
                <span className="r2c-tray-linerow">
                  <b className="r2c-tray-title">
                    {run.finished
                      ? 'Plan complete'
                      : run.live && current
                        ? current.title
                        : current
                          ? `Up next: ${current.title}`
                          : 'Plan complete'}
                  </b>
                  <span className="r2c-count r2c-count-tray">
                    {run.finished ? '✓' : fmtLeft(run.msLeft)}
                  </span>
                </span>
                <SegmentedBar
                  run={run}
                  group={runningGroup}
                  nowMs={clock.now}
                />
                <span className="r2c-tray-next">
                  {run.finished
                    ? 'Tap to wrap up'
                    : run.next
                      ? `next: ${run.next.title} · ${formatDurationMinutes(run.next.durationMinutes)}`
                      : 'last block'}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="r2c-delay-loud"
              onClick={demo.gotDelayed}
            >
              ⏱ Late
            </button>
          </div>

          {sheetOpen && (
            <>
              <div
                className="r2c-scrim"
                onMouseDown={() => setSheetOpen(false)}
              />
              <div
                className="r2c-sheet"
                role="dialog"
                aria-label="Run in progress"
                style={accentStyle(runningGroup)}
              >
                <div className="r2c-sheet-grab" aria-hidden />
                <RunGlance
                  group={runningGroup}
                  run={run}
                  nowMs={clock.now}
                  compact
                />
                <DelayCluster
                  onGotDelayed={demo.gotDelayed}
                  onFixedDelay={demo.insertDelay}
                />
                <div className="r2c-sheet-scroll">
                  <RunEditList
                    group={runningGroup}
                    onPatch={demo.patchTask}
                    onRemove={demo.removeTask}
                    onToggleDone={demo.toggleDone}
                  />
                </div>
                <div className="r2c-sheet-foot">
                  <button
                    type="button"
                    className="r2c-ghostbtn"
                    onClick={() => setSheetOpen(false)}
                  >
                    Keep planning ↓
                  </button>
                  <button
                    type="button"
                    className="r2c-endbtn"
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
/* C2 — The run column                                                 */
/* ------------------------------------------------------------------ */

function ColumnDemo({ compact }: { compact?: boolean }) {
  const demo = useShellDemo()
  const [colOpen, setColOpen] = useState(true)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const { run, runningGroup, clock } = demo

  const startRun = (groupId: string) => {
    demo.startRun(groupId)
    setColOpen(true)
  }
  const demoWithStart: ShellDemo = { ...demo, startRun }

  return (
    <div
      className={`r2c-app r2c-app-col${compact ? ' r2c-compact' : ''}`}
    >
      <div className="r2c-planarea r2c-planarea-col">
        <PlanSurface demo={demoWithStart} />
      </div>

      {runningGroup &&
        run &&
        (colOpen ? (
          <aside
            className="r2c-runcol"
            style={accentStyle(runningGroup)}
            aria-label="Run in progress"
          >
            <div className="r2c-runcol-head">
              <button
                type="button"
                className="r2c-col-x"
                onClick={() => setColOpen(false)}
                aria-label="Collapse run column"
                title="Collapse to rail"
              >
                »
              </button>
            </div>
            <RunGlance
              group={runningGroup}
              run={run}
              nowMs={clock.now}
              compact
            />
            <DelayCluster
              onGotDelayed={demo.gotDelayed}
              onFixedDelay={demo.insertDelay}
            />
            <div className="r2c-runcol-queue">
              <RunQueue
                run={run}
                group={runningGroup}
                onToggleDone={demo.toggleDone}
              />
            </div>
            <button
              type="button"
              className="r2c-adjust"
              aria-expanded={adjustOpen}
              onClick={() => setAdjustOpen((o) => !o)}
            >
              {adjustOpen ? '▾ Adjust' : '▸ Adjust…'}
            </button>
            {adjustOpen && (
              <div className="r2c-runcol-edit">
                <RunEditList
                  group={runningGroup}
                  onPatch={demo.patchTask}
                  onRemove={demo.removeTask}
                  onToggleDone={demo.toggleDone}
                />
              </div>
            )}
            <div className="r2c-runcol-foot">
              <button
                type="button"
                className="r2c-endbtn"
                onClick={demo.endRun}
              >
                End run
              </button>
            </div>
          </aside>
        ) : (
          <button
            type="button"
            className="r2c-runrail"
            style={accentStyle(runningGroup)}
            onClick={() => setColOpen(true)}
            aria-label="Expand run column"
            title="Run in progress — expand"
          >
            <LiveDot />
            <span className="r2c-runrail-text">
              {runningGroup.name || 'Run'} ·{' '}
              {run.current && !run.finished
                ? fmtLeft(run.msLeft)
                : 'done'}
            </span>
          </button>
        ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* C3 — Floating run card                                              */
/* ------------------------------------------------------------------ */

type FloatMode = 'pill' | 'card' | 'edit'

function FloatDemo({ compact }: { compact?: boolean }) {
  const demo = useShellDemo()
  const [mode, setMode] = useState<FloatMode>('card')
  const { run, runningGroup, clock } = demo
  const current = run?.current

  const startRun = (groupId: string) => {
    demo.startRun(groupId)
    setMode('card')
  }
  const endRun = () => {
    demo.endRun()
    setMode('card')
  }

  const demoWithStart: ShellDemo = { ...demo, startRun }

  return (
    <div className={`r2c-app${compact ? ' r2c-compact' : ''}`}>
      <div className="r2c-planarea r2c-planarea-full">
        <PlanSurface demo={demoWithStart} />
      </div>

      {runningGroup && run && mode === 'pill' && (
        <button
          type="button"
          className="r2c-pill"
          style={accentStyle(runningGroup)}
          onClick={() => setMode('card')}
          aria-label="Open the run"
        >
          <LiveDot />
          <b>
            {run.finished
              ? 'Plan complete'
              : run.live && current
                ? current.title
                : current
                  ? `Up next: ${current.title}`
                  : 'Plan'}
          </b>
          <span className="r2c-count r2c-count-pill">
            {run.finished ? '✓' : fmtLeft(run.msLeft)}
          </span>
        </button>
      )}

      {runningGroup && run && mode === 'card' && (
        <div
          className="r2c-floatcard"
          style={accentStyle(runningGroup)}
          role="status"
        >
          <RunGlance
            group={runningGroup}
            run={run}
            nowMs={clock.now}
            compact
          />
          <div className="r2c-float-actions">
            <button
              type="button"
              className="r2c-delay-loud"
              onClick={demo.gotDelayed}
            >
              ⏱ Late
            </button>
            <button
              type="button"
              className="r2c-ghostbtn"
              onClick={() => setMode('edit')}
            >
              Adjust…
            </button>
            <button
              type="button"
              className="r2c-minbtn"
              onClick={() => setMode('pill')}
              aria-label="Collapse to pill"
              title="Collapse"
            >
              —
            </button>
          </div>
        </div>
      )}

      {runningGroup && run && mode === 'edit' && (
        <div
          className="r2c-floatcard r2c-floatcard-edit"
          style={accentStyle(runningGroup)}
          role="dialog"
          aria-label="Adjust the run"
        >
          <div className="r2c-float-edithead">
            <span className="r2c-kicker">ADJUST · {runningGroup.name}</span>
            <button
              type="button"
              className="r2c-col-x"
              onClick={() => setMode('card')}
              aria-label="Back to glance"
            >
              ×
            </button>
          </div>
          <DelayCluster
            onGotDelayed={demo.gotDelayed}
            onFixedDelay={demo.insertDelay}
          />
          <div className="r2c-sheet-scroll">
            <RunEditList
              group={runningGroup}
              onPatch={demo.patchTask}
              onRemove={demo.removeTask}
              onToggleDone={demo.toggleDone}
            />
          </div>
          <div className="r2c-float-actions">
            <button
              type="button"
              className="r2c-ghostbtn"
              onClick={() => setMode('card')}
            >
              ← Glance
            </button>
            <button
              type="button"
              className="r2c-endbtn"
              onClick={endRun}
            >
              End run
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The lab                                                             */
/* ------------------------------------------------------------------ */

export function ShellC() {
  return (
    <>
      <LabSection
        tag="C1"
        title="Bottom tray — the run docks as a mini-player"
        hint="Hit “Start plan” on Morning push. The run lives in a Live-Activity-dark tray docked at the bottom edge: current block + countdown + segmented bar + next-up inline, one loud “Late” button. Tap the tray for the half-sheet (edit rows, done toggles, End run); the plan list keeps scrolling behind it. ◷ Calendar summons the day over the plan."
      >
        <div className="r2c-frames">
          <DesktopFrame>
            <TrayDemo />
          </DesktopFrame>
          <PhoneFrame>
            <TrayDemo compact />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="C2"
        title="Run column — a dedicated costumed strip of the frame"
        hint="Start a run and a right-hand column appears that only exists while running: accent-tinted dark panel, glance card up top, condensed queue, loud delay, “Adjust” opens edit controls one tap deep. Hit » to collapse it to a slim accent rail. On the phone it docks as a bottom sheet."
      >
        <div className="r2c-frames">
          <DesktopFrame>
            <ColumnDemo />
          </DesktopFrame>
          <PhoneFrame>
            <ColumnDemo compact />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="C3"
        title="Floating run card — picture-in-picture"
        hint="The run is an anchored floating card in the bottom-right corner over the full-bleed plan list. It snaps between a collapsed pill, the LA glance card, and an expanded edit sheet — no dragging, just states. On the phone the card docks to the bottom edge."
      >
        <div className="r2c-frames">
          <DesktopFrame>
            <FloatDemo />
          </DesktopFrame>
          <PhoneFrame>
            <FloatDemo compact />
          </PhoneFrame>
        </div>
      </LabSection>
    </>
  )
}
