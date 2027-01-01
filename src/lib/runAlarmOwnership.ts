import type { RunAlarmRecord } from './alarmRunStorage'
import type { ExecutionOwner } from './userDataSync'

/**
 * Platform-neutral ownership facts. The scheduler supplies device identity,
 * synced execution state, and its local record; these helpers decide whether
 * this device owns, may adopt, or must abandon run-alarm ownership without
 * knowing how alarms are delivered.
 */
export type RunAlarmOwnershipContext = {
  canOwn: boolean
  ownerPlatform: ExecutionOwner['platform']
  requiresResolvedDeviceIdentity: boolean
  identityReady: boolean
  ownershipReady: boolean
  signedIn: boolean
  syncLoading: boolean
  groupId: string | null
  executingGroupId: string | null
  executionOwner: ExecutionOwner | null
  localDeviceIds: Array<string | null | undefined>
  record: RunAlarmRecord | null
}

export function executionOwnerMatchesDevice(
  owner: ExecutionOwner | null,
  localDeviceIds: Array<string | null | undefined>,
): boolean {
  return Boolean(
    owner && localDeviceIds.some((deviceId) => deviceId === owner.deviceId),
  )
}

/** Exact local ownership test; readiness gates reconciliation, not ownership itself. */
export function runAlarmOwnershipMatches(
  context: RunAlarmOwnershipContext,
): boolean {
  const { executingGroupId, signedIn, executionOwner, record } = context
  return Boolean(
    context.canOwn &&
      signedIn &&
      executingGroupId &&
      executionOwner?.platform === context.ownerPlatform &&
      record?.groupId === executingGroupId &&
      record.ownerDeviceId === executionOwner.deviceId &&
      record.startedAt === executionOwner.startedAt &&
      executionOwnerMatchesDevice(executionOwner, context.localDeviceIds),
  )
}

export function runAlarmOwnershipSkipReasons(
  context: RunAlarmOwnershipContext,
): string[] {
  const reasons: string[] = []
  const owner = context.executionOwner
  const record = context.record
  if (!context.canOwn) {
    reasons.push(
      context.ownerPlatform === 'ios' ? 'not-native-ios' : 'ownership-not-supported',
    )
  }
  if (context.requiresResolvedDeviceIdentity && !context.identityReady) {
    reasons.push('identity-not-ready')
  }
  if (!context.ownershipReady) reasons.push('ownership-not-ready')
  if (!context.signedIn) reasons.push('not-signed-in')
  if (context.syncLoading) reasons.push('sync-loading')
  if (!context.executingGroupId) reasons.push('no-executing-group')
  if (context.executingGroupId && !owner) reasons.push('missing-owner')
  if (context.executingGroupId && owner) {
    if (!record) reasons.push('missing-local-record')
    if (record && record.groupId !== context.executingGroupId) {
      reasons.push('group-mismatch')
    }
    if (record && record.ownerDeviceId !== owner.deviceId) {
      reasons.push('owner-device-mismatch')
    }
    if (record && record.startedAt !== owner.startedAt) {
      reasons.push('startedAt-mismatch')
    }
    if (owner.platform !== context.ownerPlatform) {
      reasons.push(
        context.ownerPlatform === 'ios'
          ? 'owner-platform-not-ios'
          : 'owner-platform-mismatch',
      )
    }
    if (!executionOwnerMatchesDevice(owner, context.localDeviceIds)) {
      reasons.push('owner-device-not-local')
    }
  }
  return reasons
}

/**
 * Reconstruct the device-local ownership record from the synced owner. This
 * is the adoption path used after reload and by a transferred-in owner: the
 * run's original startedAt is copied unchanged and run-only controls carry
 * because they are user intent for the run rather than device capability.
 */
export function adoptedRunAlarmRecord(
  groupId: string,
  owner: ExecutionOwner,
): RunAlarmRecord {
  return {
    groupId,
    startedAt: owner.startedAt,
    ownerDeviceId: owner.deviceId,
    ...(owner.label ? { ownerLabel: owner.label } : {}),
    disabledAlarmKeys: [...(owner.disabledAlarmKeys ?? [])],
    ...(owner.muteAllForRun === true ? { muteAllForRun: true } : {}),
  }
}

/** Whether synced state currently entitles this device to adopt ownership. */
export function canAdoptRunAlarmOwnership(
  context: RunAlarmOwnershipContext,
): boolean {
  const owner = context.executionOwner
  return Boolean(
    !context.record &&
      context.canOwn &&
      (!context.requiresResolvedDeviceIdentity || context.identityReady) &&
      context.ownershipReady &&
      context.signedIn &&
      !context.syncLoading &&
      context.groupId &&
      context.executingGroupId &&
      context.groupId === context.executingGroupId &&
      owner?.platform === context.ownerPlatform &&
      executionOwnerMatchesDevice(owner, context.localDeviceIds),
  )
}
