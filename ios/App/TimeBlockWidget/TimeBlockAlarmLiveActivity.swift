import ActivityKit
import SwiftUI
import WidgetKit
#if canImport(AlarmKit)
import AlarmKit

/// AlarmKit presentations are Live-Activity-backed. The system owns the
// ringing alert itself; this extension renders the surrounding scheduled /
// countdown / paused surfaces and gives the alert a reliable render target.
@available(iOSApplicationExtension 26.0, *)
private typealias AlarmLAContext = ActivityViewContext<AlarmAttributes<TimeBlockAlarmMetadata>>

@available(iOSApplicationExtension 26.0, *)
private func alarmTitle(_ context: AlarmLAContext) -> String {
    let title = context.attributes.metadata?.title.trimmingCharacters(in: .whitespacesAndNewlines)
    return title?.isEmpty == false ? title! : "Time Block alarm"
}

@available(iOSApplicationExtension 26.0, *)
private func alarmBody(_ context: AlarmLAContext) -> String? {
    let body = context.attributes.metadata?.body.trimmingCharacters(in: .whitespacesAndNewlines)
    return body?.isEmpty == false ? body : nil
}

@available(iOSApplicationExtension 26.0, *)
private struct AlarmTimingLabel: View {
    let state: AlarmPresentationState

    var body: some View {
        switch state.mode {
        case .countdown(let countdown):
            Text(countdown.fireDate, style: .timer)
                .monospacedDigit()
        case .alert:
            Text("Now")
                .fontWeight(.semibold)
        case .paused:
            Text("Paused")
                .foregroundStyle(.secondary)
        @unknown default:
            EmptyView()
        }
    }
}

@available(iOSApplicationExtension 26.0, *)
private func alarmIsAlerting(_ state: AlarmPresentationState) -> Bool {
    if case .alert = state.mode { return true }
    return false
}

@available(iOSApplicationExtension 26.0, *)
private func alarmModeString(_ state: AlarmPresentationState) -> String {
    switch state.mode {
    case .countdown: return "countdown"
    case .alert: return "alert"
    case .paused: return "paused"
    @unknown default: return "unknown"
    }
}

@available(iOSApplicationExtension 26.0, *)
private func nativeAlarmId(_ context: AlarmLAContext) -> String? {
    guard let key = context.attributes.metadata?.key else { return nil }
    return TimeBlockAlarmStore.readState().alarms[key]?.uuid
}

@available(iOSApplicationExtension 26.0, *)
private func alarmDelayIntent(_ context: AlarmLAContext, alarmId: String) -> DelayFiveMinutesIntent {
    let metadata = context.attributes.metadata
    return DelayFiveMinutesIntent(
        alarmId: alarmId,
        targetGroupId: metadata?.groupId,
        targetTaskId: metadata?.taskId,
        targetFireAt: metadata?.fireAt)
}

@available(iOSApplicationExtension 26.0, *)
private struct AlarmActionButtons: View {
    let context: AlarmLAContext

    var body: some View {
        if alarmIsAlerting(context.state), let alarmId = nativeAlarmId(context) {
            HStack(spacing: 8) {
                Button(intent: StopAlarmIntent(alarmId: alarmId)) {
                    Label("Stop", systemImage: "stop.fill")
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                Button(intent: alarmDelayIntent(context, alarmId: alarmId)) {
                    Label("Delay 5", systemImage: "clock")
                }
                .buttonStyle(.bordered)
            }
            .font(.caption.weight(.semibold))
            .controlSize(.small)
        }
    }
}

@available(iOSApplicationExtension 26.0, *)
private struct AlarmLockScreenView: View {
    let context: AlarmLAContext

    /// Journals one render line per presentation pass. The extension only
    /// re-renders when the system hands it a new presentation state, so an
    /// `alert` line is direct evidence the alarm presented on this device —
    /// and its absence across a fire window is the wake-drop signature.
    init(context: AlarmLAContext) {
        self.context = context
        let metadata = context.attributes.metadata
        WidgetSnapshotStore.diag(
            AlarmDiagJournal.renderLine(
                key: metadata?.key ?? "unknown",
                mode: alarmModeString(context.state),
                fireAt: metadata?.fireAt))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Image(systemName: "alarm.fill")
                    .font(.title3)
                    .foregroundStyle(.red)
                VStack(alignment: .leading, spacing: 2) {
                    Text(alarmTitle(context))
                        .font(.headline)
                        .lineLimit(1)
                    if let body = alarmBody(context) {
                        Text(body)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                AlarmTimingLabel(state: context.state)
                    .font(.subheadline)
            }
            AlarmActionButtons(context: context)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .activityBackgroundTint(.orange.opacity(0.14))
    }
}

@available(iOSApplicationExtension 26.0, *)
struct TimeBlockAlarmLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<TimeBlockAlarmMetadata>.self) { context in
            AlarmLockScreenView(context: context)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "alarm.fill")
                        .foregroundStyle(.red)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(alarmTitle(context))
                        .font(.headline)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    AlarmTimingLabel(state: context.state)
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if alarmIsAlerting(context.state) {
                        AlarmActionButtons(context: context)
                    } else if let body = alarmBody(context) {
                        Text(body)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            } compactLeading: {
                Image(systemName: "alarm.fill")
                    .foregroundStyle(.red)
            } compactTrailing: {
                AlarmTimingLabel(state: context.state)
                    .font(.caption2)
                    .frame(maxWidth: 44)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            } minimal: {
                Image(systemName: "alarm.fill")
                    .foregroundStyle(.red)
            }
        }
    }
}
#endif
