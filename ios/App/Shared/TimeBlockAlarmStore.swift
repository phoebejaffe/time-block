import CryptoKit
import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

/// Desired-alarm payload mirrored from the TypeScript scheduler. Multi-run
/// delivery keys are execution-run-scoped (`run:{runId}:groupId:taskId:alarmId`)
/// while the product's logical keys remain plan-derived; native UUIDs are fresh
/// for changed payloads so relaunches can reconcile the same system alarms.
struct DesiredAlarm: Codable, Hashable, Sendable {
    var key: String
    var fireAt: Date
    var title: String
    var body: String
    var soundFile: String?
    var groupId: String
    var taskId: String
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
struct TimeBlockAlarmMetadata: AlarmMetadata {
    var key: String
    var groupId: String
    var taskId: String
    var title: String
    var body: String
    var fireAt: Date
}
#endif

struct AlarmSyncState: Codable {
    struct Entry: Codable {
        var uuid: String
        var signature: String
    }

    var alarms: [String: Entry] = [:]
    /// Diagnostic one-shot alarms (Settings → Test alarm). Not part of the
    /// desired-set reconciliation — kept only so routine syncs leave them
    /// alone until they fire or go stale.
    var testAlarmIds: [String] = []
}

enum TimeBlockAlarmStore {
    private static var stateURL: URL? {
        WidgetSnapshotStore.container?.appendingPathComponent("alarm-sync-state.json")
    }

    static func signature(for alarm: DesiredAlarm) -> String {
        struct Payload: Codable {
            var body: String
            var fireAtMilliseconds: Int64
            var groupId: String
            var key: String
            var soundFile: String?
            var taskId: String
            var title: String
        }
        let payload = Payload(
            body: alarm.body,
            fireAtMilliseconds: Int64((alarm.fireAt.timeIntervalSince1970 * 1000).rounded()),
            groupId: alarm.groupId,
            key: alarm.key,
            soundFile: alarm.soundFile,
            taskId: alarm.taskId,
            title: alarm.title)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = (try? encoder.encode(payload)) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func decodeDesiredAlarms(_ json: String) throws -> [DesiredAlarm] {
        guard let data = json.data(using: .utf8) else {
            throw NSError(domain: "TimeBlockAlarmStore", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Alarm payload is not valid UTF-8",
            ])
        }
        return try JSONDecoder.timeBlock.decode([DesiredAlarm].self, from: data)
    }

    static func readState() -> AlarmSyncState {
        guard let url = stateURL,
              let data = try? Data(contentsOf: url),
              let state = try? JSONDecoder().decode(AlarmSyncState.self, from: data)
        else { return AlarmSyncState() }
        return state
    }

    static func writeState(_ state: AlarmSyncState) {
        guard let url = stateURL else { return }
        // testAlarmIds still matter while alarms is empty — deleting the
        // file here would untrack a pending test alarm so the next sync
        // cancels it as system-not-desired.
        if state.alarms.isEmpty && state.testAlarmIds.isEmpty {
            try? FileManager.default.removeItem(at: url)
        } else if let data = try? JSONEncoder().encode(state) {
            try? data.write(to: url, options: .atomic)
        }
    }

    static func clearState() {
        try? clearStateThrowing()
    }

    static func clearStateThrowing() throws {
        guard let url = stateURL else {
            throw NSError(
                domain: "TimeBlockAlarmStore",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "App Group container unavailable"])
        }
        guard FileManager.default.fileExists(atPath: url.path) else { return }
        try FileManager.default.removeItem(at: url)
    }
}
