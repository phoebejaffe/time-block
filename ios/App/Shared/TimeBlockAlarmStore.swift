import CryptoKit
import Foundation
#if canImport(AlarmKit)
import AlarmKit
#endif

/// Desired-alarm payload mirrored from the TypeScript scheduler. Stable keys
/// are plan-derived (`groupId:taskId:alarmId`), while ids are deterministic
/// native UUIDs so relaunches can reconcile the same system alarms.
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
    var body: String
}
#endif

struct AlarmSyncState: Codable {
    struct Entry: Codable {
        var uuid: String
        var signature: String
    }

    var alarms: [String: Entry] = [:]
}

enum TimeBlockAlarmStore {
    private static var stateURL: URL? {
        WidgetSnapshotStore.container?.appendingPathComponent("alarm-sync-state.json")
    }

    /// UUIDv5-shaped deterministic id derived from the stable alarm key. The
    /// exact bytes only need to be stable within this app; the version/variant
    /// bits keep them well-formed for APIs that inspect UUID versions.
    static func uuid(forKey key: String) -> UUID {
        let digest = SHA256.hash(data: Data("timeblock-alarm-v1\u{0}\(key)".utf8))
        var bytes = Array(digest.prefix(16))
        bytes[6] = (bytes[6] & 0x0f) | 0x50
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]))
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
        if state.alarms.isEmpty {
            try? FileManager.default.removeItem(at: url)
        } else if let data = try? JSONEncoder().encode(state) {
            try? data.write(to: url, options: .atomic)
        }
    }

    static func clearState() {
        guard let url = stateURL else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
