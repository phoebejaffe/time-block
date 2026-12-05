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
                        .frame(maxWidth: .infinity)
                }
                .tint(accent(context))
            }
            Button(intent: DelayBlockIntent(groupId: context.state.group.id)) {
                Label("I Got Delayed", systemImage: "clock.badge.exclamationmark")
                    .frame(maxWidth: .infinity)
            }
            .tint(.secondary)
        }
        .buttonStyle(.bordered)
    }
}

private struct LockScreenView: View {
    let context: LAContext

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle()
                    .fill(accent(context))
                    .frame(width: 8, height: 8)
                Text(context.attributes.groupName).font(.caption.weight(.semibold))
                Spacer()
                Text("RUNNING").font(.caption2.weight(.bold)).foregroundStyle(.secondary)
            }
            if let current = currentBlock(context.state) {
                HStack(alignment: .firstTextBaseline) {
                    Text(current.title).font(.headline).lineLimit(1)
                    Spacer()
                    Text(current.endAt, style: .timer)
                        .font(.title3.monospacedDigit())
                }
                ProgressView(
                    timerInterval: current.startAt...current.endAt,
                    countsDown: false
                ) {
                    EmptyView()
                } currentValueLabel: {
                    // EmptyView suppresses the auto counting text —
                    // ProgressView(timerInterval:) renders one otherwise.
                    EmptyView()
                }
                .tint(accent(context))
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
