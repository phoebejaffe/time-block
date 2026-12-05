import ActivityKit
import AppIntents
import Foundation
import WidgetKit

/// Interactive widget / Live Activity buttons. iOS 18's `openAppWhenRun`
/// launches the app, which drains the pending-action FIFO — the action is
/// applied by the JS plan logic, then the app repushes the snapshot and the
/// widget redraws.
struct MarkDoneIntent: AppIntent {
    static var title: LocalizedStringResource = "Mark block done"
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Group") var groupId: String
    @Parameter(title: "Block") var taskId: String

    init() { groupId = ""; taskId = "" }
    init(groupId: String, taskId: String) {
        self.groupId = groupId
        self.taskId = taskId
    }

    func perform() async throws -> some IntentResult {
        WidgetSnapshotStore.enqueueAction(
            PendingAction(type: "done", groupId: groupId, taskId: taskId))
        // Optimistic: flip the block in the snapshot + any running Live
        // Activities so the surfaces re-render to the next block even when
        // the app doesn't come to the foreground to drain the action.
        WidgetSnapshotStore.markDone(groupId: groupId, taskId: taskId)
        WidgetCenter.shared.reloadAllTimelines()
        for activity in Activity<TimeBlockActivityAttributes>.activities {
            var state = activity.content.state
            guard state.group.id == groupId,
                  let i = state.group.blocks.firstIndex(where: { $0.id == taskId })
            else { continue }
            state.group.blocks[i].done = true
            await activity.update(
                ActivityContent(state: state, staleDate: nil, relevanceScore: 100))
        }
        return .result()
    }
}

struct DelayBlockIntent: AppIntent {
    static var title: LocalizedStringResource = "I'm delayed"
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Group") var groupId: String

    init() { groupId = "" }
    init(groupId: String) { self.groupId = groupId }

    func perform() async throws -> some IntentResult {
        WidgetSnapshotStore.enqueueAction(
            PendingAction(type: "delay", groupId: groupId, taskId: nil))
        return .result()
    }
}


