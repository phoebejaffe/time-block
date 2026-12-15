/**
 * Open flag for the "How Time Block works" modal — same pattern as the
 * changelog (`openChangelog`/`subscribeChangelog`), so both the app menu
 * and the new-user nudge in the sidebar can open the single host in App.tsx.
 */

let helpOpen = false
const helpListeners = new Set<() => void>()

export function openHelp() {
  if (helpOpen) return
  helpOpen = true
  dismissHelpNudge()
  for (const listener of helpListeners) listener()
}

export function closeHelp() {
  if (!helpOpen) return
  helpOpen = false
  for (const listener of helpListeners) listener()
}

export function subscribeHelp(listener: () => void): () => void {
  helpListeners.add(listener)
  return () => {
    helpListeners.delete(listener)
  }
}

export function isHelpOpen(): boolean {
  return helpOpen
}

/* --- New-user nudge -----------------------------------------------------
 * A one-time hint in the sidebar pointing new users at the help modal.
 * Device-local (localStorage) rather than synced — worst case someone sees
 * it once per device. Opening the help modal by any route counts as
 * acknowledging the nudge.
 */
const NUDGE_KEY = 'time-blocking.help-nudge-dismissed'

export function isHelpNudgeDismissed(): boolean {
  try {
    return localStorage.getItem(NUDGE_KEY) === '1'
  } catch {
    return true
  }
}

export function dismissHelpNudge() {
  try {
    if (localStorage.getItem(NUDGE_KEY) === '1') return
    localStorage.setItem(NUDGE_KEY, '1')
  } catch {
    return
  }
  // The nudge subscribes through the same channel as the modal open flag so
  // dismissing it (or opening help, which dismisses implicitly) re-reads.
  for (const listener of helpListeners) listener()
}
