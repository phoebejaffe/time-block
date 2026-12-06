import AppIntents
import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

/// AlarmKit secondary action. `.custom` intentionally does not mutate the
/// alarm, so the intent first stops the alerting alarm and then uses the same
/// pending-action FIFO as the other native surfaces; the foregrounded app
/// applies the authoritative plan mutation.
struct DelayFiveMinutesIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Delay 5 minutes"
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Alarm") var alarmId: String
    @Parameter(title: "Group") var groupId: String
    @Parameter(title: "Block") var taskId: String
    @Parameter(title: "Alarm key") var alarmKey: String
    @Parameter(title: "Fire at") var alarmFireAt: String

    init() {
        alarmId = ""
        groupId = ""
        taskId = ""
        alarmKey = ""
        alarmFireAt = ""
    }

    init(
        alarmId: String,
        groupId: String,
        taskId: String,
        alarmKey: String,
        alarmFireAt: String
    ) {
        self.alarmId = alarmId
        self.groupId = groupId
        self.taskId = taskId
        self.alarmKey = alarmKey
        self.alarmFireAt = alarmFireAt
    }

    func perform() async throws -> some IntentResult {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *), let uuid = UUID(uuidString: alarmId) {
            // A user can race the natural end of an alert; failure there
            // must not prevent the plan mutation from being enqueued.
            try? AlarmManager.shared.stop(id: uuid)
        }
        #endif
        WidgetSnapshotStore.enqueueAction(
            PendingAction(
                type: "delay5",
                groupId: groupId,
                taskId: taskId.isEmpty ? nil : taskId,
                alarmKey: alarmKey.isEmpty ? nil : alarmKey,
                alarmFireAt: alarmFireAt.isEmpty ? nil : alarmFireAt))
        return .result()
    }
}
