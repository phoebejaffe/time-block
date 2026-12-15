export type NoticeKind = 'success' | 'error' | 'info'

export type NoticeProgress = {
  current: number
  total: number
}

export type Notice = {
  id: string
  kind: NoticeKind
  text: string
  actionLabel?: string
  onAction?: () => void
  /** When set, show a draining progress bar for this many ms. */
  progressMs?: number
  /** Determinate in-progress bar along the toast bottom edge. */
  progress?: NoticeProgress
  /** When true, this notice stays until explicitly cleared or replaced. */
  persist?: boolean
}

export type NoticeOptions = {
  actionLabel?: string
  onAction?: () => void
  progressMs?: number
  /** When true, do not auto-dismiss (useful for in-progress status). */
  persist?: boolean
  progress?: NoticeProgress
}

/** Default undo window for small edits (block delete, delay, etc.). */
export const UNDO_MS = 5_000

/** Longer undo window for checkpoints and big deletes. */
export const UNDO_MS_LONG = 10_000

/**
 * Undo toast options from a duration in seconds.
 * `0` (or less) omits the Undo action entirely.
 */
export function undoNoticeOptions(
  seconds: number,
  onAction: () => void,
): NoticeOptions {
  if (seconds <= 0) return {}
  return {
    actionLabel: 'Undo',
    progressMs: Math.round(seconds * 1000),
    onAction,
  }
}

export function notice(
  kind: NoticeKind,
  text: string,
  options?: NoticeOptions,
): Notice {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    text,
    actionLabel: options?.actionLabel,
    onAction: options?.onAction,
    progressMs: options?.progressMs,
    progress: options?.progress,
    persist: options?.persist,
  }
}
