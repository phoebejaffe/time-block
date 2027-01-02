import Foundation

/// Pure run-lineage judgment behind the Live Activity zombie reaper. Kept
/// independent of ActivityKit so the exact matching rules can be tested
/// without constructing system Activity objects.
enum LiveActivityLineage {
    /// An activity is legitimate only when it belongs to the current run
    /// lineage: its executionRunId matches the snapshot's run id exactly,
    /// or — when either side predates run ids — its group is the executing
    /// one. Anything unjudgable (no snapshot) survives: misreaping a live
    /// activity is worse than a zombie surviving.
    static func isZombie(
        activityRunId: String?,
        activityGroupId: String,
        snapshot: WidgetSnapshot?
    ) -> Bool {
        guard let snapshot else { return false }
        let executingGroup = snapshot.groups.first {
            $0.executing && $0.id == activityGroupId
        }
        let groupMatches = executingGroup != nil
        let activeRunIds = (snapshot.executionRuns ?? []).map(\.runId)
        if let activityRunId, !activityRunId.isEmpty {
            if !activeRunIds.isEmpty {
                return !activeRunIds.contains(activityRunId)
            }
            if let currentRunId = snapshot.executionRunId, !currentRunId.isEmpty {
                return activityRunId != currentRunId
            }
        }
        return !groupMatches
    }
}
