import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Current/next-block widget. The JS app pushes a resolved snapshot to the
/// App Group; the timeline is built entirely from baked block times — entries
/// land on block boundaries, and `reloadAllTimelines` is requested whenever
/// the app pushes a fresh snapshot.
struct BlockEntry: TimelineEntry {
    let date: Date
    let group: WidgetSnapshot.Group?
    let current: WidgetSnapshot.Block?
    let next: WidgetSnapshot.Block?

    var executing: Bool { group?.executing == true }
}

/// Flattened (group, block) view of the snapshot's busiest stack. When
/// several plans are enabled we surface the one whose stack owns `date`,
/// preferring the executing group.
private func resolveEntry(
    _ snapshot: WidgetSnapshot?, at date: Date
) -> BlockEntry {
    guard let snapshot else {
        return BlockEntry(date: date, group: nil, current: nil, next: nil)
    }
    let group =
        snapshot.groups.first(where: { $0.executing })
        ?? snapshot.groups.first(where: { g in
            g.blocks.contains { $0.startAt <= date && $0.endAt > date }
        })
        ?? snapshot.groups.max(by: {
            ($0.blocks.last?.endAt ?? .distantPast) < ($1.blocks.last?.endAt ?? .distantPast)
        })
    guard let group else {
        return BlockEntry(date: date, group: nil, current: nil, next: nil)
    }
    let current = group.blocks.first { $0.startAt <= date && $0.endAt > date && !$0.done }
    let next = group.blocks.first { $0.startAt > date && !$0.done }
    return BlockEntry(date: date, group: group, current: current, next: next)
}

struct TimeBlockProvider: TimelineProvider {
    func placeholder(in context: Context) -> BlockEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (BlockEntry) -> Void) {
        let snapshot = WidgetSnapshotStore.readSnapshot()
        if !context.isPreview {
            WidgetSnapshotStore.diag("widget getSnapshot")
            syncLiveActivities(snapshot)
        }
        completion(
            context.isPreview
                ? sampleEntry()
                : resolveEntry(snapshot, at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<BlockEntry>) -> Void) {
        let snapshot = WidgetSnapshotStore.readSnapshot()
        WidgetSnapshotStore.diag("widget getTimeline")
        syncLiveActivities(snapshot)
        let now = Date()
        var dates: Set<Date> = [now]
        // Entries at every block boundary across all groups for the next 24h.
        for group in snapshot?.groups ?? [] {
            for block in group.blocks {
                if block.startAt > now { dates.insert(block.startAt) }
                if block.endAt > now { dates.insert(block.endAt) }
            }
        }
        let horizon = now.addingTimeInterval(24 * 3600)
        let entries = dates
            .filter { $0 <= horizon }
            .sorted()
            .map { resolveEntry(snapshot, at: $0) }
        // Wake again at the next block boundary: the reload runs this
        // provider, which re-pushes the snapshot into any running Live
        // Activity — that's what advances the Activity's current block while
        // the app is dead (Live Activities have no local re-render schedule).
        let nextBoundary = dates.filter { $0 > now }.min() ?? horizon
        completion(Timeline(entries: entries, policy: .after(nextBoundary)))
    }

    /// Re-push the snapshot into running Live Activities so they advance
    /// blocks at each boundary wake — and end any lingering Activity when
    /// the snapshot no longer has an executing group (app quit mid-run).
    /// No-op when nothing is executing or no widget is installed (this
    /// provider only runs while a TimeBlock widget exists somewhere).
    private func syncLiveActivities(_ snapshot: WidgetSnapshot?) {
        #if canImport(ActivityKit)
        guard #available(iOS 16.2, *), let snapshot else { return }
        let state = snapshot.groups.first(where: { $0.executing }).map {
            TimeBlockActivityAttributes.ContentState(
                group: $0, startedAt: snapshot.generatedAt)
        }
        Task {
            let live = Activity<TimeBlockActivityAttributes>.activities
            WidgetSnapshotStore.diag(
                "widget syncLiveActivities: \(live.count) activities")
            for activity in live {
                if let state {
                    await activity.update(
                        ActivityContent(state: state, staleDate: nil, relevanceScore: 100))
                } else {
                    await activity.end(nil, dismissalPolicy: .immediate)
                }
            }
        }
        #endif
    }

    private func sampleEntry() -> BlockEntry {
        let now = Date()
        let group = WidgetSnapshot.Group(
            id: "sample", name: "Morning plan", color: "#0f6e56",
            executing: false,
            blocks: [
                .init(id: "a", title: "Write report",
                      startAt: now, endAt: now.addingTimeInterval(45 * 60),
                      kind: "normal", done: false),
                .init(id: "b", title: "Team standup",
                      startAt: now.addingTimeInterval(45 * 60),
                      endAt: now.addingTimeInterval(75 * 60),
                      kind: "normal", done: false),
            ])
        return BlockEntry(date: now, group: group,
                          current: group.blocks[0], next: group.blocks[1])
    }
}

private func blockColor(_ hex: String) -> Color {
    Color(hex: hex) ?? Color(red: 0.06, green: 0.43, blue: 0.34)
}

struct TimeBlockWidgetEntryView: View {
    @Environment(\.widgetFamily) var family
    let entry: BlockEntry

    var body: some View {
        switch family {
        case .accessoryInline:
            inlineView
        case .accessoryRectangular:
            rectangularView
        default:
            homeView
        }
    }

    private var inlineView: some View {
        Text(inlineText)
    }

    private var inlineText: String {
        if let current = entry.current {
            return "\(current.title) · ends \(current.endAt.formatted(date: .omitted, time: .shortened))"
        }
        if let next = entry.next {
            return "Next: \(next.title) \(next.startAt.formatted(date: .omitted, time: .shortened))"
        }
        return entry.group == nil ? "No plan" : "Plan complete"
    }

    private var rectangularView: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let current = entry.current {
                Text(current.title).font(.headline).lineLimit(1)
                Text("until \(current.endAt.formatted(date: .omitted, time: .shortened))")
                    .font(.caption).foregroundStyle(.secondary)
            } else if let next = entry.next {
                Text("Next: \(next.title)").font(.headline).lineLimit(1)
                Text(next.startAt.formatted(date: .omitted, time: .shortened))
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Text(entry.group?.name ?? "No plan").font(.headline)
                Text("Nothing scheduled").font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var homeView: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Circle().fill(blockColor(entry.group?.color ?? "")).frame(width: 8, height: 8)
                Text(entry.group?.name ?? "Time Block")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                if entry.executing {
                    Text("RUNNING").font(.caption2.weight(.bold))
                        .foregroundStyle(blockColor(entry.group?.color ?? ""))
                }
                Spacer()
            }
            if let current = entry.current {
                labeledTime("NOW") {
                    Text(current.endAt, style: .timer)
                }
                Text(current.title).font(.headline).lineLimit(1)
            } else {
                Text("No block in progress").font(.subheadline).foregroundStyle(.secondary)
            }
            if let next = entry.next {
                labeledTime("NEXT") {
                    Text(next.startAt.formatted(date: .omitted, time: .shortened))
                }
                Text(next.title).font(.subheadline).lineLimit(1)
            }
            Spacer(minLength: 0)
            if family == .systemMedium, let current = entry.current {
                HStack(spacing: 8) {
                    Button(intent: MarkDoneIntent(groupId: entry.group?.id ?? "", taskId: current.id)) {
                        Label("Done", systemImage: "checkmark.circle.fill")
                    }
                    Button(intent: DelayBlockIntent(groupId: entry.group?.id ?? "")) {
                        Label("Delay", systemImage: "clock.badge.plus")
                    }
                }
                .font(.caption.weight(.medium))
                .buttonStyle(.bordered)
                .tint(blockColor(entry.group?.color ?? ""))
            }
        }
    }

    /// "NOW  0:37" / "NEXT  11:35 AM" — label and time on one baseline, with a
    /// fixed-width label so the time columns line up between rows.
    private func labeledTime<V: View>(
        _ label: String, @ViewBuilder value: () -> V
    ) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(label)
                .font(.caption2.weight(.bold))
                .frame(minWidth: 30, alignment: .leading)
            value()
                .font(.caption.monospacedDigit())
        }
        .foregroundStyle(.secondary)
    }
}

struct TimeBlockWidget: Widget {
    let kind = "TimeBlockWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TimeBlockProvider()) { entry in
            TimeBlockWidgetEntryView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Current block")
        .description("See your current and next time block.")
        .supportedFamilies([
            .systemSmall, .systemMedium,
            .accessoryRectangular, .accessoryInline,
        ])
    }
}

extension Color {
    init?(hex: String) {
        var raw = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.hasPrefix("#") { raw.removeFirst() }
        guard raw.count == 6, let value = UInt32(raw, radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xff) / 255,
            green: Double((value >> 8) & 0xff) / 255,
            blue: Double(value & 0xff) / 255)
    }
}
