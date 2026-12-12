import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { usePlan } from '../../../hooks/usePlan'
import {
  createBlockGroup,
  createTask,
  formatDurationMinutes,
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
  type Task,
} from '../../../lib/tasks'
import './SpatialLab.css'

/* ------------------------------------------------------------------ */
/* shared helpers                                                      */
/* ------------------------------------------------------------------ */

type PlanApi = ReturnType<typeof usePlan>
type StageId = 'plan' | 'run'

const SIM_START = 9 * 60 + 47

function todayAt(minutes: number): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setMinutes(minutes)
  return d
}

function fmtClock(minutes: number): string {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440
  const h = Math.floor(total / 60)
  const m = total % 60
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(m).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`
}

function fmtDate(d: Date): string {
  return fmtClock(d.getHours() * 60 + d.getMinutes())
}

function seedMorningGroup(): BlockGroup {
  return createBlockGroup({
    name: 'Morning',
    anchor: { kind: 'start', at: todayAt(9 * 60).toISOString() },
    tasks: [
      createTask({ title: 'Shower', durationMinutes: 20 }),
      createTask({ title: 'Coffee + email', durationMinutes: 25 }),
      createTask({ title: 'Deep work', durationMinutes: 90 }),
      createTask({ title: 'Lunch walk', durationMinutes: 40 }),
      createTask({ title: 'Admin + messages', durationMinutes: 30 }),
      createTask({ title: 'Project work', durationMinutes: 60 }),
    ],
  })
}

function seedEveningGroup(): BlockGroup {
  return createBlockGroup({
    name: 'Evening',
    anchor: { kind: 'start', at: todayAt(17 * 60 + 30).toISOString() },
    tasks: [
      createTask({ title: 'Cook dinner', durationMinutes: 35 }),
      createTask({ title: 'Eat', durationMinutes: 30 }),
      createTask({ title: 'Tidy kitchen', durationMinutes: 20 }),
      createTask({ title: 'Read', durationMinutes: 45 }),
    ],
  })
}

const CAL_EVENTS = [
  { title: 'Team standup', startMin: 10 * 60, endMin: 10 * 60 + 30 },
  { title: '1:1 with Priya', startMin: 11 * 60 + 30, endMin: 12 * 60 },
  { title: 'Dentist', startMin: 14 * 60, endMin: 15 * 60 + 15 },
  { title: 'Package pickup', startMin: 17 * 60 + 30, endMin: 18 * 60 },
]

/** Strip resolved start/end before writing back through usePlan. */
function taskOf(rt: ResolvedTask): Task {
  const { start: _start, end: _end, ...task } = rt
  return task
}

/** Resolved stack for every group passed (deduped) — what overlays the day grid. */
function stacksOf(groups: Array<BlockGroup | undefined>): ResolvedTask[] {
  const seen = new Set<string>()
  return groups
    .filter((g): g is BlockGroup => !!g && !seen.has(g.id) && !!seen.add(g.id))
    .flatMap((g) => resolveStack(g.tasks, g.anchor))
}

function useSeededPlan(): PlanApi {
  const plan = usePlan()
  const { replacePlan } = plan
  useEffect(() => {
    replacePlan({ groups: [seedMorningGroup(), seedEveningGroup()] })
  }, [replacePlan])
  return plan
}

/** Which plan the user is looking at right now (defaults to the first). */
function useSelectedGroup(plan: PlanApi) {
  const [selId, setSelId] = useState<string | null>(null)
  const group =
    plan.plan.groups.find((g) => g.id === selId) ?? plan.plan.groups[0]
  return [group, setSelId] as const
}

/** Plan + run demo state. The run belongs to whichever group started it. */
function useRunDemo() {
  const plan = useSeededPlan()
  const [runGroupId, setRunGroupId] = useState<string | null>(null)
  const [simMin, setSimMin] = useState(SIM_START)
  const now = todayAt(simMin)
  const running = runGroupId != null
  const runGroup = plan.plan.groups.find((g) => g.id === runGroupId)

  const startRun = (groupId: string) => {
    plan.beginExecution(groupId, now)
    setRunGroupId(groupId)
  }
  const endRun = () => {
    if (runGroupId) plan.clearIntendedEndAt(runGroupId)
    setRunGroupId(null)
  }
  const reset = () => {
    plan.replacePlan({ groups: [seedMorningGroup(), seedEveningGroup()] })
    setRunGroupId(null)
    setSimMin(SIM_START)
  }
  return {
    plan,
    running,
    runGroup,
    runGroupId,
    simMin,
    setSimMin,
    now,
    startRun,
    endRun,
    reset,
  }
}

/** Current (or next-up) block of a running group at `now`. */
function currentBlock(group: BlockGroup, now: Date): {
  current: ResolvedTask | null
  visible: ResolvedTask[]
  index: number
} {
  const visible = resolveStack(group.tasks, group.anchor).filter(
    (t) => !isTaskDisabled(t),
  )
  const index = visible.findIndex(
    (t) => !t.done && t.end.getTime() > now.getTime(),
  )
  return { current: index >= 0 ? visible[index]! : null, visible, index }
}

/* ------------------------------------------------------------------ */
/* shared building blocks                                              */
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

function PhoneFrame({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <figure className="spatial-phone-wrap">
      <div className="spatial-phone">
        <div className="spatial-phone-notch" aria-hidden="true" />
        <div className="spatial-phone-screen">{children}</div>
      </div>
      <figcaption className="spatial-phone-cap muted">{label}</figcaption>
    </figure>
  )
}

/** Simulated clock — drag the slider to move "now" through the run. */
function SimClock({
  min,
  onChange,
  dark,
}: {
  min: number
  onChange: (m: number) => void
  dark?: boolean
}) {
  return (
    <label className={dark ? 'spatial-sim spatial-sim-dark' : 'spatial-sim'}>
      <span className="spatial-sim-label">{fmtClock(min)}</span>
      <input
        type="range"
        min={8 * 60}
        max={14 * 60}
        step={5}
        value={min}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Simulated time"
      />
    </label>
  )
}

/** A slim vertical edge strip — collapse rail in S1, stage tab in S3. */
function EdgeStrip({
  label,
  right,
  onClick,
  hint,
  active,
}: {
  label: string
  right?: boolean
  onClick: () => void
  hint: string
  active?: boolean
}) {
  return (
    <button
      type="button"
      className={[
        'spatial-strip',
        right ? 'spatial-strip-right' : '',
        active ? 'is-active' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={onClick}
      title={hint}
    >
      <span className="spatial-strip-label">{label}</span>
    </button>
  )
}

/** Simplified day grid: fake Google events + resolved plan stacks + now line. */
function MockDayGrid({
  stack = [],
  nowMin,
  pxPerMin = 1.05,
  startHour = 7,
  endHour = 19,
  mini = false,
}: {
  stack?: ResolvedTask[]
  nowMin?: number
  pxPerMin?: number
  startHour?: number
  endHour?: number
  mini?: boolean
}) {
  const hours: number[] = []
  for (let h = startHour; h <= endHour; h += 1) hours.push(h)
  const top = (min: number) => (min - startHour * 60) * pxPerMin
  return (
    <div className={mini ? 'spatial-grid spatial-grid-mini' : 'spatial-grid'}>
      <div
        className="spatial-grid-canvas"
        style={{ height: (endHour - startHour) * 60 * pxPerMin }}
      >
        {hours.map((h) => (
          <div
            key={h}
            className="spatial-hour"
            style={{ top: (h - startHour) * 60 * pxPerMin }}
          >
            {!mini && <span>{fmtClock(h * 60)}</span>}
          </div>
        ))}
        {CAL_EVENTS.map((ev) => (
          <div
            key={ev.title}
            className="spatial-evt"
            style={{
              top: top(ev.startMin),
              height: Math.max(10, (ev.endMin - ev.startMin) * pxPerMin),
            }}
          >
            {!mini && ev.title}
          </div>
        ))}
        {stack
          .filter((t) => !isTaskDisabled(t))
          .map((t) => {
            const tTop = t.start.getHours() * 60 + t.start.getMinutes()
            const tEnd = t.end.getHours() * 60 + t.end.getMinutes()
            const cls = isTaskDelay(t)
              ? 'spatial-evt spatial-evt-plan spatial-evt-delay'
              : t.done
                ? 'spatial-evt spatial-evt-plan spatial-evt-done'
                : t.empty
                  ? 'spatial-evt spatial-evt-plan spatial-evt-empty'
                  : 'spatial-evt spatial-evt-plan'
            return (
              <div
                key={t.id}
                className={cls}
                style={{
                  top: top(tTop),
                  height: Math.max(8, (tEnd - tTop) * pxPerMin),
                }}
              >
                {!mini && (
                  <>
                    {t.title}
                    <em>
                      {fmtDate(t.start)}–{fmtDate(t.end)}
                    </em>
                  </>
                )}
              </div>
            )
          })}
        {nowMin != null && (
          <div className="spatial-nowline" style={{ top: top(nowMin) }}>
            <i />
          </div>
        )}
      </div>
    </div>
  )
}

/** Which plan is on screen — chips for switching between editable plans. */
function PlanPicker({
  groups,
  selectedId,
  onSelect,
}: {
  groups: BlockGroup[]
  selectedId: string | undefined
  onSelect: (id: string) => void
}) {
  return (
    <div className="spatial-planpicker" role="group" aria-label="Plans">
      {groups.map((g) => (
        <button
          key={g.id}
          type="button"
          className={
            g.id === selectedId
              ? 'spatial-planpick is-active'
              : 'spatial-planpick'
          }
          onClick={() => onSelect(g.id)}
        >
          {g.name ?? 'Plan'}
          <span className="muted">{fmtDate(new Date(g.anchor.at))}</span>
        </button>
      ))}
    </div>
  )
}

/** Editable plan pane: resolved start times, inline titles, ±5 duration, add row. */
function PlanEditor({
  group,
  plan,
  compact,
}: {
  group: BlockGroup
  plan: PlanApi
  compact?: boolean
}) {
  const [draft, setDraft] = useState('')
  const resolved = resolveStack(group.tasks, group.anchor)
  return (
    <div
      className={
        compact
          ? 'spatial-planeditor spatial-planeditor-compact'
          : 'spatial-planeditor'
      }
    >
      <div className="spatial-plan-head">
        <strong>{group.name ?? 'Plan'}</strong>
        <span className="muted">
          {group.anchor.kind === 'start' ? 'starts' : 'ends'}{' '}
          {fmtDate(new Date(group.anchor.at))} · {resolved.length} blocks
        </span>
      </div>
      <div className="spatial-blocks">
        {resolved.map((t) => (
          <div
            key={t.id}
            className={[
              'spatial-brow',
              isTaskDisabled(t) ? 'is-disabled' : '',
              isTaskDelay(t) ? 'is-delay' : '',
              t.done ? 'is-done' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className="spatial-btime muted">{fmtDate(t.start)}</span>
            <input
              className="spatial-btitle"
              value={t.title}
              aria-label="Block title"
              onChange={(e) =>
                plan.updateTask(group.id, {
                  ...taskOf(t),
                  title: e.target.value,
                })
              }
            />
            {isTaskDelay(t) && <span className="spatial-delaytag">delay</span>}
            <span className="spatial-bstep">
              <button
                type="button"
                aria-label="5 minutes shorter"
                onClick={() =>
                  plan.setTaskDuration(group.id, t.id, t.durationMinutes - 5)
                }
              >
                −
              </button>
              <b>{formatDurationMinutes(t.durationMinutes)}</b>
              <button
                type="button"
                aria-label="5 minutes longer"
                onClick={() =>
                  plan.setTaskDuration(group.id, t.id, t.durationMinutes + 5)
                }
              >
                +
              </button>
            </span>
            <button
              type="button"
              className="spatial-bdel"
              aria-label={`Delete ${t.title}`}
              onClick={() => plan.removeTask(group.id, t.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="spatial-addrow">
        <input
          className="spatial-addinput"
          placeholder="+ Add block (30m)"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && draft.trim()) {
              plan.addTasks(group.id, [
                { title: draft.trim(), durationMinutes: 30 },
              ])
              setDraft('')
            }
          }}
        />
      </div>
    </div>
  )
}

function SurfaceHead({
  title,
  children,
}: {
  title: string
  children?: ReactNode
}) {
  return (
    <div className="spatial-surface-head">
      <span className="spatial-surface-title">{title}</span>
      <span className="spatial-spacer" />
      {children}
    </div>
  )
}

/** Inline edit controls for one block — revealed one tap deep inside run views. */
function BlockEditControls({
  group,
  plan,
  task,
}: {
  group: BlockGroup
  plan: PlanApi
  task: ResolvedTask
}) {
  return (
    <div className="spatial-bedit">
      <input
        className="spatial-btitle"
        value={task.title}
        aria-label="Block title"
        onChange={(e) =>
          plan.updateTask(group.id, { ...taskOf(task), title: e.target.value })
        }
      />
      <span className="spatial-bstep">
        <button
          type="button"
          aria-label="5 minutes shorter"
          onClick={() =>
            plan.setTaskDuration(group.id, task.id, task.durationMinutes - 5)
          }
        >
          −
        </button>
        <b>{formatDurationMinutes(task.durationMinutes)}</b>
        <button
          type="button"
          aria-label="5 minutes longer"
          onClick={() =>
            plan.setTaskDuration(group.id, task.id, task.durationMinutes + 5)
          }
        >
          +
        </button>
      </span>
      <button
        type="button"
        className="spatial-bdone"
        aria-label={task.done ? `Reopen ${task.title}` : `Finish ${task.title}`}
        title={task.done ? 'Reopen' : 'Mark done'}
        onClick={() =>
          plan.updateTask(group.id, { ...taskOf(task), done: !task.done })
        }
      >
        {task.done ? '↩' : '✓'}
      </button>
      <button
        type="button"
        className="spatial-bdel"
        aria-label={`Delete ${task.title}`}
        onClick={() => plan.removeTask(group.id, task.id)}
      >
        ×
      </button>
    </div>
  )
}

/**
 * The running-plan surface — glance first. The delay affordance is the
 * loudest thing on it; block edits sit one tap deep per row.
 * `tone`: 'ink' (S2 inverted takeover), 'wash' (S3 accent stage),
 * 'card' (S4 focus card).
 */
function RunPanel({
  group,
  plan,
  now,
  simMin,
  onSimChange,
  onEnd,
  tone,
  compact,
  headActions,
  actions,
  trailing,
}: {
  group: BlockGroup
  plan: PlanApi
  now: Date
  simMin: number
  onSimChange: (m: number) => void
  onEnd: () => void
  tone: 'ink' | 'wash' | 'card'
  compact?: boolean
  headActions?: ReactNode
  actions?: ReactNode
  trailing?: ReactNode
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const { current, visible, index } = currentBlock(group, now)
  const earlier = index >= 0 ? visible.slice(0, index) : visible
  const upcoming = index >= 0 ? visible.slice(index + 1) : []
  const progress = current
    ? Math.min(
        1,
        Math.max(
          0,
          (now.getTime() - current.start.getTime()) /
            Math.max(1, current.end.getTime() - current.start.getTime()),
        ),
      )
    : 0
  const leftMin = current
    ? Math.max(0, Math.round((current.end.getTime() - now.getTime()) / 60_000))
    : 0

  return (
    <div
      className={`spatial-run spatial-run-${tone}${compact ? ' spatial-run-compact' : ''}`}
    >
      <header className="spatial-run-head">
        <span className="spatial-run-live">
          <i aria-hidden="true" />
          RUNNING
        </span>
        <span className="spatial-run-name">{group.name ?? 'Plan'}</span>
        <span className="spatial-spacer" />
        {headActions}
        <SimClock min={simMin} onChange={onSimChange} dark={tone === 'ink'} />
        <button
          type="button"
          className="btn btn-sm spatial-run-end"
          onClick={onEnd}
        >
          End run
        </button>
      </header>
      <div className="spatial-run-body">
        <div className="spatial-run-main">
          {current ? (
            <div className="spatial-nowcard">
              <span className="spatial-now-kicker">
                NOW · {fmtDate(current.start)}–{fmtDate(current.end)}
              </span>
              <div className="spatial-now-title">{current.title}</div>
              <div className="spatial-now-bar">
                <i style={{ width: `${progress * 100}%` }} />
              </div>
              <div className="spatial-now-meta">
                {progress <= 0
                  ? `starts in ${leftMin}m`
                  : `${leftMin}m left of ${formatDurationMinutes(
                      current.durationMinutes,
                    )}`}
              </div>
              <button
                type="button"
                className="spatial-delayhero"
                onClick={() => plan.insertGotDelayed(group.id, now, true)}
              >
                <strong>＋ Running late</strong>
                <span>insert a delay before this block</span>
              </button>
              <div className="spatial-now-actions">
                <button
                  type="button"
                  className="btn btn-sm spatial-run-btn"
                  onClick={() =>
                    plan.updateTask(group.id, { ...taskOf(current), done: true })
                  }
                >
                  ✓ Done
                </button>
                <button
                  type="button"
                  className="btn btn-sm spatial-run-btn"
                  aria-expanded={expandedId === current.id}
                  onClick={() =>
                    setExpandedId((id) =>
                      id === current.id ? null : current.id,
                    )
                  }
                >
                  {expandedId === current.id ? 'Done editing' : 'Edit block…'}
                </button>
                {actions}
              </div>
              {expandedId === current.id && (
                <BlockEditControls group={group} plan={plan} task={current} />
              )}
            </div>
          ) : (
            <div className="spatial-nowcard">
              <span className="spatial-now-kicker">STACK FINISHED</span>
              <div className="spatial-now-donemsg">
                Everything's done — end the run to go back to planning.
              </div>
            </div>
          )}
          {(earlier.length > 0 || upcoming.length > 0) && (
            <ul className="spatial-nextlist">
              {earlier.slice(-2).map((t) => (
                <li
                  key={t.id}
                  className={[
                    'spatial-brow spatial-nextrow',
                    t.done ? 'is-done' : 'is-earlier',
                    isTaskDelay(t) ? 'is-delay' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="spatial-btime muted">{fmtDate(t.start)}</span>
                  <span className="spatial-bt-text">{t.title}</span>
                  {t.done && <span className="spatial-donecheck">✓</span>}
                </li>
              ))}
              {earlier.length > 2 && (
                <li className="spatial-nextmore muted">
                  +{earlier.length - 2} earlier
                </li>
              )}
              {upcoming.map((t) => {
                const open = expandedId === t.id
                return (
                  <li
                    key={t.id}
                    className={[
                      'spatial-nextitem',
                      isTaskDelay(t) ? 'is-delay' : '',
                      open ? 'is-open' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <button
                      type="button"
                      className="spatial-nextrow-head"
                      aria-expanded={open}
                      onClick={() => setExpandedId(open ? null : t.id)}
                    >
                      <span className="spatial-btime muted">
                        {fmtDate(t.start)}
                      </span>
                      <span className="spatial-bt-text">{t.title}</span>
                      {isTaskDelay(t) && (
                        <span className="spatial-delaytag">delay</span>
                      )}
                      <span className="spatial-bdur muted">
                        {formatDurationMinutes(t.durationMinutes)}
                      </span>
                      <span className="spatial-chev" aria-hidden="true">
                        {open ? '▾' : '▸'}
                      </span>
                    </button>
                    {open && (
                      <BlockEditControls group={group} plan={plan} task={t} />
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        {trailing && <aside className="spatial-run-side">{trailing}</aside>}
      </div>
    </div>
  )
}

/** Ambient run strip — persists while the user goes back to editing plans. */
function RunBar({
  group,
  now,
  onReturn,
  onEnd,
}: {
  group: BlockGroup
  now: Date
  onReturn: () => void
  onEnd: () => void
}) {
  const { current } = currentBlock(group, now)
  const leftMin = current
    ? Math.max(0, Math.round((current.end.getTime() - now.getTime()) / 60_000))
    : 0
  return (
    <div className="spatial-runbar" role="status">
      <button
        type="button"
        className="spatial-runbar-main"
        onClick={onReturn}
        title="Return to the run view"
      >
        <i className="spatial-runbar-dot" aria-hidden="true" />
        <span className="spatial-runbar-label">
          RUNNING · {group.name ?? 'Plan'}
        </span>
        <span className="spatial-runbar-now">
          {current ? `${current.title} · ${leftMin}m left` : 'stack finished'}
        </span>
        <span className="spatial-runbar-return">Return ▸</span>
      </button>
      <button
        type="button"
        className="spatial-runbar-end"
        onClick={onEnd}
        title="End run"
      >
        ✕
      </button>
    </div>
  )
}

function RunThumb({ group, now }: { group: BlockGroup; now: Date }) {
  const { current } = currentBlock(group, now)
  const progress = current
    ? Math.min(
        1,
        Math.max(
          0,
          (now.getTime() - current.start.getTime()) /
            Math.max(1, current.end.getTime() - current.start.getTime()),
        ),
      )
    : 1
  return (
    <div className="spatial-thumb-rows">
      <div className="spatial-thumb-row">
        <span className="spatial-run-live spatial-run-live-sm">
          <i aria-hidden="true" />
          NOW
        </span>
      </div>
      <div className="spatial-thumb-row">
        <span className="spatial-thumb-tt">{current?.title ?? 'Done'}</span>
      </div>
      <div className="spatial-now-bar spatial-now-bar-sm">
        <i style={{ width: `${progress * 100}%` }} />
      </div>
    </div>
  )
}

function PlanThumb({ group }: { group: BlockGroup }) {
  const resolved = resolveStack(group.tasks, group.anchor).filter(
    (t) => !isTaskDisabled(t),
  )
  return (
    <div className="spatial-thumb-rows">
      {resolved.slice(0, 4).map((t) => (
        <div key={t.id} className="spatial-thumb-row">
          <span className="muted">{fmtDate(t.start)}</span>
          <span className="spatial-thumb-tt">{t.title}</span>
        </div>
      ))}
      {resolved.length > 4 && (
        <div className="spatial-thumb-row muted">
          +{resolved.length - 4} more
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* S1 — snap-to-edge split (focus only; approved as-is)                */
/* ------------------------------------------------------------------ */

const SHEET_H = { peek: 58, half: 250, full: 440 }
const SHEET_ORDER: Array<keyof typeof SHEET_H> = ['peek', 'half', 'full']

function simNowMin(): number {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}

function S1EdgeSnap() {
  const plan = useSeededPlan()
  const group = plan.plan.groups[0]
  const [focus, setFocus] = useState<'cal' | 'split' | 'plan'>('split')
  const [pct, setPct] = useState(36)
  const [dragPct, setDragPct] = useState<number | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragRect = useRef<DOMRect | null>(null)

  const [sheet, setSheet] = useState<keyof typeof SHEET_H>('half')
  const [sheetDrag, setSheetDrag] = useState<number | null>(null)
  const sheetState = useRef<{
    startY: number
    startH: number
    lastH: number
    moved: boolean
  } | null>(null)

  if (!group) return null
  const resolved = resolveStack(group.tasks, group.anchor)
  const effPct = Math.max(10, Math.min(90, dragPct ?? pct))
  const sheetH = sheetDrag ?? SHEET_H[sheet]

  const dividerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    if (!bodyRef.current) return
    dragRect.current = bodyRef.current.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragPct(pct)
  }
  const dividerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = dragRect.current
    if (!rect) return
    setDragPct(((e.clientX - rect.left) / rect.width) * 100)
  }
  const dividerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = dragRect.current
    dragRect.current = null
    setDragPct(null)
    if (!rect) return
    const p = ((e.clientX - rect.left) / rect.width) * 100
    if (p <= 13) setFocus('cal')
    else if (p >= 87) setFocus('plan')
    else {
      setFocus('split')
      setPct(Math.abs(p - 50) < 5 ? 50 : Math.max(16, Math.min(84, p)))
    }
  }

  const sheetDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    sheetState.current = {
      startY: e.clientY,
      startH: sheetH,
      lastH: sheetH,
      moved: false,
    }
  }
  const sheetMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = sheetState.current
    if (!s) return
    const h = Math.max(40, Math.min(460, s.startH + (s.startY - e.clientY)))
    if (Math.abs(h - s.startH) > 4) s.moved = true
    s.lastH = h
    setSheetDrag(h)
  }
  const sheetUp = () => {
    const s = sheetState.current
    sheetState.current = null
    setSheetDrag(null)
    if (!s) return
    if (!s.moved) {
      const i = SHEET_ORDER.indexOf(sheet)
      setSheet(SHEET_ORDER[(i + 1) % SHEET_ORDER.length]!)
      return
    }
    const heights = SHEET_ORDER.map((k) => SHEET_H[k])
    let best: keyof typeof SHEET_H = 'half'
    let bestDist = Infinity
    SHEET_ORDER.forEach((k, i) => {
      const d = Math.abs(heights[i]! - s.lastH)
      if (d < bestDist) {
        bestDist = d
        best = k
      }
    })
    setSheet(best)
  }

  return (
    <div className="spatial-duo">
      <div className="spatial-app">
        <div className="spatial-appbar">
          <span className="spatial-appbar-title">Time Block</span>
          <span className="spatial-spacer" />
          <div className="spatial-seg" role="group" aria-label="Focus">
            <button
              type="button"
              className={focus === 'cal' ? 'is-active' : ''}
              onClick={() => setFocus('cal')}
            >
              Calendar
            </button>
            <button
              type="button"
              className={focus === 'split' ? 'is-active' : ''}
              onClick={() => setFocus('split')}
            >
              Split
            </button>
            <button
              type="button"
              className={focus === 'plan' ? 'is-active' : ''}
              onClick={() => setFocus('plan')}
            >
              Plan
            </button>
          </div>
        </div>
        <div className="spatial-body" ref={bodyRef}>
          {focus === 'split' && (
            <>
              <div className="spatial-pane" style={{ width: `${effPct}%` }}>
                <PlanEditor group={group} plan={plan} />
              </div>
              <div
                className={
                  dragPct != null
                    ? 'spatial-divider is-dragging'
                    : 'spatial-divider'
                }
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize panes"
                onPointerDown={dividerDown}
                onPointerMove={dividerMove}
                onPointerUp={dividerUp}
                onPointerCancel={() => {
                  dragRect.current = null
                  setDragPct(null)
                }}
              />
              <div className="spatial-pane spatial-pane-fill">
                <MockDayGrid stack={resolved} nowMin={simNowMin()} />
              </div>
            </>
          )}
          {focus === 'cal' && (
            <>
              <EdgeStrip
                label="Plan ▸"
                hint="Show the plan"
                onClick={() => setFocus('split')}
              />
              <div className="spatial-pane spatial-pane-fill">
                <MockDayGrid stack={resolved} nowMin={simNowMin()} />
              </div>
            </>
          )}
          {focus === 'plan' && (
            <>
              <div className="spatial-pane spatial-pane-fill">
                <PlanEditor group={group} plan={plan} />
              </div>
              <EdgeStrip
                right
                label="◂ Calendar"
                hint="Show the calendar"
                onClick={() => setFocus('split')}
              />
            </>
          )}
        </div>
      </div>

      <PhoneFrame label="On the phone it's a sheet: drag the grip — it snaps to peek / half / full, or tap to cycle.">
        <div className="spatial-phonescreen">
          <MockDayGrid
            stack={resolved}
            nowMin={simNowMin()}
            pxPerMin={0.62}
            startHour={7}
            endHour={19}
          />
          <div className="spatial-sheet" style={{ height: sheetH }}>
            <div
              className="spatial-sheet-handle"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize plan sheet"
              onPointerDown={sheetDown}
              onPointerMove={sheetMove}
              onPointerUp={sheetUp}
              onPointerCancel={() => {
                sheetState.current = null
                setSheetDrag(null)
              }}
            >
              <span className="spatial-sheet-grip" />
              <span className="spatial-sheet-title">
                {group.name ?? 'Plan'} · {resolved.length} blocks
              </span>
            </div>
            <PlanEditor group={group} plan={plan} compact />
          </div>
        </div>
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* S2 — run-surface takeover that can retreat to an ambient bar        */
/* ------------------------------------------------------------------ */

function S2RunTakeover() {
  const {
    plan,
    running,
    runGroup,
    simMin,
    setSimMin,
    now,
    startRun,
    endRun,
    reset,
  } = useRunDemo()
  const [selGroup, setSelId] = useSelectedGroup(plan)
  const [dismissed, setDismissed] = useState(false)
  const [dayOpen, setDayOpen] = useState(false)
  const [peekDay, setPeekDay] = useState(false)
  if (!selGroup) return null

  const start = () => {
    startRun(selGroup.id)
    setDismissed(false)
    setPeekDay(false)
  }
  const end = () => {
    endRun()
    setDismissed(false)
    setPeekDay(false)
  }
  const doReset = () => {
    reset()
    setSelId(null)
    setDismissed(false)
    setDayOpen(false)
    setPeekDay(false)
  }

  const overlayStack = stacksOf([runGroup, selGroup])
  const runStack = runGroup ? stacksOf([runGroup]) : []

  const workspace = (compact: boolean) => (
    <div className="spatial-bodycol">
      {running && dismissed && runGroup && (
        <RunBar
          group={runGroup}
          now={now}
          onReturn={() => setDismissed(false)}
          onEnd={end}
        />
      )}
      <div className="spatial-body">
        <div className="spatial-pane spatial-pane-fill">
          <SurfaceHead title="Plans">
            <PlanPicker
              groups={plan.plan.groups}
              selectedId={selGroup.id}
              onSelect={setSelId}
            />
            {!running && (
              <button
                type="button"
                className="spatial-chipbtn"
                onClick={() => setDayOpen((v) => !v)}
                aria-expanded={dayOpen}
              >
                {dayOpen ? 'Hide day ✕' : '☀ Day'}
              </button>
            )}
          </SurfaceHead>
          <PlanEditor group={selGroup} plan={plan} compact={compact} />
        </div>
        {dayOpen && !running && (
          <div className="spatial-pane spatial-daypane">
            <MockDayGrid
              stack={overlayStack}
              nowMin={simMin}
              pxPerMin={compact ? 0.55 : 0.95}
            />
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className="spatial-duo">
      <div className="spatial-app">
        <div className="spatial-appbar">
          <span className="spatial-appbar-title">Time Block</span>
          <span
            className={
              running ? 'spatial-mode-chip spatial-mode-run' : 'spatial-mode-chip'
            }
          >
            {running ? 'RUN' : 'PLAN'}
          </span>
          <span className="spatial-spacer" />
          {!running && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={start}
            >
              ▶ Start run
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={doReset}
          >
            Reset
          </button>
        </div>
        {running && !dismissed && runGroup ? (
          <RunPanel
            group={runGroup}
            plan={plan}
            now={now}
            simMin={simMin}
            onSimChange={setSimMin}
            onEnd={end}
            tone="ink"
            headActions={
              <button
                type="button"
                className="btn btn-sm spatial-run-btn"
                onClick={() => setDismissed(true)}
              >
                ◂ Back to plans
              </button>
            }
            actions={
              <button
                type="button"
                className="btn btn-sm spatial-run-btn"
                onClick={() => setPeekDay((v) => !v)}
              >
                {peekDay ? 'Hide my day' : 'Peek at my day'}
              </button>
            }
            trailing={
              peekDay ? (
                <MockDayGrid stack={runStack} nowMin={simMin} pxPerMin={0.8} />
              ) : null
            }
          />
        ) : (
          workspace(false)
        )}
      </div>

      <PhoneFrame label="Run can drop to the bar at top while you keep editing plans — including the other one.">
        <div className="spatial-phonescreen">
          {running && !dismissed && runGroup ? (
            <RunPanel
              group={runGroup}
              plan={plan}
              now={now}
              simMin={simMin}
              onSimChange={setSimMin}
              onEnd={end}
              tone="ink"
              compact
              headActions={
                <button
                  type="button"
                  className="btn btn-sm spatial-run-btn"
                  onClick={() => setDismissed(true)}
                >
                  ◂ Plans
                </button>
              }
            />
          ) : (
            <>
              {workspace(true)}
              {!running && (
                <button
                  type="button"
                  className="btn btn-primary spatial-phone-fab"
                  onClick={start}
                >
                  ▶ Start run
                </button>
              )}
            </>
          )}
        </div>
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* S3 — home stage + summoned calendar drawer                          */
/* Plan is the resident surface; Day is an overlay layer; a run is a   */
/* live edge tab you can visit — it never owns the app.                */
/* ------------------------------------------------------------------ */

function S3StageWings() {
  const {
    plan,
    running,
    runGroup,
    simMin,
    setSimMin,
    now,
    startRun,
    endRun,
    reset,
  } = useRunDemo()
  const [selGroup, setSelId] = useSelectedGroup(plan)
  const [stage, setStage] = useState<StageId>('plan')
  const [dayOpen, setDayOpen] = useState(false)
  const [mStage, setMStage] = useState<StageId>('plan')
  const [mDayOpen, setMDayOpen] = useState(false)

  if (!selGroup) return null
  const overlayStack = stacksOf([runGroup, selGroup])
  const runStack = runGroup ? stacksOf([runGroup]) : []

  const start = () => {
    startRun(selGroup.id)
    setStage('run')
    setMStage('run')
  }
  const end = () => {
    endRun()
    setStage('plan')
    setMStage('plan')
    setDayOpen(false)
  }
  const doReset = () => {
    reset()
    setSelId(null)
    setStage('plan')
    setMStage('plan')
    setDayOpen(false)
    setMDayOpen(false)
  }

  const dayDrawer = (stack: ResolvedTask[], px: number, label: string) => (
    <div className="spatial-overlay" role="complementary" aria-label="Day view">
      <SurfaceHead title="Today">
        <span className="muted spatial-overlay-note">{label}</span>
        <button
          type="button"
          className="spatial-chipbtn"
          onClick={() => setDayOpen(false)}
        >
          ✕
        </button>
      </SurfaceHead>
      <MockDayGrid stack={stack} nowMin={simMin} pxPerMin={px} />
    </div>
  )

  return (
    <div className="spatial-duo">
      <div className="spatial-app spatial-app-tall">
        <div className="spatial-appbar">
          <span className="spatial-appbar-title">Time Block</span>
          <span
            className={
              running ? 'spatial-mode-chip spatial-mode-run' : 'spatial-mode-chip'
            }
          >
            {running ? 'RUNNING' : 'PLAN'}
          </span>
          <span className="spatial-spacer" />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setDayOpen((v) => !v)}
            aria-expanded={dayOpen}
          >
            {dayOpen ? 'Hide day' : '☀ Day'}
          </button>
          {!running && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={start}
            >
              ▶ Start run
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={doReset}
          >
            Reset
          </button>
        </div>

        <div className="spatial-body">
          <div className="spatial-edgecol">
            <EdgeStrip
              label={stage === 'plan' ? '● Plans' : '☰ Plans'}
              hint="Edit plans"
              active={stage === 'plan'}
              onClick={() => setStage('plan')}
            />
            {running && (
              <EdgeStrip
                label={stage === 'run' ? '● Run' : '○ Run'}
                hint="Glance at the run"
                active={stage === 'run'}
                onClick={() => setStage('run')}
              />
            )}
          </div>

          <div className="spatial-pane spatial-pane-fill">
            {stage === 'plan' ? (
              <>
                <SurfaceHead title="Plans">
                  <PlanPicker
                    groups={plan.plan.groups}
                    selectedId={selGroup.id}
                    onSelect={setSelId}
                  />
                </SurfaceHead>
                <PlanEditor group={selGroup} plan={plan} />
              </>
            ) : (
              runGroup && (
                <RunPanel
                  group={runGroup}
                  plan={plan}
                  now={now}
                  simMin={simMin}
                  onSimChange={setSimMin}
                  onEnd={end}
                  tone="wash"
                  actions={
                    <button
                      type="button"
                      className="btn btn-sm spatial-run-btn"
                      onClick={() => setDayOpen((v) => !v)}
                    >
                      {dayOpen ? 'Hide my day' : 'Peek at my day'}
                    </button>
                  }
                />
              )
            )}
          </div>

          {!dayOpen && (
            <EdgeStrip
              right
              label="◂ Day"
              hint="Overlay the calendar"
              onClick={() => setDayOpen(true)}
            />
          )}
          {dayOpen &&
            dayDrawer(
              stage === 'run' && runGroup ? runStack : overlayStack,
              0.95,
              stage === 'run' && runGroup
                ? 'your run vs. your events'
                : 'selected plan vs. events',
            )}
        </div>
      </div>

      <PhoneFrame label="Tabs at the bottom switch the stage; Day slides up as a sheet over whatever's underneath.">
        <div className="spatial-phonescreen">
          <div className="spatial-mstage">
            {mStage === 'plan' && (
              <>
                <SurfaceHead title="Plans">
                  <PlanPicker
                    groups={plan.plan.groups}
                    selectedId={selGroup.id}
                    onSelect={setSelId}
                  />
                </SurfaceHead>
                <PlanEditor group={selGroup} plan={plan} compact />
              </>
            )}
            {mStage === 'run' && running && runGroup && (
              <RunPanel
                group={runGroup}
                plan={plan}
                now={now}
                simMin={simMin}
                onSimChange={setSimMin}
                onEnd={end}
                tone="wash"
                compact
              />
            )}
          </div>
          {!running && (
            <button
              type="button"
              className="btn btn-primary spatial-phone-fab"
              onClick={start}
            >
              ▶ Start run
            </button>
          )}
          {mDayOpen && (
            <div className="spatial-daysheet">
              <SurfaceHead title="Today">
                <button
                  type="button"
                  className="spatial-chipbtn"
                  onClick={() => setMDayOpen(false)}
                >
                  ✕
                </button>
              </SurfaceHead>
              <MockDayGrid
                stack={mStage === 'run' ? runStack : overlayStack}
                nowMin={simMin}
                pxPerMin={0.6}
              />
            </div>
          )}
          <nav className="spatial-tabbar" aria-label="Surfaces">
            <button
              type="button"
              className={
                mStage === 'plan'
                  ? 'spatial-tabbar-btn is-active'
                  : 'spatial-tabbar-btn'
              }
              onClick={() => setMStage('plan')}
            >
              Plan
            </button>
            {running && (
              <button
                type="button"
                className={
                  mStage === 'run'
                    ? 'spatial-tabbar-btn is-active is-run'
                    : 'spatial-tabbar-btn is-run'
                }
                onClick={() => setMStage('run')}
              >
                ● Run
              </button>
            )}
            <button
              type="button"
              className={
                mDayOpen
                  ? 'spatial-tabbar-btn is-active'
                  : 'spatial-tabbar-btn'
              }
              onClick={() => setMDayOpen((v) => !v)}
            >
              Day
            </button>
          </nav>
        </div>
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* S4 — full-bleed home + ambient live dock                            */
/* The plan always owns the screen; the calendar is a summoned PiP     */
/* layer; a running plan is a live dock tile you can bring forward.    */
/* ------------------------------------------------------------------ */

function S4SurfaceDock() {
  const {
    plan,
    running,
    runGroup,
    simMin,
    setSimMin,
    now,
    startRun,
    endRun,
    reset,
  } = useRunDemo()
  const [selGroup, setSelId] = useSelectedGroup(plan)
  const [main, setMain] = useState<StageId>('plan')
  const [dayOpen, setDayOpen] = useState(false)

  if (!selGroup) return null
  const effMain: StageId = running ? main : 'plan'
  const overlayStack = stacksOf([runGroup, selGroup])
  const runStack = runGroup ? stacksOf([runGroup]) : []

  const start = () => {
    startRun(selGroup.id)
    // Deliberately does NOT steal the front surface — the run tile
    // appears in the dock instead; tap it to bring the run forward.
  }
  const end = () => {
    endRun()
    setMain('plan')
  }
  const doReset = () => {
    reset()
    setSelId(null)
    setMain('plan')
    setDayOpen(false)
  }

  const dayPip = (stack: ResolvedTask[], px: number, label: string) => (
    <div className="spatial-pip">
      <SurfaceHead title="Today">
        <span className="muted spatial-overlay-note">{label}</span>
        <button
          type="button"
          className="spatial-chipbtn"
          onClick={() => setDayOpen(false)}
        >
          ✕
        </button>
      </SurfaceHead>
      <div className="spatial-pip-body">
        <MockDayGrid stack={stack} nowMin={simMin} pxPerMin={px} />
      </div>
    </div>
  )

  const dock = (
    <div className="spatial-dock">
      {running && runGroup && effMain !== 'run' && (
        <div
          className="spatial-thumb spatial-thumb-run"
          role="button"
          tabIndex={0}
          onClick={() => setMain('run')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setMain('run')
            }
          }}
          title="Bring the run to the front"
        >
          <div className="spatial-thumb-view">
            <RunThumb group={runGroup} now={now} />
          </div>
          <div className="spatial-thumb-bar">
            <span className="spatial-thumb-label">● Run</span>
          </div>
        </div>
      )}
      {effMain === 'run' && (
        <div
          className="spatial-thumb"
          role="button"
          tabIndex={0}
          onClick={() => setMain('plan')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              setMain('plan')
            }
          }}
          title="Back to plans"
        >
          <div className="spatial-thumb-view">
            <PlanThumb group={selGroup} />
          </div>
          <div className="spatial-thumb-bar">
            <span className="spatial-thumb-label">Plan</span>
          </div>
        </div>
      )}
      <div
        className={
          dayOpen
            ? 'spatial-thumb spatial-thumb-day is-open'
            : 'spatial-thumb spatial-thumb-day'
        }
        role="button"
        tabIndex={0}
        onClick={() => setDayOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setDayOpen((v) => !v)
          }
        }}
        title={dayOpen ? 'Hide the calendar overlay' : 'Overlay the calendar'}
      >
        <div className="spatial-thumb-view">
          <MockDayGrid
            stack={effMain === 'run' ? runStack : overlayStack}
            nowMin={simMin}
            pxPerMin={0.38}
            startHour={8}
            endHour={18}
            mini
          />
        </div>
        <div className="spatial-thumb-bar">
          <span className="spatial-thumb-label">
            {dayOpen ? 'Day ▸ open' : 'Day ▸'}
          </span>
        </div>
      </div>
    </div>
  )

  const mainSurface = (compact: boolean) => {
    if (effMain === 'run' && runGroup) {
      return (
        <RunPanel
          group={runGroup}
          plan={plan}
          now={now}
          simMin={simMin}
          onSimChange={setSimMin}
          onEnd={end}
          tone="card"
          compact={compact}
        />
      )
    }
    return (
      <div className="spatial-surface">
        <SurfaceHead title="Plans">
          <PlanPicker
            groups={plan.plan.groups}
            selectedId={selGroup.id}
            onSelect={setSelId}
          />
        </SurfaceHead>
        <PlanEditor group={selGroup} plan={plan} compact={compact} />
      </div>
    )
  }

  return (
    <div className="spatial-duo">
      <div className="spatial-app spatial-app-tall">
        <div className="spatial-appbar">
          <span className="spatial-appbar-title">Time Block</span>
          <span
            className={
              running ? 'spatial-mode-chip spatial-mode-run' : 'spatial-mode-chip'
            }
          >
            {running ? 'RUNNING' : 'PLAN'}
          </span>
          <span className="spatial-spacer" />
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setDayOpen((v) => !v)}
            aria-expanded={dayOpen}
          >
            {dayOpen ? 'Hide day' : '☀ Day'}
          </button>
          {!running && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={start}
            >
              ▶ Start run
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={doReset}
          >
            Reset
          </button>
        </div>
        <div className="spatial-body">
          <div className="spatial-main" key={effMain}>
            {mainSurface(false)}
          </div>
          {dock}
          {dayOpen &&
            dayPip(
              effMain === 'run' && runGroup ? runStack : overlayStack,
              0.8,
              effMain === 'run' && runGroup
                ? 'your run vs. your events'
                : 'your plans vs. events',
            )}
        </div>
      </div>

      <PhoneFrame label="Same grammar on the phone: tiles swap the front surface; Day slides in as a sheet.">
        <div className="spatial-phonescreen">
          <div className="spatial-mstage">{mainSurface(true)}</div>
          {!running && (
            <button
              type="button"
              className="btn btn-primary spatial-phone-fab"
              onClick={start}
            >
              ▶ Start run
            </button>
          )}
          {dayOpen && (
            <div className="spatial-daysheet">
              <SurfaceHead title="Today">
                <button
                  type="button"
                  className="spatial-chipbtn"
                  onClick={() => setDayOpen(false)}
                >
                  ✕
                </button>
              </SurfaceHead>
              <MockDayGrid
                stack={effMain === 'run' ? runStack : overlayStack}
                nowMin={simMin}
                pxPerMin={0.6}
              />
            </div>
          )}
          {dock}
        </div>
      </PhoneFrame>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* the lab                                                             */
/* ------------------------------------------------------------------ */

export function SpatialLab() {
  return (
    <>
      <p className="muted lab-hint">
        The Paned Workspace — four layout-mechanics sketches. Each mock runs a
        real in-memory plan (nothing syncs; two plans are seeded so a run can
        persist while you edit the other). Drag the simulated <code>now</code>{' '}
        slider to move through a run.
      </p>

      <LabSection
        tag="S1"
        title="Snap-to-edge split"
        hint="Problem 1 only: one divider, three states. Drag it — past either edge the pane collapses to a thin strip (click the strip to reopen); near the middle it snaps to 50/50. Or use the segmented control. On the phone the split becomes a bottom sheet with peek/half/full snaps — tap the grip to cycle."
      >
        <S1EdgeSnap />
      </LabSection>

      <LabSection
        tag="S2"
        title="Run takeover that can retreat"
        hint="Problem 2 only: ▶ Start run swaps the workspace for an inverted glance surface — one big NOW card, the loud ＋ Running late button, and next-up rows that only reveal edit controls when tapped. 'Peek at my day' pulls the running stack in against real events. '◂ Back to plans' shrinks the run to a persistent live bar — the other plan stays fully editable underneath."
      >
        <S2RunTakeover />
      </LabSection>

      <LabSection
        tag="S3"
        title="Home stage + summoned calendar"
        hint="Both problems: plans are the resident stage — always there, switchable between Morning and Evening. The calendar never owns a pane: the 'Day' tab (or ☀ Day button) slides it in as an overlay drawer on top. A run becomes a live edge tab — tap to glance, tap Plans to keep editing while it runs. The drawer shows the running stack against real events."
      >
        <S3StageWings />
      </LabSection>

      <LabSection
        tag="S4"
        title="Full-bleed home + ambient dock"
        hint="Both problems, different grammar: the plan always fills the screen. The calendar is a summoned picture-in-picture layer (☀ Day or the Day tile) — never a pane. Starting a run does NOT steal the screen: it appears as a live dock tile you can tap to bring forward (plan sinks to a tile meanwhile). The calendar overlay shows running blocks against real events for conflict-spotting."
      >
        <S4SurfaceDock />
      </LabSection>
    </>
  )
}
