import { formatClockTime, resolveClockFormat, type ClockFormat } from './clockFormat'
import type { RunAlarmOwnershipState } from './runAlarmScheduler'
import type { ExecutionOwner } from './userDataSync'

export type OwnerAlarmStatusTone =
  | 'armed'
  | 'partial'
  | 'unavailable'
  | 'pending'
  | 'unarmed'

export type OwnerAlarmStatus = {
  tone: OwnerAlarmStatusTone
  copy: string
}

/**
 * Honest cross-device alarm status copy derived from the owner record's
 * declarative delivery state. The `as of` clause is the owner's
 * publication time (deliveryUpdatedAt) — it says when the state was last
 * written, never whether the device is reachable right now.
 *
 * Native owners use the platform-neutral matrix. Web owners use the same
 * declarative states but with browser-specific honesty: an armed state is
 * still only an open-browser/in-page state, hidden-tab notifications are
 * best-effort, and an empty desired set is never upgraded to armed merely
 * because browser Notification capability exists.
 */
export function executionOwnerAlarmStatus(
  owner: ExecutionOwner,
  options: { clockFormat?: ClockFormat } = {},
): OwnerAlarmStatus {
  const label = owner.label.trim() || 'the device that started this run'
  const updatedAtMs = owner.deliveryUpdatedAt
    ? Date.parse(owner.deliveryUpdatedAt)
    : Number.NaN
  const asOf = Number.isFinite(updatedAtMs)
    ? ` · as of ${formatClockTime(
        new Date(updatedAtMs),
        resolveClockFormat(options.clockFormat),
      )}`
    : ''

  if (owner.platform === 'web') {
    const openBrowserConstraint =
      'Web alarms ring only while that browser stays open; hidden-tab notifications are best-effort.'
    switch (owner.alarmDelivery) {
      case 'notifications':
        return {
          tone: 'armed',
          copy: `Alarms are armed on ${label} while that browser stays open${asOf}. Hidden-tab notifications are best-effort.`,
        }
      case 'partial':
        return {
          tone: 'partial',
          copy: `Alarms are partially armed on ${label} while that browser stays open${asOf}. Hidden-tab notifications are best-effort and may be unavailable.`,
        }
      case 'unavailable':
        return {
          tone: 'unavailable',
          copy: `No alarms are currently armed on ${label}${asOf}. ${openBrowserConstraint}`,
        }
      case 'unknown':
        return {
          tone: 'pending',
          copy: `${label} has not confirmed its alarms yet${asOf}. ${openBrowserConstraint}`,
        }
      default:
        // Web owners created before delivery publication have no declarative
        // state to interpret. Do not upgrade that absence into an armed state.
        return {
          tone: 'unarmed',
          copy: `Alarms are not confirmed — this run started on the web. ${openBrowserConstraint}`,
        }
    }
  }

  switch (owner.alarmDelivery) {
    case 'alarmkit':
    case 'notifications':
      return {
        tone: 'armed',
        copy: `Alarms are armed on ${label}${asOf}.`,
      }
    case 'partial':
      return {
        tone: 'partial',
        copy: `Alarms are only partially armed on ${label}${asOf}.`,
      }
    case 'unavailable':
      return {
        tone: 'unavailable',
        copy: `Alarms are unavailable on ${label}${asOf}.`,
      }
    case 'unknown':
      return {
        tone: 'pending',
        copy: `${label} has not confirmed its alarms yet${asOf}.`,
      }
    default:
      // Legacy iOS owner records predate delivery publication entirely.
      return {
        tone: 'pending',
        copy: `${label} has not confirmed its alarms yet.`,
      }
  }
}

/**
 * Ownership notice for run-alarm surfaces, or null when there is nothing
 * to say. Owner-device states with a verified owner stay silent; unverifiable
 * and missing ownership keep their restart guidance because transfer cannot
 * apply (there is no foreign owner to move from).
 */
export function runAlarmOwnershipNoticeCopy(
  ownershipState: RunAlarmOwnershipState,
  executionOwner: ExecutionOwner | null,
  options: {
    thisDevice?: string
    clockFormat?: ClockFormat
    /**
     * A transfer to this device is queued but not yet committed. Display-only:
     * ownership — and every alarm side effect — still belongs to the
     * committed owner, so the copy must say the move is unfinished rather
     * than implying anything is armed here.
     */
    transferPending?: boolean
  } = {},
): string | null {
  if (
    options.transferPending &&
    (ownershipState === 'web' || ownershipState === 'other-ios-device')
  ) {
    return `Moving alarms to ${options.thisDevice ?? 'this device'} — not armed here yet.`
  }
  if (
    ownershipState === 'web' ||
    ownershipState === 'other-ios-device'
  ) {
    if (
      executionOwner?.platform === 'web' &&
      executionOwner.alarmDelivery === 'partial'
    ) {
      return `Alarms are armed on the web browser, but ${
        options.thisDevice ?? 'this device'
      } will be more reliable.`
    }
    return executionOwner
      ? executionOwnerAlarmStatus(executionOwner, {
          clockFormat: options.clockFormat,
        }).copy
      : null
  }
  if (ownershipState === 'this-device-unowned') {
    const devicePhrase = (options.thisDevice ?? 'this device').replace(
      /^this/,
      'This',
    )
    return `Alarms are not armed — ${devicePhrase} could not verify run ownership. End and restart the run here to arm alarms.`
  }
  if (ownershipState === 'missing-owner') {
    return 'Alarms may not be armed — run ownership is missing. End and restart the run here to arm alarms.'
  }
  return null
}
