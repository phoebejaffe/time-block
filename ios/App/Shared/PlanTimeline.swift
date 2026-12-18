import Foundation

/// Flattened (group, block) view of the snapshot's busiest stack, without
/// any WidgetKit types so the selection rules can be shared and tested.
struct PlanTimelineSelection {
    var group: WidgetSnapshot.Group?
    var current: WidgetSnapshot.Block?
    var next: WidgetSnapshot.Block?
    /// Owner-device run alarms for the executing group (nil otherwise).
    var upcomingAlarms: [WidgetSnapshotAlarm]?
}

/// Date-driven plan selection and rollover rules shared by the home-screen
/// widget and Live Activity. Everything here is pure: the JS app bakes
/// absolute block/occurrence times into the snapshot, and these helpers only
/// compare those times with the instant being rendered.
enum PlanTimeline {
    /// Blocks for the baked occurrence inference selects at `date`. Executing
    /// groups and older snapshots carry only `blocks`; non-executing groups can
    /// roll through the ordered future occurrences without any app-side refresh.
    static func occurrenceBlocks(
        for group: WidgetSnapshot.Group,
        series: WidgetSnapshot.OccurrenceSeries?,
        at date: Date
    ) -> [WidgetSnapshot.Block] {
        guard let series else { return group.blocks }
        if date < series.currentExpiresAt { return group.blocks }
        for occurrence in series.futureOccurrences {
            if date < occurrence.expiresAt { return occurrence.blocks }
        }
        return []
    }

    static func currentBlock(
        in blocks: [WidgetSnapshot.Block], at date: Date
    ) -> WidgetSnapshot.Block? {
        blocks.first { $0.startAt <= date && $0.endAt > date && !$0.done }
    }

    static func nextBlock(
        in blocks: [WidgetSnapshot.Block], at date: Date
    ) -> WidgetSnapshot.Block? {
        blocks.first { $0.startAt > date && !$0.done }
    }

    static func upcomingBlocks(
        in blocks: [WidgetSnapshot.Block], at date: Date
    ) -> [WidgetSnapshot.Block] {
        blocks.filter { $0.startAt > date && !$0.done }
    }

    static func previousBlock(
        in blocks: [WidgetSnapshot.Block], at date: Date
    ) -> WidgetSnapshot.Block? {
        guard let current = currentBlock(in: blocks, at: date),
              let index = blocks.firstIndex(where: { $0.id == current.id }),
              index > 0
        else { return nil }
        return blocks[index - 1]
    }

    /// Whole-plan span (first block start → last block end) for the bottom
    /// progress bar.
    static func planInterval(
        in blocks: [WidgetSnapshot.Block]
    ) -> ClosedRange<Date>? {
        guard let start = blocks.first?.startAt,
              let end = blocks.last?.endAt, start < end
        else { return nil }
        return start...end
    }

    /// Flattened (group, block) view of the snapshot's busiest stack. When
    /// several plans are enabled we surface the one whose stack owns `date`,
    /// preferring the executing group.
    static func resolve(
        _ snapshot: WidgetSnapshot?, at date: Date
    ) -> PlanTimelineSelection {
        guard let snapshot else {
            return PlanTimelineSelection(
                group: nil, current: nil, next: nil, upcomingAlarms: nil)
        }
        let groups = snapshot.groups.map { original -> WidgetSnapshot.Group in
            var group = original
            group.blocks = occurrenceBlocks(
                for: original,
                series: snapshot.occurrences?[original.id],
                at: date)
            return group
        }
        let group =
            groups.first(where: { $0.executing })
            ?? groups.first(where: { g in
                g.blocks.contains { $0.startAt <= date && $0.endAt > date }
            })
            ?? groups.max(by: {
                ($0.blocks.last?.endAt ?? .distantPast) < ($1.blocks.last?.endAt ?? .distantPast)
            })
        guard let group else {
            return PlanTimelineSelection(
                group: nil, current: nil, next: nil, upcomingAlarms: nil)
        }
        return PlanTimelineSelection(
            group: group,
            current: currentBlock(in: group.blocks, at: date),
            next: nextBlock(in: group.blocks, at: date),
            upcomingAlarms: group.executing ? snapshot.upcomingAlarms : nil)
    }

    /// Entries at every block and occurrence-rollover boundary across all
    /// groups. The result always includes `now`; callers decide how far into
    /// the future they materialize WidgetKit entries.
    static func boundaryDates(
        in snapshot: WidgetSnapshot?, now: Date
    ) -> Set<Date> {
        var dates: Set<Date> = [now]
        for group in snapshot?.groups ?? [] {
            let series = snapshot?.occurrences?[group.id]
            if let currentExpiresAt = series?.currentExpiresAt,
               currentExpiresAt > now {
                dates.insert(currentExpiresAt)
            }
            for block in group.blocks {
                if block.startAt > now { dates.insert(block.startAt) }
                if block.endAt > now { dates.insert(block.endAt) }
            }
            for occurrence in series?.futureOccurrences ?? [] {
                if occurrence.expiresAt > now { dates.insert(occurrence.expiresAt) }
                for block in occurrence.blocks {
                    if block.startAt > now { dates.insert(block.startAt) }
                    if block.endAt > now { dates.insert(block.endAt) }
                }
            }
        }
        return dates
    }
}
