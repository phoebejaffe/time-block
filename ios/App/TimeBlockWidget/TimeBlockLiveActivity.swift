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

private struct ActionRow: View {
    let context: LAContext

    var body: some View {
        HStack(spacing: 12) {
            if let current = currentBlock(context.state) {
                Button(intent: MarkDoneIntent(
                    groupId: context.state.group.id, taskId: current.id)) {
                    Label("Done", systemImage: "checkmark.circle.fill")
                }
                .tint(accent(context))
            }
            Button(intent: DelayBlockIntent(groupId: context.state.group.id)) {
                Label("I'm Delayed", systemImage: "clock.badge.exclamationmark")
            }
            .tint(.secondary)
        }
        .buttonStyle(.bordered)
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
                // iOS gives no stroke-width control on the circular style —
                // scale it up and clip to the frame circle for a thicker rim.
                .scaleEffect(1.5)
                pieTimer(current.endAt)
            }
            .frame(width: 74, height: 74)
            .clipShape(Circle())
            .offset(x: 6)
        } else if let next = nextBlock(context.state) {
            ZStack {
                Circle().stroke(Color.secondary.opacity(0.35), lineWidth: 7.5)
                pieTimer(next.startAt)
            }
            .frame(width: 74, height: 74)
            .offset(x: 6)
        }
    }

    private func pieTimer(_ date: Date) -> some View {
        Text(date, style: .timer)
            .font(.callout.monospacedDigit().weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .shadow(color: .black.opacity(0.7), radius: 2)
    }
}

private struct LockScreenView: View {
    let context: LAContext

    var body: some View {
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
                        Spacer()
                    }
                    if let current = currentBlock(context.state) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(current.title).font(.headline).lineLimit(1)
                            Spacer()
                            Text(current.endAt, style: .timer)
                                .font(.title3.monospacedDigit())
                        }
                    } else if let next = nextBlock(context.state) {
                        HStack(alignment: .firstTextBaseline) {
                            Text("Next: \(next.title)").font(.headline).lineLimit(1)
                            Spacer()
                            Text(next.startAt, style: .timer)
                                .font(.title3.monospacedDigit())
                        }
                    } else {
                        Text("Plan complete").font(.headline)
                    }
                    ActionRow(context: context)
                }
                Spacer()
                BlockPie(context: context)
            }
            if let interval = planInterval(context.state) {
                ProgressView(timerInterval: interval, countsDown: false) {
                    EmptyView()
                } currentValueLabel: {
                    EmptyView()
                }
                .tint(.secondary)
            }
        }
        .padding()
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
                    Label(context.attributes.groupName, systemImage: "timer")
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if let date = currentBlock(context.state)?.endAt
                        ?? nextBlock(context.state)?.startAt {
                        Text(date, style: .timer)
                            .font(.caption.monospacedDigit())
                            .multilineTextAlignment(.trailing)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    if let current = currentBlock(context.state) {
                        Text(current.title).font(.headline).lineLimit(1)
                    } else if let next = nextBlock(context.state) {
                        Text("Next: \(next.title)").font(.subheadline).lineLimit(1)
                    } else {
                        Text("Plan complete").font(.subheadline)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ActionRow(context: context)
                }
            } compactLeading: {
                Image(systemName: "timer")
            } compactTrailing: {
                if let date = currentBlock(context.state)?.endAt
                    ?? nextBlock(context.state)?.startAt {
                    Text(date, style: .timer)
                        .font(.caption2.monospacedDigit())
                        .frame(maxWidth: 44)
                }
            } minimal: {
                Image(systemName: "timer")
            }
        }
    }
}
