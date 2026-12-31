import AppIntents
import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

#if canImport(AlarmKit)
@available(iOS 26.0, *)
enum TimeBlockAlarmControl {
    static func stopOneShot(id: UUID) async -> (
        attempts: Int, finalState: String, preState: String, stopError: String?, cancelError: String?
    ) {
        let manager = AlarmManager.shared
        // State before the first stop attempt: `alerting` here is direct
        // proof the alarm presented, so it belongs in every stop journal line.
        let preState = ((try? manager.alarms)?.first { $0.id == id })
            .map { "\($0.state)" } ?? "absent"
        var stopError: String?
        var cancelError: String?
        var finalState = "unknown"
        var attempt = 0

        // Stop can race AlarmKit's transition into `.alerting`. These are
        // one-shot alarms, so cancel is also correct for an explicit user
        // dismissal: if the alarm was technically still scheduled, it must
        // not fire later and become an invisible overlapping alert.
        while attempt < 5 {
            attempt += 1
            do {
                try manager.stop(id: id)
                stopError = nil
            } catch {
                stopError = error.localizedDescription
            }
            do {
                try manager.cancel(id: id)
                cancelError = nil
            } catch {
                cancelError = error.localizedDescription
            }

            let alarm = (try? manager.alarms)?.first { $0.id == id }
            finalState = alarm.map { "\($0.state)" } ?? "absent"
            let operationSucceeded = stopError == nil || cancelError == nil
            if finalState == "absent" || (finalState != "alerting" && operationSucceeded) {
                break
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        return (attempt, finalState, preState, stopError, cancelError)
    }
}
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
    @Parameter(title: "Fire at") var alarmFireAt: String

    init() {
        alarmId = ""
        groupId = ""
        taskId = ""
        alarmFireAt = ""
    }

    init(
        alarmId: String,
        groupId: String,
        taskId: String,
        alarmFireAt: String
    ) {
        self.alarmId = alarmId
        self.groupId = groupId
        self.taskId = taskId
        self.alarmFireAt = alarmFireAt
    }

    /// ISO8601 internet date-time with fractional seconds — the fire-time
    /// wire format the JS pending-action consumer parses.
    static func isoFireAtString(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    /// Field selection for a Delay-5 tap: the alarm metadata is the only
    /// source of truth for which block the alarm belongs to, and every field
    /// falls back to empty when the metadata itself is missing (the JS side
    /// treats empty as absent). Pure so the widget/app surfaces agree.
    init(alarmId: String, targetGroupId: String?, targetTaskId: String?, targetFireAt: Date?) {
        self.init(
            alarmId: alarmId,
            groupId: targetGroupId ?? "",
            taskId: targetTaskId ?? "",
            alarmFireAt: targetFireAt.map(Self.isoFireAtString) ?? "")
    }

    func perform() async throws -> some IntentResult {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *), let uuid = UUID(uuidString: alarmId) {
            // A user can race the natural end of an alert; failure there
            // must not prevent the plan mutation from being enqueued.
            let result = await TimeBlockAlarmControl.stopOneShot(id: uuid)
            WidgetSnapshotStore.diag(
                "alarm-delay-native-stop id=\(String(uuid.uuidString.prefix(8))) attempts=\(result.attempts) pre=\(result.preState) final=\(result.finalState)")
        }
        #endif
        WidgetSnapshotStore.enqueueAction(
            PendingAction(
                type: "delay5",
                groupId: groupId,
                taskId: taskId.isEmpty ? nil : taskId,
                alarmFireAt: alarmFireAt.isEmpty ? nil : alarmFireAt))
        return .result()
    }
}

/// Persistent Live Activity Stop control. AlarmKit's full-screen alert can
/// disappear after unlock or collapse into a compact unlocked presentation;
/// this keeps a native stop path available for as long as the alarm is
/// alerting.
struct StopAlarmIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Stop alarm"
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Alarm") var alarmId: String

    init() { alarmId = "" }
    init(alarmId: String) { self.alarmId = alarmId }

    func perform() async throws -> some IntentResult {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *), let uuid = UUID(uuidString: alarmId) {
            let result = await TimeBlockAlarmControl.stopOneShot(id: uuid)
            WidgetSnapshotStore.diag(
                "alarm-la-stop id=\(String(uuid.uuidString.prefix(8))) attempts=\(result.attempts) pre=\(result.preState) final=\(result.finalState) stopError=\(result.stopError ?? "none") cancelError=\(result.cancelError ?? "none")")
        }
        #endif
        return .result()
    }
}
