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

private func accent(_ context: LAContext) -> Color {
    Color(hex: context.attributes.groupColor) ?? .green
}

/// Mini-agenda row for an upcoming block: "Out the door  11:35 AM". The
/// time keeps layout priority so a long title ellipsizes instead.
private struct AgendaRow: View {
    let title: String
    let time: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Text(time)
                .font(.caption.monospacedDigit())
                .foregroundStyle(.secondary)
                .layoutPriority(1)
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

/// Clock-style fill of the current block's elapsed time (right column), with
/// the countdown rendered inside the ring. `ProgressView(timerInterval:)` is
/// the only Live Activity primitive that animates on its own — that's what
/// drives the rotational fill. Between blocks the ring stays empty and the
/// text counts down to the next block's start.
private struct BlockPie: View {
    let context: LAContext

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
                // timerInterval text clamps at 0:00 — unlike .timer, it never
                // counts UP past the boundary when the view can't re-render.
                pieTimer(current.startAt...current.endAt)
            }
            .frame(width: 74, height: 74)
            .offset(x: 6)
        } else if let next = nextBlock(context.state) {
            ZStack {
                Circle().stroke(Color.secondary.opacity(0.35), lineWidth: 5)
                pieTimer(Date()...next.startAt)
            }
            .frame(width: 74, height: 74)
            .offset(x: 6)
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

/// Re-render the wrapped content periodically — Live Activity views only
/// re-evaluate Date()-driven logic on a tick or an update push, and the
/// .explicit boundary schedule proved unreliable on-device.
private struct BoundaryTick<Content: View>: View {
    let state: TimeBlockActivityAttributes.ContentState
    @ViewBuilder let content: () -> Content

    var body: some View {
        TimelineView(.periodic(from: Date(), by: 15)) { _ in
            let _ = WidgetSnapshotStore.diag("LA periodic tick")
            content()
        }
    }
}

private struct LockScreenView: View {
    let context: LAContext

    var body: some View {
        // Diag: each render pass logs which block currentBlock resolved —
        // distinguishes "no frames produced" from "frames with stale data".
        let _ = WidgetSnapshotStore.diag(
            "LA render cur=\(currentBlock(context.state)?.title ?? "-") "
                + "nxt=\(nextBlock(context.state)?.title ?? "-")")
        return BoundaryTick(state: context.state) {
            VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Circle()
                            .fill(accent(context))
                            .frame(width: 8, height: 8)
                        Text(context.attributes.groupName)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        // Diagnostic: the last-applied update's timestamp.
                        // Advances only if update pushes produce new frames.
                        Text(context.state.startedAt.formatted(
                            date: .omitted, time: .shortened))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                        Spacer()
                    }
                    if let current = currentBlock(context.state) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(current.title).font(.title3).lineLimit(1)
                            Spacer()
                            HStack(alignment: .firstTextBaseline, spacing: 3) {
                                Text(timerInterval: current.startAt...current.endAt)
                                    .font(.title3.monospacedDigit())
                                Text("left")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                            }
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
                    ForEach(upcomingBlocks(context.state), id: \.id) { block in
                        AgendaRow(
                            title: block.title,
                            time: block.startAt.formatted(
                                date: .omitted, time: .shortened))
                    }
                    if currentBlock(context.state) == nil
                        && upcomingBlocks(context.state).isEmpty {
                        Text("Plan complete").font(.headline)
                    }
                }
                Spacer()
                BlockPie(context: context)
            }
            PlanBar(state: context.state)
            }
            .padding()
            .activityBackgroundTint(.black.opacity(0.75))
        }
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
                    Label(context.attributes.groupName, systemImage: "timer")
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    BoundaryTick(state: context.state) {
                        if let date = currentBlock(context.state)?.endAt
                            ?? nextBlock(context.state)?.startAt {
                            Text(date, style: .timer)
                                .font(.caption.monospacedDigit())
                                .multilineTextAlignment(.trailing)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    BoundaryTick(state: context.state) {
                        if let current = currentBlock(context.state) {
                            Text(current.title).font(.headline).lineLimit(1)
                        } else if let next = nextBlock(context.state) {
                            Text("Next: \(next.title)").font(.subheadline).lineLimit(1)
                        } else {
                            Text("Plan complete").font(.subheadline)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    BoundaryTick(state: context.state) {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(upcomingBlocks(context.state), id: \.id) { block in
                            HStack(spacing: 6) {
                                Text(block.title).lineLimit(1)
                                Text(
                                    block.startAt.formatted(
                                        date: .omitted, time: .shortened))
                                    .monospacedDigit()
                                    .layoutPriority(1)
                                Spacer(minLength: 0)
                            }
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        }
                    }
                    }
                }
            } compactLeading: {
                Image(systemName: "timer")
            } compactTrailing: {
                BoundaryTick(state: context.state) {
                    if let date = currentBlock(context.state)?.endAt
                        ?? nextBlock(context.state)?.startAt {
                        Text(date, style: .timer)
                            .font(.caption2.monospacedDigit())
                            .frame(maxWidth: 44)
                    }
                }
            } minimal: {
                Image(systemName: "timer")
            }
        }
    }
}
