import type { WidgetSnapshot, WidgetSnapshotBlock } from './widgetSnapshot'

export type BlockNotification = {
  /** Stable numeric id derived from the key — LocalNotifications ids are ints. */
  id: number
  key: string
  at: number
  title: string
  body: string
  groupId: string
  taskId: string
  kind: 'start' | 'finish'
}

/** djb2 — stable across launches and processes. */
export function notificationId(key: string): number {
  let h = 5381
  for (let i = 0; i < key.length; i++) {
    h = ((h << 5) + h + key.charCodeAt(i)) | 0
  }
  // keep it a positive int32
  return (h & 0x7fffffff) || 1
}

const MINUTE = 60_000

function formatDuration(ms: number): string {
  const min = Math.round(ms / MINUTE)
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

function notifyAt(block: WidgetSnapshotBlock): number | null {
  // Delays are consumed at execution time; an alert for one is noise.
  if (block.kind === 'delay' || block.done) return null
  return new Date(block.startAt).getTime()
}

/**
 * Desired notification set for the next `horizonMs`, computed from the same
 * snapshot the widget renders. Each block start gets an alert; each group
 * gets a "plan complete" alert at the last non-disabled block's end.
 * Disabled tasks never reached the snapshot; empty spacers do alert — a
 * "lunch" spacer is a real block worth surfacing.
 */
export function computeBlockNotifications(
  snapshot: WidgetSnapshot,
  nowMs: number,
  horizonMs = 24 * 60 * MINUTE,
): BlockNotification[] {
  const out: BlockNotification[] = []
  for (const group of snapshot.groups) {
    const sorted = [...group.blocks].sort(
      (a, b) => +new Date(a.startAt) - +new Date(b.startAt),
    )
    for (const block of sorted) {
      const at = notifyAt(block)
      if (at === null || at <= nowMs || at > nowMs + horizonMs) continue
      const key = `${group.id}:${block.id}:start`
      out.push({
        id: notificationId(key),
        key,
        at,
        title: block.title || 'Block starting',
        body: `Starts now · ${formatDuration(+new Date(block.endAt) - at)}`,
        groupId: group.id,
        taskId: block.id,
        kind: 'start',
      })
    }
    const last = sorted.filter((b) => !b.done).at(-1)
    if (last) {
      const at = +new Date(last.endAt)
      if (at > nowMs && at <= nowMs + horizonMs) {
        const key = `${group.id}:finish`
        out.push({
          id: notificationId(key),
          key,
          at,
          title: `${group.name} complete`,
          body: 'Planned time is up.',
          groupId: group.id,
          taskId: '',
          kind: 'finish',
        })
      }
    }
  }
  return out
}

/**
 * Diff already-pending notifications against the desired set.
 * Keys live in each pending notification's `extra.key`.
 */
export function reconcileBlockNotifications(
  pending: { id: number; extra?: { key?: string } }[],
  desired: BlockNotification[],
): { cancel: number[]; schedule: BlockNotification[] } {
  const desiredIds = new Set(desired.map((n) => n.id))
  const pendingIds = new Set(pending.map((n) => n.id))
  const cancel = pending
    .filter((n) => !n.extra?.key || !desiredIds.has(n.id))
    .map((n) => n.id)
  const schedule = desired.filter((n) => !pendingIds.has(n.id))
  return { cancel, schedule }
}
