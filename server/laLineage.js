import { createHash } from 'node:crypto'

// Same-lineage dedupe is deliberately installation-scoped: two devices can
// legitimately render the same synced run, while two registrations from one
// installation are replacement generations of one card.
export function isSameDeviceRunLineage(data, installationId, runId) {
  return data?.runId === runId && data?.installationId === installationId
}

// The rotation handoff is keyed per (installation, run): with several runs
// active on one device, each can carry its own pending handoff instead of
// the second rotate overwriting the first. Legacy run-less publishes keep
// the bare installation key, so pre-multi-run writes and clients round-trip
// exactly as before. Run ids use the backend-safe charset ([A-Za-z0-9_-]),
// so the colon separator can never appear inside either segment.
export function laRotateDocPath(installationId, runId) {
  return `laRotate/${installationId}${runId ? `:${runId}` : ''}`
}

// Push-start collapse key: one APNs coalescing slot per run, so two runs
// rotating while the phone is unreachable each keep their own start push.
// APNs caps this header at 64 bytes; installation and run ids are normally
// both UUIDs, so concatenating them would produce an 82-byte key. Hash the
// scoped pair into a stable compact key instead. Legacy run-less rotates
// keep the exact pre-multi-run key — coalescing behavior for old clients is
// unchanged.
export function laRotateCollapseId(installationId, runId) {
  if (!runId) return `la-start-${installationId}`
  const digest = createHash('sha256')
    .update(`${installationId}\n${runId}`)
    .digest('base64url')
    .slice(0, 40)
  return `la-start-${digest}`
}
