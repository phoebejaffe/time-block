import { useSyncExternalStore } from 'react'
import {
  dismissHelpNudge,
  isHelpNudgeDismissed,
  isHelpOpen,
  openHelp,
  subscribeHelp,
} from '../lib/helpModal'

function nudgeHidden(): boolean {
  return isHelpNudgeDismissed() || isHelpOpen()
}

/**
 * One-time hint near the top of the sidebar pointing new users at the
 * interactive "How Time Block works" guide. Dismissed forever by the ×, or
 * implicitly by opening the help modal from anywhere.
 */
const HELP_NUDGE_ENABLED = false

export function HelpNudge() {
  const hidden = useSyncExternalStore(subscribeHelp, nudgeHidden)
  if (!HELP_NUDGE_ENABLED || hidden) return null
  return (
    <div className="help-nudge" role="note">
      <span className="help-nudge-text">
        New to Time Block? Learn the basics with interactive examples.
      </span>
      <button type="button" className="help-nudge-open" onClick={openHelp}>
        How Time Block works
      </button>
      <button
        type="button"
        className="help-nudge-dismiss"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={dismissHelpNudge}
      >
        ×
      </button>
    </div>
  )
}
