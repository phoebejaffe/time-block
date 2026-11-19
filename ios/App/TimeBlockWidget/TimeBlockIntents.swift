import AppIntents
import Foundation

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
        return .result()
    }
}

struct DelayBlockIntent: AppIntent {
    static var title: LocalizedStringResource = "Delay by 10 minutes"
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

struct SkipBlockIntent: AppIntent {
    static var title: LocalizedStringResource = "Skip block"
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
            PendingAction(type: "skip", groupId: groupId, taskId: taskId))
        return .result()
    }
}
