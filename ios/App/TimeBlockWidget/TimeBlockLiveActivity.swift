import ActivityKit
import SwiftUI
import WidgetKit

private typealias LAContext = ActivityViewContext<TimeBlockActivityAttributes>

private func currentBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt <= now && $0.endAt > now }
}

private func nextBlock(_ state: TimeBlockActivityAttributes.ContentState)
    -> WidgetSnapshot.Block?
{
    let now = Date()
    return state.group.blocks.first { $0.startAt > now }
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
                Button(intent: SkipBlockIntent(
                    groupId: context.state.group.id, taskId: current.id)) {
                    Label("Skip", systemImage: "forward.fill")
                        .frame(maxWidth: .infinity)
                }
            }
            Button(intent: DelayBlockIntent(groupId: context.state.group.id)) {
                Label("Delay 10m", systemImage: "clock.badge.plus")
                    .frame(maxWidth: .infinity)
            }
        }
        .buttonStyle(.bordered)
        .tint(accent(context))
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
                )
                .tint(accent(context))
            } else if let next = nextBlock(context.state) {
                Text("Next: \(next.title)")
                    .font(.headline).lineLimit(1)
                Text(next.startAt.formatted(date: .omitted, time: .shortened))
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Text("Plan complete").font(.headline)
            }
            ActionRow(context: context)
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
                    if let current = currentBlock(context.state) {
                        Text(current.endAt, style: .timer)
                            .font(.caption.monospacedDigit())
                            .multilineTextAlignment(.trailing)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    if let current = currentBlock(context.state) {
                        Text(current.title).font(.headline).lineLimit(1)
                    } else {
                        Text("Between blocks").font(.subheadline)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    ActionRow(context: context)
                }
            } compactLeading: {
                Image(systemName: "timer")
            } compactTrailing: {
                if let current = currentBlock(context.state) {
                    Text(current.endAt, style: .timer)
                        .font(.caption2.monospacedDigit())
                        .frame(maxWidth: 44)
                }
            } minimal: {
                Image(systemName: "timer")
            }
        }
    }
}
