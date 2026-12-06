import ActivityKit
import SwiftUI
import WidgetKit

/// "1h 5m"-style countdown format. Live-updating text in a Live Activity
/// must use a system/Foundation format style — a custom one fails to decode
/// in the render server and the text silently redacts.
extension FormatStyle where Self == Date.ComponentsFormatStyle {
    static var hoursMinutesNarrow: Date.ComponentsFormatStyle {
        .components(style: .narrow, fields: [.hour, .minute])
    }
}

private typealias LAContext = ActivityViewContext<TimeBlockActivityAttributes>

private func currentBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt <= now && $0.endAt > now && !$0.done }
}

private func nextBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt > now && !$0.done }
}


private func nextUpcomingAlarm(_ state: TimeBlockActivityAttributes.ContentState)
    -> TimeBlockActivityAttributes.UpcomingAlarm?
{
    let now = Date()
    return state.upcomingAlarms?
        .filter { $0.fireAt > now }
        .sorted { $0.fireAt < $1.fireAt }
        .first
}

private func upcomingBlocks(_ state: TimeBlockActivityAttributes.ContentState)
    -> [WidgetSnapshot.Block]
{
    let now = Date()
    return Array(state.group.blocks.filter { $0.startAt > now && !$0.done }.prefix(2))
}

private func previousBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    guard let current = currentBlock(state),
          let index = state.group.blocks.firstIndex(where: { $0.id == current.id }),
          index > 0
    else { return nil }
    return state.group.blocks[index - 1]
}

/// Whole-plan span (first block start → last block end) for the bottom
/// progress bar.
private func planInterval(_ state: TimeBlockActivityAttributes.ContentState)
    -> ClosedRange<Date>?
{
    guard let start = state.group.blocks.first?.startAt,
          let end = state.group.blocks.last?.endAt, start < end
    else { return nil }
    return start...end
}

private func planSummary(_ state: TimeBlockActivityAttributes.ContentState) -> String? {
    guard let interval = planInterval(state) else { return nil }
    let start = interval.lowerBound.formatted(date: .omitted, time: .shortened)
    let end = interval.upperBound.formatted(date: .omitted, time: .shortened)
    return "Plan started at \(start) and ended at \(end)"
}

private func accent(_ context: LAContext) -> Color {
    Color(hex: context.attributes.groupColor) ?? .green
}

/// Compact red-accented row for the next armed run alarm.
private struct UpcomingAlarmRow: View {
    let alarm: TimeBlockActivityAttributes.UpcomingAlarm
    var prominent: Bool = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: "bell.fill")
                .font(.caption2)
                .foregroundStyle(.red.opacity(0.85))
                .frame(width: 12, alignment: .leading)
            Text(alarm.fireAt.formatted(date: .omitted, time: .shortened))
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Text(alarm.blockTitle)
                .font(prominent ? .subheadline.weight(.medium) : .caption)
                .foregroundStyle(prominent ? .primary : .secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

/// Mini-agenda row for a non-current block: "11:35 AM  Out the door".
/// The fixed-width time column keeps block titles aligned.
private struct AgendaRow: View {
    let title: String
    let time: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(time)
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(width: 56, alignment: .leading)
                .lineLimit(1)
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

private struct PlanBarSegment: Identifiable {
    let id: String
    let interval: ClosedRange<Date>
    let startFraction: CGFloat
    let widthFraction: CGFloat
    let compressed: Bool
}

/// Rectangular fill driven by a system `ProgressView`; clipping the row of
/// fills into one capsule avoids rounded seams at block boundaries.
private struct SegmentFillProgressStyle: ProgressViewStyle {
    func makeBody(configuration: Configuration) -> some View {
        GeometryReader { geo in
            Rectangle()
                .fill(.secondary)
                .frame(
                    width: geo.size.width * CGFloat(configuration.fractionCompleted ?? 0),
                    height: geo.size.height)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Zigzag compression mark, drawn as a dark interruption with a light center.
private struct CompressionBreakShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.width * 0.75, y: 0))
        path.addLine(to: CGPoint(x: rect.width * 0.25, y: rect.height * 0.34))
        path.addLine(to: CGPoint(x: rect.width * 0.75, y: rect.height * 0.67))
        path.addLine(to: CGPoint(x: rect.width * 0.25, y: rect.height))
        return path
    }
}

private struct CompressionBreakMark: View {
    var body: some View {
        ZStack {
            CompressionBreakShape()
                .stroke(
                    Color.black.opacity(0.95),
                    style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
            CompressionBreakShape()
                .stroke(
                    Color.white.opacity(0.7),
                    style: StrokeStyle(lineWidth: 1.2, lineCap: .round, lineJoin: .round))
        }
        .frame(width: 8, height: 11)
    }
}

/// Whole-plan progress bar with tick marks at each block boundary. Blocks
/// longer than 45 minutes are allotted a fixed 45-minute visual duration and
/// carry a compression mark, so an overnight block cannot dominate the bar.
private struct PlanBar: View {
    let state: TimeBlockActivityAttributes.ContentState
    private let barHeight: CGFloat = 5

    var body: some View {
        let segments = segmentLayouts(state)
        if !segments.isEmpty {
            GeometryReader { geo in
                ZStack {
                    Capsule()
                        .fill(.white.opacity(0.14))
                        .frame(width: geo.size.width, height: barHeight)
                        .position(x: geo.size.width / 2, y: geo.size.height / 2)
                    HStack(spacing: 0) {
                        ForEach(segments) { segment in
                            ProgressView(timerInterval: segment.interval, countsDown: false) {
                                EmptyView()
                            } currentValueLabel: {
                                EmptyView()
                            }
                            .progressViewStyle(SegmentFillProgressStyle())
                            .frame(
                                width: geo.size.width * segment.widthFraction,
                                height: barHeight)
                        }
                    }
                    .frame(width: geo.size.width, height: barHeight)
                    .clipShape(Capsule())
                    .position(x: geo.size.width / 2, y: geo.size.height / 2)
                    ForEach(segments.filter(\.compressed)) { segment in
                        CompressionBreakMark()
                            .position(
                                x: geo.size.width
                                    * (segment.startFraction + segment.widthFraction / 2),
                                y: geo.size.height / 2)
                    }
                    ForEach(tickFractions(state), id: \.self) { f in
                        Rectangle()
                            .fill(.black.opacity(0.85))
                            .frame(width: 1.5, height: 9)
                            .position(x: geo.size.width * f, y: geo.size.height / 2)
                    }
                }
            }
            .frame(height: 10)
        }
    }

    private func visualDuration(of block: WidgetSnapshot.Block) -> TimeInterval {
        let duration = block.endAt.timeIntervalSince(block.startAt)
        return duration > 45 * 60 ? 45 * 60 : duration
    }

    private func segmentLayouts(_ state: TimeBlockActivityAttributes.ContentState)
        -> [PlanBarSegment]
    {
        let blocks = state.group.blocks.filter { $0.endAt > $0.startAt }
        let total = blocks.reduce(0) { $0 + visualDuration(of: $1) }
        guard total > 0 else { return [] }
        var cursor: CGFloat = 0
        return blocks.map { block in
            let width = CGFloat(visualDuration(of: block) / total)
            let segment = PlanBarSegment(
                id: block.id,
                interval: block.startAt...block.endAt,
                startFraction: cursor,
                widthFraction: width,
                compressed: block.endAt.timeIntervalSince(block.startAt) > 45 * 60)
            cursor += width
            return segment
        }
    }

    /// Block starts as fractions of the compressed visual span; the first/last
    /// edge (0/1) is dropped so only interior ticks render.
    private func tickFractions(_ state: TimeBlockActivityAttributes.ContentState)
        -> [CGFloat]
    {
        segmentLayouts(state).compactMap { segment in
            segment.startFraction > 0 && segment.startFraction < 1
                ? segment.startFraction
                : nil
        }
    }
}

/// Clock-style fill of the current block's elapsed time. `ProgressView(timerInterval:)`
/// is the only Live Activity primitive that animates on its own — that's what
/// drives the rotational fill. Between blocks the ring stays empty and the
/// optional text counts down to the next block's start.
private struct BlockRing: View {
    let context: LAContext
    let diameter: CGFloat
    let showsTimer: Bool

    var body: some View {
        if let current = currentBlock(context.state) {
            ZStack {
                ProgressView(
                    timerInterval: current.startAt...current.endAt,
                    countsDown: false
                ) {
                    EmptyView()
                } currentValueLabel: {
                    EmptyView()
                }
                .progressViewStyle(.circular)
                .tint(accent(context))
                if showsTimer {
                    // timerInterval text clamps at 0:00 — unlike .timer, it never
                    // counts UP past the boundary when the view can't re-render.
                    pieTimer(current.startAt...current.endAt)
                }
            }
            .frame(width: diameter, height: diameter)
        } else if let next = nextBlock(context.state) {
            ZStack {
                Circle().stroke(
                    Color.secondary.opacity(0.35),
                    lineWidth: max(2, diameter / 15))
                if showsTimer {
                    pieTimer(Date()...next.startAt)
                }
            }
            .frame(width: diameter, height: diameter)
        }
    }

    private func pieTimer(_ interval: ClosedRange<Date>) -> some View {
        Text(timerInterval: interval)
            .font(.callout.monospacedDigit().weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .shadow(color: .black.opacity(0.7), radius: 2)
    }
}

/// Lock-screen-sized ring, nudged right to balance the agenda column.
private struct BlockPie: View {
    let context: LAContext

    var body: some View {
        BlockRing(context: context, diameter: 74, showsTimer: true)
            .offset(x: 2)
    }
}

private struct IslandBlockRow: View {
    let marker: String
    let title: String
    let prominent: Bool

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(marker)
                .font(.caption2.monospacedDigit().weight(.bold))
                .foregroundStyle(.secondary)
                .frame(width: 50, alignment: .leading)
                .lineLimit(1)
            Text(title)
                .font(prominent ? .subheadline.weight(.semibold) : .caption.weight(.medium))
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

/// Current and next blocks for the expanded island's left column.
private struct IslandBlockRows: View {
    let state: TimeBlockActivityAttributes.ContentState

    var body: some View {
        let current = currentBlock(state)
        let upcoming = upcomingBlocks(state)
        VStack(alignment: .leading, spacing: 4) {
            if let current {
                IslandBlockRow(marker: "NOW", title: current.title, prominent: true)
            }
            ForEach(upcoming, id: \.id) { block in
                IslandBlockRow(
                    marker: block.startAt.formatted(date: .omitted, time: .shortened),
                    title: block.title,
                    prominent: current == nil && block.id == upcoming.first?.id)
            }
            if current == nil && upcoming.isEmpty, let summary = planSummary(state) {
                Text(summary)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
        }
    }
}

private struct LockScreenView: View {
    let context: LAContext

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Circle()
                            .fill(accent(context))
                            .frame(width: 8, height: 8)
                        Text(context.attributes.groupName)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        Spacer()
                        if context.isStale {
                            Text("Out of date")
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let previous = previousBlock(context.state) {
                        AgendaRow(
                            title: previous.title,
                            time: previous.startAt.formatted(
                                date: .omitted, time: .shortened))
                    }
                    if let current = currentBlock(context.state) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(current.startAt.formatted(date: .omitted, time: .shortened))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .frame(width: 56, alignment: .leading)
                                .lineLimit(1)
                            Text(current.title).font(.title3).lineLimit(1)
                            Spacer()
                        }
                    } else if let next = nextBlock(context.state) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text("Plan starts in")
                                .font(.title3).lineLimit(1)
                            Text(timerInterval: Date()...next.startAt)
                                .font(.title3.monospacedDigit())
                            Spacer()
                        }
                    }
                    if let alarm = nextUpcomingAlarm(context.state) {
                        UpcomingAlarmRow(alarm: alarm, prominent: true)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(upcomingBlocks(context.state), id: \.id) { block in
                            AgendaRow(
                                title: block.title,
                                time: block.startAt.formatted(
                                    date: .omitted, time: .shortened))
                        }
                    }
                    if currentBlock(context.state) == nil
                        && upcomingBlocks(context.state).isEmpty,
                       let summary = planSummary(context.state) {
                        Text(summary)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                }
                Spacer()
                BlockPie(context: context)
            }
            PlanBar(state: context.state)
        }
        .padding(14)
        .activityBackgroundTint(.black.opacity(0.75))
    }
}

/// Execution Live Activity. Content state carries the whole baked group, so
/// the current block and the countdown come from `Date()` vs. block times —
/// the app only pushes an update when the schedule itself changes.
struct TimeBlockLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimeBlockActivityAttributes.self) { context in
            LockScreenView(context: context)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.attributes.groupName)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                            .padding(.top, 1)
                        if let alarm = nextUpcomingAlarm(context.state) {
                            UpcomingAlarmRow(alarm: alarm)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.bottom, priority: 1) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .center, spacing: 12) {
                            IslandBlockRows(state: context.state)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .offset(y: -6)
                            BlockRing(context: context, diameter: 64, showsTimer: true)
                                .offset(y: -8)
                        }
                        PlanBar(state: context.state)
                            .padding(.horizontal, 2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                if currentBlock(context.state) != nil || nextBlock(context.state) != nil {
                    BlockRing(context: context, diameter: 22, showsTimer: false)
                } else {
                    Image(systemName: "timer")
                }
            } compactTrailing: {
                if let current = currentBlock(context.state),
                   current.endAt.timeIntervalSince(current.startAt) >= 3600 {
                    Text(.dateRange(endingAt: current.endAt), format: .hoursMinutesNarrow)
                        .font(.caption2.monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .frame(width: 34, alignment: .trailing)
                } else if let date = currentBlock(context.state)?.endAt
                    ?? nextBlock(context.state)?.startAt {
                    Text(date, style: .timer)
                        .font(.caption2.monospacedDigit())
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(width: 34, alignment: .trailing)
                }
            } minimal: {
                Image(systemName: "timer")
            }
            .contentMargins([.leading, .trailing], 22, for: .expanded)
        }
    }
}
