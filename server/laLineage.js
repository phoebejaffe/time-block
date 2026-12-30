// Same-lineage dedupe is deliberately installation-scoped: two devices can
// legitimately render the same synced run, while two registrations from one
// installation are replacement generations of one card.
export function isSameDeviceRunLineage(data, installationId, runId) {
  return data?.runId === runId && data?.installationId === installationId
}
