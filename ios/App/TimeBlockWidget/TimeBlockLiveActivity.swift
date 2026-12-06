import ActivityKit
import SwiftUI
import WidgetKit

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

/// Mini-agenda row for a non-current block: "11:35 AM  Out the door".
/// The fixed-width time column keeps block titles aligned.
private struct AgendaRow: View {
    let title: String
    let time: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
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

/// Whole-plan progress bar with tick marks at each block boundary.
private struct PlanBar: View {
    let state: TimeBlockActivityAttributes.ContentState

    var body: some View {
        if let interval = planInterval(state) {
            GeometryReader { geo in
                ZStack {
                    ProgressView(timerInterval: interval, countsDown: false) {
                        EmptyView()
                    } currentValueLabel: {
                        EmptyView()
                    }
                    .tint(.secondary)
                    ForEach(tickFractions(state), id: \.self) { f in
                        Rectangle()
                            .fill(.white.opacity(0.55))
                            .frame(width: 1.5, height: 9)
                            .position(x: geo.size.width * f, y: geo.size.height / 2)
                    }
                }
            }
            .frame(height: 10)
        }
    }

    /// Block starts as fractions of the plan span; the first/last edge (0/1)
    /// is dropped so only interior ticks render.
    private func tickFractions(_ state: TimeBlockActivityAttributes.ContentState)
        -> [CGFloat]
    {
        guard let interval = planInterval(state) else { return [] }
        let total = interval.upperBound.timeIntervalSince(interval.lowerBound)
        return state.group.blocks.compactMap { block in
            let f = block.startAt.timeIntervalSince(interval.lowerBound) / total
            return f > 0 && f < 1 ? f : nil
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
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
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
                    Text(context.attributes.groupName)
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                        .padding(.top, 1)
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
                if let date = currentBlock(context.state)?.endAt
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
