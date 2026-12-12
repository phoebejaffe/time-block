import {
  useEffect,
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
  contrastingTextColor,
  createBlockGroup,
  createTask,
  desaturateEventColors,
  formatDurationMinutes,
  getStackEndStatus,
  isGroupEnabled,
  isTaskDelay,
  isTaskDisabled,
  isTaskEmpty,
  planGotDelayed,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './ShellA.css'

/* ------------------------------------------------------------------ */
/* "Takeover" — run mode owns the screen, three ways.                  */
/* Shared shell: a scrollable plan list (the REAL BlockGroupPanel), a  */
/* calendar toggle that summons a floating day grid, a run surface     */
/* that takes over the frame, and an ambient running pill back in the  */
/* plan list. A demo clock ticks ~30× so runs visibly progress.        */
/* ------------------------------------------------------------------ */

const noop = () => {}
const EMPTY_LIBRARY = { updatedAt: '', categories: [] }
const DEFAULT_BLOCK_MINUTES = 30

type PlanApi = ReturnType<typeof usePlan>

function todayAt(hours: number, minutes = 0): Date {
  const d = new Date()
  d.setHours(hours, minutes, 0, 0)
  return d
}

function minutesOf(d: Date): number {
  return d.getHours() * 60 + d.getMinutes()
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function fmtTime(d: Date): string {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/** "9a" / "1p" — hour tick label. */
function fmtHour(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const ampm = h >= 12 ? 'pm' : 'am'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}${ampm}`
}

/** "12:34" / "1:02:10" countdown. */
function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`
}

function seedMorningGroup(): BlockGroup {
  return createBlockGroup({
    name: 'Morning push',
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
    name: 'Evening reset',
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

function seedGroups(): BlockGroup[] {
  return [seedMorningGroup(), seedEveningGroup()]
}

/** Fresh in-memory plan seeded once per frame. */
function useSeededPlan(): PlanApi {
  const plan = usePlan()
  const { replacePlan } = plan
  const seeded = useRef(false)
  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    replacePlan({ groups: seedGroups() })
  }, [replacePlan])
  return plan
}

/**
 * A fake wall clock so run demos work at any real hour. Ticks ~30×
 * real time (7.5 fake seconds every 250ms — a smooth-ish tick);
 * `reset` snaps back to the start.
 */
function useDemoClock(startHour = 9, startMinute = 45) {
  const [ms, setMs] = useState(() =>
    todayAt(startHour, startMinute).getTime(),
  )
  useEffect(() => {
    const id = window.setInterval(() => setMs((m) => m + 7_500), 250)
    return () => window.clearInterval(id)
  }, [])
  return {
    now: new Date(ms),
    reset: () => setMs(todayAt(startHour, startMinute).getTime()),
  }
}

type RunState = {
  /** Non-disabled resolved blocks. */
  active: ResolvedTask[]
  /** Block containing now, else the next upcoming one, else null. */
  current: ResolvedTask | null
  next: ResolvedTask | null
  /** True while now is inside `current` (vs. waiting for it to start). */
  live: boolean
  finished: boolean
  doneCount: number
  /** Blocks at-or-after the current one (the "later" queue). */
  queue: ResolvedTask[]
}

function getRunState(group: BlockGroup, nowMs: number): RunState {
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
    next,
    live: inIdx >= 0,
    finished,
    doneCount,
    queue: currentIdx >= 0 ? active.slice(currentIdx) : [],
  }
}

/** CSS vars that costume a surface in a group's accent color. */
function accentVars(group: BlockGroup): CSSProperties {
  const accent = group.color?.trim() || DEFAULT_GROUP_COLOR
  return {
    ['--r2a-accent' as string]: accent,
    ['--r2a-on-accent' as string]: contrastingTextColor(accent),
  }
}

/* ------------------------------------------------------------------ */
/* Shell state                                                        */
/* ------------------------------------------------------------------ */

function useTakeover() {
  const plan = useSeededPlan()
  const clock = useDemoClock(9, 45)
  const [runGroupId, setRunGroupId] = useState<string | null>(null)
  const [sceneOpen, setSceneOpen] = useState(false)
  const [calOpen, setCalOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [queueEditId, setQueueEditId] = useState<string | null>(null)

  const now = clock.now
  const nowMs = now.getTime()
  const runGroup =
    plan.plan.groups.find((g) => g.id === runGroupId) ?? null
  const run = runGroup ? getRunState(runGroup, nowMs) : null

  const beginRun = (groupId: string) => {
    if (runGroupId === groupId) {
      setSceneOpen(true)
      return
    }
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    if (runGroupId) plan.clearIntendedEndAt(runGroupId)
    // Demo: pin the run so it began ~7 minutes ago on the demo clock.
    const anchor = {
      kind: 'start' as const,
      at: new Date(nowMs - 7 * 60_000).toISOString(),
    }
    plan.setAnchor(groupId, anchor)
    const end = resolveStack(group.tasks, anchor)
      .filter((t) => !isTaskDisabled(t))
      .at(-1)?.end
    if (end) plan.setIntendedEndAt(groupId, end.toISOString())
    setRunGroupId(groupId)
    setSceneOpen(true)
    setAdjustOpen(false)
    setCalOpen(false)
  }

  const endRun = () => {
    if (runGroupId) plan.clearIntendedEndAt(runGroupId)
    setRunGroupId(null)
    setSceneOpen(false)
    setAdjustOpen(false)
    setCalOpen(false)
    setQueueEditId(null)
  }

  const leaveScene = () => {
    setSceneOpen(false)
    setAdjustOpen(false)
  }

  /** Real "I got delayed" — inserts a delay spacer sized by elapsed time. */
  const gotDelayed = (groupId: string) =>
    plan.insertGotDelayed(groupId, now, true)

  /** Fixed +N delay: a real `delay:true` spacer after the current block. */
  const insertFixedDelay = (
    groupId: string,
    minutes: number,
    afterTaskId?: string,
  ) => {
    const group = plan.plan.groups.find((g) => g.id === groupId)
    if (!group) return
    const idx = afterTaskId
      ? group.tasks.findIndex((t) => t.id === afterTaskId)
      : group.tasks.length - 1
    plan.insertTaskAt(
      groupId,
      createTask({ title: 'Delay', durationMinutes: minutes, delay: true }),
      Math.min(idx + 1, group.tasks.length),
    )
  }

  return {
    plan,
    clock,
    now,
    nowMs,
    runGroupId,
    runGroup,
    run,
    sceneOpen,
    calOpen,
    setCalOpen,
    adjustOpen,
    setAdjustOpen,
    editingId,
    setEditingId,
    queueEditId,
    setQueueEditId,
    beginRun,
    endRun,
    leaveScene,
    gotDelayed,
    insertFixedDelay,
  }
}

type Shell = ReturnType<typeof useTakeover>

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
  height = 600,
  children,
}: {
  label: string
  chrome: string
  height?: number
  children: ReactNode
}) {
  return (
    <div className="r2a-mock">
      <div className="r2a-frame" style={{ height }}>
        <div className="r2a-chrome">
          <span className="r2a-chrome-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="r2a-chrome-title muted">{chrome}</span>
        </div>
        <div className="r2a-frame-body">{children}</div>
      </div>
      <p className="r2a-frame-label muted">{label}</p>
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
    <div className="r2a-mock">
      <div className="r2a-phone">
        <div className="r2a-phone-notch" aria-hidden />
        <div className="r2a-phone-body">{children}</div>
      </div>
      <p className="r2a-frame-label muted">{label}</p>
    </div>
  )
}

function ClockChip({ now, onReset }: { now: Date; onReset: () => void }) {
  return (
    <button
      type="button"
      className="r2a-clockchip"
      title="Demo clock (ticks ~30×) — click to reset to 9:45"
      onClick={onReset}
    >
      ⏱ {fmtTime(now)} ⟲
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Mock day grid (the summoned calendar)                               */
/* ------------------------------------------------------------------ */

type MockEvent = { id: string; title: string; startMin: number; endMin: number }

const MOCK_EVENTS: MockEvent[] = [
  { id: 'e1', title: 'Team standup', startMin: 10 * 60 + 30, endMin: 10 * 60 + 45 },
  { id: 'e2', title: '1:1 · Maya', startMin: 11 * 60 + 30, endMin: 12 * 60 },
  { id: 'e3', title: 'Lunch — East Bay', startMin: 12 * 60 + 30, endMin: 13 * 60 + 15 },
  { id: 'e4', title: 'Dentist', startMin: 14 * 60, endMin: 15 * 60 },
  { id: 'e5', title: 'School pickup', startMin: 16 * 60 + 45, endMin: 17 * 60 },
  { id: 'e6', title: 'Yoga', startMin: 18 * 60 + 30, endMin: 19 * 60 + 30 },
]

function autoRange(
  stacks: { resolved: ResolvedTask[] }[],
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
      include(minutesOf(t.start))
      include(minutesOf(t.end))
    }
  }
  if (now) include(minutesOf(now))
  if (hi <= lo) {
    lo = 8 * 60
    hi = 19 * 60
  }
  lo = Math.max(0, Math.floor((lo - 30) / 60) * 60)
  hi = Math.min(24 * 60, Math.ceil((hi + 30) / 60) * 60)
  if (hi - lo < 180) hi = Math.min(24 * 60, lo + 180)
  return [lo, hi]
}

function MiniDayGrid({
  groups,
  runGroupId,
  now,
}: {
  groups: BlockGroup[]
  runGroupId: string | null
  now: Date
}) {
  const stacks = groups
    .filter(isGroupEnabled)
    .map((g) => ({
      group: g,
      running: g.id === runGroupId,
      resolved: resolveStack(g.tasks, g.anchor).filter(
        (t) => !isTaskDisabled(t),
      ),
    }))
  const [startMin, endMin] = autoRange(stacks, MOCK_EVENTS, now)
  const span = endMin - startMin
  const pct = (m: number) => `${((m - startMin) / span) * 100}%`
  const pctH = (mins: number) => `${(mins / span) * 100}%`
  const hours: number[] = []
  for (let m = Math.ceil(startMin / 60) * 60; m <= endMin; m += 60) {
    hours.push(m)
  }
  const nowMs = now.getTime()
  return (
    <div className="r2a-daygrid">
      {hours.map((m) => (
        <div className="r2a-hour" style={{ top: pct(m) }} key={m}>
          <span className="r2a-hour-label">{fmtHour(m)}</span>
          <i className="r2a-hour-line" />
        </div>
      ))}
      {MOCK_EVENTS.map((e) => (
        <div
          key={e.id}
          className="r2a-cal-event"
          style={{ top: pct(e.startMin), height: pctH(e.endMin - e.startMin) }}
        >
          <span className="r2a-event-title">{e.title}</span>
        </div>
      ))}
      {stacks.map(({ group, running, resolved }) => {
        const base = calendarEventColors(group.color)
        const muted = desaturateEventColors(base)
        return resolved.map((t) => {
          const spacer = isTaskEmpty(t) || isTaskDelay(t)
          const colors = spacer ? muted : base
          const isCurrent =
            running &&
            t.start.getTime() <= nowMs &&
            nowMs < t.end.getTime()
          return (
            <div
              key={t.id}
              className={[
                'r2a-plan-block',
                spacer ? 'is-spacer' : '',
                isCurrent ? 'is-current' : '',
                running ? '' : 'is-idle',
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
              <span className="r2a-event-title">
                {isTaskDelay(t) ? '⏱ ' : ''}
                {t.title}
              </span>
            </div>
          )
        })
      })}
      <div className="r2a-nowline" style={{ top: pct(minutesOf(now)) }} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Plan list (the real BlockGroupPanel) + ambient running pill         */
/* ------------------------------------------------------------------ */

function PlanListView({ shell }: { shell: Shell }) {
  const { plan, runGroupId } = shell
  const groups = plan.plan.groups
  return (
    <div className="r2a-planlist task-sidebar">
      {groups.map((g, i) => (
        <BlockGroupPanel
          key={g.id}
          group={g}
          collapsedLabel={g.name?.trim() || 'Untitled plan'}
          canDeleteGroup={groups.length > 1}
          canMoveGroupUp={i > 0}
          canMoveGroupDown={i < groups.length - 1}
          busy={false}
          mode="planning"
          pushedEvents={[]}
          pushSnapshots={[]}
          editingId={shell.editingId}
          onEditingIdChange={shell.setEditingId}
          onInsertTask={(task, index) =>
            plan.insertTaskAt(g.id, task, index)
          }
          onUpdate={(task) => plan.updateTask(g.id, task)}
          onRemove={(id) => plan.removeTask(g.id, id)}
          onReorder={(from, to) => plan.reorderTasks(g.id, from, to)}
          onAnchorChange={(anchor) => plan.setAnchor(g.id, anchor)}
          onDeleteGroup={() => plan.removeGroup(g.id)}
          onDuplicateGroup={() => plan.duplicateGroup(g.id)}
          onArchiveGroup={noop}
          onMoveGroupUp={() => plan.moveGroup(g.id, 'up')}
          onMoveGroupDown={() => plan.moveGroup(g.id, 'down')}
          onSaveCheckpoint={() => plan.saveCheckpoint(g.id)}
          onRevertToCheckpoint={() => plan.revertToCheckpoint(g.id)}
          onGotDelayed={() => shell.gotDelayed(g.id)}
          onExecutePlan={() => shell.beginRun(g.id)}
          canExecutePlan
          isExecutingPlan={runGroupId === g.id}
          onSetGroupEnabled={(enabled) =>
            plan.setGroupEnabled(g.id, enabled)
          }
          onOpenCommit={noop}
          onDeleteFromCalendar={noop}
          onTaskEditPreview={noop}
          onOpenName={noop}
          onSetGroupColor={(color) => plan.setGroupColor(g.id, color)}
          blockLibrary={EMPTY_LIBRARY}
          onAddFromLibrary={(inputs, index) =>
            plan.insertTasksAt(g.id, inputs, index ?? g.tasks.length)
          }
          onAddToLibrary={noop}
          timeStepMinutes={5}
          defaultBlockMinutes={DEFAULT_BLOCK_MINUTES}
        />
      ))}
    </div>
  )
}

/** T2-style ambient running pill — persists over the plan list. */
function NowPill({ shell }: { shell: Shell }) {
  const { run, runGroup, nowMs } = shell
  if (!run || !runGroup) return null
  const current = run.current
  return (
    <button
      type="button"
      className="r2a-nowpill"
      style={accentVars(runGroup)}
      onClick={() => shell.beginRun(runGroup.id)}
    >
      {run.finished || !current ? (
        <>
          <span className="r2a-live-dot" />
          <b>Plan complete</b>
          <span className="r2a-nowpill-time">tap to wrap up</span>
        </>
      ) : (
        (() => {
          const msLeft = (run.live ? current.end : current.start).getTime() - nowMs
          const progress = run.live
            ? Math.max(
                0,
                Math.min(
                  100,
                  ((nowMs - current.start.getTime()) /
                    (current.end.getTime() - current.start.getTime())) *
                    100,
                ),
              )
            : 0
          return (
            <>
              <i className="r2a-nowpill-fill" style={{ width: `${progress}%` }} />
              <span className="r2a-live-dot" />
              <b>{run.live ? current.title : `Up next: ${current.title}`}</b>
              <span className="r2a-nowpill-time">{fmtLeft(msLeft)}</span>
            </>
          )
        })()
      )}
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Shared run-surface pieces (Live-Activity DNA)                       */
/* ------------------------------------------------------------------ */

/** Segmented run progress — each block a segment sized by duration. */
function SegmentBar({ run, nowMs }: { run: RunState; nowMs: number }) {
  return (
    <div className="r2a-segbar" role="img" aria-label="Run progress">
      {run.active.map((t) => {
        const durMs = Math.max(1, t.end.getTime() - t.start.getTime())
        const done = t.done === true || t.end.getTime() <= nowMs
        const live =
          t.start.getTime() <= nowMs && nowMs < t.end.getTime()
        const fill = done
          ? 1
          : live
            ? (nowMs - t.start.getTime()) / durMs
            : 0
        const spacer = isTaskDelay(t) || isTaskEmpty(t)
        const style = {
          flexGrow: Math.max(1, Math.round(durMs / 60_000)),
          ['--r2a-segcolor' as string]:
            t.color ?? 'var(--r2a-accent)',
        } as CSSProperties
        return (
          <span
            key={t.id}
            className={[
              'r2a-seg',
              spacer ? 'is-spacer' : '',
              live ? 'is-live' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={style}
            title={`${t.title} · ${formatDurationMinutes(t.durationMinutes)}`}
          >
            <i
              className="r2a-seg-fill"
              style={{ width: `${Math.min(100, Math.max(0, fill * 100))}%` }}
            />
          </span>
        )
      })}
    </div>
  )
}

function NextCard({ next }: { next: ResolvedTask }) {
  return (
    <div className="r2a-next">
      <span className="r2a-kicker">NEXT</span>
      <b>{next.title}</b>
      <span className="r2a-next-meta">
        {formatDurationMinutes(next.durationMinutes)} · {fmtTime(next.start)}
      </span>
    </div>
  )
}

/** Remaining-queue chips — tap to toggle done. */
function QueueChips({
  run,
  nowMs,
  onToggleDone,
}: {
  run: RunState
  nowMs: number
  onToggleDone: (t: Task) => void
}) {
  return (
    <div className="r2a-chips">
      {run.queue.map((t) => {
        const done = t.done === true || t.end.getTime() <= nowMs
        const live =
          t.start.getTime() <= nowMs && nowMs < t.end.getTime()
        return (
          <button
            key={t.id}
            type="button"
            className={[
              'r2a-chip',
              live ? 'is-now' : '',
              done ? 'is-done' : '',
              isTaskDelay(t) ? 'is-delay' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => {
              if (!isTaskDelay(t)) onToggleDone(t)
            }}
            title={done ? 'Mark not done' : 'Mark done'}
          >
            <span>{t.title}</span>
            <em>{formatDurationMinutes(t.durationMinutes)}</em>
          </button>
        )
      })}
    </div>
  )
}

/** The one loud delay affordance — real `insertGotDelayed`. */
function DelayHero({ shell }: { shell: Shell }) {
  const { runGroup, now } = shell
  if (!runGroup) return null
  const planned = planGotDelayed(
    runGroup.tasks,
    runGroup.anchor,
    now,
    true,
  )
  return (
    <button
      type="button"
      className="r2a-delay-hero"
      onClick={() => shell.gotDelayed(runGroup.id)}
      title="Insert an empty delay so later blocks shift later"
    >
      Running late <em>+{planned.delayMinutes}m</em>
    </button>
  )
}

function EndStatusLine({
  group,
  now,
}: {
  group: BlockGroup
  now: Date
}) {
  const status = getStackEndStatus(group, now)
  if (!status) return null
  if (status.kind === 'late') {
    return (
      <span className="r2a-endstatus is-late">
        ending late at {fmtTime(status.actualEnd)} (+
        {formatDurationMinutes(status.delayedMinutes)})
      </span>
    )
  }
  if (status.kind === 'early') {
    return (
      <span className="r2a-endstatus is-early">
        ending early at {fmtTime(status.actualEnd)} (−
        {formatDurationMinutes(status.earlyMinutes)})
      </span>
    )
  }
  return (
    <span className="r2a-endstatus">
      on time · ends {fmtTime(status.actualEnd)}
    </span>
  )
}

/** One-tap-deep block editor row (title, duration stepper, done, skip, ×). */
function EditRow({
  task,
  onUpdate,
  onSetDuration,
  onRemove,
}: {
  task: Task
  onUpdate: (task: Task) => void
  onSetDuration: (minutes: number) => void
  onRemove: () => void
}) {
  const delay = isTaskDelay(task) || isTaskEmpty(task)
  return (
    <li
      className={[
        'r2a-editrow',
        task.disabled ? 'is-disabled' : '',
        task.done ? 'is-done' : '',
        delay ? 'is-delay' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <input
        className="r2a-edit-title"
        value={task.title}
        aria-label="Block title"
        onChange={(e) =>
          onUpdate({ ...task, title: e.target.value })
        }
      />
      <span className="r2a-stepper">
        <button
          type="button"
          aria-label="Shorter"
          onClick={() =>
            onSetDuration(Math.max(5, task.durationMinutes - 5))
          }
        >
          −
        </button>
        <em>{formatDurationMinutes(task.durationMinutes)}</em>
        <button
          type="button"
          aria-label="Longer"
          onClick={() => onSetDuration(task.durationMinutes + 5)}
        >
          +
        </button>
      </span>
      {!delay && (
        <button
          type="button"
          className={
            task.done ? 'r2a-mini is-on' : 'r2a-mini'
          }
          onClick={() => onUpdate({ ...task, done: !task.done })}
        >
          {task.done ? '✓ Done' : 'Done'}
        </button>
      )}
      <button
        type="button"
        className="r2a-mini"
        onClick={() => onUpdate({ ...task, disabled: !task.disabled })}
      >
        {task.disabled ? 'Restore' : 'Skip'}
      </button>
      <button
        type="button"
        className="r2a-mini r2a-x"
        aria-label={`Remove ${task.title}`}
        onClick={onRemove}
      >
        ×
      </button>
    </li>
  )
}

function EditRowFor({
  shell,
  task,
}: {
  shell: Shell
  task: Task
}) {
  const group = shell.runGroup
  if (!group) return null
  return (
    <EditRow
      task={task}
      onUpdate={(t) => shell.plan.updateTask(group.id, t)}
      onSetDuration={(m) => shell.plan.setTaskDuration(group.id, task.id, m)}
      onRemove={() => shell.plan.removeTask(group.id, task.id)}
    />
  )
}

/** "Adjust plan" sheet — the involved edit view one click away. */
function AdjustSheet({ shell }: { shell: Shell }) {
  const group = shell.runGroup
  if (!group) return null
  return (
    <div className="r2a-drawer">
      <p className="r2a-drawer-label">
        Adjust the run — same blocks, working controls
      </p>
      <ul className="r2a-editlist">
        {group.tasks.map((t) => (
          <EditRowFor key={t.id} shell={shell} task={t} />
        ))}
      </ul>
      <div className="r2a-drawer-foot">
        <button
          type="button"
          className="r2a-mini"
          onClick={() =>
            shell.insertFixedDelay(
              group.id,
              5,
              shell.run?.current?.id,
            )
          }
        >
          +5m delay after current
        </button>
        <button
          type="button"
          className="r2a-mini"
          onClick={() =>
            shell.insertFixedDelay(
              group.id,
              15,
              shell.run?.current?.id,
            )
          }
        >
          +15m
        </button>
      </div>
    </div>
  )
}

function FinishedHero({ shell }: { shell: Shell }) {
  return (
    <div className="r2a-hero">
      <span className="r2a-kicker">DONE</span>
      <h3 className="r2a-now-title">Plan complete</h3>
      <p className="r2a-now-sub">
        Everything ran.{' '}
        <button
          type="button"
          className="r2a-mini"
          onClick={shell.endRun}
        >
          End run
        </button>
      </p>
    </div>
  )
}

function CurrentHero({ shell, compact = false }: { shell: Shell; compact?: boolean }) {
  const { run, runGroup, nowMs } = shell
  if (!run || !runGroup) return null
  const current = run.current
  if (!current) return null
  const msLeft = (run.live ? current.end : current.start).getTime() - nowMs
  return (
    <div className={compact ? 'r2a-hero is-compact' : 'r2a-hero'}>
      <span className="r2a-kicker">{run.live ? 'NOW' : 'UP NEXT'}</span>
      <h3 className="r2a-now-title">{current.title}</h3>
      <div className="r2a-count">{fmtLeft(msLeft)}</div>
      <SegmentBar run={run} nowMs={nowMs} />
      <p className="r2a-now-sub">
        {run.live
          ? `until ${fmtTime(current.end)}`
          : `starts ${fmtTime(current.start)}`}
        {' · '}
        {run.doneCount}/{run.active.length} done
        {' · '}
        <EndStatusLine group={runGroup} now={shell.now} />
      </p>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* A1 — Glance scene                                                   */
/* ------------------------------------------------------------------ */

function GlanceRun({ shell }: { shell: Shell }) {
  const { run, runGroup, nowMs } = shell
  if (!run || !runGroup) return null
  return (
    <div className="r2a-run r2a-run-glance" style={accentVars(runGroup)}>
      {run.finished ? <FinishedHero shell={shell} /> : <CurrentHero shell={shell} />}
      {run.next && <NextCard next={run.next} />}
      <QueueChips
        run={run}
        nowMs={nowMs}
        onToggleDone={(t) =>
          shell.plan.updateTask(runGroup.id, { ...t, done: !t.done })
        }
      />
      {!run.finished && <DelayHero shell={shell} />}
      <div className="r2a-run-actions">
        <button
          type="button"
          className="r2a-stage-btn"
          aria-pressed={shell.adjustOpen}
          onClick={() => shell.setAdjustOpen((o) => !o)}
        >
          Adjust plan…
        </button>
      </div>
      {shell.adjustOpen && <AdjustSheet shell={shell} />}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* A2 — Half / half                                                    */
/* ------------------------------------------------------------------ */

function QueueRow({
  shell,
  task,
}: {
  shell: Shell
  task: ResolvedTask
}) {
  const { runGroup, nowMs } = shell
  if (!runGroup) return null
  const done = task.done === true || task.end.getTime() <= nowMs
  const live =
    task.start.getTime() <= nowMs && nowMs < task.end.getTime()
  const open = shell.queueEditId === task.id
  return (
    <li
      className={[
        'r2a-queue-item',
        live ? 'is-now' : '',
        done ? 'is-done' : '',
        isTaskDelay(task) ? 'is-delay' : '',
        open ? 'is-open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="r2a-queue-row"
        aria-expanded={open}
        onClick={() =>
          shell.setQueueEditId(open ? null : task.id)
        }
      >
        <span className="r2a-queue-time">{fmtTime(task.start)}</span>
        <span className="r2a-queue-title">
          {isTaskDelay(task) ? '⏱ ' : ''}
          {task.title}
        </span>
        <span className="r2a-queue-dur">
          {done ? '✓' : formatDurationMinutes(task.durationMinutes)}
        </span>
      </button>
      {open && (
        <ul className="r2a-queue-edit">
          <EditRowFor shell={shell} task={task} />
        </ul>
      )}
    </li>
  )
}

function HalfRun({ shell }: { shell: Shell }) {
  const { run, runGroup } = shell
  if (!run || !runGroup) return null
  return (
    <div className="r2a-run r2a-run-half" style={accentVars(runGroup)}>
      <div className="r2a-half-hero">
        {run.finished ? (
          <FinishedHero shell={shell} />
        ) : (
          <CurrentHero shell={shell} compact />
        )}
        {run.next && <NextCard next={run.next} />}
        {!run.finished && <DelayHero shell={shell} />}
      </div>
      <div className="r2a-queue">
        <p className="r2a-queue-label">
          This run · tap a block to adjust
        </p>
        <ul className="r2a-queue-list">
          {run.active.map((t) => (
            <QueueRow key={t.id} shell={shell} task={t} />
          ))}
        </ul>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* A3 — Color as costume (A1's grammar, fully costumed)                */
/* ------------------------------------------------------------------ */

function CostumeRun({ shell }: { shell: Shell }) {
  const { run, runGroup, nowMs } = shell
  if (!run || !runGroup) return null
  return (
    <div className="r2a-run r2a-run-costume" style={accentVars(runGroup)}>
      {run.finished ? <FinishedHero shell={shell} /> : <CurrentHero shell={shell} />}
      {run.next && <NextCard next={run.next} />}
      <QueueChips
        run={run}
        nowMs={nowMs}
        onToggleDone={(t) =>
          shell.plan.updateTask(runGroup.id, { ...t, done: !t.done })
        }
      />
      {!run.finished && <DelayHero shell={shell} />}
      <div className="r2a-run-actions">
        <button
          type="button"
          className="r2a-stage-btn"
          aria-pressed={shell.adjustOpen}
          onClick={() => shell.setAdjustOpen((o) => !o)}
        >
          Adjust plan…
        </button>
      </div>
      {shell.adjustOpen && <AdjustSheet shell={shell} />}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The shell: topbar + (plan list | run surface) + calendar overlay    */
/* ------------------------------------------------------------------ */

type SurfaceKind = 'glance' | 'half' | 'costume'

function TakeoverShell({ surface }: { surface: SurfaceKind }) {
  const shell = useTakeover()
  const running = shell.runGroupId != null && shell.runGroup != null
  const sceneOpen = running && shell.sceneOpen
  const enabledGroups = shell.plan.plan.groups.filter(isGroupEnabled)

  return (
    <div
      className={[
        'r2a-shell',
        `r2a-${surface}`,
        sceneOpen ? 'is-running' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        sceneOpen && shell.runGroup ? accentVars(shell.runGroup) : undefined
      }
    >
      <header className="r2a-topbar">
        {sceneOpen && shell.runGroup ? (
          <>
            <span className="r2a-topbar-left">
              <button
                type="button"
                className="r2a-ghostbtn"
                onClick={shell.leaveScene}
              >
                ← Plans
              </button>
              <span className="r2a-live r2a-live-top">
                <i />
                {shell.runGroup.name?.trim() || 'Running'}
              </span>
            </span>
            <span className="r2a-topbar-right">
              <ClockChip now={shell.now} onReset={shell.clock.reset} />
              <button
                type="button"
                className="r2a-calbtn"
                aria-pressed={shell.calOpen}
                onClick={() => shell.setCalOpen((o) => !o)}
              >
                ◷ Calendar
              </button>
              <button
                type="button"
                className="r2a-endbtn"
                onClick={shell.endRun}
              >
                End run
              </button>
            </span>
          </>
        ) : (
          <>
            <span className="r2a-appname">Time Block</span>
            <span className="r2a-topbar-right">
              <ClockChip now={shell.now} onReset={shell.clock.reset} />
              <button
                type="button"
                className="r2a-calbtn"
                aria-pressed={shell.calOpen}
                onClick={() => shell.setCalOpen((o) => !o)}
              >
                ◷ Calendar
              </button>
            </span>
          </>
        )}
      </header>

      <div className="r2a-body">
        {sceneOpen ? (
          surface === 'glance' ? (
            <GlanceRun shell={shell} />
          ) : surface === 'half' ? (
            <HalfRun shell={shell} />
          ) : (
            <CostumeRun shell={shell} />
          )
        ) : (
          <>
            <p className="r2a-planlist-head muted">
              Your plans — start one, the run takes over.
            </p>
            <PlanListView shell={shell} />
          </>
        )}
      </div>

      {running && !sceneOpen && <NowPill shell={shell} />}

      {shell.calOpen && (
        <aside className="r2a-calpop">
          <div className="r2a-calpop-head">
            <span className="r2a-calpop-title">Today</span>
            <button
              type="button"
              className="r2a-mini r2a-x"
              aria-label="Close calendar"
              onClick={() => shell.setCalOpen(false)}
            >
              ×
            </button>
          </div>
          <MiniDayGrid
            groups={enabledGroups}
            runGroupId={shell.runGroupId}
            now={shell.now}
          />
        </aside>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

export function ShellA() {
  return (
    <>
      <LabSection
        tag="A1"
        title="Glance scene — the Live Activity, enlarged"
        hint="Start a plan from the list → the run IS the Live Activity: accent-tinted surface, huge current block, ticking countdown, segmented progress, next-up, queue chips. One loud Running-late button (real delay insert). Adjust plan opens editing one click away; ◷ Calendar pops the day over the surface. ← Plans leaves a pulsing run pill while the other plan stays editable."
      >
        <div className="r2a-framepair">
          <Frame label="Desktop — run takes over the whole panel" chrome="time-blocking.app">
            <TakeoverShell surface="glance" />
          </Frame>
          <PhoneFrame label="Phone — same scene, taller stack">
            <TakeoverShell surface="glance" />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="A2"
        title="Half / half — run hero over a live queue"
        hint="The experiment: the run hero (current block, countdown, delay, next-up) holds the top half; the bottom half is the scrolling queue in glance styling — tap a row for one-tap-deep edits. Judge whether the split feels focused or busy."
      >
        <div className="r2a-framepair">
          <Frame label="Desktop — hero above, queue below" chrome="time-blocking.app">
            <TakeoverShell surface="half" />
          </Frame>
          <PhoneFrame label="Phone — hero shrinks, queue scrolls">
            <TakeoverShell surface="half" />
          </PhoneFrame>
        </div>
      </LabSection>

      <LabSection
        tag="A3"
        title="Color as costume"
        hint="A1's grammar, but the whole run screen wears the plan's accent — you cannot mistake run mode for plan mode. Start the green run on one frame and the purple run on the other to compare costumes."
      >
        <div className="r2a-framepair">
          <Frame label="Desktop — run a plan, watch it costume" chrome="time-blocking.app">
            <TakeoverShell surface="costume" />
          </Frame>
          <PhoneFrame label="Phone — try the other plan's color here">
            <TakeoverShell surface="costume" />
          </PhoneFrame>
        </div>
      </LabSection>
    </>
  )
}
