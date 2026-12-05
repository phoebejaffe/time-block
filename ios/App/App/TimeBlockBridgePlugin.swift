import Capacitor
import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif
#if canImport(StoreKit)
import StoreKit
#endif
#if canImport(WidgetKit)
import WidgetKit
#endif

/// JS↔native channel for the widget extension, pending actions, and the
/// execution Live Activity. Snapshot + pending actions live in the App Group
/// container so the widget extension can read/write the same files.
@objc(TimeBlockBridgePlugin)
public class TimeBlockBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TimeBlockBridgePlugin"
    public let jsName = "TimeBlockBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pushSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumePendingActions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStorefrontCountry", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateLiveActivity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endLiveActivity", returnType: CAPPluginReturnPromise),
    ]

    @objc func pushSnapshot(_ call: CAPPluginCall) {
        let snapshot = call.getString("snapshot") ?? ""
        do {
            try WidgetSnapshotStore.writeSnapshot(snapshot)
            #if canImport(WidgetKit)
            WidgetKit.WidgetCenter.shared.reloadAllTimelines()
            #endif
            call.resolve()
        } catch {
            call.reject("Failed to write widget snapshot", nil, error)
        }
    }

    @objc func consumePendingActions(_ call: CAPPluginCall) {
        call.resolve(["actions": WidgetSnapshotStore.drainPendingActions()])
    }

    @objc func getStorefrontCountry(_ call: CAPPluginCall) {
        #if canImport(StoreKit)
        Task {
            call.resolve(["country": await Storefront.current?.countryCode ?? ""])
        }
        #else
        call.resolve(["country": ""])
        #endif
    }

    // MARK: - Live Activity

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private func decodeActivity(_ call: CAPPluginCall) -> TimeBlockActivityAttributes.ContentState? {
        guard let json = call.getString("activity"),
              let data = json.data(using: .utf8) else { return nil }
        return try? JSONDecoder.timeBlock.decode(
            TimeBlockActivityAttributes.ContentState.self, from: data)
    }

    @available(iOS 16.2, *)
    private var activities: [Activity<TimeBlockActivityAttributes>] {
        Activity<TimeBlockActivityAttributes>.activities
    }
    #endif

    @objc func startLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            guard let state = decodeActivity(call) else {
                call.reject("Missing or invalid activity payload")
                return
            }
            endLiveActivityNow()
            do {
                let attributes = TimeBlockActivityAttributes(
                    groupName: state.group.name, groupColor: state.group.color)
                _ = try Activity<TimeBlockActivityAttributes>.request(
                    attributes: attributes,
                    content: ActivityContent(state: state, staleDate: nil),
                    pushType: nil)
                call.resolve()
            } catch {
                call.reject("Failed to start Live Activity", nil, error)
            }
            return
        }
        #endif
        call.resolve()
    }

    @objc func updateLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            guard let state = decodeActivity(call) else {
                call.resolve()
                return
            }
            for activity in activities {
                Task {
                    await activity.update(
                        ActivityContent(state: state, staleDate: nil))
                }
            }
        }
        #endif
        call.resolve()
    }

    @objc func endLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) { endLiveActivityNow() }
        #endif
        call.resolve()
    }

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private func endLiveActivityNow() {
        for activity in activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
    #endif
}
