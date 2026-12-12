import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  DEFAULT_GROUP_COLOR,
  formatDurationMinutes,
  isTaskDelay,
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
} from '../lib/tasks'
import { resolveBlockAlarms } from '../lib/blockAlarms'
import './RunTray.css'

/* ------------------------------------------------------------------ */
/* RunTray — the ambient run surface: a floating Live-Activity-dark    */
/* card docked at the bottom of the app while a plan executes. Ports   */
/* the approved lab redesign2 Shell D1 tray onto real plan data: the   */
/* current/next block line, a segmented whole-run progress bar with    */
/* red alarm ticks, a quiet "⏱ Late" chip, and the clockwise block     */
/* ring countdown. The parent renders it only while a group executes   */
/* and owns the fixed positioning (.run-tray-dock in index.css).       */
/* ------------------------------------------------------------------ */

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "9a" / "9:30a" — compact clock. */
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

/** Wall clock for the tray — ticks once a second while mounted. */
function useNowMs(): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return nowMs
}

type RunSnapshot = {
  /** Non-disabled blocks in stack order, with resolved start/end. */
  active: ResolvedTask[]
  /** The block containing `now`, else the next upcoming one, else null. */
  current: ResolvedTask | null
  next: ResolvedTask | null
  /** `now` is inside `current`'s [start, end). */
  live: boolean
  /** The last block has ended. */
  finished: boolean
  doneCount: number
  /** Current block's remaining ms when live; ms until its start otherwise. */
  msLeft: number
  /** Elapsed fraction of the current block (live only). */
  progress: number
}

/** Derived run position — stack resolution is pure, recomputed per tick. */
function useRunSnapshot(group: BlockGroup, nowMs: number): RunSnapshot {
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
      next,
      finished,
      live: inIdx >= 0,
      doneCount,
      msLeft,
      progress,
    }
  }, [group, nowMs])
}

/* SVG geometry in viewBox units — rendered size is a CSS var
   (--run-tray-ring-size) so the compact media query can shrink it. */
const RING_SIZE = 48

/* Live-Activity parity: blocks longer than this are allotted a fixed
   visual duration on the progress bar and carry a compression mark,
   so one huge block cannot dominate the bar. */
const COMPRESSED_SEGMENT_MINUTES = 45

/**
 * The Live Activity's clock-style ring: a circular sweep filling
 * CLOCKWISE FROM 12 O'CLOCK through the CURRENT BLOCK's elapsed fraction
 * (not the whole run), tinted block.color ?? group color, countdown
 * centered. Between blocks the track ring sits empty and the center text
 * counts down to the next block's start; red radial ticks mark the
 * angles where run alarms fire inside the current block (fired = dimmed).
 */
function RunTrayRing({
  group,
  run,
  nowMs,
}: {
  group: BlockGroup
  run: RunSnapshot
  nowMs: number
}) {
  const current = run.current
  const live = run.live && current != null
  const accent =
    (live ? current.color : undefined) ??
    group.color ??
    DEFAULT_GROUP_COLOR

  const size = RING_SIZE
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
      .filter(
        (a) =>
          a.taskId === current.id &&
          a.fireAt >= start &&
          a.fireAt <= start + dur,
      )
      .map((a) => ({
        key: a.key,
        deg: ((a.fireAt - start) / dur) * 360,
        fired: a.fireAt <= nowMs,
      }))
  }, [group, live, current, nowMs])

  return (
    <span
      className="run-tray-ring"
      style={{ '--run-tray-ringc': accent } as CSSProperties}
      role="img"
      aria-label={
        run.finished
          ? 'Plan complete'
          : live && current
            ? `${current.title}: ${Math.round(run.progress * 100)}% elapsed`
            : current
              ? `Next block in ${fmtLeft(run.msLeft)}`
              : 'No block'
      }
    >
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle
          className="run-tray-ring-track"
          cx={cx}
          cy={cx}
          r={r}
          fill="none"
          strokeWidth={stroke}
        />
        {frac > 0 && (
          <circle
            className="run-tray-ring-fill"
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
            className={`run-tray-ring-tick${t.fired ? ' is-fired' : ''}`}
            x1={cx}
            y1={stroke * 0.2}
            x2={cx}
            y2={stroke * 0.2 + Math.max(3, size * 0.13)}
            strokeWidth={Math.max(1.4, size * 0.035)}
            transform={`rotate(${t.deg} ${cx} ${cx})`}
          />
        ))}
      </svg>
      <span className="run-tray-ring-label">
        {run.finished ? '✓' : current ? fmtLeft(run.msLeft) : '—'}
      </span>
    </span>
  )
}

/**
 * Whole-run segmented progress bar — one segment per non-disabled block,
 * and like the Live Activity's PlanBar, small red tick marks inside each
 * segment at the fractional position where that block's alarms fire
 * (fired = ~50% opacity, pending = solid red — the ring's convention).
 * Blocks over COMPRESSED_SEGMENT_MINUTES get a capped visual width and a
 * centered zigzag break mark, matching the LA's compressed segments.
 * The cell wrapper owns the flex share and stays unclipped so the mark
 * can bleed past the 7px bar; .run-tray-seg inside clips fill + ticks.
 */
function RunTraySegments({
  run,
  group,
  nowMs,
}: {
  run: RunSnapshot
  group: BlockGroup
  nowMs: number
}) {
  const alarms = useMemo(
    () => resolveBlockAlarms(group, { includePast: true }),
    [group],
  )
  if (run.active.length === 0) return null
  return (
    <span
      className="run-tray-segbar"
      role="progressbar"
      aria-label="Plan progress"
      aria-valuemin={0}
      aria-valuemax={run.active.length}
      aria-valuenow={run.doneCount}
    >
      {run.active.map((t) => {
        const startMs = t.start.getTime()
        const endMs = t.end.getTime()
        const span = Math.max(1, endMs - startMs)
        const minutes = span / 60_000
        const compressed = minutes > COMPRESSED_SEGMENT_MINUTES
        const frac =
          t.done === true || nowMs >= endMs
            ? 1
            : nowMs <= startMs
              ? 0
              : (nowMs - startMs) / span
        const ticks = alarms.filter(
          (a) =>
            a.taskId === t.id && a.fireAt >= startMs && a.fireAt < endMs,
        )
        return (
          <span
            key={t.id}
            className="run-tray-seg-cell"
            style={{
              flexGrow: Math.max(
                0.25,
                Math.min(minutes, COMPRESSED_SEGMENT_MINUTES),
              ),
            }}
          >
            <span
              className="run-tray-seg"
              style={
                {
                  '--run-tray-segc':
                    t.color ?? group.color ?? DEFAULT_GROUP_COLOR,
                } as CSSProperties
              }
            >
              <i
                className="run-tray-seg-fill"
                style={{ transform: `scaleX(${frac})` }}
              />
              {ticks.map((a) => (
                <i
                  key={a.key}
                  className={`run-tray-seg-tick${
                    a.fireAt <= nowMs ? ' is-fired' : ''
                  }`}
                  style={{
                    left: `${((a.fireAt - startMs) / span) * 100}%`,
                  }}
                />
              ))}
            </span>
            {compressed && (
              <svg
                className="run-tray-seg-break"
                viewBox="0 0 8 11"
                aria-hidden
              >
                <path
                  className="run-tray-seg-break-outer"
                  d="M6 0 L2 3.74 L6 7.37 L2 11"
                />
                <path
                  className="run-tray-seg-break-inner"
                  d="M6 0 L2 3.74 L6 7.37 L2 11"
                />
              </svg>
            )}
          </span>
        )
      })}
    </span>
  )
}

/**
 * Floating run remote — bottom-docked card shown while `group` executes.
 * Click anywhere except the ⏱ Late chip to open the run sheet; the chip
 * calls the real got-delayed insertion. Layout mirrors the Live
 * Activity: a text column (title + range line, block queue, segmented
 * progress bar) left, block ring right.
 */
export function RunTray({
  group,
  laSyncing = false,
  onOpen,
  onGotDelayed,
}: {
  group: BlockGroup
  /** Show a small inline spinner while the Live Activity syncs. */
  laSyncing?: boolean
  /** Card click (anywhere except the chip) — opens the run sheet. */
  onOpen: () => void
  /** "⏱ Late" chip — inserts the elapsed-sized delay spacer. */
  onGotDelayed: () => void
}) {
  const nowMs = useNowMs()
  const run = useRunSnapshot(group, nowMs)
  const current = run.current

  const titleText =
    run.finished || !current
      ? 'Wrap up'
      : run.live
        ? current.title
        : `up next · ${current.title}`


  /* Queue rows — the LA's agenda rows in chronological order: the dimmed
     block before `current` renders ABOVE the headline row, then up to two
     blocks after it below. When finished there is no current, so the last
     block shows as prev. */
  const currentIdx = current ? run.active.indexOf(current) : -1
  const prevBlock =
    currentIdx > 0
      ? run.active[currentIdx - 1]
      : run.finished
        ? (run.active.at(-1) ?? null)
        : null
  const nextBlocks = current
    ? run.active.slice(currentIdx + 1, currentIdx + 3)
    : []
  const nextRows = nextBlocks.map((b) => ({
    key: b.id,
    done: false,
    start: b.start,
    text: isTaskDelay(b)
      ? `${b.title} (${formatDurationMinutes(b.durationMinutes)})`
      : `${b.title} · ${formatDurationMinutes(b.durationMinutes)}`,
  }))

  const chips = (
    <span className="run-tray-chips">
      <button
        type="button"
        className="run-tray-chip"
        title="Got delayed — insert a spacer sized to how long this block has already run"
        onClick={onGotDelayed}
      >
        I'm delayed
      </button>
    </span>
  )

  return (
    <div
      className="run-tray"
      style={
        {
          '--run-tray-accent': group.color ?? DEFAULT_GROUP_COLOR,
        } as CSSProperties
      }
    >
      <div className="run-tray-top">
        <div className="run-tray-mid">
          {prevBlock && (
            <button
              type="button"
              className="run-tray-queue-row is-done"
              tabIndex={-1}
              onClick={onOpen}
              aria-label="Open the running plan"
            >
              <span className="run-tray-rowtime">
                {fmtClock(prevBlock.start)}
              </span>
              <span className="run-tray-queue-label">
                {isTaskDelay(prevBlock)
                  ? `${prevBlock.title} (${formatDurationMinutes(prevBlock.durationMinutes)})`
                  : prevBlock.title}
              </span>
            </button>
          )}
          <button
            type="button"
            className="run-tray-hit"
            onClick={onOpen}
            aria-label="Open the running plan"
          >
            <span className="run-tray-linerow">
              <span className="run-tray-rowtime">
                {current ? fmtClock(current.start) : ''}
              </span>
              <b className="run-tray-title">{titleText}</b>
              {laSyncing && (
                <span
                  className="run-tray-sync"
                  title="Syncing the Live Activity — keep the app open a moment"
                >
                  <span className="spinner spinner-inline" aria-hidden />
                </span>
              )}
            </span>
          </button>
          <span className="run-tray-queue">
            {nextRows.map((r) => (
              <button
                key={r.key}
                type="button"
                className={`run-tray-queue-row${r.done ? ' is-done' : ''}`}
                tabIndex={-1}
                onClick={onOpen}
              >
                <span className="run-tray-rowtime">
                  {fmtClock(r.start)}
                </span>
                <span className="run-tray-queue-label">{r.text}</span>
              </button>
            ))}
          </span>
        </div>
        <span className="run-tray-side">
          <button
            type="button"
            className="run-tray-ringbtn"
            tabIndex={-1}
            onClick={onOpen}
            aria-label="Open the running plan"
          >
            <RunTrayRing group={group} run={run} nowMs={nowMs} />
          </button>
          {chips}
        </span>
      </div>
      <button
        type="button"
        className="run-tray-barbtn"
        tabIndex={-1}
        onClick={onOpen}
        aria-label="Open the running plan"
      >
        <RunTraySegments group={group} run={run} nowMs={nowMs} />
      </button>
    </div>
  )
}
