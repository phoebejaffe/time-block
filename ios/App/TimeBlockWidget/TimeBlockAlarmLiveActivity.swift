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
private struct AlarmLockScreenView: View {
    let context: AlarmLAContext

    var body: some View {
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
                    if let body = alarmBody(context) {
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
