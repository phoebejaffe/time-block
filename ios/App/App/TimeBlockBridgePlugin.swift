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
    private func requestActivity(
        _ state: TimeBlockActivityAttributes.ContentState
    ) throws -> Activity<TimeBlockActivityAttributes> {
        let attributes = TimeBlockActivityAttributes(
            groupName: state.group.name, groupColor: state.group.color)
        return try Activity<TimeBlockActivityAttributes>.request(
            attributes: attributes,
            content: ActivityContent(state: state, staleDate: nil, relevanceScore: 100),
            pushType: nil)
    }

    @available(iOS 16.2, *)
    @MainActor private func waitForActive() async {
        guard UIApplication.shared.applicationState != .active else { return }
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
            // The app may have gone active between the check and
            // subscribing — without this recheck we'd wait for a
            // notification that already fired and never refires.
            if UIApplication.shared.applicationState == .active { finish() }
        }
    }

    @available(iOS 16.2, *)
    @MainActor private func enqueueStart(
        state: TimeBlockActivityAttributes.ContentState, call: CAPPluginCall
    ) {
        pendingStartState = state
        pendingStartCalls.append(call)
        guard startCoordinator == nil else { return }
        startCoordinator = Task { @MainActor in
            // Request as soon as the app isn't .background: a seam
            // replacement while Notification Center is up (.inactive)
            // swaps live in front of the user if iOS accepts the request;
            // if it throws there, wait for .active and try again.
            var fresh: Activity<TimeBlockActivityAttributes>?
            var requestedState: TimeBlockActivityAttributes.ContentState?
            var lastError: Error?
            while fresh == nil, let state = pendingStartState {
                if UIApplication.shared.applicationState == .background {
                    await waitForActive()
                    continue
                }
                do {
                    fresh = try requestActivity(state)
                    requestedState = state
                } catch {
                    lastError = error
                    WidgetSnapshotStore.diag(
                        "request failed state=\(UIApplication.shared.applicationState.rawValue): \(error.localizedDescription)")
                    if UIApplication.shared.applicationState == .active {
                        // A real failure — stale copies can briefly still
                        // count toward the system limit. Retire them and
                        // try once more before giving up.
                        await endAllNow()
                        fresh = try? requestActivity(state)
                        requestedState = fresh == nil ? nil : state
                        break
                    }
                    await waitForActive()
                }
            }
            let calls = pendingStartCalls
            pendingStartCalls = []
            pendingStartState = nil
            startCoordinator = nil
            if let fresh, let requestedState {
                // Prime the render channel while still foreground: an iOS
                // bug bricks the activity's rendering for its whole
                // lifetime when the FIRST update lands while the app is
                // backgrounded.
                WidgetSnapshotStore.diag("primed activity \(fresh.id)")
                await fresh.update(
                    ActivityContent(
                        state: requestedState, staleDate: nil, relevanceScore: 100))
                // Request first, then retire the stale ones — ending first
                // leaves a gap with no activity up at all.
                for old in activities where old.id != fresh.id {
                    await old.end(nil, dismissalPolicy: .immediate)
                }
                calls.forEach { $0.resolve() }
            } else {
                calls.forEach {
                    $0.reject(
                        "Failed to start Live Activity: \(lastError?.localizedDescription ?? "request cancelled")",
                        nil, lastError)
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
            // Optional alert presentation — a different render path than a
            // plain update; JS attaches it when the request path may be
            // foreground-blocked (Notification Center open = .inactive).
            let alertConfig = call.getString("alertTitle").map {
                AlertConfiguration(
                    title: LocalizedStringResource(stringLiteral: $0),
                    body: LocalizedStringResource(
                        stringLiteral: call.getString("alertBody") ?? ""),
                    sound: .default)
            }
            for activity in live {
                // activityState reveals a dismissed/ended/stale shell that
                // still appears in `activities` and swallows updates.
                WidgetSnapshotStore.diag(
                    "app update → \(activity.id) state=\(activity.activityState)")
                Task {
                    await activity.update(
                        ActivityContent(
                            state: state, staleDate: nil, relevanceScore: 100),
                        alertConfiguration: alertConfig)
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
