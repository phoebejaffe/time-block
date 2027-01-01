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
 * Platform-neutral by construction: any owner that publishes alarmDelivery
 * gets the same matrix. A web owner with no published delivery is the v1
 * "nothing armed" case — the browser-delivery layer replaces that branch
 * when web owners start publishing real delivery states.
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
      if (owner.platform === 'web') {
        // v1: web owners publish no delivery state, so nothing is armed.
        // Once web delivery lands it publishes like any other owner and
        // this branch stops applying — the browser-open constraint copy
        // belongs to that layer, not here.
        return {
          tone: 'unarmed',
          copy: 'Alarms are not armed — this run started on the web.',
        }
      }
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
