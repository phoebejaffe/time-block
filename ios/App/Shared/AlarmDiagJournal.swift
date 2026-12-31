import Foundation

/// Dependency-free formatting and diffing for alarm diagnostics, shared by
/// the app target (`AlarmManager.alarmUpdates` observation, sync/cancel
/// paths) and the widget extension (alarm/run Live Activity render
/// journaling). Pure so AppTests can pin the exact line shapes that
/// post-incident analysis greps.

/// One observed system alarm, reduced to the fields diagnostics need.
struct AlarmObservation: Equatable {
    /// Full uppercase UUID string — diff identity.
    var id: String
    /// `Alarm.State` interpolation ("scheduled", "countdown", "alerting", …).
    var state: String
    /// Fixed-schedule fire instant when known.
    var fireAt: Date?
}

enum AlarmDiagJournal {
    private static let fireAtFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    static func fireAtString(_ date: Date) -> String {
        fireAtFormatter.string(from: date)
    }

    static func shortId(_ id: String) -> String {
        String(id.prefix(8))
    }

    static func shortKey(_ key: String) -> String {
        key.split(separator: ":").last.map(String.init) ?? key
    }

    private static func fireDescription(_ fireAt: Date?) -> String {
        fireAt.map(fireAtString) ?? "unscheduled"
    }

    /// Lines describing the transition between two full-set snapshots of
    /// system alarms. `alarmUpdates` emits the whole set on every change, so
    /// appearance/disappearance/state transitions are the only events — and
    /// removal after a fire time is the post-incident discriminator between
    /// "alerted and auto-dismissed" and "never presented".
    static func diffLines(
        previous: [String: AlarmObservation],
        next: [AlarmObservation]
    ) -> [String] {
        var lines: [String] = []
        let nextById = Dictionary(uniqueKeysWithValues: next.map { ($0.id, $0) })
        for alarm in next.sorted(by: { $0.id < $1.id }) {
            guard let before = previous[alarm.id] else {
                lines.append(
                    "alarm-observe-added id=\(shortId(alarm.id)) state=\(alarm.state) fire=\(fireDescription(alarm.fireAt))")
                continue
            }
            if before.state != alarm.state {
                lines.append(
                    "alarm-observe-state id=\(shortId(alarm.id)) from=\(before.state) to=\(alarm.state) fire=\(fireDescription(alarm.fireAt))")
            } else if before.fireAt != alarm.fireAt {
                lines.append(
                    "alarm-observe-fire id=\(shortId(alarm.id)) state=\(alarm.state) from=\(fireDescription(before.fireAt)) to=\(fireDescription(alarm.fireAt))")
            }
        }
        for id in previous.keys.sorted() where nextById[id] == nil {
            let last = previous[id]?.state ?? "unknown"
            lines.append("alarm-observe-removed id=\(shortId(id)) last=\(last)")
        }
        return lines
    }

    /// Widget-extension render of an alarm presentation surface. An `alert`
    /// line is strong evidence the system transitioned the alarm into
    /// alerting and drew presentation UI for it; its absence across the fire
    /// window is the wake-drop signature.
    static func renderLine(key: String, mode: String, fireAt: Date?) -> String {
        "alarm-render key=\(shortKey(key)) mode=\(mode) fire=\(fireDescription(fireAt))"
    }

    /// Widget-extension render of the run Live Activity. Push-driven
    /// re-renders carry the diag log's timestamp, so these lines are the
    /// device-side record of when seam pushes actually drew — the correlation
    /// evidence for alarm fire windows that sit on block boundaries.
    static func runRenderLine(
        groupId: String,
        currentBlockId: String?,
        isStale: Bool
    ) -> String {
        let current = currentBlockId.map { String($0.prefix(8)) } ?? "none"
        return "la-run-render gid=\(String(groupId.prefix(8))) cur=\(current) stale=\(isStale ? 1 : 0)"
    }
}
