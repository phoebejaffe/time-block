import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import {
  DEFAULT_GROUP_COLOR,
  formatDurationMinutes,
  isTaskDelay,
  type BlockGroup,
} from '../lib/tasks'
import { resolveBlockAlarms } from '../lib/blockAlarms'
import { TaskTitle } from './TaskTitle'
import { taskTitleLabel } from '../lib/taskTitle'
import {
  fmtLeft,
  useNowMs,
  useRunSnapshot,
  type RunSnapshot,
} from '../hooks/useRunSnapshot'
import './RunTray.css'

/* ------------------------------------------------------------------ */
/* RunTray — the ambient run surface: a floating Live-Activity-dark    */
/* card docked at the bottom of the app while a plan executes. Ports   */
/* the approved lab redesign2 Shell D1 tray onto real plan data: the   */
/* current/next block line, a segmented whole-run progress bar with    */
/* red alarm ticks, and the clockwise block ring countdown. The card   */
/* opens the expanded run sheet. The parent renders the tray only      */
/* while a group executes and owns fixed positioning (.run-tray-dock). */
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

/* SVG geometry in viewBox units — rendered size is a CSS var
   (--run-tray-ring-size) so the compact media query can shrink it. */
const RING_SIZE = 48

/* Live-Activity parity: blocks longer than this are allotted a fixed
   visual duration on the progress bar and carry a compression mark,
   so one huge block cannot dominate the bar. */
const COMPRESSED_SEGMENT_MINUTES = 45

/* Fixed CSS gap between progress segments. The alarm overlay's calc()
   positions account for these gaps so ticks land exactly on the same
   compressed scale as the variable-width segments. */
const SEGMENT_GAP_PX = 1

/**
 * The Live Activity's clock-style ring: a circular sweep filling
 * CLOCKWISE FROM 12 O'CLOCK through the CURRENT BLOCK's elapsed fraction
 * (not the whole run), tinted block.color ?? group color, countdown
 * centered. Between blocks the track ring sits empty and the center text
 * counts down to the next block's start; red radial ticks mark the
 * angles where run alarms fire inside the current block (fired = dimmed).
 */
export function RunTrayRing({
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
  const stroke = Math.max(3.5, size / 10)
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
            ? `${taskTitleLabel(current.title)}: ${Math.round(run.progress * 100)}% elapsed`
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
 * Whole-run segmented progress bar — one segment per non-disabled block.
 * Like the Live Activity's PlanBar, alarm marks are a separate overlay of
 * vertical lines crossing the bar rather than decorations clipped inside
 * each block's fill (fired = ~50% opacity, pending = solid red — the
 * ring's convention). Blocks over COMPRESSED_SEGMENT_MINUTES get a capped
 * visual width and a centered zigzag break mark, matching the LA's
 * compressed segments. The cell wrapper owns the flex share and stays
 * unclipped so the mark can bleed past the 7px bar; .run-tray-seg inside
 * clips only the track + fill.
 */
export function RunTraySegments({
  run,
  group,
  nowMs,
  ariaLabel = 'Plan progress',
}: {
  run: RunSnapshot
  group: BlockGroup
  nowMs: number
  ariaLabel?: string
}) {
  const alarms = useMemo(
    () => resolveBlockAlarms(group, { includePast: true }),
    [group],
  )
  if (run.active.length === 0) return null

  const segments: Array<{
    task: RunSnapshot['active'][number]
    startMs: number
    endMs: number
    span: number
    compressed: boolean
    frac: number
    share: number
    shareStart: number
  }> = []
  let shareCursor = 0
  for (const task of run.active) {
    const startMs = task.start.getTime()
    const endMs = task.end.getTime()
    const span = Math.max(1, endMs - startMs)
    const minutes = span / 60_000
    const share = Math.max(
      0.25,
      Math.min(minutes, COMPRESSED_SEGMENT_MINUTES),
    )
    segments.push({
      task,
      startMs,
      endMs,
      span,
      compressed: minutes > COMPRESSED_SEGMENT_MINUTES,
      frac:
        task.done === true || nowMs >= endMs
          ? 1
          : nowMs <= startMs
            ? 0
            : (nowMs - startMs) / span,
      share,
      shareStart: shareCursor,
    })
    shareCursor += share
  }
  const totalShares = shareCursor

  /* Positions follow the same compressed scale as the segment widths. The
     flex segments share the width left after fixed gaps, so convert the
     scale fraction into a bar-wide percentage plus the small pixel offset
     that accounts for the gaps preceding this segment. */
  const alarmTicks = alarms.flatMap((a) => {
    const segmentIndex = segments.findIndex(
      (segment, index) =>
        a.fireAt >= segment.startMs &&
        (a.fireAt < segment.endMs ||
          (index === segments.length - 1 && a.fireAt === segment.endMs)),
    )
    if (segmentIndex < 0) return []
    const segment = segments[segmentIndex]!
    const fractionInSegment = (a.fireAt - segment.startMs) / segment.span
    const fraction =
      (segment.shareStart + segment.share * fractionInSegment) / totalShares
    const gapAdjust =
      segmentIndex * SEGMENT_GAP_PX -
      fraction * (segments.length - 1) * SEGMENT_GAP_PX
    const gapTerm =
      gapAdjust >= 0 ? `+ ${gapAdjust}px` : `- ${Math.abs(gapAdjust)}px`
    return [
      {
        key: a.key,
        fireAt: a.fireAt,
        left: `calc(${fraction * 100}% ${gapTerm})`,
      },
    ]
  })

  return (
    <span
      className="run-tray-segbar"
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={run.active.length}
      aria-valuenow={run.doneCount}
    >
      {segments.map(
        ({ task, startMs, endMs, compressed, frac, share }) => (
          <span
            key={task.id}
            className="run-tray-seg-cell"
            style={{ flexGrow: share }}
          >
            <span
              className="run-tray-seg"
              style={
                {
                  '--run-tray-segc':
                    task.color ?? group.color ?? DEFAULT_GROUP_COLOR,
                } as CSSProperties
              }
            >
              <i
                key={`${startMs}-${endMs}`}
                className="run-tray-seg-fill"
                style={{ transform: `scaleX(${frac})` }}
              />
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
        ),
      )}
      <span className="run-tray-seg-alarms" aria-hidden="true">
        {alarmTicks.map((a) => (
          <i
            key={a.key}
            className={`run-tray-seg-tick${
              a.fireAt <= nowMs ? ' is-fired' : ''
            }`}
            style={{ left: a.left }}
          />
        ))}
      </span>
    </span>
  )
}

/**
 * Floating run remote — bottom-docked card shown while `group` executes.
 * Click anywhere on the compact card to open the run sheet. Layout mirrors
 * the Live Activity: a text column (title + range line, block queue,
 * segmented progress bar) left, block ring right.
 */
export function RunTray({
  group,
  expanded = false,
  sheetContent = null,
  onOpen,
}: {
  group: BlockGroup
  /** Expanded mode: the card grows in place into the full run sheet. */
  expanded?: boolean
  /** The expanded face (RunSheetContent) — rendered inside this card. */
  sheetContent?: ReactNode
  /** Card tap — opens the expanded run sheet. */
  onOpen: () => void
}) {
  const nowMs = useNowMs()
  const run = useRunSnapshot(group, nowMs)
  const current = run.current

  /* Grow/shrink IN PLACE: tray and sheet are the same element, so the
     expansion is a height FLIP on the card itself — no crossfade between
     two elements, no gap. lastHeightRef is recorded every render by the
     second layout effect below (effect order matters: this one reads the
     stale value first), then the height is pinned from old to new and
     released back to CSS once the transition ends. */
  const cardRef = useRef<HTMLDivElement>(null)
  const lastHeightRef = useRef<number | null>(null)
  const reduceMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  )

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el || reduceMotion) return
    const from = lastHeightRef.current
    const to = el.getBoundingClientRect().height
    if (from == null || Math.abs(from - to) < 1) return
    el.style.transition = 'none'
    el.style.height = `${from}px`
    el.style.overflow = 'hidden'
    void el.offsetHeight
    el.style.transition = 'height 300ms cubic-bezier(0.32, 0.72, 0.35, 1)'
    el.style.height = `${to}px`
    const id = window.setTimeout(() => {
      el.style.transition = ''
      el.style.height = ''
      el.style.overflow = ''
    }, 340)
    return () => window.clearTimeout(id)
  }, [expanded, reduceMotion])

  useLayoutEffect(() => {
    const el = cardRef.current
    if (el) lastHeightRef.current = el.getBoundingClientRect().height
  })

  const titleText =
    run.finished || !current
      ? 'Your plan is complete!'
      : run.live
        ? <TaskTitle title={current.title} />
        : (
            <>
              up next · <TaskTitle title={current.title} />
            </>
          )

  /* Queue rows — the LA's agenda rows in chronological order: the dimmed
     block before `current` renders ABOVE the headline row, then the next
     block after it below. When finished there is no current, so the last
     block shows as prev. */
  const currentIdx = current ? run.active.indexOf(current) : -1
  const prevBlock =
    currentIdx > 0
      ? run.active[currentIdx - 1]
      : run.finished
        ? (run.active.at(-1) ?? null)
        : null
  const nextBlocks = current
    ? run.active.slice(currentIdx + 1, currentIdx + 2)
    : []
  const nextRows = nextBlocks.map((b) => ({
    key: b.id,
    done: false,
    start: b.start,
    text: isTaskDelay(b) ? (
      <>
        <TaskTitle title={b.title} /> ({formatDurationMinutes(b.durationMinutes)})
      </>
    ) : (
      <>
        <TaskTitle title={b.title} /> · {formatDurationMinutes(b.durationMinutes)}
      </>
    ),
  }))

  return (
    <div
      ref={cardRef}
      className={expanded ? 'run-tray is-expanded' : 'run-tray'}
      style={
        {
          '--run-tray-accent': group.color ?? DEFAULT_GROUP_COLOR,
        } as CSSProperties
      }
    >
      {expanded ? (
        <div key="sheet" className="run-tray-face">
          {sheetContent}
        </div>
      ) : (
        <div key="compact" className="run-tray-face run-tray-compact">
          <button
            type="button"
            className="run-tray-open-hit"
            onClick={onOpen}
            aria-label="Open the running plan details"
          />
          <div className="run-tray-top">
            <div className="run-tray-mid">
              {prevBlock && (
                <span className="run-tray-queue-row is-done">
                  <span className="run-tray-rowtime">
                    {fmtClock(prevBlock.start)}
                  </span>
                  <span className="run-tray-queue-label">
                    {isTaskDelay(prevBlock) ? (
                      <>
                        <TaskTitle title={prevBlock.title} /> (
                        {formatDurationMinutes(prevBlock.durationMinutes)})
                      </>
                    ) : (
                      <TaskTitle title={prevBlock.title} />
                    )}
                  </span>
                </span>
              )}
              <span className="run-tray-hit">
                <span className="run-tray-linerow">
                  <span className="run-tray-rowtime">
                    {current ? fmtClock(current.start) : ''}
                  </span>
                  <b className="run-tray-title">{titleText}</b>
                </span>
              </span>
              <span className="run-tray-queue">
                {nextRows.map((r) => (
                  <span
                    key={r.key}
                    className={`run-tray-queue-row${r.done ? ' is-done' : ''}`}
                  >
                    <span className="run-tray-rowtime">
                      {fmtClock(r.start)}
                    </span>
                    <span className="run-tray-queue-label">{r.text}</span>
                  </span>
                ))}
              </span>
            </div>
            <span className="run-tray-ringbtn">
              <RunTrayRing group={group} run={run} nowMs={nowMs} />
            </span>
          </div>
          <div className="run-tray-barbtn">
            <RunTraySegments group={group} run={run} nowMs={nowMs} />
          </div>
        </div>
      )}
    </div>
  )
}
