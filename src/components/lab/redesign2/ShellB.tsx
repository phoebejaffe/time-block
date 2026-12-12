import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { usePlan } from '../../../hooks/usePlan'
import { BlockGroupPanel } from '../../TaskSidebar'
import {
  DEFAULT_GROUP_COLOR,
  createBlockGroup,
  createTask,
  formatDurationMinutes,
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './ShellB.css'

/* ------------------------------------------------------------------ */
/* Shared mock data + helpers                                          */
/* ------------------------------------------------------------------ */

const noop = () => {}
const DEFAULT_MINUTES = 30

type CalEvent = { title: string; startMin: number; endMin: number }

const GRID_START_MIN = 7 * 60
const GRID_END_MIN = 20 * 60

const DAY_EVENTS: CalEvent[] = [
  { title: 'Standup', startMin: 9 * 60 + 30, endMin: 9 * 60 + 45 },
  { title: 'Focus hold', startMin: 10 * 60, endMin: 11 * 60 },
  { title: 'Dentist', startMin: 13 * 60, endMin: 14 * 60 },
  { title: '1:1 · Maya', startMin: 15 * 60 + 30, endMin: 16 * 60 },
  { title: 'Pick up package', startMin: 17 * 60 + 45, endMin: 18 * 60 },
]

function todayAt(hours: number, minutes = 0): Date {
  const d = new Date()
  d.setHours(hours, minutes, 0, 0)
  return d
}

function seedGroups(): BlockGroup[] {
  return [
    createBlockGroup({
      name: 'Morning push',
      color: '#00893d',
      anchor: { kind: 'start', at: todayAt(9, 0).toISOString() },
      tasks: [
        createTask({ title: 'Shower', durationMinutes: 20 }),
        createTask({ title: 'Coffee + email', durationMinutes: 25 }),
        createTask({ title: 'Deep work', durationMinutes: 90 }),
        createTask({ title: 'Lunch', durationMinutes: 45 }),
        createTask({ title: 'Errands', durationMinutes: 40 }),
        createTask({ title: 'Reading', durationMinutes: 30 }),
      ],
    }),
    createBlockGroup({
      name: 'Evening reset',
      color: '#8156c0',
      anchor: { kind: 'start', at: todayAt(17, 30).toISOString() },
      tasks: [
        createTask({ title: 'Walk', durationMinutes: 30 }),
        createTask({ title: 'Dinner', durationMinutes: 45 }),
        createTask({ title: 'Tidy + prep tomorrow', durationMinutes: 20 }),
        createTask({ title: 'Stretch', durationMinutes: 15 }),
        createTask({ title: 'Journal', durationMinutes: 15 }),
        createTask({ title: 'Set out clothes', durationMinutes: 10 }),
      ],
    }),
  ]
}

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

function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes()
}

function accentOf(group: BlockGroup): string {
  return group.color?.trim() || DEFAULT_GROUP_COLOR
}

/**
 * A fake wall clock so run-mode demos work at any real hour. Ticks ~30×
 * real time (7.5 fake seconds per 250ms tick) so countdowns feel live.
 */
const DEMO_START_H = 8
const DEMO_START_M = 55

function useDemoClock() {
  const [ms, setMs] = useState(() =>
    todayAt(DEMO_START_H, DEMO_START_M).getTime(),
  )
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => m + 7_500), 250)
    return () => window.clearInterval(id)
  }, [])
  return {
    nowMs: ms,
    now: new Date(ms),
    setMs,
    reset: () => setMs(todayAt(DEMO_START_H, DEMO_START_M).getTime()),
  }
}

type RunState = {
  /** Non-disabled resolved blocks. */
  active: ResolvedTask[]
  /** Block containing now, else the next upcoming one, else null. */
  current: ResolvedTask | null
  currentIdx: number
  next: ResolvedTask | null
  /** True while now is inside `current` (vs. waiting for it to start). */
  live: boolean
  finished: boolean
  doneCount: number
}

function useRunState(
  group: BlockGroup | undefined,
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
    return {
      active,
      current,
      currentIdx,
      next,
      finished,
      live: inIdx >= 0,
      doneCount,
    }
  }, [group, nowMs])
}

/**
 * One prototype shell instance: a seeded two-group plan, a demo clock, and
 * the run lifecycle (start → in-list transform → end).
 */
function useShellDemo() {
  const plan = usePlan()
  const { replacePlan } = plan
  useEffect(() => {
    replacePlan({ groups: seedGroups() })
  }, [replacePlan])
  const clock = useDemoClock()
  const [runningId, setRunningId] = useState<string | null>(null)

  const startRun = (groupId: string) => {
    const g = plan.plan.groups.find((x) => x.id === groupId)
    if (!g) return
    // Real execution prep (flips to Starts, pins the today's occurrence),
    // then jump the demo clock a few minutes into the stack so the run is
    // visibly live.
    plan.beginExecution(groupId, clock.now)
    const first = resolveStack(g.tasks, g.anchor).find(
      (t) => !isTaskDisabled(t),
    )
    if (first) clock.setMs(first.start.getTime() + 7 * 60_000)
    setRunningId(groupId)
  }

  const endRun = () => {
    if (runningId) plan.clearIntendedEndAt(runningId)
    setRunningId(null)
  }

  /** Patch one task in a group (no-op if it vanished mid-edit). */
  const patchTask = (
    groupId: string,
    taskId: string,
    patch: Partial<Task>,
  ) => {
    const g = plan.plan.groups.find((x) => x.id === groupId)
    const t = g?.tasks.find((x) => x.id === taskId)
    if (g && t) plan.updateTask(groupId, { ...t, ...patch })
  }

  /** "Running late" — insert a real delay spacer right after the live
   *  block (or before the next upcoming one), pushing the rest +minutes. */
  const delay = (groupId: string, minutes: number) => {
    const g = plan.plan.groups.find((x) => x.id === groupId)
    if (!g) return
    const resolved = resolveStack(g.tasks, g.anchor)
    const liveIdx = resolved.findIndex(
      (t) =>
        !isTaskDisabled(t) &&
        t.start.getTime() <= clock.nowMs &&
        clock.nowMs < t.end.getTime(),
    )
    const nextIdx = resolved.findIndex(
      (t) => !isTaskDisabled(t) && t.start.getTime() > clock.nowMs,
    )
    const insertIndex =
      liveIdx >= 0 ? liveIdx + 1 : nextIdx >= 0 ? nextIdx : g.tasks.length
    plan.insertTaskAt(
      groupId,
      createTask({ title: 'Delay', durationMinutes: minutes, delay: true }),
      insertIndex,
    )
  }

  return { plan, clock, runningId, startRun, endRun, delay, patchTask }
}

type ShellDemo = ReturnType<typeof useShellDemo>

/** Resolved blocks of every group, tinted by group color, for the grid. */
function useCalendarBlocks(demo: ShellDemo): { task: ResolvedTask; color: string }[] {
  const groups = demo.plan.plan.groups
  return useMemo(
    () =>
      groups.flatMap((g) =>
        resolveStack(g.tasks, g.anchor)
          .filter((t) => !isTaskDisabled(t))
          .map((task) => ({ task, color: accentOf(g) })),
      ),
    [groups],
  )
}

/* ------------------------------------------------------------------ */
/* Shared chrome                                                       */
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

function PhoneFrame({ children }: { children: ReactNode }) {
  return (
    <div className="r2b-phone">
      <div className="r2b-phone-notch" />
      <div className="r2b-phone-screen">{children}</div>
    </div>
  )
}

function ClockChip({ now, onReset }: { now: Date; onReset: () => void }) {
  return (
    <button
      type="button"
      className="r2b-clockchip"
      onClick={onReset}
      title="Demo clock (ticks ~30×) — click to reset"
    >
      Demo {fmtClock(now)} ⟲
    </button>
  )
}

/** The non-running plans — the real sidebar group panel, wired to usePlan. */
function RealGroupPanel({
  plan,
  group,
  canExecute,
  onExecute,
}: {
  plan: ShellDemo['plan']
  group: BlockGroup
  canExecute: boolean
  onExecute: () => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  return (
    <BlockGroupPanel
      group={group}
      collapsedLabel={group.name || 'Plan'}
      canDeleteGroup={false}
      canMoveGroupUp={false}
      canMoveGroupDown={false}
      busy={false}
      mode="planning"
      pushedEvents={[]}
      pushSnapshots={[]}
      editingId={editingId}
      onEditingIdChange={setEditingId}
      onInsertTask={(task, index) => plan.insertTaskAt(group.id, task, index)}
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
      onGotDelayed={noop}
      onExecutePlan={canExecute ? onExecute : undefined}
      canExecutePlan={canExecute}
      onSetGroupEnabled={(enabled) =>
        plan.setGroupEnabled(group.id, enabled)
      }
      onOpenCommit={noop}
      onDeleteFromCalendar={noop}
      onTaskEditPreview={noop}
      onOpenName={noop}
      onSetGroupColor={(color) => plan.setGroupColor(group.id, color)}
      blockLibrary={{ updatedAt: '', categories: [] }}
      onAddFromLibrary={(inputs, index) =>
        plan.insertTasksAt(group.id, inputs, index ?? group.tasks.length)
      }
      onAddToLibrary={noop}
      timeStepMinutes={5}
      defaultBlockMinutes={DEFAULT_MINUTES}
    />
  )
}

/** Div-based mock day grid: hour ticks, fake Google events, plan blocks. */
function DayGrid({
  blocks,
  nowMs,
}: {
  blocks: { task: ResolvedTask; color: string }[]
  nowMs: number
}) {
  const span = GRID_END_MIN - GRID_START_MIN
  const pct = (min: number) =>
    Math.max(0, Math.min(100, ((min - GRID_START_MIN) / span) * 100))
  const ticks: number[] = []
  for (let m = GRID_START_MIN; m <= GRID_END_MIN; m += 60) ticks.push(m)
  const nowMin = minutesOfDay(new Date(nowMs))
  return (
    <div className="r2b-grid">
      {ticks.map((min) => (
        <div key={min} className="r2b-grid-tick" style={{ top: `${pct(min)}%` }}>
          <span>{fmtHourTick(min)}</span>
        </div>
      ))}
      {DAY_EVENTS.map((ev) => (
        <div
          key={`${ev.title}-${ev.startMin}`}
          className="r2b-grid-event"
          style={{
            top: `${pct(ev.startMin)}%`,
            height: `${Math.max(2, pct(ev.endMin) - pct(ev.startMin))}%`,
          }}
        >
          {ev.title}
        </div>
      ))}
      {blocks.map(({ task: t, color }) => {
        const top = pct(minutesOfDay(t.start))
        const height = Math.max(1.4, pct(minutesOfDay(t.end)) - top)
        const past = t.end.getTime() <= nowMs
        const live = t.start.getTime() <= nowMs && nowMs < t.end.getTime()
        const spacer = t.empty === true || t.delay === true
        return (
          <div
            key={t.id}
            className={[
              'r2b-grid-block',
              spacer ? 'is-spacer' : '',
              past ? 'is-past' : '',
              live ? 'is-now' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={
              {
                top: `${top}%`,
                height: `${height}%`,
                '--r2b-seg': color,
              } as CSSProperties
            }
          >
            <span>{t.title}</span>
            <em>{fmtClock(t.start)}</em>
          </div>
        )
      })}
      {nowMin > GRID_START_MIN && nowMin < GRID_END_MIN && (
        <div className="r2b-nowline" style={{ top: `${pct(nowMin)}%` }} />
      )}
    </div>
  )
}

/** The summoned calendar — a floating panel over the list (bottom sheet on
 *  the phone frame). */
function CalPop({
  blocks,
  nowMs,
  onClose,
}: {
  blocks: { task: ResolvedTask; color: string }[]
  nowMs: number
  onClose: () => void
}) {
  return (
    <aside className="r2b-calpop">
      <div className="r2b-calpop-head">
        <span className="r2b-calpop-title">Today</span>
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close calendar"
        >
          ×
        </button>
      </div>
      <DayGrid blocks={blocks} nowMs={nowMs} />
    </aside>
  )
}

/** Live-Activity-style segmented plan bar: one segment per block, filled
 *  in the block's (or group accent's) color; upcoming stays a muted track. */
function SegBar({
  run,
  nowMs,
  accent,
}: {
  run: RunState
  nowMs: number
  accent: string
}) {
  const total =
    run.active.reduce((s, t) => s + t.durationMinutes, 0) || 1
  return (
    <div className="r2b-segbar" aria-hidden="true">
      {run.active.map((t, i) => {
        const w = (t.durationMinutes / total) * 100
        const past = t.done === true || t.end.getTime() <= nowMs
        const isCurrent = i === run.currentIdx && run.live
        const frac = isCurrent
          ? Math.max(
              0,
              Math.min(
                1,
                (nowMs - t.start.getTime()) /
                  Math.max(1, t.end.getTime() - t.start.getTime()),
              ),
            )
          : past
            ? 1
            : 0
        return (
          <span
            key={t.id}
            className={`r2b-seg${t.delay ? ' is-delay' : ''}`}
            style={
              {
                width: `${w}%`,
                '--r2b-seg': t.color ?? accent,
              } as CSSProperties
            }
          >
            <i style={{ width: `${frac * 100}%` }} />
          </span>
        )
      })}
    </div>
  )
}

/** Big one-tap "Running late" delay affordance. */
function DelayButtons({ onDelay }: { onDelay: (minutes: number) => void }) {
  return (
    <div className="r2b-delay">
      <button
        type="button"
        className="r2b-delay-main"
        onClick={() => onDelay(5)}
      >
        Running late · +5
      </button>
      <button
        type="button"
        className="r2b-delay-sub"
        onClick={() => onDelay(10)}
      >
        +10
      </button>
      <button
        type="button"
        className="r2b-delay-sub"
        onClick={() => onDelay(15)}
      >
        +15
      </button>
    </div>
  )
}

function Stepper({
  minutes,
  onStep,
}: {
  minutes: number
  onStep: (delta: number) => void
}) {
  return (
    <span className="r2b-stepper">
      <button
        type="button"
        onClick={() => onStep(-5)}
        aria-label="5 minutes less"
      >
        −
      </button>
      <b>{formatDurationMinutes(minutes)}</b>
      <button
        type="button"
        onClick={() => onStep(5)}
        aria-label="5 minutes more"
      >
        +
      </button>
    </span>
  )
}

/** Full edit rows — the "one tap deep" editing surface behind Adjust. */
function AdjustList({
  group,
  onPatch,
  onRemove,
}: {
  group: BlockGroup
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
}) {
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  return (
    <ul className="r2b-adjust">
      {resolved.map((t) => (
        <li
          key={t.id}
          className={`r2b-adjust-row${t.disabled ? ' is-off' : ''}`}
        >
          <span className="r2b-rowtime">
            {t.disabled ? '—' : fmtClock(t.start)}
          </span>
          <input
            className="r2b-in r2b-in-title"
            value={t.title}
            onChange={(e) => onPatch(t.id, { title: e.target.value })}
            aria-label="Block title"
          />
          <Stepper
            minutes={t.durationMinutes}
            onStep={(d) =>
              onPatch(t.id, {
                durationMinutes: Math.max(5, t.durationMinutes + d),
              })
            }
          />
          <button
            type="button"
            className="r2b-minibtn"
            onClick={() => onPatch(t.id, { disabled: !t.disabled })}
          >
            {t.disabled ? 'Restore' : 'Skip'}
          </button>
          <button
            type="button"
            className="r2b-x"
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

/** Done-checkable queue rows (blocks after the current one). */
function QueueRows({
  run,
  onToggleDone,
}: {
  run: RunState
  onToggleDone: (t: Task) => void
}) {
  const queue = run.active.slice(run.currentIdx + 1)
  if (queue.length === 0) return null
  return (
    <ul className="r2b-queue">
      {queue.map((t) => (
        <li key={t.id} className={`r2b-queue-row${t.done ? ' is-done' : ''}`}>
          <button
            type="button"
            className={`r2b-check${t.done ? ' is-done' : ''}`}
            onClick={() => onToggleDone(t)}
            aria-label={t.done ? `Mark ${t.title} not done` : `Mark ${t.title} done`}
          >
            {t.done ? '✓' : ''}
          </button>
          <span className="r2b-rowtime">{fmtClock(t.start)}</span>
          <span className="r2b-queue-title">
            {t.title}
            {t.delay ? ' · delay' : ''}
          </span>
          <span className="r2b-queuedur">
            {formatDurationMinutes(t.durationMinutes)}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Top chrome shared by the three shells: title, demo clock, calendar
 *  toggle, ambient run indicator. No bottom bars — view actions live here. */
function ShellTopbar({
  runningName,
  runningAccent,
  clock,
  calOpen,
  onToggleCal,
}: {
  runningName: string | null
  runningAccent?: string
  clock: ReturnType<typeof useDemoClock>
  calOpen: boolean
  onToggleCal: () => void
}) {
  return (
    <div className="r2b-topbar">
      <span className="r2b-topbar-title">Plans</span>
      {runningName && (
        <span
          className="r2b-live r2b-live-ambient"
          style={
            {
              '--r2b-accent': runningAccent,
              '--r2b-ambient': runningAccent,
            } as CSSProperties
          }
        >
          <i />
          {runningName}
        </span>
      )}
      <span className="r2b-topbar-spacer" />
      <ClockChip now={clock.now} onReset={clock.reset} />
      <button
        type="button"
        className="r2b-caltoggle"
        aria-pressed={calOpen}
        onClick={onToggleCal}
      >
        ◷ Calendar
      </button>
    </div>
  )
}

function LiveChip({ label }: { label: string }) {
  return (
    <span className="r2b-live">
      <i />
      {label}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* B1 — The hero group: run transforms the group into an LA hero card  */
/* ------------------------------------------------------------------ */

function HeroCard({
  group,
  run,
  nowMs,
  adjustOpen,
  onToggleAdjust,
  onEndRun,
  onDelay,
  onPatch,
  onRemove,
  onToggleDone,
}: {
  group: BlockGroup
  run: RunState
  nowMs: number
  adjustOpen: boolean
  onToggleAdjust: () => void
  onEndRun: () => void
  onDelay: (minutes: number) => void
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onToggleDone: (t: Task) => void
}) {
  const current = run.current
  const msLeft = current
    ? (run.live ? current.end : current.start).getTime() - nowMs
    : 0
  return (
    <section
      className="r2b-hero"
      style={{ '--r2b-accent': accentOf(group) } as CSSProperties}
    >
      <header className="r2b-hero-head">
        <LiveChip label={`LIVE · ${group.name || 'Plan'}`} />
        <span className="r2b-hero-actions">
          <button
            type="button"
            className="r2b-ghostbtn"
            aria-pressed={adjustOpen}
            onClick={onToggleAdjust}
          >
            Adjust…
          </button>
          <button type="button" className="r2b-ghostbtn" onClick={onEndRun}>
            End run
          </button>
        </span>
      </header>

      {run.finished || !current ? (
        <div className="r2b-hero-now">
          <span className="r2b-kicker">DONE</span>
          <h3 className="r2b-hero-title">Plan complete</h3>
          <p className="r2b-hero-sub">
            Everything ran — end the run to hand the group back to planning.
          </p>
        </div>
      ) : (
        <div className="r2b-hero-now">
          <span className="r2b-kicker">{run.live ? 'NOW' : 'UP NEXT'}</span>
          <h3 className="r2b-hero-title">{current.title}</h3>
          <div className="r2b-count">{fmtLeft(msLeft)}</div>
          <p className="r2b-hero-sub">
            {run.live
              ? `until ${fmtClock(current.end)}`
              : `starts ${fmtClock(current.start)}`}
            {' · '}
            {run.doneCount}/{run.active.length} done
          </p>
        </div>
      )}

      <SegBar run={run} nowMs={nowMs} accent={accentOf(group)} />

      {run.next && (
        <div className="r2b-next">
          <span className="r2b-kicker">NEXT</span>
          <b>{run.next.title}</b>
          <span className="r2b-next-meta">
            {formatDurationMinutes(run.next.durationMinutes)} ·{' '}
            {fmtClock(run.next.start)}
          </span>
        </div>
      )}

      <QueueRows run={run} onToggleDone={onToggleDone} />

      <DelayButtons onDelay={onDelay} />

      {adjustOpen && (
        <div className="r2b-drawer">
          <p className="r2b-drawer-label">Adjust the run</p>
          <AdjustList group={group} onPatch={onPatch} onRemove={onRemove} />
        </div>
      )}
    </section>
  )
}

function B1Shell() {
  const demo = useShellDemo()
  const { plan, clock, runningId, startRun, endRun, delay, patchTask } = demo
  const [calOpen, setCalOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const groups = plan.plan.groups
  const runningGroup = groups.find((g) => g.id === runningId)
  const run = useRunState(runningGroup, clock.nowMs)
  const calBlocks = useCalendarBlocks(demo)

  return (
    <div className="r2b-shell">
      <ShellTopbar
        runningName={runningGroup?.name ?? null}
        runningAccent={runningGroup ? accentOf(runningGroup) : undefined}
        clock={clock}
        calOpen={calOpen}
        onToggleCal={() => setCalOpen((o) => !o)}
      />
      <div className="r2b-list">
        {groups.map((g) =>
          g.id === runningId && run ? (
            <HeroCard
              key={g.id}
              group={g}
              run={run}
              nowMs={clock.nowMs}
              adjustOpen={adjustOpen}
              onToggleAdjust={() => setAdjustOpen((o) => !o)}
              onEndRun={() => {
                setAdjustOpen(false)
                endRun()
              }}
              onDelay={(m) => delay(g.id, m)}
              onPatch={(id, patch) => patchTask(g.id, id, patch)}
              onRemove={(id) => plan.removeTask(g.id, id)}
              onToggleDone={(t) =>
                plan.updateTask(g.id, { ...t, done: !t.done })
              }
            />
          ) : (
            <RealGroupPanel
              key={g.id}
              plan={plan}
              group={g}
              canExecute={!runningId}
              onExecute={() => startRun(g.id)}
            />
          ),
        )}
      </div>
      {calOpen && (
        <CalPop
          blocks={calBlocks}
          nowMs={clock.nowMs}
          onClose={() => setCalOpen(false)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* B2 — Pinned run panel above the scrolling plan list                 */
/* ------------------------------------------------------------------ */

/** One queue row in the pinned panel — tap to turn it into an editor. */
function PinnedRow({
  t,
  editing,
  onEdit,
  onCloseEdit,
  onPatch,
  onRemove,
  onToggleDone,
}: {
  t: ResolvedTask
  editing: boolean
  onEdit: () => void
  onCloseEdit: () => void
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onToggleDone: (t: Task) => void
}) {
  if (editing) {
    return (
      <li className="r2b-prow is-edit">
        <input
          className="r2b-in r2b-in-title"
          value={t.title}
          onChange={(e) => onPatch(t.id, { title: e.target.value })}
          aria-label="Block title"
          autoFocus
        />
        <Stepper
          minutes={t.durationMinutes}
          onStep={(d) =>
            onPatch(t.id, {
              durationMinutes: Math.max(5, t.durationMinutes + d),
            })
          }
        />
        <button
          type="button"
          className="r2b-minibtn"
          onClick={() => onPatch(t.id, { disabled: true })}
        >
          Skip
        </button>
        <button
          type="button"
          className="r2b-x"
          onClick={() => onRemove(t.id)}
          aria-label={`Remove ${t.title}`}
        >
          ×
        </button>
        <button
          type="button"
          className="r2b-minibtn"
          onClick={onCloseEdit}
        >
          Done
        </button>
      </li>
    )
  }
  return (
    <li>
      <button
        type="button"
        className={`r2b-prow${t.done ? ' is-done' : ''}${t.delay ? ' is-delay' : ''}`}
        onClick={onEdit}
        title="Tap to edit"
      >
        <span
          className={`r2b-check${t.done ? ' is-done' : ''}`}
          role="checkbox"
          aria-checked={t.done === true}
          onClick={(e) => {
            e.stopPropagation()
            onToggleDone(t)
          }}
        >
          {t.done ? '✓' : ''}
        </span>
        <span className="r2b-rowtime">{fmtClock(t.start)}</span>
        <span className="r2b-queue-title">
          {t.title}
          {t.delay ? ' · delay' : ''}
        </span>
        <span className="r2b-queuedur">
          {formatDurationMinutes(t.durationMinutes)}
        </span>
      </button>
    </li>
  )
}

function PinnedPanel({
  group,
  run,
  nowMs,
  onEndRun,
  onDelay,
  onCollapse,
  onPatch,
  onRemove,
  onToggleDone,
}: {
  group: BlockGroup
  run: RunState
  nowMs: number
  onEndRun: () => void
  onDelay: (minutes: number) => void
  onCollapse: () => void
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onToggleDone: (t: Task) => void
}) {
  const [rowEditId, setRowEditId] = useState<string | null>(null)
  const current = run.current
  const msLeft = current
    ? (run.live ? current.end : current.start).getTime() - nowMs
    : 0
  const queue = run.active.slice(run.currentIdx + 1)
  return (
    <div
      className="r2b-pinned"
      style={{ '--r2b-accent': accentOf(group) } as CSSProperties}
    >
      <header className="r2b-pinned-head">
        <LiveChip label={`LIVE · ${group.name || 'Plan'}`} />
        <span className="r2b-hero-actions">
          <button
            type="button"
            className="r2b-ghostbtn"
            onClick={onCollapse}
            title="Collapse to a slim strip"
          >
            −
          </button>
          <button type="button" className="r2b-ghostbtn" onClick={onEndRun}>
            End run
          </button>
        </span>
      </header>
      {run.finished || !current ? (
        <div className="r2b-pinned-now">
          <b>Plan complete</b>
        </div>
      ) : (
        <div className="r2b-pinned-now">
          <span className="r2b-kicker">{run.live ? 'NOW' : 'UP NEXT'}</span>
          <b className="r2b-pinned-title">{current.title}</b>
          <span className="r2b-count r2b-count-sm">{fmtLeft(msLeft)}</span>
        </div>
      )}
      <SegBar run={run} nowMs={nowMs} accent={accentOf(group)} />
      {queue.length > 0 && (
        <ul className="r2b-prows">
          {queue.map((t) => (
            <PinnedRow
              key={t.id}
              t={t}
              editing={rowEditId === t.id}
              onEdit={() => setRowEditId(t.id)}
              onCloseEdit={() => setRowEditId(null)}
              onPatch={onPatch}
              onRemove={onRemove}
              onToggleDone={onToggleDone}
            />
          ))}
        </ul>
      )}
      <DelayButtons onDelay={onDelay} />
    </div>
  )
}

function B2Shell() {
  const demo = useShellDemo()
  const { plan, clock, runningId, startRun, endRun, delay, patchTask } = demo
  const [calOpen, setCalOpen] = useState(false)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const groups = plan.plan.groups
  const runningGroup = groups.find((g) => g.id === runningId)
  const run = useRunState(runningGroup, clock.nowMs)
  const calBlocks = useCalendarBlocks(demo)

  return (
    <div className="r2b-shell">
      <ShellTopbar
        runningName={runningGroup?.name ?? null}
        runningAccent={runningGroup ? accentOf(runningGroup) : undefined}
        clock={clock}
        calOpen={calOpen}
        onToggleCal={() => setCalOpen((o) => !o)}
      />
      <div className="r2b-list r2b-list-scroll">
        {runningGroup && run && (
          <div
            className="r2b-pinned-slot"
            style={{ '--r2b-accent': accentOf(runningGroup) } as CSSProperties}
          >
            {pinnedOpen ? (
              <PinnedPanel
                group={runningGroup}
                run={run}
                nowMs={clock.nowMs}
                onEndRun={() => {
                  setPinnedOpen(true)
                  endRun()
                }}
                onDelay={(m) => delay(runningGroup.id, m)}
                onCollapse={() => setPinnedOpen(false)}
                onPatch={(id, patch) =>
                  patchTask(runningGroup.id, id, patch)
                }
                onRemove={(id) => plan.removeTask(runningGroup.id, id)}
                onToggleDone={(t) =>
                  plan.updateTask(runningGroup.id, { ...t, done: !t.done })
                }
              />
            ) : (
              <button
                type="button"
                className="r2b-strip"
                onClick={() => setPinnedOpen(true)}
                title="Expand the run panel"
              >
                <i className="r2b-strip-dot" />
                <b>
                  {run.current
                    ? run.current.title
                    : run.finished
                      ? 'Plan complete'
                      : runningGroup.name}
                </b>
                <span className="r2b-strip-time">
                  {run.current
                    ? fmtLeft(
                        (run.live
                          ? run.current.end
                          : run.current.start
                        ).getTime() - clock.nowMs,
                      )
                    : ''}
                </span>
                <span className="r2b-strip-more">▾</span>
              </button>
            )}
          </div>
        )}
        {groups.map((g) =>
          g.id === runningId ? (
            <p key={g.id} className="r2b-pin-ghost muted">
              “{g.name || 'Plan'}” is running — pinned above.
            </p>
          ) : (
            <RealGroupPanel
              key={g.id}
              plan={plan}
              group={g}
              canExecute={!runningId}
              onExecute={() => startRun(g.id)}
            />
          ),
        )}
      </div>
      {calOpen && (
        <CalPop
          blocks={calBlocks}
          nowMs={clock.nowMs}
          onClose={() => setCalOpen(false)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* B3 — Costume change: same list structure, re-skinned for the run    */
/* ------------------------------------------------------------------ */

function CostumeRow({
  t,
  nowMs,
  editing,
  onEdit,
  onCloseEdit,
  onPatch,
  onRemove,
  onDelay,
}: {
  t: ResolvedTask
  nowMs: number
  editing: boolean
  onEdit: () => void
  onCloseEdit: () => void
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onDelay: (minutes: number) => void
}) {
  const past = t.done === true || t.end.getTime() <= nowMs
  const live = t.start.getTime() <= nowMs && nowMs < t.end.getTime()

  if (t.disabled) {
    return (
      <li className="r2b-crow is-off">
        <span className="r2b-crow-time">—</span>
        <span className="r2b-crow-title">{t.title || 'Block'}</span>
        <span className="r2b-crow-dur">
          {formatDurationMinutes(t.durationMinutes)}
        </span>
      </li>
    )
  }
  if (t.delay) {
    return (
      <li className={`r2b-crow is-delay${past ? ' is-done' : ''}`}>
        <span className="r2b-crow-time">{fmtClock(t.start)}</span>
        <span className="r2b-crow-title">Delay</span>
        <span className="r2b-crow-dur">
          +{formatDurationMinutes(t.durationMinutes)}
        </span>
      </li>
    )
  }
  if (editing) {
    return (
      <li className="r2b-crow is-edit">
        <input
          className="r2b-in r2b-in-title"
          value={t.title}
          onChange={(e) => onPatch(t.id, { title: e.target.value })}
          aria-label="Block title"
          autoFocus
        />
        <Stepper
          minutes={t.durationMinutes}
          onStep={(d) =>
            onPatch(t.id, {
              durationMinutes: Math.max(5, t.durationMinutes + d),
            })
          }
        />
        <button
          type="button"
          className="r2b-minibtn"
          onClick={() => onPatch(t.id, { disabled: true })}
        >
          Skip
        </button>
        <button
          type="button"
          className="r2b-x"
          onClick={() => onRemove(t.id)}
          aria-label={`Remove ${t.title}`}
        >
          ×
        </button>
        <button type="button" className="r2b-minibtn" onClick={onCloseEdit}>
          Done
        </button>
      </li>
    )
  }
  if (live) {
    const msLeft = t.end.getTime() - nowMs
    return (
      <li className="r2b-crow is-current">
        <div className="r2b-crow-current">
          <span className="r2b-crow-time">{fmtClock(t.start)}</span>
          <span className="r2b-crow-title r2b-crow-title-big">
            {t.title}
          </span>
          <span className="r2b-crow-count">{fmtLeft(msLeft)}</span>
        </div>
        <button
          type="button"
          className="r2b-crow-delay"
          onClick={() => onDelay(5)}
        >
          Running late · +5
        </button>
      </li>
    )
  }
  return (
    <li>
      <button
        type="button"
        className={`r2b-crow r2b-crow-btn${past ? ' is-done' : ' is-up'}`}
        onClick={onEdit}
        title={past ? 'Ran already' : 'Tap to edit'}
      >
        <span className="r2b-crow-time">{fmtClock(t.start)}</span>
        <span className="r2b-crow-title">
          {past ? '✓ ' : ''}
          {t.title}
        </span>
        <span className="r2b-crow-dur">
          {formatDurationMinutes(t.durationMinutes)}
        </span>
      </button>
    </li>
  )
}

function B3Shell() {
  const demo = useShellDemo()
  const { plan, clock, runningId, startRun, endRun, delay, patchTask } = demo
  const [calOpen, setCalOpen] = useState(false)
  const [rowEditId, setRowEditId] = useState<string | null>(null)
  const groups = plan.plan.groups
  const runningGroup = groups.find((g) => g.id === runningId)
  const run = useRunState(runningGroup, clock.nowMs)
  const calBlocks = useCalendarBlocks(demo)

  return (
    <div className="r2b-shell">
      <ShellTopbar
        runningName={runningGroup?.name ?? null}
        runningAccent={runningGroup ? accentOf(runningGroup) : undefined}
        clock={clock}
        calOpen={calOpen}
        onToggleCal={() => setCalOpen((o) => !o)}
      />
      <div className="r2b-list">
        {groups.map((g) => {
          if (g.id === runningId && run) {
            const resolved = resolveStack(g.tasks, g.anchor)
            return (
              <section
                key={g.id}
                className="r2b-costume"
                style={{ '--r2b-accent': accentOf(g) } as CSSProperties}
              >
                <header className="r2b-costume-head">
                  <span className="r2b-costume-name">
                    {g.name || 'Plan'}
                  </span>
                  <span className="r2b-costume-anchor muted">
                    started {fmtClock(new Date(g.anchor.at))}
                  </span>
                  <span className="r2b-costume-spacer" />
                  <LiveChip label="LIVE" />
                  <button
                    type="button"
                    className="r2b-minibtn"
                    onClick={endRun}
                  >
                    End run
                  </button>
                </header>
                <SegBar run={run} nowMs={clock.nowMs} accent={accentOf(g)} />
                <ul className="r2b-costume-list">
                  {resolved.map((t) => (
                    <CostumeRow
                      key={t.id}
                      t={t}
                      nowMs={clock.nowMs}
                      editing={rowEditId === t.id}
                      onEdit={() => setRowEditId(t.id)}
                      onCloseEdit={() => setRowEditId(null)}
                      onPatch={(id, patch) => patchTask(g.id, id, patch)}
                      onRemove={(id) => plan.removeTask(g.id, id)}
                      onDelay={(m) => delay(g.id, m)}
                    />
                  ))}
                </ul>
                {run.finished && (
                  <p className="r2b-costume-done muted">
                    Plan complete — end the run to hand it back to planning.
                  </p>
                )}
              </section>
            )
          }
          return (
            <RealGroupPanel
              key={g.id}
              plan={plan}
              group={g}
              canExecute={!runningId}
              onExecute={() => startRun(g.id)}
            />
          )
        })}
      </div>
      {calOpen && (
        <CalPop
          blocks={calBlocks}
          nowMs={clock.nowMs}
          onClose={() => setCalOpen(false)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The lab                                                             */
/* ------------------------------------------------------------------ */

export function ShellB() {
  return (
    <>
      <LabSection
        tag="B1"
        title="The hero group"
        hint="Start run on a group → it becomes a Live-Activity-styled hero card right where it sits in the list. Try: ◷ Calendar, the loud “Running late +5”, check off upcoming blocks, then Adjust… for full editing. End run returns it to a normal group."
      >
        <div className="r2b-frames">
          <div className="r2b-frame">
            <B1Shell />
          </div>
          <PhoneFrame>
            <B1Shell />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="B2"
        title="Pinned run panel"
        hint="Start run → the group lifts into a sticky panel above the list; everything else scrolls beneath and stays editable. Try the − collapse (slim ambient strip, tap to reopen), tap a queue row to edit it, and ◷ Calendar."
      >
        <div className="r2b-frames">
          <div className="r2b-frame">
            <B2Shell />
          </div>
          <PhoneFrame>
            <B2Shell />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="B3"
        title="Costume change, same list"
        hint="Lightest touch: the running group keeps the plan list's exact row structure, re-costumed — current block filled + enlarged with a delay button on it, past rows struck, upcoming dimmed (tap to edit), header becomes the run chrome. How far does pure visual distinction get us?"
      >
        <div className="r2b-frames">
          <div className="r2b-frame">
            <B3Shell />
          </div>
          <PhoneFrame>
            <B3Shell />
          </PhoneFrame>
        </div>
      </LabSection>
    </>
  )
}
