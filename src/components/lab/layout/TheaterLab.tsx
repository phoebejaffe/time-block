import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  createBlockGroup,
  createTask,
  formatDurationMinutes,
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './TheaterLab.css'

/* ------------------------------------------------------------------ */
/* Shared mock data + helpers                                          */
/* ------------------------------------------------------------------ */

type CalEvent = { title: string; startMin: number; endMin: number }

const GRID_START_MIN = 7 * 60
const GRID_END_MIN = 19 * 60

const DAY_EVENTS: CalEvent[] = [
  { title: 'Standup', startMin: 9 * 60 + 30, endMin: 9 * 60 + 45 },
  { title: 'Focus hold', startMin: 10 * 60, endMin: 11 * 60 },
  { title: 'Dentist', startMin: 13 * 60, endMin: 14 * 60 },
  { title: '1:1 · Maya', startMin: 15 * 60 + 30, endMin: 16 * 60 },
]

function seedPlanGroup(): BlockGroup {
  const start = new Date()
  start.setHours(9, 0, 0, 0)
  return createBlockGroup({
    name: 'Morning push',
    anchor: { kind: 'start', at: start.toISOString() },
    color: '#0f6e56',
    tasks: [
      createTask({ title: 'Shower', durationMinutes: 20 }),
      createTask({ title: 'Coffee + email', durationMinutes: 25 }),
      createTask({ title: 'Deep work', durationMinutes: 90 }),
      createTask({ title: 'Lunch', durationMinutes: 45 }),
      createTask({ title: 'Errands', durationMinutes: 40 }),
      createTask({ title: 'Reading', durationMinutes: 30 }),
    ],
  })
}

function seedRunGroup(): BlockGroup {
  const start = new Date()
  start.setHours(9, 0, 0, 0)
  return createBlockGroup({
    name: 'Morning push',
    anchor: { kind: 'start', at: start.toISOString() },
    tasks: [
      createTask({ title: 'Deep work', durationMinutes: 45 }),
      createTask({ title: 'Break', durationMinutes: 10 }),
      createTask({ title: 'Email triage', durationMinutes: 20 }),
      createTask({ title: 'Deep work', durationMinutes: 60 }),
      createTask({ title: 'Wrap + notes', durationMinutes: 15 }),
    ],
  })
}

function seedEveningGroup(): BlockGroup {
  const start = new Date()
  start.setHours(17, 30, 0, 0)
  return createBlockGroup({
    name: 'Evening reset',
    anchor: { kind: 'start', at: start.toISOString() },
    tasks: [
      createTask({ title: 'Walk', durationMinutes: 30 }),
      createTask({ title: 'Dinner', durationMinutes: 45 }),
      createTask({ title: 'Tidy + prep tomorrow', durationMinutes: 20 }),
    ],
  })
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

/** Ticking clock. */
function useNow(stepMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), stepMs)
    return () => clearInterval(t)
  }, [stepMs])
  return now
}

function patchTask(
  group: BlockGroup,
  id: string,
  patch: Partial<Task>,
): BlockGroup {
  return {
    ...group,
    tasks: group.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
  }
}

function dropTask(group: BlockGroup, id: string): BlockGroup {
  return { ...group, tasks: group.tasks.filter((t) => t.id !== id) }
}

/** Insert a delay spacer right after the task at `index` — pushes everything later. */
function insertDelayAfter(
  group: BlockGroup,
  index: number,
  minutes: number,
): BlockGroup {
  const tasks = [...group.tasks]
  tasks.splice(
    Math.min(index + 1, tasks.length),
    0,
    createTask({ title: 'Delay', durationMinutes: minutes, delay: true }),
  )
  return { ...group, tasks }
}

function parseQuickAdd(
  text: string,
): { title: string; durationMinutes: number } | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const m = /^(\d+)\s+(.+)$/.exec(trimmed)
  if (m)
    return { title: m[2]!, durationMinutes: Math.max(1, parseInt(m[1]!, 10)) }
  return { title: trimmed, durationMinutes: 30 }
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

function useRunState(group: BlockGroup, nowMs: number): RunState {
  return useMemo(() => {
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

/** Shared plan mutations for the demo components. */
function useDemoGroup(seed: () => BlockGroup) {
  const [group, setGroup] = useState<BlockGroup>(seed)
  const patch = (id: string, p: Partial<Task>) =>
    setGroup((g) => patchTask(g, id, p))
  const remove = (id: string) => setGroup((g) => dropTask(g, id))
  const add = (title: string, minutes: number) =>
    setGroup((g) => ({
      ...g,
      tasks: [...g.tasks, createTask({ title, durationMinutes: minutes })],
    }))
  const delay = (minutes: number, afterTaskId?: string) =>
    setGroup((g) => {
      const idx = afterTaskId
        ? g.tasks.findIndex((t) => t.id === afterTaskId)
        : g.tasks.length - 1
      return insertDelayAfter(g, idx, minutes)
    })
  /** Re-anchor so the run began a few minutes ago — lands mid-first-block. */
  const startRunNow = () =>
    setGroup((g) => ({
      ...g,
      anchor: {
        kind: 'start',
        at: new Date(Date.now() - 7 * 60_000).toISOString(),
      },
    }))
  return { group, setGroup, patch, remove, add, delay, startRunNow }
}

/* ------------------------------------------------------------------ */
/* Shared bits of chrome                                               */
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

function MockPhone({ children }: { children: ReactNode }) {
  return (
    <div className="theater-phone">
      <div className="theater-phone-notch" />
      <div className="theater-phone-screen">{children}</div>
    </div>
  )
}

/** Div-based mock day grid: hour ticks, fake Google events, plan blocks, now-line. */
function MockDayGrid({
  blocks,
  nowMs,
  events = DAY_EVENTS,
  className,
}: {
  blocks?: ResolvedTask[]
  events?: CalEvent[]
  nowMs: number
  className?: string
}) {
  const span = GRID_END_MIN - GRID_START_MIN
  const pct = (min: number) =>
    Math.max(0, Math.min(100, ((min - GRID_START_MIN) / span) * 100))
  const ticks: number[] = []
  for (let m = GRID_START_MIN; m <= GRID_END_MIN; m += 60) ticks.push(m)
  const nowMin = minutesOfDay(new Date(nowMs))
  return (
    <div className={`theater-grid${className ? ` ${className}` : ''}`}>
      {ticks.map((min) => (
        <div
          key={min}
          className="theater-grid-tick"
          style={{ top: `${pct(min)}%` }}
        >
          <span>{fmtHourTick(min)}</span>
        </div>
      ))}
      {events.map((ev) => (
        <div
          key={`${ev.title}-${ev.startMin}`}
          className="theater-grid-event"
          style={{
            top: `${pct(ev.startMin)}%`,
            height: `${Math.max(2, pct(ev.endMin) - pct(ev.startMin))}%`,
          }}
        >
          {ev.title}
        </div>
      ))}
      {blocks?.map((t) => {
        if (isTaskDisabled(t)) return null
        const top = pct(minutesOfDay(t.start))
        const height = Math.max(1.4, pct(minutesOfDay(t.end)) - top)
        const past = t.end.getTime() <= nowMs
        const spacer = t.empty === true || t.delay === true
        return (
          <div
            key={t.id}
            className={[
              'theater-grid-block',
              spacer ? 'is-spacer' : '',
              past ? 'is-past' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{ top: `${top}%`, height: `${height}%` }}
          >
            <span>{t.title}</span>
            <em>{fmtClock(t.start)}</em>
          </div>
        )
      })}
      {nowMin > GRID_START_MIN && nowMin < GRID_END_MIN && (
        <div className="theater-now-line" style={{ top: `${pct(nowMin)}%` }} />
      )}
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
    <span className="theater-stepper">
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

/** Plan editor used across prototypes — block rows + quick-add line. */
function PlanEditor({
  group,
  onPatch,
  onRemove,
  onAdd,
  roomy,
  headerRight,
}: {
  group: BlockGroup
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onAdd: (title: string, minutes: number) => void
  roomy?: boolean
  headerRight?: ReactNode
}) {
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  const [draft, setDraft] = useState('')
  return (
    <div className={`theater-plan${roomy ? ' theater-plan-roomy' : ''}`}>
      <div className="theater-plan-head">
        <span className="theater-plan-name">{group.name || 'Plan'}</span>
        <span className="theater-plan-anchor muted">
          starts {fmtClock(new Date(group.anchor.at))}
        </span>
        {headerRight}
      </div>
      <ul className="theater-plan-list">
        {resolved.map((t) => (
          <li
            key={t.id}
            className={[
              'theater-plan-row',
              t.disabled ? 'is-off' : '',
              t.delay ? 'is-delay' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className="theater-plan-time">
              {t.disabled ? '—' : fmtClock(t.start)}
            </span>
            <input
              className="theater-plan-title"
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
              className="theater-x"
              onClick={() => onRemove(t.id)}
              aria-label={`Remove ${t.title}`}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <form
        className="theater-quick"
        onSubmit={(e) => {
          e.preventDefault()
          const parsed = parseQuickAdd(draft)
          if (parsed) {
            onAdd(parsed.title, parsed.durationMinutes)
            setDraft('')
          }
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add block — e.g. “25 Pack lunch”"
          aria-label="Quick add block"
        />
      </form>
    </div>
  )
}

/** Run-mode edit list: every block's title/duration editable, plus skip + done. */
function AdjustList({
  group,
  onPatch,
  onRemove,
  onToggleDone,
}: {
  group: BlockGroup
  onPatch: (id: string, patch: Partial<Task>) => void
  onRemove: (id: string) => void
  onToggleDone?: (t: Task) => void
}) {
  const resolved = useMemo(
    () => resolveStack(group.tasks, group.anchor),
    [group],
  )
  return (
    <ul className="theater-adjust">
      {resolved.map((t) => (
        <li
          key={t.id}
          className={`theater-adjust-row${t.disabled ? ' is-off' : ''}`}
        >
          {onToggleDone && (
            <button
              type="button"
              className={`theater-done${t.done ? ' is-done' : ''}`}
              onClick={() => onToggleDone(t)}
              aria-label={t.done ? 'Mark not done' : 'Mark done'}
            >
              ✓
            </button>
          )}
          <span className="theater-plan-time">
            {t.disabled ? '—' : fmtClock(t.start)}
          </span>
          <input
            className="theater-plan-title"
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
            className="theater-skip"
            onClick={() => onPatch(t.id, { disabled: !t.disabled })}
          >
            {t.disabled ? 'Restore' : 'Skip'}
          </button>
          <button
            type="button"
            className="theater-x"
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

/** Strip of remaining-run chips — clickable to toggle done. */
function RunStrip({
  run,
  nowMs,
  onToggleDone,
}: {
  run: RunState
  nowMs: number
  onToggleDone: (t: Task) => void
}) {
  return (
    <div className="theater-strip">
      {run.active.map((t, i) => {
        const done = t.done === true || t.end.getTime() <= nowMs
        return (
          <button
            key={t.id}
            type="button"
            className={[
              'theater-chip',
              i === run.currentIdx ? 'is-now' : '',
              done ? 'is-done' : '',
              t.delay ? 'is-delay' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => onToggleDone(t)}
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

/** Ambient run presence — a persistent Live-Activity-style bar. */
function NowBar({
  run,
  nowMs,
  floating,
  onOpen,
}: {
  run: RunState
  nowMs: number
  floating?: boolean
  onOpen: () => void
}) {
  const current = run.current
  if (run.finished || !current) {
    return (
      <button
        type="button"
        className={`theater-nowbar${floating ? ' theater-nowbar-float' : ''}`}
        onClick={onOpen}
      >
        <span className="theater-nowbar-dot" />
        <b>Plan complete</b>
        <span className="theater-nowbar-time">tap to wrap up</span>
      </button>
    )
  }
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
    <button
      type="button"
      className={`theater-nowbar${floating ? ' theater-nowbar-float' : ''}`}
      onClick={onOpen}
    >
      <i style={{ width: `${progress}%` }} />
      <span className="theater-nowbar-dot" />
      <b>{run.live ? current.title : `Up next: ${current.title}`}</b>
      <span className="theater-nowbar-time">{fmtLeft(msLeft)}</span>
    </button>
  )
}

/** The summoned calendar — an overlay card that floats over the plan base. */
function CalendarPopover({
  blocks,
  nowMs,
  label,
  onClose,
}: {
  blocks: ResolvedTask[]
  nowMs: number
  label: string
  onClose: () => void
}) {
  return (
    <aside className="theater-calpop">
      <div className="theater-calpop-head">
        <span className="theater-spot-title">{label}</span>
        <button
          type="button"
          className="theater-x"
          onClick={onClose}
          aria-label="Close calendar"
        >
          ×
        </button>
      </div>
      <MockDayGrid blocks={blocks} nowMs={nowMs} />
    </aside>
  )
}

/** Big one-tap "Running late" delay affordance. */
function DelayButtons({
  onDelay,
}: {
  onDelay: (minutes: number) => void
}) {
  return (
    <div className="theater-delay">
      <button
        type="button"
        className="theater-delay-main"
        onClick={() => onDelay(5)}
      >
        Running late · +5
      </button>
      <button
        type="button"
        className="theater-delay-sub"
        onClick={() => onDelay(10)}
      >
        +10
      </button>
      <button
        type="button"
        className="theater-delay-sub"
        onClick={() => onDelay(15)}
      >
        +15
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* T1 — Plan desk + summoned calendar (problem 1)                      */
/* ------------------------------------------------------------------ */

function PlanFirst() {
  const { group, patch, remove, add } = useDemoGroup(seedPlanGroup)
  const [calOpen, setCalOpen] = useState(false)
  const nowMs = useNow(15_000)
  const resolved = useMemo(
    () =>
      resolveStack(group.tasks, group.anchor).filter(
        (t) => !isTaskDisabled(t),
      ),
    [group],
  )

  return (
    <div className="theater-pop">
      <PlanEditor
        group={group}
        onPatch={patch}
        onRemove={remove}
        onAdd={add}
        roomy
        headerRight={
          <button
            type="button"
            className="theater-chipbtn"
            aria-pressed={calOpen}
            onClick={() => setCalOpen((o) => !o)}
          >
            ◷ Calendar
          </button>
        }
      />
      {calOpen && (
        <CalendarPopover
          blocks={resolved}
          nowMs={nowMs}
          label="Today"
          onClose={() => setCalOpen(false)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* T2 — The Stage: a run scene with Live-Activity DNA (problem 2)      */
/* ------------------------------------------------------------------ */

function StageRun() {
  const { group, patch, remove, add, delay, startRunNow } =
    useDemoGroup(seedRunGroup)
  const [running, setRunning] = useState(false)
  const [sceneOpen, setSceneOpen] = useState(false)
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [calOpen, setCalOpen] = useState(false)
  const nowMs = useNow(1000)
  const run = useRunState(group, nowMs)

  const beginRun = () => {
    startRunNow()
    setRunning(true)
    setSceneOpen(true)
  }
  const leaveScene = () => {
    // The run keeps going — only the scene closes.
    setSceneOpen(false)
    setAdjustOpen(false)
    setCalOpen(false)
  }
  const endRun = () => {
    setRunning(false)
    setSceneOpen(false)
    setAdjustOpen(false)
    setCalOpen(false)
  }

  /* Planning view: the plan is the base. The run (if live) persists as a
     floating Now pill — tap to step back onto the stage. */
  if (!running || !sceneOpen) {
    return (
      <div className="theater-t2-plan">
        <PlanEditor
          group={group}
          onPatch={patch}
          onRemove={remove}
          onAdd={add}
          headerRight={
            running ? (
              <span className="theater-live theater-live-dark">
                <i />
                live
              </span>
            ) : (
              <button
                type="button"
                className="btn btn-primary theater-runbtn"
                onClick={beginRun}
              >
                ▶ Start run
              </button>
            )
          }
        />
        {running && (
          <NowBar run={run} nowMs={nowMs} floating onOpen={() => setSceneOpen(true)} />
        )}
      </div>
    )
  }

  const current = run.current
  const msLeft = current
    ? (run.live ? current.end : current.start).getTime() - nowMs
    : 0
  const progress =
    current && run.live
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
    <div className="theater-stage">
      <div className="theater-stage-top">
        <span className="theater-live">
          <i />
          LIVE · {group.name}
        </span>
        <span className="theater-stage-top-actions">
          <button type="button" className="theater-ghostbtn" onClick={leaveScene}>
            ← Keep planning
          </button>
          <button type="button" className="theater-ghostbtn" onClick={endRun}>
            End run
          </button>
        </span>
      </div>

      {run.finished || !current ? (
        <div className="theater-now">
          <span className="theater-kicker">DONE</span>
          <h3 className="theater-now-title">Plan complete</h3>
          <p className="theater-now-sub">
            Everything ran. End the run to return.
          </p>
        </div>
      ) : (
        <div className="theater-now">
          <span className="theater-kicker">
            {run.live ? 'NOW' : 'UP NEXT'}
          </span>
          <h3 className="theater-now-title">{current.title}</h3>
          <div className="theater-count">{fmtLeft(msLeft)}</div>
          <div className="theater-progress">
            <i style={{ width: `${progress}%` }} />
          </div>
          <p className="theater-now-sub">
            {run.live
              ? `until ${fmtClock(current.end)}`
              : `starts ${fmtClock(current.start)}`}
            {' · '}
            {run.doneCount}/{run.active.length} done
          </p>
        </div>
      )}

      {run.next && (
        <div className="theater-next">
          <span className="theater-kicker">NEXT</span>
          <b>{run.next.title}</b>
          <span className="theater-next-meta">
            {formatDurationMinutes(run.next.durationMinutes)} ·{' '}
            {fmtClock(run.next.start)}
          </span>
        </div>
      )}

      <RunStrip
        run={run}
        nowMs={nowMs}
        onToggleDone={(t) => patch(t.id, { done: !t.done })}
      />

      <DelayButtons onDelay={(m) => delay(m, current?.id)} />

      <div className="theater-stage-actions">
        <button
          type="button"
          className="theater-stage-btn"
          aria-pressed={adjustOpen}
          onClick={() => setAdjustOpen((o) => !o)}
        >
          Adjust…
        </button>
        <button
          type="button"
          className="theater-stage-btn"
          aria-pressed={calOpen}
          onClick={() => setCalOpen((o) => !o)}
        >
          Calendar
        </button>
      </div>

      {adjustOpen && (
        <div className="theater-drawer">
          <p className="theater-drawer-label">Adjust the run</p>
          <AdjustList group={group} onPatch={patch} onRemove={remove} />
        </div>
      )}
      {calOpen && (
        <div className="theater-drawer theater-drawer-cal">
          <p className="theater-drawer-label">The run against your day</p>
          <MockDayGrid blocks={run.active} nowMs={nowMs} />
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* T3 — Wings: the plan is home; calendar/run surfaces are pull-outs   */
/* ------------------------------------------------------------------ */

function Wings() {
  const morning = useDemoGroup(seedPlanGroup)
  const evening = useDemoGroup(seedEveningGroup)
  const [running, setRunning] = useState(false)
  const [stage, setStage] = useState<'plan' | 'run'>('plan')
  const [calWing, setCalWing] = useState(false) // right wing on the plan stage
  const [adjWing, setAdjWing] = useState(false) // right wing on the run stage
  const [calSheet, setCalSheet] = useState(false) // bottom wing on the run stage
  const nowMs = useNow(1000)
  const run = useRunState(morning.group, nowMs)
  const morningResolved = useMemo(
    () =>
      resolveStack(morning.group.tasks, morning.group.anchor).filter(
        (t) => !isTaskDisabled(t),
      ),
    [morning.group],
  )
  const eveningResolved = useMemo(
    () =>
      resolveStack(evening.group.tasks, evening.group.anchor).filter(
        (t) => !isTaskDisabled(t),
      ),
    [evening.group],
  )

  const beginRun = () => {
    morning.startRunNow()
    setRunning(true)
    setStage('run')
    setCalWing(false)
  }
  const backToPlans = () => {
    // Run persists — only the stage changes.
    setStage('plan')
    setAdjWing(false)
    setCalSheet(false)
  }
  const endRun = () => {
    setRunning(false)
    setStage('plan')
    setAdjWing(false)
    setCalSheet(false)
  }

  const current = run.current
  const msLeft = current
    ? (run.live ? current.end : current.start).getTime() - nowMs
    : 0
  const progress =
    current && run.live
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
    <div className="theater-wings">
      {running && stage === 'plan' && (
        <NowBar run={run} nowMs={nowMs} onOpen={() => setStage('run')} />
      )}

      {stage === 'plan' ? (
        <>
          {/* Home stage: the plan list, full-bleed. Other plans stay editable
              while a run is live. */}
          <div className="theater-wings-plan">
            <div className="theater-wings-plan-head">
              <span className="theater-spot-title">Plans</span>
              {!running && (
                <button
                  type="button"
                  className="btn btn-primary theater-runbtn"
                  onClick={beginRun}
                >
                  ▶ Run “{morning.group.name}”
                </button>
              )}
            </div>
            <div className="theater-wings-plan-scroll">
              <PlanEditor
                group={morning.group}
                onPatch={morning.patch}
                onRemove={morning.remove}
                onAdd={morning.add}
              />
              <PlanEditor
                group={evening.group}
                onPatch={evening.patch}
                onRemove={evening.remove}
                onAdd={evening.add}
              />
            </div>
          </div>

          <button
            type="button"
            className={`theater-wing-tab${calWing ? ' is-hidden' : ''}`}
            onClick={() => setCalWing(true)}
          >
            ◧ Calendar
          </button>
          <aside className={`theater-wings-dock${calWing ? ' is-open' : ''}`}>
            <div className="theater-dock-head">
              <span className="theater-spot-title">Today</span>
              <button
                type="button"
                className="theater-x"
                onClick={() => setCalWing(false)}
                aria-label="Close calendar"
              >
                ×
              </button>
            </div>
            <MockDayGrid
              blocks={[...morningResolved, ...eveningResolved]}
              nowMs={nowMs}
            />
          </aside>
        </>
      ) : (
        <>
          {/* The run takes the stage — but planning is one tap back, and the
              run stays alive behind the ambient bar. */}
          <div className="theater-wings-run">
            <div className="theater-wings-run-top">
              <button
                type="button"
                className="theater-ghostbtn"
                onClick={backToPlans}
              >
                ← Plans
              </button>
              <span className="theater-live">
                <i />
                LIVE
              </span>
              <button
                type="button"
                className="theater-ghostbtn"
                onClick={endRun}
              >
                End run
              </button>
            </div>
            {run.finished || !current ? (
              <div className="theater-now">
                <span className="theater-kicker">DONE</span>
                <h3 className="theater-now-title">Plan complete</h3>
              </div>
            ) : (
              <div className="theater-now">
                <span className="theater-kicker">
                  {run.live ? 'NOW' : 'UP NEXT'}
                </span>
                <h3 className="theater-now-title">{current.title}</h3>
                <div className="theater-count theater-count-sm">
                  {fmtLeft(msLeft)}
                </div>
                <div className="theater-progress">
                  <i style={{ width: `${progress}%` }} />
                </div>
                <p className="theater-now-sub">
                  {run.next
                    ? `next: ${run.next.title} · ${fmtClock(run.next.start)}`
                    : 'last block'}
                </p>
              </div>
            )}
            <RunStrip
              run={run}
              nowMs={nowMs}
              onToggleDone={(t) => morning.patch(t.id, { done: !t.done })}
            />
            <DelayButtons onDelay={(m) => morning.delay(m, current?.id)} />
          </div>

          <button
            type="button"
            className={`theater-wing-tab theater-wing-tab-dark${adjWing ? ' is-hidden' : ''}`}
            onClick={() => setAdjWing(true)}
          >
            ◧ Adjust
          </button>
          <button
            type="button"
            className={`theater-wing-tab-b${calSheet ? ' is-hidden' : ''}`}
            onClick={() => setCalSheet(true)}
          >
            ▴ Calendar
          </button>

          <aside
            className={`theater-wings-dock theater-wings-dock-dark${adjWing ? ' is-open' : ''}`}
          >
            <div className="theater-dock-head">
              <span className="theater-spot-title theater-spot-title-stage">
                Adjust run
              </span>
              <button
                type="button"
                className="theater-x"
                onClick={() => setAdjWing(false)}
                aria-label="Close adjust"
              >
                ×
              </button>
            </div>
            <AdjustList
              group={morning.group}
              onPatch={morning.patch}
              onRemove={morning.remove}
            />
          </aside>
          <aside className={`theater-wings-sheet${calSheet ? ' is-open' : ''}`}>
            <div className="theater-dock-head">
              <span className="theater-spot-title">Against your day</span>
              <button
                type="button"
                className="theater-x"
                onClick={() => setCalSheet(false)}
                aria-label="Close calendar"
              >
                ×
              </button>
            </div>
            <MockDayGrid blocks={run.active} nowMs={nowMs} />
          </aside>
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* T4 — Rooms: plan desk is home; the run is a persistent room         */
/* ------------------------------------------------------------------ */

type Room = 'desk' | 'run'

function Rooms() {
  const morning = useDemoGroup(seedPlanGroup)
  const evening = useDemoGroup(seedEveningGroup)
  const [running, setRunning] = useState(false)
  const [room, setRoom] = useState<Room>('desk')
  const [calPop, setCalPop] = useState(false)
  const [peekCal, setPeekCal] = useState(false)
  const nowMs = useNow(1000)
  const run = useRunState(morning.group, nowMs)
  const allResolved = useMemo(
    () =>
      [
        ...resolveStack(morning.group.tasks, morning.group.anchor),
        ...resolveStack(evening.group.tasks, evening.group.anchor),
      ].filter((t) => !isTaskDisabled(t)),
    [morning.group, evening.group],
  )

  const beginRun = () => {
    morning.startRunNow()
    setRunning(true)
    setRoom('run')
    setCalPop(false)
  }
  const endRun = () => {
    setRunning(false)
    setPeekCal(false)
    setRoom('desk')
  }

  const current = run.current
  const msLeft = current
    ? (run.live ? current.end : current.start).getTime() - nowMs
    : 0
  const progress =
    current && run.live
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
    <div className="theater-rooms">
      <nav className="theater-rooms-nav" aria-label="Rooms">
        <button
          type="button"
          className={`theater-room-tab${room === 'desk' ? ' is-active' : ''}`}
          onClick={() => setRoom('desk')}
        >
          Plan desk
        </button>
        {running && (
          <button
            type="button"
            className={`theater-room-tab${room === 'run' ? ' is-active' : ''}`}
            onClick={() => setRoom('run')}
          >
            ▶ Run
          </button>
        )}
      </nav>

      {running && room === 'desk' && (
        <NowBar run={run} nowMs={nowMs} onOpen={() => setRoom('run')} />
      )}

      {room === 'desk' && (
        <div className="theater-room theater-room-desk">
          <PlanEditor
            group={morning.group}
            onPatch={morning.patch}
            onRemove={morning.remove}
            onAdd={morning.add}
            roomy
            headerRight={
              <>
                <button
                  type="button"
                  className="theater-chipbtn"
                  aria-pressed={calPop}
                  onClick={() => setCalPop((o) => !o)}
                >
                  ◷ Calendar
                </button>
                {!running && (
                  <button
                    type="button"
                    className="btn btn-primary theater-runbtn"
                    onClick={beginRun}
                  >
                    ▶ Start run
                  </button>
                )}
              </>
            }
          />
          <PlanEditor
            group={evening.group}
            onPatch={evening.patch}
            onRemove={evening.remove}
            onAdd={evening.add}
          />
          {calPop && (
            <CalendarPopover
              blocks={allResolved}
              nowMs={nowMs}
              label="Today"
              onClose={() => setCalPop(false)}
            />
          )}
        </div>
      )}

      {room === 'run' && running && (
        <div className="theater-room theater-runroom">
          <div className="theater-runroom-hero">
            <span className="theater-live">
              <i />
              LIVE · {morning.group.name}
            </span>
            {run.finished || !current ? (
              <>
                <span className="theater-kicker">DONE</span>
                <h3 className="theater-now-title">Plan complete</h3>
              </>
            ) : (
              <>
                <span className="theater-kicker">
                  {run.live ? 'NOW' : 'UP NEXT'}
                </span>
                <h3 className="theater-now-title">{current.title}</h3>
                <div className="theater-count theater-count-sm">
                  {fmtLeft(msLeft)}
                </div>
                <div className="theater-progress">
                  <i style={{ width: `${progress}%` }} />
                </div>
                <p className="theater-now-sub">
                  {run.next
                    ? `next: ${run.next.title} · ${fmtClock(run.next.start)}`
                    : 'last block'}
                </p>
              </>
            )}
            <DelayButtons onDelay={(m) => morning.delay(m, current?.id)} />
            <div className="theater-stage-actions">
              <button
                type="button"
                className="theater-stage-btn"
                aria-pressed={peekCal}
                onClick={() => setPeekCal((o) => !o)}
              >
                Peek calendar
              </button>
              <button
                type="button"
                className="theater-stage-btn"
                onClick={endRun}
              >
                End run
              </button>
            </div>
          </div>
          <div className="theater-runroom-queue">
            <p className="theater-drawer-label">Queue — edit right here</p>
            <AdjustList
              group={morning.group}
              onPatch={morning.patch}
              onRemove={morning.remove}
              onToggleDone={(t) => morning.patch(t.id, { done: !t.done })}
            />
          </div>
          {peekCal && (
            <div className="theater-pip">
              <MockDayGrid blocks={run.active} nowMs={nowMs} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* The lab                                                             */
/* ------------------------------------------------------------------ */

export function TheaterLab() {
  return (
    <>
      <LabSection
        tag="T1"
        title="Plan desk + summoned calendar (problem 1)"
        hint="The plan is the persistent surface — roomy and primary. The calendar is never a permanent squished pane: a ◷ Calendar button summons it as a floating panel over the plan (bottom sheet on the phone). Edit blocks while it’s open; dismiss it to get the space back."
      >
        <div className="theater-frames">
          <div className="theater-frame">
            <PlanFirst />
          </div>
          <MockPhone>
            <PlanFirst />
          </MockPhone>
        </div>
      </LabSection>

      <LabSection
        tag="T2"
        title="The Stage — run mode as a scene (problem 2)"
        hint="Start run → a dark glanceable scene: current block huge, ticking countdown, next-up, chips for the rest. One obvious tap — “Running late · +5” — drops in a delay; Adjust opens real edits inline. “← Keep planning” leaves the scene WITHOUT ending the run: it keeps ticking on a floating Now pill over your (still editable) plan — tap the pill to return."
      >
        <div className="theater-frames">
          <div className="theater-frame">
            <StageRun />
          </div>
          <MockPhone>
            <StageRun />
          </MockPhone>
        </div>
      </LabSection>

      <LabSection
        tag="T3"
        title="Wings — the plan is home, everything else is an edge (both)"
        hint="Home stage = the plan list (both plans editable — try editing Evening reset while the run ticks). ◧ Calendar pulls a wing over it — never a peer pane. Run the morning plan: the run takes the stage with ◧ Adjust and ▴ Calendar wings of its own, while “← Plans” returns to an ambient LIVE bar — planning continues, run persists."
      >
        <div className="theater-frames">
          <div className="theater-frame theater-frame-tall">
            <Wings />
          </div>
          <MockPhone>
            <Wings />
          </MockPhone>
        </div>
      </LabSection>

      <LabSection
        tag="T4"
        title="Rooms — plan desk home + a persistent run room (both)"
        hint="Rooms instead of splits: the Plan desk is home (roomy cards, ◷ Calendar overlay on demand, a second plan below). Start run adds a Run room — glanceable hero, big “Running late · +5”, an always-editable queue, and a Peek-calendar PiP. The run persists on a Now bar over the desk — switch rooms freely without ending it."
      >
        <div className="theater-frames">
          <div className="theater-frame theater-frame-tall">
            <Rooms />
          </div>
          <MockPhone>
            <Rooms />
          </MockPhone>
        </div>
      </LabSection>
    </>
  )
}
