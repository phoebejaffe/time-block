import Capacitor
import Foundation
import UIKit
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
        CAPPluginMethod(name: "drainDiag", returnType: CAPPluginReturnPromise),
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

    @objc func drainDiag(_ call: CAPPluginCall) {
        call.resolve(["lines": WidgetSnapshotStore.drainDiag()])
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
            guard ActivityAuthorizationInfo().areActivitiesEnabled else {
                call.reject("Live Activities are disabled for this app")
                return
            }
            Task { @MainActor in self.enqueueStart(state: state, call: call) }
            return
        }
        #endif
        call.resolve()
    }

    // MARK: Foreground-gated start
    // Activity.request throws "Target is not foreground" unless the app is
    // .active — during the launch transition (or when the user jumps to the
    // lock screen right away) it isn't. Queue the call and fire the request
    // on didBecomeActive instead of failing. Calls arriving while one is
    // already queued collapse into a single request using the latest state.

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private var startCoordinator: Task<Void, Never>?
    @available(iOS 16.2, *)
    private var pendingStartCalls: [CAPPluginCall] = []
    @available(iOS 16.2, *)
    private var pendingStartState: TimeBlockActivityAttributes.ContentState?

    @available(iOS 16.2, *)
    @MainActor private func enqueueStart(
        state: TimeBlockActivityAttributes.ContentState, call: CAPPluginCall
    ) {
        pendingStartState = state
        pendingStartCalls.append(call)
        guard startCoordinator == nil else { return }
        startCoordinator = Task { @MainActor in
            while UIApplication.shared.applicationState != .active {
                await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                    var finished = false
                    var obs: NSObjectProtocol?
                    let finish = {
                        guard !finished else { return }
                        finished = true
                        if let o = obs { NotificationCenter.default.removeObserver(o) }
                        cont.resume()
                    }
                    obs = NotificationCenter.default.addObserver(
                        forName: UIApplication.didBecomeActiveNotification,
                        object: nil, queue: .main
                    ) { _ in finish() }
                    // The app may have gone active between the while-check
                    // and subscribing — without this recheck we'd wait for a
                    // notification that already fired and never refires.
                    if UIApplication.shared.applicationState == .active { finish() }
                }
            }
            let calls = pendingStartCalls
            guard let state = pendingStartState else {
                startCoordinator = nil
                calls.forEach { $0.resolve() }
                return
            }
            pendingStartCalls = []
            pendingStartState = nil
            startCoordinator = nil
            do {
                let attributes = TimeBlockActivityAttributes(
                    groupName: state.group.name, groupColor: state.group.color)
                let fresh = try Activity<TimeBlockActivityAttributes>.request(
                    attributes: attributes,
                    content: ActivityContent(state: state, staleDate: nil, relevanceScore: 100),
                    pushType: nil)
                // Prime the render channel while still .active: an iOS bug
                // bricks the activity's rendering for its whole lifetime
                // when the FIRST update lands while the app is backgrounded.
                WidgetSnapshotStore.diag("primed activity \(fresh.id)")
                await fresh.update(
                    ActivityContent(state: state, staleDate: nil, relevanceScore: 100))
                // Request first, then retire the stale ones. Reversing this
                // is racy: a just-ended activity can briefly still count
                // toward the system activity limit and make request throw.
                for old in activities where old.id != fresh.id {
                    await old.end(nil, dismissalPolicy: .immediate)
                }
                calls.forEach { $0.resolve() }
            } catch {
                // Still retire stale copies rather than leaving them up.
                await endAllNow()
                calls.forEach {
                    $0.reject(
                        "Failed to start Live Activity: \(error.localizedDescription)",
                        nil, error)
                }
            }
        }
    }
    #endif

    @objc func updateLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            guard let state = decodeActivity(call) else {
                call.resolve(["count": -1])
                return
            }
            // Report how many activities took the update — 0 tells JS the
            // activity is gone (dismissed/expired) and it should restart.
            let live = activities
            NSLog("[TimeBlock] updateLiveActivity: %d activities", live.count)
            for activity in live {
                // activityState reveals a dismissed/ended/stale shell that
                // still appears in `activities` and swallows updates.
                WidgetSnapshotStore.diag(
                    "app update → \(activity.id) state=\(activity.activityState.rawValue)")
                Task {
                    await activity.update(
                        ActivityContent(state: state, staleDate: nil, relevanceScore: 100))
                }
            }
            call.resolve(["count": live.count])
            return
        }
        #endif
        call.resolve(["count": -1])
    }

    @objc func endLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) { endLiveActivityNow() }
        #endif
        call.resolve()
    }

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    private func endAllNow() async {
        for activity in activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    @available(iOS 16.2, *)
    private func endLiveActivityNow() {
        Task { await endAllNow() }
    }
    #endif
}
