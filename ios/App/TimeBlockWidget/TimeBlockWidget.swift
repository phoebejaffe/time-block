import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Home/lock-screen widget rendering the same plan card as the execution
/// Live Activity. The JS app pushes a resolved snapshot to the App Group;
/// the timeline is built entirely from baked block times — entries land on
/// block boundaries, and `reloadAllTimelines` is requested whenever the app
/// pushes a fresh snapshot.
struct BlockEntry: TimelineEntry {
    let date: Date
    let group: WidgetSnapshot.Group?
    let current: WidgetSnapshot.Block?
    let next: WidgetSnapshot.Block?
    /// Owner-device run alarms for the executing group (nil otherwise).
    var upcomingAlarms: [WidgetSnapshotAlarm]? = nil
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
    return BlockEntry(
        date: date, group: group, current: current, next: next,
        upcomingAlarms: group.executing ? snapshot.upcomingAlarms : nil)
}

struct TimeBlockProvider: TimelineProvider {
    func placeholder(in context: Context) -> BlockEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (BlockEntry) -> Void) {
        let snapshot = WidgetSnapshotStore.readSnapshot()
        completion(
            context.isPreview
                ? sampleEntry()
                : resolveEntry(snapshot, at: Date()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<BlockEntry>) -> Void) {
        let snapshot = WidgetSnapshotStore.readSnapshot()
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
        // Wake again at the next block boundary so the widget rolls onto
        // the next block without needing the app open.
        let nextBoundary = dates.filter { $0 > now }.min() ?? horizon
        completion(Timeline(entries: entries, policy: .after(nextBoundary)))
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

    /// The render model the shared card views draw from — same shape the
    /// Live Activity builds from its content state.
    private var surface: PlanSurface? {
        entry.group.map {
            PlanSurface(
                groupName: $0.name,
                groupColor: $0.color,
                group: $0,
                upcomingAlarms: entry.upcomingAlarms)
        }
    }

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
        HStack(spacing: 8) {
            if let surface {
                BlockRing(surface: surface, diameter: 34, showsTimer: false)
            }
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
            Spacer(minLength: 0)
        }
    }

    /// Same card the Live Activity draws on the lock screen, compacted for
    /// the small family.
    @ViewBuilder
    private var homeView: some View {
        if let surface {
            LockScreenView(surface: surface, compact: family == .systemSmall)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Circle()
                        .fill(blockColor(""))
                        .frame(width: 8, height: 8)
                    Text("Time Block")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                Text("No plan")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
        }
    }
}

/// Card background matching the Live Activity: dark tint in dark mode, the
/// default material in light mode.
private struct WidgetCardBackground: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if colorScheme == .dark {
            Color.black.opacity(0.75)
        } else {
            Rectangle().fill(.fill.tertiary)
        }
    }
}

struct TimeBlockWidget: Widget {
    let kind = "TimeBlockWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: TimeBlockProvider()) { entry in
            TimeBlockWidgetEntryView(entry: entry)
                .containerBackground(for: .widget) {
                    WidgetCardBackground()
                }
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
