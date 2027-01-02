import Foundation
@testable import App

enum TestFixtures {
    static let baseDate = Date(timeIntervalSince1970: 1_700_000_000)

    static func block(
        _ id: String,
        title: String? = nil,
        start: TimeInterval,
        end: TimeInterval,
        kind: String = "normal",
        done: Bool = false,
        color: String? = nil
    ) -> WidgetSnapshot.Block {
        WidgetSnapshot.Block(
            id: id,
            title: title ?? "Block \(id)",
            startAt: baseDate.addingTimeInterval(start),
            endAt: baseDate.addingTimeInterval(end),
            kind: kind,
            done: done,
            color: color)
    }

    static func group(
        _ id: String,
        name: String? = nil,
        color: String = "#0f6e56",
        executing: Bool = false,
        blocks: [WidgetSnapshot.Block]
    ) -> WidgetSnapshot.Group {
        WidgetSnapshot.Group(
            id: id,
            name: name ?? "Plan \(id)",
            color: color,
            executing: executing,
            blocks: blocks)
    }

    static func alarm(
        _ key: String,
        taskId: String? = nil,
        fireAt: TimeInterval,
        blockTitle: String = "Alarm block"
    ) -> WidgetSnapshotAlarm {
        WidgetSnapshotAlarm(
            key: key,
            taskId: taskId,
            fireAt: baseDate.addingTimeInterval(fireAt),
            blockTitle: blockTitle)
    }

    static func occurrence(
        expiresAt: TimeInterval,
        blocks: [WidgetSnapshot.Block]
    ) -> WidgetSnapshot.Occurrence {
        WidgetSnapshot.Occurrence(
            expiresAt: baseDate.addingTimeInterval(expiresAt),
            blocks: blocks)
    }

    static func snapshot(
        groups: [WidgetSnapshot.Group],
        executionRunId: String? = nil,
        executionRuns: [WidgetSnapshot.ExecutionRun]? = nil,
        upcomingAlarms: [WidgetSnapshotAlarm]? = nil,
        occurrences: [String: WidgetSnapshot.OccurrenceSeries]? = nil
    ) -> WidgetSnapshot {
        WidgetSnapshot(
            version: 1,
            generatedAt: baseDate,
            upcomingAlarms: upcomingAlarms,
            occurrences: occurrences,
            executionRunId: executionRunId,
            executionRuns: executionRuns,
            groups: groups)
    }

    static func series(
        currentExpiresAt: TimeInterval,
        futureOccurrences: [WidgetSnapshot.Occurrence] = []
    ) -> WidgetSnapshot.OccurrenceSeries {
        WidgetSnapshot.OccurrenceSeries(
            currentExpiresAt: baseDate.addingTimeInterval(currentExpiresAt),
            futureOccurrences: futureOccurrences)
    }

    static func time(_ offset: TimeInterval) -> Date {
        baseDate.addingTimeInterval(offset)
    }
}
