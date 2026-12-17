import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Home/lock-screen widget rendering the same plan card as the execution
/// Live Activity. The JS app pushes a resolved snapshot to the App Group;
/// the timeline is built entirely from baked block and occurrence-rollover
/// times, and `reloadAllTimelines` is requested whenever the app pushes a
/// fresh snapshot.
struct BlockEntry: TimelineEntry {
    let date: Date
    let group: WidgetSnapshot.Group?
    let current: WidgetSnapshot.Block?
    let next: WidgetSnapshot.Block?
    /// Owner-device run alarms for the executing group (nil otherwise).
    var upcomingAlarms: [WidgetSnapshotAlarm]? = nil
}

/// Blocks for the baked occurrence inference selects at `date`. Executing
/// groups and older snapshots carry only `blocks`; non-executing groups can
/// roll through the ordered future occurrences without any app-side refresh.
private func occurrenceBlocks(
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

/// Flattened (group, block) view of the snapshot's busiest stack. When
/// several plans are enabled we surface the one whose stack owns `date`,
/// preferring the executing group.
private func resolveEntry(
    _ snapshot: WidgetSnapshot?, at date: Date
) -> BlockEntry {
    guard let snapshot else {
        return BlockEntry(date: date, group: nil, current: nil, next: nil)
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
        // Entries at every block and occurrence-rollover boundary across all
        // groups for the next 24h.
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
        let horizon = now.addingTimeInterval(24 * 3600)
        let entries = dates
            .filter { $0 <= horizon }
            .sorted()
            .map { resolveEntry(snapshot, at: $0) }
        // Wake again at the next boundary so the widget rolls onto the next
        // block or inferred occurrence without needing the app open.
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
                .init(id: "c", title: "Focus time",
                      startAt: now.addingTimeInterval(75 * 60),
                      endAt: now.addingTimeInterval(135 * 60),
                      kind: "normal", done: false),
                .init(id: "d", title: "Lunch",
                      startAt: now.addingTimeInterval(135 * 60),
                      endAt: now.addingTimeInterval(180 * 60),
                      kind: "normal", done: false),
                .init(id: "e", title: "Planning review",
                      startAt: now.addingTimeInterval(180 * 60),
                      endAt: now.addingTimeInterval(225 * 60),
                      kind: "normal", done: false),
            ])
        return BlockEntry(date: now, group: group,
                          current: group.blocks[0], next: group.blocks[1])
    }
}

private func blockColor(_ hex: String) -> Color {
    Color(hex: hex) ?? Color(red: 0.06, green: 0.43, blue: 0.34)
}

private struct HomeWidgetHeader: View {
    let surface: PlanSurface

    var body: some View {
        HStack {
            Circle()
                .fill(accent(surface))
                .frame(width: 8, height: 8)
            Text(surface.groupName)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
            Spacer()
            if surface.isStale {
                Text("Out of date")
                    .font(.callout.weight(.bold))
                    .foregroundStyle(.orange)
            }
        }
    }
}

private struct HomeFocusStatus: View {
    let surface: PlanSurface

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let current = currentBlock(surface) {
                Text("Now")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                Text(current.title)
                    .font(.title3.weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                Text("until \(current.endAt.formatted(date: .omitted, time: .shortened))")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            } else if let next = nextBlock(surface) {
                Text("Up next")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                Text(next.title)
                    .font(.title3.weight(.semibold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(next.startAt.formatted(date: .omitted, time: .shortened))
                    Text("·")
                    Text(timerInterval: Date()...next.startAt)
                }
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
            } else if let summary = planSummary(surface) {
                Text("Plan complete")
                    .font(.title3.weight(.semibold))
                Text(summary)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
            } else {
                Text("Nothing scheduled")
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
    }
}

private struct HomeAgendaRows: View {
    let surface: PlanSurface
    /// Total row count, including the previous-block row when present.
    let rowLimit: Int

    var body: some View {
        let previous = previousBlock(surface)
        let upcomingLimit = max(0, rowLimit - (previous == nil ? 0 : 1))
        let upcoming = Array(upcomingBlocks(surface).prefix(upcomingLimit))
        VStack(alignment: .leading, spacing: 5) {
            if let previous {
                AgendaRow(
                    title: previous.title,
                    time: previous.startAt.formatted(date: .omitted, time: .shortened),
                    timeWidth: 62,
                    titleFont: .body)
            }
            ForEach(upcoming, id: \.id) { block in
                AgendaRow(
                    title: block.title,
                    time: block.startAt.formatted(date: .omitted, time: .shortened),
                    timeWidth: 62,
                    titleFont: .body)
            }
            if previous == nil && upcoming.isEmpty {
                Text("No upcoming blocks")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// Roomier home-screen presentation for large and extra-large widgets: a
/// bigger current-block focus plus as much of the coming agenda as fits.
private struct LargeHomePlanView: View {
    let surface: PlanSurface
    let wide: Bool

    var body: some View {
        GeometryReader { geo in
            VStack(alignment: .leading, spacing: wide ? 14 : 12) {
                HomeWidgetHeader(surface: surface)
                if wide {
                    wideLayout(rowLimit: wideRowLimit(forHeight: geo.size.height))
                } else {
                    tallLayout(rowLimit: tallRowLimit(forHeight: geo.size.height))
                }
                Spacer(minLength: 0)
                PlanBar(surface: surface)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private func tallLayout(rowLimit: Int) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 16) {
                BlockRing(surface: surface, diameter: 108, showsTimer: true)
                HomeFocusStatus(surface: surface)
                Spacer(minLength: 0)
            }
            HomeAgendaRows(surface: surface, rowLimit: rowLimit)
        }
    }

    private func wideLayout(rowLimit: Int) -> some View {
        HStack(alignment: .top, spacing: 28) {
            HStack(alignment: .center, spacing: 18) {
                BlockRing(surface: surface, diameter: 122, showsTimer: true)
                HomeFocusStatus(surface: surface)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HomeAgendaRows(surface: surface, rowLimit: rowLimit)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Reserve the fixed focus/header/bar area, then spend the rest of the
    /// widget's height on 24pt agenda rows instead of clipping a hard-coded
    /// count.
    private func tallRowLimit(forHeight height: CGFloat) -> Int {
        max(2, min(8, Int((height - 184) / 24)))
    }

    /// In the wide layout the agenda column owns most of the height; the
    /// current-block focus is only 122pt tall and fits even on compact iPads.
    private func wideRowLimit(forHeight height: CGFloat) -> Int {
        max(3, min(12, Int((height - 68) / 24)))
    }
}

private struct HomePlanView: View {
    let surface: PlanSurface
    let family: WidgetFamily

    var body: some View {
        switch family {
        case .systemSmall:
            LockScreenView(surface: surface, compact: true)
        case .systemLarge:
            LargeHomePlanView(surface: surface, wide: false)
        case .systemExtraLarge:
            LargeHomePlanView(surface: surface, wide: true)
        default:
            LockScreenView(surface: surface)
        }
    }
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
            HomePlanView(surface: surface, family: family)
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
        .description("See your current block and upcoming agenda.")
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge, .systemExtraLarge,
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
