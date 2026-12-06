import Foundation
#if canImport(ActivityKit)
import ActivityKit

/// Attributes + content state for the execution Live Activity.
/// `ContentState` mirrors `serializeActivity` in src/lib/nativeBridge.ts —
/// the whole executing group is rebaked into the state so the Activity can
/// derive the current block and countdown from `Date()` alone.
/// Add to BOTH the app target and the widget extension target.
struct TimeBlockActivityAttributes: ActivityAttributes {
    public struct UpcomingAlarm: Codable, Hashable {
        var key: String
        var fireAt: Date
        var blockTitle: String
    }

    public struct ContentState: Codable, Hashable {
        var group: WidgetSnapshot.Group
        var startedAt: Date
        var upcomingAlarms: [UpcomingAlarm]?
    }

    var groupName: String
    var groupColor: String
}
#endif
