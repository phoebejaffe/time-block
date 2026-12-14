import { useEffect, useMemo, useState } from 'react'
import {
  isTaskDisabled,
  resolveStack,
  type BlockGroup,
  type ResolvedTask,
} from '../lib/tasks'

/* Shared run-position derivation used by both the compact RunTray and  */
/* the expanded RunSheet, so the two surfaces never disagree.           */

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "12:34" / "1:02:10" countdown. */
export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(m)}:${pad2(sec)}`
}

/** Wall clock for run surfaces — ticks once a second while mounted. */
export function useNowMs(): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return nowMs
}

export type RunSnapshot = {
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
export function useRunSnapshot(group: BlockGroup, nowMs: number): RunSnapshot {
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
