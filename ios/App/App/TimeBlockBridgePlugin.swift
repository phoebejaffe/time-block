import Capacitor
import AVFoundation
import Foundation
import UIKit
import UserNotifications
#if canImport(ActivityKit)
import ActivityKit
#endif
#if canImport(StoreKit)
import StoreKit
#endif
#if canImport(WidgetKit)
import WidgetKit
#endif
#if canImport(AlarmKit)
import AlarmKit
import SwiftUI
#endif

private final class BackgroundTaskIdentifierBox: @unchecked Sendable {
    private let lock = NSLock()
    private var identifier: UIBackgroundTaskIdentifier = .invalid

    var value: UIBackgroundTaskIdentifier {
        lock.lock()
        defer { lock.unlock() }
        return identifier
    }

    func set(_ newValue: UIBackgroundTaskIdentifier) {
        lock.lock()
        identifier = newValue
        lock.unlock()
    }
}

@MainActor
private func beginExpiringBackgroundTask() -> UIBackgroundTaskIdentifier {
    let identifierBox = BackgroundTaskIdentifierBox()
    let identifier = UIApplication.shared.beginBackgroundTask {
        UIApplication.shared.endBackgroundTask(identifierBox.value)
    }
    identifierBox.set(identifier)
    return identifier
}

/// JS↔native channel for the widget extension, pending actions, and the
/// execution Live Activity. Snapshot + pending actions live in the App Group
/// container so the widget extension can read/write the same files.
@objc(TimeBlockBridgePlugin)
public class TimeBlockBridgePlugin: CAPPlugin, CAPBridgedPlugin, AVAudioPlayerDelegate {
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
        CAPPluginMethod(name: "appendDiag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readDiag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearDiag", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDeviceIdentity", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAlarmCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAlarmAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncAlarms", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAlarms", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelAlarmsWithKeyPrefix", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopAlarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testAlarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playAlarmSoundPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopAlarmSoundPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installSpikeLibrarySound", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "installAlarmSound", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeLibrarySound", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncLibrarySounds", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAccountState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPushToStartToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncLiveActivityTokens", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureLaPublish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCalendarSyncBackgroundWork", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLiveActivityPublishBackgroundWork", returnType: CAPPluginReturnPromise),
    ]

    /// APNs environment for every Live Activity token this build emits.
    private var apnsEnv: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    @objc func setCalendarSyncBackgroundWork(_ call: CAPPluginCall) {
        let active = call.getBool("active") ?? false
        if Thread.isMainThread {
            CalendarSyncBackgroundWork.controller.setWorkActive(active)
            call.resolve()
        } else {
            DispatchQueue.main.async {
                CalendarSyncBackgroundWork.controller.setWorkActive(active)
                call.resolve()
            }
        }
    }

    @objc func setLiveActivityPublishBackgroundWork(_ call: CAPPluginCall) {
        let active = call.getBool("active") ?? false
        if Thread.isMainThread {
            LiveActivityPublishBackgroundWork.controller.setWorkActive(active)
            call.resolve()
        } else {
            DispatchQueue.main.async {
                LiveActivityPublishBackgroundWork.controller.setWorkActive(active)
                call.resolve()
            }
        }
    }

    private var soundPreviewPlayer: AVAudioPlayer?
    private var soundPreviewPlaybackId: String?

    // MARK: - Live Activity token observability

    /// Latest device-level push-to-start token (lets the backend create a
    /// successor activity before the current one's ~8h expiry).
    private var pushToStartTokenHex: String?
    /// Activities we've already attached a pushTokenUpdates observer to.
    private var observedActivityIds = Set<String>()

    public override func load() {
        #if canImport(ActivityKit)
        if #available(iOS 17.2, *) {
            observePushToStartToken()
            observeActivityTokens()
            Task { @MainActor in
                for await _ in Activity<TimeBlockActivityAttributes>.activityUpdates {
                    observeActivityTokens()
                }
            }
        }
        #endif
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            observeAlarmUpdates()
        }
        #endif
    }

    /// Journals every system-alarm state transition AlarmKit reports while
    /// the app process is alive, plus a boot snapshot taken before any
    /// webview-driven reconciliation can cancel anything. After a missed
    /// alarm these lines are the discriminator between "transitioned to
    /// alerting" (presentation happened) and "vanished straight from
    /// scheduled" (the wake-drop signature).
    #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    private func observeAlarmUpdates() {
        Task {
            let manager = AlarmManager.shared
            let bootAlarms = (try? manager.alarms) ?? []
            WidgetSnapshotStore.diag(
                "alarm-boot-system count=\(bootAlarms.count) list=[\(summarizeAlarmList(bootAlarms.map(systemAlarmDescription)))]")
            var known = Dictionary(
                uniqueKeysWithValues: bootAlarms.map { ($0.id.uuidString, alarmObservation($0)) })
            for await alarms in manager.alarmUpdates {
                let next = alarms.map(alarmObservation)
                for line in AlarmDiagJournal.diffLines(previous: known, next: next) {
                    WidgetSnapshotStore.diag(line)
                }
                known = Dictionary(uniqueKeysWithValues: next.map { ($0.id, $0) })
            }
        }
    }

    @available(iOS 26.0, *)
    private func alarmObservation(_ alarm: Alarm) -> AlarmObservation {
        var fireAt: Date?
        if let schedule = alarm.schedule,
           case .fixed(let fireDate) = schedule {
            fireAt = fireDate
        }
        return AlarmObservation(
            id: alarm.id.uuidString, state: "\(alarm.state)", fireAt: fireAt)
    }
    #endif

    #if canImport(ActivityKit)
    @available(iOS 17.2, *)
    private func observePushToStartToken() {
        Task { [self] in
            for await token in Activity<TimeBlockActivityAttributes>
                .pushToStartTokenUpdates
            {
                let hex = token.map { String(format: "%02x", $0) }.joined()
                pushToStartTokenHex = hex
                WidgetSnapshotStore.diag("LA push-to-start token \(hex)")
                drainPendingLaEnds()
                self.notifyListeners("laPushToStartToken", data: [
                    "token": hex, "env": apnsEnv,
                ])
            }
        }
    }

    private func laPushTokenEventData(
        for activity: Activity<TimeBlockActivityAttributes>, tokenHex: String
    ) -> [String: Any] {
        var data: [String: Any] = [
            "activityId": activity.id, "token": tokenHex, "env": apnsEnv,
        ]
        if let runId = activity.content.state.executionRunId, !runId.isEmpty {
            data["runId"] = runId
        }
        return data
    }

    /// Emit `laPushToken` for an activity's current token and every
    /// rotation — the scheduler always needs the live token.
    @available(iOS 17.2, *)
    private func emitPushTokens(
        for activity: Activity<TimeBlockActivityAttributes>
    ) {
        func emit(_ token: Data) {
            let hex = token.map { String(format: "%02x", $0) }.joined()
            WidgetSnapshotStore.diag("LA \(activity.id) push token \(hex)")
            self.notifyListeners(
                "laPushToken", data: laPushTokenEventData(for: activity, tokenHex: hex))
            // Publish natively too — on a background launch the webview
            // may never attach a listener, leaving the token unhanded.
            publishLaRegistration(for: activity, tokenHex: hex)
        }
        if let token = activity.pushToken { emit(token) }
        Task {
            for await token in activity.pushTokenUpdates { emit(token) }
        }
    }

    /// Attach observers to every live activity — including push-started
    /// successors the app didn't request — and gate them as unprimed so an
    /// app-side update can't be their first touch while background-woken.
    @available(iOS 17.2, *)
    private func observeActivityTokens() {
        for activity in activities where !observedActivityIds.contains(activity.id) {
            observedActivityIds.insert(activity.id)
            unprimedActivityIds.insert(activity.id)
            emitPushTokens(for: activity)
            Task { @MainActor in
                await waitForActive()
                // Prime with the activity's own state — a first update
                // landing while the app isn't .active can brick the
                // update-render channel for life.
                guard unprimedActivityIds.contains(activity.id) else { return }
                WidgetSnapshotStore.diag("primed observed activity \(activity.id)")
                await activity.update(
                    ActivityContent(
                        state: activity.content.state,
                        staleDate: nil,
                        relevanceScore: 100))
                unprimedActivityIds.remove(activity.id)
            }
        }
    }
    #endif

    @objc func getPushToStartToken(_ call: CAPPluginCall) {
        call.resolve(["token": pushToStartTokenHex as Any, "env": apnsEnv])
    }

    @objc func syncLiveActivityTokens(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 17.2, *) {
            // Re-emit every live activity's current token — events that
            // fired before the JS listener attached are otherwise lost.
            for activity in activities {
                if let token = activity.pushToken {
                    let hex = token.map { String(format: "%02x", $0) }.joined()
                    self.notifyListeners(
                        "laPushToken", data: laPushTokenEventData(for: activity, tokenHex: hex))
                    publishLaRegistration(for: activity, tokenHex: hex)
                }
            }
            observeActivityTokens()
            drainPendingLaEnds()
        }
        #endif
        call.resolve()
    }

    /// The la backend URL — a Vite build-time env the plugin can't see, so
    /// JS hands it down once; UserDefaults persists it so a cold background
    /// launch (push-started activity on a locked phone) can still publish.
    private var laEndpoint: String? {
        let e = UserDefaults.standard.string(forKey: "timeblock.laEndpoint")
        return e?.isEmpty == false ? e : nil
    }

    /// Tokens already published natively this process — emit() fires the
    /// same token more than once (pushToken + first pushTokenUpdates yield).
    private var nativePublishedTokens = [String: String]()
    private let laEndOutbox = LiveActivityEndOutbox()

    @objc func configureLaPublish(_ call: CAPPluginCall) {
        if let endpoint = call.getString("endpoint"), !endpoint.isEmpty {
            UserDefaults.standard.set(endpoint, forKey: "timeblock.laEndpoint")
        } else {
            // The endpoint is build configuration, not a last-write-wins
            // setting: an unconfigured bundle must not keep publishing
            // natively through a value persisted by an older bundle while
            // its own JS path is disabled.
            UserDefaults.standard.removeObject(forKey: "timeblock.laEndpoint")
        }
        // Account stamp for the pending-end queue. Ends written while this
        // account was active must not replay after an account switch — the
        // server would accept them as no-ops under the new user and the
        // original end would be lost. Sign-out passes no uid, deliberately
        // leaving the last-known account in place: device-authenticated
        // ends still resolve server-side while the account is unchanged.
        if let uid = call.getString("uid"), !uid.isEmpty {
            UserDefaults.standard.set(uid, forKey: "timeblock.laAccountUid")
        }
        drainPendingLaEnds()
        call.resolve()
    }

    private func addPendingLaEnd(activityId: String, runId: String?, activityOnly: Bool = false) {
        laEndOutbox.add(
            activityId: activityId,
            runId: runId,
            activityOnly: activityOnly,
            accountUid: UserDefaults.standard.string(forKey: "timeblock.laAccountUid"))
    }

    private func removePendingLaEnd(_ entry: [String: String]) {
        laEndOutbox.remove(entry)
    }

    /// Count one durable server non-acceptance against the entry, returning
    /// the new total. Transport failures stay uncounted: they retry on the
    /// next drain regardless, since connectivity eventually recovers.
    private func incrementPendingLaEndAttempt(_ entry: [String: String]) -> Int {
        laEndOutbox.incrementAttempt(for: entry)
    }

    private func drainPendingLaEnds() {
        let accountUid = UserDefaults.standard.string(forKey: "timeblock.laAccountUid")
        for entry in laEndOutbox.entriesEligibleForDrain(currentAccountUid: accountUid) {
            publishLaEnd(entry: entry)
        }
    }

    private func publishLaEnd(entry: [String: String]) {
        let activityId = entry["activityId"]
        let runId = entry["runId"]
        let label = activityId ?? runId ?? "unknown"
        guard let endpoint = laEndpoint else {
            WidgetSnapshotStore.diag(
                "LA \(label) native end publish skipped no-endpoint")
            return
        }
        guard let pushToStart = pushToStartTokenHex, !pushToStart.isEmpty else {
            WidgetSnapshotStore.diag(
                "LA \(label) native end publish skipped no-p2s")
            return
        }
        guard let url = URL(string: endpoint + "/schedule") else { return }
        var body: [String: Any] = [
            "ended": true,
            "env": apnsEnv,
            "installationId": installationDeviceId(),
            "pushToStartToken": pushToStart,
        ]
        if let activityId, !activityId.isEmpty { body["activityId"] = activityId }
        if let runId, !runId.isEmpty { body["runId"] = runId }
        if LiveActivityEndOutbox.isActivityOnly(entry) {
            body["activityOnly"] = true
        }
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body)
        else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = bodyData
        request.timeoutInterval = 15
        WidgetSnapshotStore.diag("LA \(label) native end publish begin")
        Task {
            let taskId = await MainActor.run {
                beginExpiringBackgroundTask()
            }
            defer {
                if taskId != .invalid {
                    Task { @MainActor in
                        UIApplication.shared.endBackgroundTask(taskId)
                    }
                }
            }
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode ?? -1
                var accepted = (200..<300).contains(status)
                var durablyRejected = false
                if accepted,
                   let object = try? JSONSerialization.jsonObject(with: data),
                   let json = object as? [String: Any],
                   json["endedAccepted"] as? Bool == false {
                    accepted = false
                    durablyRejected = true
                }
                // A definitive non-acceptance almost always means the target
                // doc is already gone — the end's goal state is reached and
                // retrying changes nothing. Retry a few times to close the
                // publish/end race, then give up: without a budget this
                // retried forever at every wake (the overnight zombie-end
                // storm, Dec 17 2026).
                let outcome: LiveActivityEndOutbox.PublishOutcome =
                    accepted ? .accepted
                    : durablyRejected ? .durablyRejected
                    : .inconclusive
                var durableRejections = 0
                if outcome == .durablyRejected {
                    durableRejections = self.incrementPendingLaEndAttempt(entry)
                }
                if LiveActivityEndOutbox.shouldRemoveAfterPublish(
                    outcome: outcome, durableRejections: durableRejections) {
                    self.removePendingLaEnd(entry)
                    if outcome == .durablyRejected {
                        WidgetSnapshotStore.diag(
                            "LA \(label) native end give-up attempts=\(durableRejections)")
                    }
                }
                WidgetSnapshotStore.diag(
                    "LA \(label) native end publish → \(status)")
            } catch {
                WidgetSnapshotStore.diag(
                    "LA \(label) native end publish failed \(error.localizedDescription)")
            }
        }
    }

    /// First time this app session observed each activity — the zombie
    /// reaper's grace window. Reaping on first sight could kill a legitimate
    /// just-started activity before the snapshot write that proves its run
    /// lands; zombies are hours old by nature, so a short deferral costs
    /// nothing and makes the kill decision safe.
    private var laFirstSeenAt = [String: Date]()
    private var laReapRecheckScheduled = false

    /// An activity is legitimate only when it belongs to the current run
    /// lineage: its executionRunId matches the snapshot's run id exactly,
    /// or — when either side predates run ids — its group is the executing
    /// one. Anything else is a leftover of a dead lineage: it can never
    /// receive a truthful update again, so it is ended locally AND its end
    /// is queued server-side (run-scoped when it carries a runId — the run
    /// is definitionally not the active one, so the terminal marker can
    /// only suppress an already-dead lineage). Misreaping is worse than
    /// surviving, so doubtful cases always survive.
    @available(iOS 17.2, *)
    private func isZombieActivity(
        _ activity: Activity<TimeBlockActivityAttributes>,
        snapshot: WidgetSnapshot?
    ) -> Bool {
        let state = activity.content.state
        return LiveActivityLineage.isZombie(
            activityRunId: state.executionRunId,
            activityGroupId: state.group.id,
            snapshot: snapshot)
    }

    @available(iOS 17.2, *)
    private func reapZombieActivity(
        _ activity: Activity<TimeBlockActivityAttributes>
    ) {
        let runId = activity.content.state.executionRunId
        WidgetSnapshotStore.diag(
            "LA \(activity.id) zombie reaped run=\(runId ?? "-") group=\(activity.content.state.group.id)")
        addPendingLaEnd(
            activityId: activity.id,
            runId: runId?.isEmpty == false ? runId : nil,
            activityOnly: runId?.isEmpty != false)
        var entry = ["activityId": activity.id]
        if let runId, !runId.isEmpty { entry["runId"] = runId } else {
            entry["activityOnly"] = "1"
        }
        publishLaEnd(entry: entry)
        Task {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    /// Evaluate zombie status with a first-seen grace period. Returns true
    /// when the activity is legitimate (or can't be judged yet) and the
    /// caller should proceed with registration.
    @available(iOS 17.2, *)
    private func passZombieReaper(
        _ activity: Activity<TimeBlockActivityAttributes>
    ) -> Bool {
        let firstSeen = laFirstSeenAt[activity.id] ?? Date()
        laFirstSeenAt[activity.id] = firstSeen
        let snapshot = WidgetSnapshotStore.readSnapshot()
        guard isZombieActivity(activity, snapshot: snapshot) else { return true }
        let age = Date().timeIntervalSince(firstSeen)
        if age >= 120 {
            reapZombieActivity(activity)
            return false
        }
        // Too fresh to judge safely — re-check once the grace elapses.
        if !laReapRecheckScheduled {
            laReapRecheckScheduled = true
            let delay = 120 - age + 1
            WidgetSnapshotStore.diag(
                "LA \(activity.id) zombie suspect — recheck in \(Int(delay))s")
            Task {
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                laReapRecheckScheduled = false
                for candidate in activities {
                    // Suspects that prove legitimate once the snapshot
                    // has settled still need their registration publish
                    // — the first pass suppressed it along with the reap.
                    if let token = candidate.pushToken {
                        let hex = token.map { String(format: "%02x", $0) }.joined()
                        publishLaRegistration(for: candidate, tokenHex: hex)
                    } else {
                        _ = passZombieReaper(candidate)
                    }
                }
            }
        }
        return false
    }

    /// POST /schedule straight from the plugin — the token handoff must
    /// not depend on the webview, which iOS may never boot on a locked-
    /// phone background launch. Auth is the device credential (the
    /// push-to-start token, verified against laStart/{installationId}).
    /// `activity.content.state` re-encodes to exactly the wire format the
    /// server pushes (ref-epoch Dates); the server canonicalizes before
    /// diffing so JS and native publishes don't ping-pong stateChanged.
    @available(iOS 17.2, *)
    private func publishLaRegistration(
        for activity: Activity<TimeBlockActivityAttributes>, tokenHex: String
    ) {
        guard nativePublishedTokens[activity.id] != tokenHex else { return }
        guard passZombieReaper(activity) else {
            return
        }
        let activeRun = WidgetSnapshotStore.readSnapshot()?.groups.first {
            $0.id == activity.content.state.group.id && $0.executing
        }
        guard activeRun != nil else {
            WidgetSnapshotStore.diag(
                "LA \(activity.id) native publish skipped no matching explicitly running plan")
            return
        }
        guard let endpoint = laEndpoint else {
            WidgetSnapshotStore.diag(
                "LA \(activity.id) native publish skipped no-endpoint")
            return
        }
        guard let pushToStart = pushToStartTokenHex, !pushToStart.isEmpty else {
            WidgetSnapshotStore.diag(
                "LA \(activity.id) native publish skipped no-p2s")
            return
        }
        guard let url = URL(string: endpoint + "/schedule"),
              let stateData = try? JSONEncoder().encode(activity.content.state),
              let state = String(data: stateData, encoding: .utf8)
        else {
            WidgetSnapshotStore.diag(
                "LA \(activity.id) native publish skipped state-encode")
            return
        }
        nativePublishedTokens[activity.id] = tokenHex
        var body: [String: Any] = [
            "activityId": activity.id,
            "token": tokenHex,
            "env": apnsEnv,
            "state": state,
            "installationId": installationDeviceId(),
            "pushToStartToken": pushToStart,
        ]
        if let runId = activity.content.state.executionRunId, !runId.isEmpty {
            body["runId"] = runId
        }
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body)
        else { return }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = bodyData
        request.timeoutInterval = 15
        Task {
            // A locked-phone background launch gets limited run time —
            // a background task keeps the POST alive past the wake window.
            let taskId = await MainActor.run {
                beginExpiringBackgroundTask()
            }
            defer {
                if taskId != .invalid {
                    Task { @MainActor in
                        UIApplication.shared.endBackgroundTask(taskId)
                    }
                }
            }
            do {
                let (data, response) = try await URLSession.shared.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode ?? -1
                WidgetSnapshotStore.diag(
                    "LA \(activity.id) native publish → \(status)")
                let errorCode =
                    (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"]
                    as? String
                // Only account_deleting ends the activity locally — it is
                // the server's authoritative statement that the account and
                // its LA backend state are being torn down. A 401
                // bad_device_token means this device's push-to-start token
                // rotated past what laStart has registered (the webview
                // re-registers it on the next foreground publish), so the
                // activity and its server-side doc are still healthy.
                if status == 410 && errorCode == "account_deleting" {
                    await activity.end(nil, dismissalPolicy: .immediate)
                    if self.nativePublishedTokens[activity.id] == tokenHex {
                        self.nativePublishedTokens.removeValue(forKey: activity.id)
                    }
                    WidgetSnapshotStore.diag(
                        "LA \(activity.id) locally ended after account publish was rejected")
                }
            } catch {
                if self.nativePublishedTokens[activity.id] == tokenHex {
                    self.nativePublishedTokens.removeValue(forKey: activity.id)
                }
                WidgetSnapshotStore.diag(
                    "LA \(activity.id) native publish failed \(error.localizedDescription)")
            }
        }
    }

    /// ~/Library/Sounds — where the system resolves `UNNotificationSound`/
    /// `AlertSound.named` files added at runtime (docs say AlarmKit reads it
    /// too; this spike verifies that on a physical device).
    private func librarySoundsDirectoryURL(create: Bool) -> URL {
        let dir = FileManager.default
            .urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Sounds", isDirectory: true)
        if create {
            try? FileManager.default.createDirectory(
                at: dir, withIntermediateDirectories: true)
        }
        return dir
    }

    /// Resolve a bare sound filename against Library/Sounds first, then the
    /// main bundle — the same search order the system documents.
    private func resolveSoundFile(_ soundFile: String?) -> (url: URL, location: String)? {
        guard LibrarySoundSync.isValidSoundFileName(soundFile),
              let soundFile
        else { return nil }
        let libraryURL = librarySoundsDirectoryURL(create: false)
            .appendingPathComponent(soundFile)
        if FileManager.default.fileExists(atPath: libraryURL.path) {
            return (libraryURL, "library-sounds")
        }
        if let url = Bundle.main.url(forResource: soundFile, withExtension: nil) {
            return (url, "bundle")
        }
        return nil
    }

    /// Spike: write a distinctive synthesized tone into Library/Sounds so a
    /// test alarm can prove whether AlarmKit plays non-bundled files. The
    /// ascending beeps can't be confused with any bundled sound.
    @objc func installSpikeLibrarySound(_ call: CAPPluginCall) {
        let name = "timeblock-spike-custom.caf"
        do {
            let url = try writeSpikeTone(named: name)
            let bytes = ((try? FileManager.default
                .attributesOfItem(atPath: url.path)[.size]) as? Int) ?? 0
            WidgetSnapshotStore.diag(
                "spike-libsound installed path=\(url.path) bytes=\(bytes)")
            call.resolve(["path": url.path, "soundFile": name])
        } catch {
            call.reject("Failed to write Library/Sounds tone", nil, error)
        }
    }

    private func writeSpikeTone(named name: String) throws -> URL {
        let url = librarySoundsDirectoryURL(create: true)
            .appendingPathComponent(name)
        try? FileManager.default.removeItem(at: url)

        let sampleRate = 44_100.0
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatLinearPCM),
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsFloatKey: false,
        ]
        let file = try AVAudioFile(
            forWriting: url, settings: settings,
            commonFormat: .pcmFormatInt16, interleaved: true)
        let frequencies: [Double] = [660, 880, 1100, 1320]
        let beepSeconds = 0.22
        let gapSeconds = 0.12
        let fadeSeconds = 0.02
        let totalSeconds = Double(frequencies.count) * (beepSeconds + gapSeconds)
        let frameCount = AVAudioFrameCount(totalSeconds * sampleRate)
        guard let buffer = AVAudioPCMBuffer(
            pcmFormat: file.processingFormat, frameCapacity: frameCount)
        else {
            throw NSError(
                domain: "TimeBlockSpike", code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Audio buffer allocation failed"])
        }
        buffer.frameLength = frameCount
        let channel = buffer.int16ChannelData![0]
        for i in 0..<Int(frameCount) {
            let t = Double(i) / sampleRate
            let beepIndex = Int(t / (beepSeconds + gapSeconds))
            let inBeep = t.truncatingRemainder(dividingBy: beepSeconds + gapSeconds)
            var sample = 0.0
            if beepIndex < frequencies.count, inBeep < beepSeconds {
                let edge = min(inBeep, beepSeconds - inBeep)
                let envelope = min(1.0, edge / fadeSeconds)
                sample = 0.55 * envelope
                    * sin(2.0 * .pi * frequencies[beepIndex] * inBeep)
            }
            channel[i] = Int16(max(-1.0, min(1.0, sample)) * Double(Int16.max))
        }
        try file.write(from: buffer)
        return url
    }

    /// Download a custom alarm sound into Library/Sounds. Existing files are
    /// left alone — sound filenames derive from the immutable registry id.
    @objc func installAlarmSound(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"),
              let url = URL(string: urlString),
              let soundFile = call.getString("soundFile"),
              LibrarySoundSync.isValidSoundFileName(soundFile)
        else {
            call.reject("Invalid install request")
            return
        }
        let dest = librarySoundsDirectoryURL(create: true)
            .appendingPathComponent(soundFile)
        if FileManager.default.fileExists(atPath: dest.path) {
            call.resolve(["installed": false])
            return
        }
        URLSession.shared.downloadTask(with: url) { tmp, _, error in
            if let error {
                call.reject("Sound download failed", nil, error)
                return
            }
            guard let tmp else {
                call.reject("Sound download failed")
                return
            }
            do {
                try FileManager.default.moveItem(at: tmp, to: dest)
                WidgetSnapshotStore.diag("library-sound installed \(soundFile)")
                call.resolve(["installed": true])
            } catch {
                call.reject("Could not install sound file", nil, error)
            }
        }.resume()
    }

    @objc func removeLibrarySound(_ call: CAPPluginCall) {
        guard let soundFile = call.getString("soundFile"),
              LibrarySoundSync.isValidSoundFileName(soundFile)
        else {
            call.reject("Invalid sound file")
            return
        }
        let url = librarySoundsDirectoryURL(create: false)
            .appendingPathComponent(soundFile)
        try? FileManager.default.removeItem(at: url)
        call.resolve()
    }

    /// Reconcile Library/Sounds against the desired custom-sound set:
    /// installs missing files from their download URLs and prunes
    /// `custom-*` files that are no longer wanted (deleted sounds, or
    /// sounds removed on another device).
    @objc func syncLibrarySounds(_ call: CAPPluginCall) {
        // A missing/malformed payload must not decode to an empty desired
        // set — the prune pass below would delete every installed
        // custom-* sound. Only an explicit well-formed list may reconcile.
        guard let raw = call.getString("sounds"),
              let desired = LibrarySoundSync.desiredSounds(fromJSON: raw)
        else {
            call.reject("Invalid sounds payload")
            return
        }
        // `keep` whitelists every registered sound so an installed file
        // that no current alarm references isn't pruned and re-downloaded
        // on each reconcile. Older payloads omit it — fall back to the
        // desired install set (same names this method used before). A
        // present but malformed value must reject rather than silently
        // taking that narrower prune set.
        let keepNames: Set<String>
        if call.getValue("keep") != nil {
            guard let rawKeep = call.getString("keep"),
                  let decodedKeep = LibrarySoundSync.keepNames(fromJSON: rawKeep)
            else {
                call.reject("Invalid keep payload")
                return
            }
            keepNames = decodedKeep
        } else {
            keepNames = LibrarySoundSync.fallbackKeepNames(for: desired)
        }
        Task {
            let dir = self.librarySoundsDirectoryURL(create: true)
            let keep = keepNames
            let existing = (try? FileManager.default.contentsOfDirectory(
                atPath: dir.path)) ?? []
            for file in LibrarySoundSync.customFilesToPrune(
                existing: existing, keep: keep) {
                try? FileManager.default.removeItem(
                    at: dir.appendingPathComponent(file))
                WidgetSnapshotStore.diag("library-sound pruned \(file)")
            }
            for sound in desired {
                let dest = dir.appendingPathComponent(sound.name)
                if FileManager.default.fileExists(atPath: dest.path) {
                    continue
                }
                guard let url = URL(string: sound.url) else { continue }
                do {
                    let (tmp, _) = try await URLSession.shared.download(from: url)
                    try FileManager.default.moveItem(at: tmp, to: dest)
                    WidgetSnapshotStore.diag(
                        "library-sound installed \(sound.name)")
                } catch {
                    WidgetSnapshotStore.diag(
                        "library-sound install-failed \(sound.name) \(error.localizedDescription)")
                }
            }
            call.resolve()
        }
    }

    @objc func playAlarmSoundPreview(_ call: CAPPluginCall) {
        guard let soundFile = call.getString("soundFile"),
              LibrarySoundSync.isValidSoundFileName(soundFile)
        else {
            call.reject("Invalid sound file")
            return
        }
        guard let resolved = resolveSoundFile(soundFile) else {
            call.reject("Unknown sound file")
            return
        }
        let url = resolved.url
        do {
            teardownSoundPreviewPlayer()
            try AVAudioSession.sharedInstance().setCategory(
                .playback,
                mode: .default,
                options: .mixWithOthers)
            try AVAudioSession.sharedInstance().setActive(true)
            let player = try AVAudioPlayer(contentsOf: url)
            player.delegate = self
            player.prepareToPlay()
            guard player.play() else {
                try? AVAudioSession.sharedInstance().setActive(false)
                call.reject("Sound preview did not start")
                return
            }
            soundPreviewPlayer = player
            soundPreviewPlaybackId = call.getString("playbackId")
            call.resolve(["duration": player.duration])
        } catch {
            try? AVAudioSession.sharedInstance().setActive(false)
            call.reject("Failed to play sound preview", nil, error)
        }
    }

    @objc func stopAlarmSoundPreview(_ call: CAPPluginCall) {
        let requestedId = call.getString("playbackId")
        if requestedId == nil || requestedId == soundPreviewPlaybackId {
            teardownSoundPreviewPlayer()
        }
        call.resolve()
    }

    private func teardownSoundPreviewPlayer() {
        guard soundPreviewPlayer != nil else { return }
        soundPreviewPlayer?.stop()
        soundPreviewPlayer = nil
        soundPreviewPlaybackId = nil
        try? AVAudioSession.sharedInstance().setActive(
            false,
            options: .notifyOthersOnDeactivation)
    }

    public func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        if player === soundPreviewPlayer {
            teardownSoundPreviewPlayer()
        }
    }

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

    @objc func appendDiag(_ call: CAPPluginCall) {
        guard let line = call.getString("line"), !line.isEmpty else {
            call.reject("Missing diagnostic line")
            return
        }
        WidgetSnapshotStore.diag(line)
        call.resolve()
    }

    @objc func readDiag(_ call: CAPPluginCall) {
        call.resolve(["text": WidgetSnapshotStore.readDiag()])
    }

    @objc func clearDiag(_ call: CAPPluginCall) {
        WidgetSnapshotStore.clearDiag()
        call.resolve()
    }

    private func clearLocalNotifications() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let pending = await withCheckedContinuation {
            (continuation: CheckedContinuation<[UNNotificationRequest], Never>) in
            center.getPendingNotificationRequests {
                continuation.resume(returning: $0)
            }
        }
        center.removePendingNotificationRequests(
            withIdentifiers: pending.map(\.identifier))
        let delivered = await withCheckedContinuation {
            (continuation: CheckedContinuation<[UNNotification], Never>) in
            center.getDeliveredNotifications {
                continuation.resume(returning: $0)
            }
        }
        center.removeDeliveredNotifications(
            withIdentifiers: delivered.map(\.request.identifier))

        let remaining = await withCheckedContinuation {
            (continuation: CheckedContinuation<[UNNotificationRequest], Never>) in
            center.getPendingNotificationRequests {
                continuation.resume(returning: $0)
            }
        }
        let remainingDelivered = await withCheckedContinuation {
            (continuation: CheckedContinuation<[UNNotification], Never>) in
            center.getDeliveredNotifications {
                continuation.resume(returning: $0)
            }
        }
        return remaining.isEmpty && remainingDelivered.isEmpty
    }

    @objc func clearAccountState(_ call: CAPPluginCall) {
        Task { @MainActor in
            var failures: [String] = []
            let defaults = UserDefaults.standard
            // The deleting account: JS passes it explicitly; fall back to
            // the last uid that configured LA publishing (stamped at
            // sign-in) before the key is removed below.
            let deletingUid: String? = {
                if let uid = call.getString("uid"), !uid.isEmpty { return uid }
                let stored = defaults.string(forKey: "timeblock.laAccountUid")
                return stored?.isEmpty == false ? stored : nil
            }()
            defaults.removeObject(forKey: "timeblock.laAccountUid")
            // Pending-end entries are uid-stamped per account — a wholesale
            // wipe would drop ends another account queued on a shared
            // device. Remove only the deleting account's entries; legacy
            // unstamped entries count as the deleting account's (it was the
            // account using the device, and stranding them forever is
            // worse). When no uid is known at all, fall back to wiping
            // everything — single-account devices are the common case and
            // leftover deletion artifacts are worse than over-clearing.
            if let deletingUid {
                let remaining = laEndOutbox.entries().filter { entry in
                    guard let stamped = entry["uid"], !stamped.isEmpty else {
                        return false
                    }
                    return stamped != deletingUid
                }
                if remaining.isEmpty {
                    defaults.removeObject(forKey: LiveActivityEndOutbox.defaultStorageKey)
                } else {
                    laEndOutbox.save(remaining)
                }
            } else {
                defaults.removeObject(forKey: LiveActivityEndOutbox.defaultStorageKey)
            }
            defaults.removeObject(forKey: "timeblock.laEndpoint")

            #if canImport(ActivityKit)
            if #available(iOS 16.2, *) {
                cancelPendingStart()
                await endAllNow()
                unprimedActivityIds.removeAll()
                // endAllNow awaits each end, so anything still active here
                // genuinely failed to end — surface it like the alarm and
                // notification categories instead of silently succeeding.
                if activities.contains(where: { $0.activityState == .active }) {
                    failures.append("live-activities")
                }
            }
            #endif
            pushToStartTokenHex = nil
            observedActivityIds.removeAll()
            nativePublishedTokens.removeAll()
            // The zombie reaper's first-seen grace is per-installation
            // staleness machinery — a new account's activities must not
            // inherit stale first-seen timestamps or a suppressed recheck.
            laFirstSeenAt.removeAll()
            laReapRecheckScheduled = false

            #if canImport(AlarmKit)
            if #available(iOS 26.0, *) {
                _ = await cancelAllAlarmKit()
                do {
                    let activeAlarms = try AlarmManager.shared.alarms
                    if !activeAlarms.isEmpty {
                        failures.append("alarms")
                    }
                } catch {
                    failures.append("alarms")
                }
            }
            #endif
            do {
                try TimeBlockAlarmStore.clearStateThrowing()
            } catch {
                failures.append("alarm-state")
            }

            if !(await clearLocalNotifications()) {
                failures.append("notifications")
            }

            do {
                try WidgetSnapshotStore.clearDeletionState()
            } catch {
                failures.append("app-group-state")
            }

            let soundsDirectory = librarySoundsDirectoryURL(create: false)
            if FileManager.default.fileExists(atPath: soundsDirectory.path) {
                do {
                    let files = try FileManager.default.contentsOfDirectory(
                        at: soundsDirectory,
                        includingPropertiesForKeys: nil)
                    for file in files where
                        file.lastPathComponent.hasPrefix("custom-")
                            && file.pathExtension.lowercased() == "wav"
                    {
                        do {
                            try FileManager.default.removeItem(at: file)
                        } catch {
                            failures.append("custom-sounds")
                        }
                    }
                } catch {
                    failures.append("custom-sounds")
                }
                // The spike verification tone doesn't match the custom-*.wav
                // pattern but is the same kind of account-adjacent leftover.
                let spikeFile = soundsDirectory
                    .appendingPathComponent("timeblock-spike-custom.caf")
                if FileManager.default.fileExists(atPath: spikeFile.path) {
                    do {
                        try FileManager.default.removeItem(at: spikeFile)
                    } catch {
                        failures.append("custom-sounds")
                    }
                }
            }

            teardownSoundPreviewPlayer()

            let cleanupResult = failures.isEmpty ? "complete" : "incomplete"
            let failureSummary = Array(Set(failures)).sorted().joined(separator: ",")
            WidgetSnapshotStore.diag(
                "account deletion native cleanup \(cleanupResult)"
                    + (failureSummary.isEmpty ? "" : ": \(failureSummary)"))

            if failures.isEmpty {
                call.resolve()
            } else {
                call.reject(
                    "Could not clear local account state: \(Array(Set(failures)).sorted().joined(separator: ","))")
            }
        }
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

    // MARK: - Device identity + alarms

    /// Persisted per-install UUID — the same id JS publishes as
    /// `installationId` and the backend keys push-to-start tokens under.
    private func installationDeviceId() -> String {
        let defaults = UserDefaults.standard
        let key = "timeblock.installationDeviceId"
        if let existing = defaults.string(forKey: key), !existing.isEmpty {
            return existing
        }
        let id = UUID().uuidString
        defaults.set(id, forKey: key)
        return id
    }

    @objc func getDeviceIdentity(_ call: CAPPluginCall) {
        let deviceId = installationDeviceId()
        let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        call.resolve([
            "deviceId": deviceId,
            "label": deviceName.isEmpty ? UIDevice.current.model : deviceName,
            "platform": "ios",
            // Hardware family ("iPhone"/"iPad") for device-aware copy;
            // absent from older builds, so JS treats it as optional.
            "model": UIDevice.current.model,
        ])
    }

    private var osVersionString: String {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        return "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
    }

    private func alarmCapabilitiesPayload(
        supported: Bool, authorization: String, delivery: String
    ) -> [String: Any] {
        [
            "supported": supported,
            "authorization": authorization,
            "delivery": delivery,
            "osVersion": osVersionString,
        ]
    }

    private func currentAlarmCapabilities() -> [String: Any] {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            let state = AlarmManager.shared.authorizationState
            return alarmCapabilitiesPayload(
                supported: true,
                authorization: alarmAuthorizationString(state),
                delivery: state == .denied ? "unavailable" : "alarmkit")
        }
        #endif
        // The bridge itself remains a no-op here; TypeScript schedules the
        // local-notification fallback so it can own notification permission
        // and action registration consistently.
        return alarmCapabilitiesPayload(
            supported: true, authorization: "unsupported", delivery: "notifications")
    }

    @objc func getAlarmCapabilities(_ call: CAPPluginCall) {
        call.resolve(currentAlarmCapabilities())
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        guard let url = URL(string: UIApplication.openSettingsURLString) else {
            call.reject("Settings URL unavailable")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { _ in call.resolve() }
        }
    }

    @objc func requestAlarmAuthorization(_ call: CAPPluginCall) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                do {
                    let state = try await AlarmManager.shared.requestAuthorization()
                    call.resolve(self.alarmCapabilitiesPayload(
                        supported: true,
                        authorization: self.alarmAuthorizationString(state),
                        delivery: state == .denied ? "unavailable" : "alarmkit"))
                } catch {
                    var result = self.currentAlarmCapabilities()
                    result["warning"] = error.localizedDescription
                    call.resolve(result)
                }
            }
            return
        }
        #endif
        call.resolve(currentAlarmCapabilities())
    }

    @objc func syncAlarms(_ call: CAPPluginCall) {
        guard let json = call.getString("alarms") else {
            call.reject("Missing alarms payload")
            return
        }
        let desired: [DesiredAlarm]
        do {
            desired = try TimeBlockAlarmStore.decodeDesiredAlarms(json)
        } catch {
            call.reject("Invalid alarms payload", nil, error)
            return
        }

        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                let result = await self.synchronizeAlarmKit(desired)
                call.resolve(result)
            }
            return
        }
        #endif
        TimeBlockAlarmStore.clearState()
        var result = currentAlarmCapabilities()
        result["scheduled"] = 0
        result["cancelled"] = 0
        result["skipped"] = desired.count
        result["active"] = 0
        call.resolve(result)
    }

    @objc func cancelAlarms(_ call: CAPPluginCall) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                _ = await self.cancelAllAlarmKit()
                call.resolve()
            }
            return
        }
        #endif
        TimeBlockAlarmStore.clearState()
        call.resolve()
    }

    @objc func cancelAlarmsWithKeyPrefix(_ call: CAPPluginCall) {
        guard let keyPrefix = call.getString("keyPrefix"), !keyPrefix.isEmpty else {
            call.reject("Missing alarm key prefix")
            return
        }
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                do {
                    _ = try await self.cancelAlarmKit(keyPrefix: keyPrefix)
                    call.resolve()
                } catch {
                    call.reject("Could not cancel scoped alarms", nil, error)
                }
            }
            return
        }
        #endif
        call.resolve()
    }

    @objc func stopAlarm(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing alarm key")
            return
        }
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            guard let entry = TimeBlockAlarmStore.readState().alarms[key],
                  let id = UUID(uuidString: entry.uuid)
            else {
                WidgetSnapshotStore.diag(
                    "alarm-stop-missing-registration key=\(key.split(separator: ":").last ?? "")")
                call.resolve()
                return
            }
            let shortKey = String(key.split(separator: ":").last ?? Substring(key))
            let shortId = String(id.uuidString.prefix(8))
            Task {
                let result = await TimeBlockAlarmControl.stopOneShot(id: id)
                WidgetSnapshotStore.diag(
                    "alarm-stop key=\(shortKey) id=\(shortId) attempts=\(result.attempts) pre=\(result.preState) final=\(result.finalState) stopError=\(result.stopError ?? "none") cancelError=\(result.cancelError ?? "none")")
                call.resolve()
            }
            return
        }
        #endif
        call.resolve()
    }

    /// Settings-page diagnostic: schedule a one-shot alarm through whichever
    /// delivery path this device actually uses, outside the run desired-set.
    @objc func testAlarm(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "Time Block test alarm"
        let body = call.getString("body") ?? ""
        let inSeconds = TimeInterval(max(1, call.getInt("inSeconds") ?? 15))
        let soundFile = call.getString("soundFile")
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                let delivery = await self.scheduleTestAlarmKit(
                    title: title, body: body, soundFile: soundFile, inSeconds: inSeconds)
                call.resolve(["delivery": delivery])
            }
            return
        }
        #endif
        Task {
            let delivery = await self.scheduleTestNotification(
                title: title, body: body, soundFile: soundFile, inSeconds: inSeconds)
            call.resolve(["delivery": delivery])
        }
    }

    #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    private func scheduleTestAlarmKit(
        title: String, body: String, soundFile: String?, inSeconds: TimeInterval
    ) async -> String {
        let manager = AlarmManager.shared
        if manager.authorizationState != .authorized {
            _ = try? await manager.requestAuthorization()
        }
        guard manager.authorizationState == .authorized else { return "unavailable" }
        // Each test replaces the previous one so repeated taps can't stack
        // registrations; desired-set sync leaves testAlarmIds alone.
        var state = TimeBlockAlarmStore.readState()
        for raw in state.testAlarmIds {
            if let id = UUID(uuidString: raw) {
                _ = await TimeBlockAlarmControl.stopOneShot(id: id)
            }
        }
        state.testAlarmIds = []
        let id = UUID()
        let desired = DesiredAlarm(
            key: "test:\(id.uuidString)",
            fireAt: Date().addingTimeInterval(inSeconds),
            title: title, body: body, soundFile: soundFile,
            groupId: "test", taskId: "test")
        do {
            _ = try await manager.schedule(
                id: id, configuration: makeAlarmConfiguration(for: desired, id: id))
            state.testAlarmIds = [id.uuidString]
            TimeBlockAlarmStore.writeState(state)
            let resolvedSound = resolveSoundFile(desired.soundFile)
            let soundDiag = desired.soundFile.map {
                "\($0)@\(resolvedSound?.location ?? "missing")"
            } ?? "default"
            WidgetSnapshotStore.diag(
                "alarm-test scheduled id=\(shortAlarmId(id)) fire=\(isoAlarmFireAtString(desired.fireAt)) sound=\(soundDiag)")
            return "alarmkit"
        } catch {
            WidgetSnapshotStore.diag("alarm-test error \(error.localizedDescription)")
            return "unavailable"
        }
    }
    #endif

    private func scheduleTestNotification(
        title: String, body: String, soundFile: String?, inSeconds: TimeInterval
    ) async -> String {
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        var authorized = settings.authorizationStatus == .authorized
            || settings.authorizationStatus == .provisional
            || settings.authorizationStatus == .ephemeral
        if !authorized {
            authorized =
                (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
        }
        guard authorized else { return "unavailable" }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.interruptionLevel = .timeSensitive
        if let soundFile, resolveSoundFile(soundFile) != nil {
            content.sound = UNNotificationSound(named: UNNotificationSoundName(soundFile))
        } else {
            content.sound = .default
        }
        let request = UNNotificationRequest(
            identifier: "timeblock-test-\(UUID().uuidString)",
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(
                timeInterval: inSeconds, repeats: false))
        do {
            try await center.add(request)
            WidgetSnapshotStore.diag("alarm-test scheduled via notifications")
            return "notifications"
        } catch {
            WidgetSnapshotStore.diag("alarm-test-notification error \(error.localizedDescription)")
            return "unavailable"
        }
    }

    #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    private func alarmAuthorizationString(_ state: AlarmManager.AuthorizationState) -> String {
        switch state {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .notDetermined: return "notDetermined"
        @unknown default: return "unknown"
        }
    }

    @available(iOS 26.0, *)
    private func bundledAlarmSound(_ soundFile: String?) -> ActivityKit.AlertConfiguration.AlertSound {
        guard let soundFile, resolveSoundFile(soundFile) != nil
        else { return .default }
        return .named(soundFile)
    }

    private static let isoFireAtFormatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    @available(iOS 26.0, *)
    private func isoAlarmFireAtString(_ date: Date) -> String {
        Self.isoFireAtFormatter.string(from: date)
    }

    @available(iOS 26.0, *)
    private func makeAlarmConfiguration(
        for desired: DesiredAlarm, id: UUID
    ) -> AlarmManager.AlarmConfiguration<TimeBlockAlarmMetadata> {
        // AlarmKit alerts have a single title surface (unlike fallback
        // notifications, which also render body text), so carry the timing
        // phrase there rather than leaving users with only the block name.
        let alertTitleText = desired.body.isEmpty
            ? desired.title
            : "\(desired.title) — \(desired.body)"
        let title = LocalizedStringResource(stringLiteral: alertTitleText)
        let delayButton = AlarmButton(
            text: "Delay 5 min", textColor: .white, systemImageName: "clock")
        // The stopButton overload is the only alert initializer present in the
        // original iOS 26.0 SDK. iOS 26.1 deprecates/ignores that button in
        // favor of system Stop, but keeps the overload, so using it is the
        // compile-compatible intersection across AlarmKit SDK minor versions.
        let alert = AlarmPresentation.Alert(
            title: title,
            stopButton: AlarmButton(
                text: "Stop", textColor: .white, systemImageName: "stop.fill"),
            secondaryButton: delayButton,
            secondaryButtonBehavior: .custom)
        let attributes = AlarmAttributes<TimeBlockAlarmMetadata>(
            presentation: AlarmPresentation(alert: alert),
            metadata: TimeBlockAlarmMetadata(
                key: desired.key,
                groupId: desired.groupId,
                taskId: desired.taskId,
                title: desired.title,
                body: desired.body,
                fireAt: desired.fireAt),
            tintColor: .orange)
        return AlarmManager.AlarmConfiguration.alarm(
            schedule: .fixed(desired.fireAt),
            attributes: attributes,
            secondaryIntent: DelayFiveMinutesIntent(
                alarmId: id.uuidString,
                groupId: desired.groupId,
                taskId: desired.taskId,
                alarmFireAt: isoAlarmFireAtString(desired.fireAt)),
            sound: bundledAlarmSound(desired.soundFile))
    }

    @available(iOS 26.0, *)
    private func summarizeSystemAlarm(_ alarm: Alarm) -> AlarmSyncPlan.SystemAlarm {
        var fixedFireAt: Date?
        if let schedule = alarm.schedule,
           case .fixed(let fireDate) = schedule {
            fixedFireAt = fireDate
        }
        return AlarmSyncPlan.SystemAlarm(
            id: alarm.id,
            isAlerting: alarm.state == .alerting,
            fixedFireAt: fixedFireAt)
    }

    @available(iOS 26.0, *)
    private func shortAlarmId(_ id: UUID) -> String {
        String(id.uuidString.prefix(8))
    }

    private func shortAlarmKey(_ key: String) -> String {
        key.split(separator: ":").last.map(String.init) ?? key
    }

    @available(iOS 26.0, *)
    private func systemAlarmDescription(_ alarm: Alarm) -> String {
        var fire = "unscheduled"
        if let schedule = alarm.schedule,
           case .fixed(let fireDate) = schedule {
            fire = isoAlarmFireAtString(fireDate)
        }
        return "\(shortAlarmId(alarm.id)) state=\(alarm.state) fire=\(fire)"
    }

    @available(iOS 26.0, *)
    private func desiredAlarmDescription(_ alarm: DesiredAlarm) -> String {
        let sound = alarm.soundFile ?? "default"
        return "\(shortAlarmKey(alarm.key)) fire=\(isoAlarmFireAtString(alarm.fireAt)) title=\"\(alarm.title)\" sound=\(sound)"
    }

    private func summarizeAlarmList(_ descriptions: [String], limit: Int = 16) -> String {
        if descriptions.isEmpty { return "none" }
        let shown = descriptions.prefix(limit).joined(separator: " | ")
        let remaining = descriptions.count - min(descriptions.count, limit)
        return remaining > 0 ? "\(shown) | …\(remaining) more" : shown
    }

    @available(iOS 26.0, *)
    private func synchronizeAlarmKit(_ desired: [DesiredAlarm]) async -> [String: Any] {
        var result = currentAlarmCapabilities()
        let manager = AlarmManager.shared
        guard manager.authorizationState == .authorized else {
            let cancelled = await cancelAllAlarmKit()
            result["scheduled"] = 0
            result["cancelled"] = cancelled
            result["skipped"] = desired.count
            result["active"] = 0
            result["warning"] = "Alarm authorization is not granted"
            return result
        }

        let now = Date()
        let stored = TimeBlockAlarmStore.readState()
        let systemAlarms = (try? manager.alarms) ?? []
        let systemById = Dictionary(uniqueKeysWithValues: systemAlarms.map { ($0.id, $0) })
        let plan = AlarmSyncPlan.makePlan(
            desired: desired,
            stored: stored,
            systemAlarms: systemAlarms.map(summarizeSystemAlarm),
            now: now)
        WidgetSnapshotStore.diag(
            "alarm-sync-begin auth=\(alarmAuthorizationString(manager.authorizationState)) desired=\(desired.count) future=\(plan.futureCount) stored=\(stored.alarms.count) system=\(systemAlarms.count) desiredList=[\(summarizeAlarmList(plan.futureAlarms.map(desiredAlarmDescription)))] systemList=[\(summarizeAlarmList(systemAlarms.map(systemAlarmDescription)))]")

        // Reuse the existing system alarm only when this exact payload is
        // already active. Replacements intentionally receive a fresh UUID:
        // AlarmKit presentations are Live-Activity-backed, and reusing a just-
        // cancelled id can leave the system alert surface in a degraded state.
        for action in plan.actions {
            if case .reuse(let key, let id, _) = action {
                WidgetSnapshotStore.diag(
                    "alarm-reuse key=\(shortAlarmKey(key)) id=\(shortAlarmId(id))")
            }
        }

        var cancelledIds = Set<UUID>()
        for step in plan.reconciliation {
            switch step {
            case .preserveStoredDue(let key, let id):
                let state = systemById[id].map { "\($0.state)" } ?? "unknown"
                WidgetSnapshotStore.diag(
                    "alarm-preserve-due id=\(shortAlarmId(id)) key=\(shortAlarmKey(key)) state=\(state)")
            case .preserveUntrackedDue(let id):
                let state = systemById[id].map { "\($0.state)" } ?? "unknown"
                WidgetSnapshotStore.diag(
                    "alarm-preserve-due id=\(shortAlarmId(id)) untracked=true state=\(state)")
            case .cancel(let id, let reason):
                let before = systemById[id].map(self.systemAlarmDescription) ?? "not-in-system-list"
                try? manager.stop(id: id)
                try? manager.cancel(id: id)
                cancelledIds.insert(id)
                WidgetSnapshotStore.diag(
                    "alarm-cancel id=\(shortAlarmId(id)) reason=\(reason.rawValue) before=\(before)")
            }
        }

        var nextState = AlarmSyncState()
        nextState.alarms = plan.preservedEntries
        nextState.testAlarmIds = plan.survivingTestAlarmIds
        var scheduled = 0
        var warnings: [String] = []
        for (index, action) in plan.actions.enumerated() {
            switch action {
            case .reuse(let key, let id, let signature):
                nextState.alarms[key] = AlarmSyncState.Entry(
                    uuid: id.uuidString, signature: signature)
            case .schedule(let attempt):
                let alarm = attempt.alarm
                let id = attempt.uuid
                do {
                    let scheduledAlarm = try await manager.schedule(
                        id: id,
                        configuration: makeAlarmConfiguration(for: alarm, id: id))
                    scheduled += 1
                    nextState.alarms[alarm.key] = AlarmSyncState.Entry(
                        uuid: id.uuidString, signature: attempt.signature)
                    let soundSource = alarm.soundFile == nil
                        ? "system-default"
                        : (resolveSoundFile(alarm.soundFile)?.location ?? "missing-fallback-default")
                    WidgetSnapshotStore.diag(
                        "alarm-scheduled key=\(shortAlarmKey(alarm.key)) id=\(shortAlarmId(id)) fire=\(isoAlarmFireAtString(alarm.fireAt)) state=\(scheduledAlarm.state) sound=\(alarm.soundFile ?? "default") src=\(soundSource) title=\"\(alarm.title)\"")
                } catch {
                    // AlarmManager IPC can report failure after the daemon has
                    // committed the alarm. Treat a newly visible registration as
                    // success rather than dropping a real alarm from our state.
                    let registered = (try? manager.alarms.contains { $0.id == id }) ?? false
                    if registered {
                        scheduled += 1
                        nextState.alarms[alarm.key] = AlarmSyncState.Entry(
                            uuid: id.uuidString, signature: attempt.signature)
                        WidgetSnapshotStore.diag(
                            "alarm-schedule-ipc-error-but-registered key=\(shortAlarmKey(alarm.key)) id=\(shortAlarmId(id)) error=\(error.localizedDescription)")
                        continue
                    }
                    WidgetSnapshotStore.diag(
                        "alarm-schedule-error key=\(shortAlarmKey(alarm.key)) id=\(shortAlarmId(id)) fire=\(isoAlarmFireAtString(alarm.fireAt)) error=\(error.localizedDescription)")
                    if let alarmError = error as? AlarmManager.AlarmError,
                       alarmError == .maximumLimitReached {
                        warnings.append(
                            "AlarmKit system alarm limit reached; \(plan.futureCount - index) alarm(s) were not scheduled")
                        break
                    }
                    warnings.append("\(alarm.title): \(error.localizedDescription)")
                }
            }
        }
        TimeBlockAlarmStore.writeState(nextState)
        let postSyncSystemAlarms = (try? manager.alarms) ?? []
        WidgetSnapshotStore.diag(
            "alarm-sync desired=\(desired.count) future=\(plan.futureCount) reusable=\(plan.reusableIds.count) newly=\(scheduled) cancelled=\(cancelledIds.count) active=\(nextState.alarms.count) postSystem=\(postSyncSystemAlarms.count) postSystemList=[\(summarizeAlarmList(postSyncSystemAlarms.map(systemAlarmDescription)))]")

        result["scheduled"] = nextState.alarms.count
        result["newlyScheduled"] = scheduled
        result["cancelled"] = cancelledIds.count
        result["skipped"] = plan.skippedCount
        result["active"] = nextState.alarms.count
        if !warnings.isEmpty {
            let warning = warnings.joined(separator: "; ")
            WidgetSnapshotStore.diag("alarm-sync warning \(warning)")
            result["warning"] = warning
        }
        return result
    }

    @available(iOS 26.0, *)
    private func cancelAlarmKit(keyPrefix: String) async throws -> Int {
        var state = TimeBlockAlarmStore.readState()
        let matching = state.alarms
            .filter { $0.key.hasPrefix(keyPrefix) }
            .sorted { $0.key < $1.key }
        var outcomes: [String] = []
        var failures: [String] = []
        for (key, entry) in matching {
            guard let id = UUID(uuidString: entry.uuid) else {
                state.alarms.removeValue(forKey: key)
                outcomes.append("\(shortAlarmKey(key)):invalid-uuid")
                continue
            }
            let result = await TimeBlockAlarmControl.stopOneShot(id: id)
            let operationSucceeded = result.stopError == nil || result.cancelError == nil
            // Keep a failed registration in the sync-state file. The JS
            // cancellation retry must still be able to map this run-scoped key
            // back to the AlarmKit UUID; deleting the mapping would orphan the
            // very alarm whose cancellation failed.
            if result.finalState == "absent" || (result.finalState != "alerting" && operationSucceeded) {
                state.alarms.removeValue(forKey: key)
            } else {
                failures.append("\(shortAlarmKey(key))=\(shortAlarmId(id)):\(result.finalState)")
            }
            outcomes.append("\(shortAlarmKey(key))=\(shortAlarmId(id)):\(result.finalState)")
        }
        TimeBlockAlarmStore.writeState(state)
        WidgetSnapshotStore.diag(
            "alarm-cancel-scope prefix=\(keyPrefix) count=\(matching.count) outcomes=\(outcomes.joined(separator: ","))")
        if !failures.isEmpty {
            throw NSError(
                domain: "TimeBlockAlarmCancellation",
                code: 1,
                userInfo: [
                    NSLocalizedDescriptionKey:
                        "Scoped alarm cancellation left active registrations: \(failures.joined(separator: ","))"
                ])
        }
        return matching.count
    }

    @available(iOS 26.0, *)
    private func cancelAllAlarmKit() async -> Int {
        let manager = AlarmManager.shared
        // Capture pre-cancel states before touching anything — a cold-start
        // ownership sweep must not destroy the very evidence (still
        // `scheduled` vs `alerting` vs absent) that explains a missed alarm.
        let preAlarms = (try? manager.alarms) ?? []
        let preList = summarizeAlarmList(preAlarms.map(systemAlarmDescription))
        var ids = Set(preAlarms.map { $0.id })
        for entry in TimeBlockAlarmStore.readState().alarms.values {
            if let id = UUID(uuidString: entry.uuid) { ids.insert(id) }
        }
        var outcomes: [String] = []
        for id in ids.sorted(by: { $0.uuidString < $1.uuidString }) {
            let result = await TimeBlockAlarmControl.stopOneShot(id: id)
            outcomes.append("\(shortAlarmId(id)):\(result.finalState)")
        }
        TimeBlockAlarmStore.clearState()
        WidgetSnapshotStore.diag(
            "alarm-cancel-all count=\(ids.count) ids=\(ids.map(shortAlarmId).sorted().joined(separator: ",")) pre=[\(preList)] outcomes=\(outcomes.joined(separator: ","))")
        return ids.count
    }
    #endif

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
            guard var state = decodeActivity(call) else {
                call.reject("Missing or invalid activity payload")
                return
            }
            if state.executionRunId?.isEmpty != false,
               let runId = call.getString("runId"), !runId.isEmpty {
                state.executionRunId = runId
            }
            guard ActivityAuthorizationInfo().areActivitiesEnabled else {
                call.reject("Live Activities are disabled for this app")
                return
            }
            let payloadBytes = call.getString("activity")?.utf8.count ?? -1
            Task { @MainActor in
                self.enqueueStart(state: state, payloadBytes: payloadBytes, call: call)
            }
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
    private typealias PendingStartState = (
        state: TimeBlockActivityAttributes.ContentState, payloadBytes: Int)

    @available(iOS 16.2, *)
    private var startCoordinators = [String: Task<Void, Never>]()
    @available(iOS 16.2, *)
    private var pendingStartCalls = [String: [CAPPluginCall]]()
    @available(iOS 16.2, *)
    private var pendingStartStates = [String: PendingStartState]()
    @available(iOS 16.2, *)
    private var startGenerations = [String: Int]()
    // Activities whose first update hasn't landed yet. An iOS bug bricks an
    // activity's update-render channel for life when its FIRST update
    // arrives while the app isn't .active, so updates to these are dropped
    // until the deferred prime fires.
    @available(iOS 16.2, *)
    private var unprimedActivityIds = Set<String>()

    @available(iOS 16.2, *)
    private func requestActivity(
        _ state: TimeBlockActivityAttributes.ContentState
    ) throws -> Activity<TimeBlockActivityAttributes> {
        let attributes = TimeBlockActivityAttributes(
            groupName: state.group.name, groupColor: state.group.color)
        // Per-activity APNs push tokens require iOS 17.2+ — older devices
        // request without one and fall back to app-side updates only.
        if #available(iOS 17.2, *) {
            return try Activity<TimeBlockActivityAttributes>.request(
                attributes: attributes,
                content: ActivityContent(state: state, staleDate: nil, relevanceScore: 100),
                pushType: .token)
        }
        return try Activity<TimeBlockActivityAttributes>.request(
            attributes: attributes,
            content: ActivityContent(state: state, staleDate: nil, relevanceScore: 100))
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
    private func laIso8601String(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    @available(iOS 16.2, *)
    private func laJsonString(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value),
              let encoded = String(data: data, encoding: .utf8)
        else { return "\"\"" }
        return encoded
    }

    @available(iOS 16.2, *)
    private func logStartFailure(
        state: TimeBlockActivityAttributes.ContentState,
        payloadBytes: Int,
        error: Error,
        retryDecision: String
    ) {
        let blocks = state.group.blocks
        let firstStart = blocks.map(\.startAt).min()
        let lastEnd = blocks.map(\.endAt).max()
        let firstStartJson = firstStart.map { laJsonString(laIso8601String($0)) } ?? "null"
        let lastEndJson = lastEnd.map { laJsonString(laIso8601String($0)) } ?? "null"
        let groupIdJson = laJsonString(String(state.group.id.prefix(8)))
        let runIdJson = state.executionRunId.map { laJsonString(String($0.prefix(8))) } ?? "null"
        let spanMinutes: Int
        if let firstStart, let lastEnd {
            spanMinutes = Int(lastEnd.timeIntervalSince(firstStart) / 60)
        } else {
            spanMinutes = 0
        }
        let nsError = error as NSError
        let errorMessage = String(error.localizedDescription.prefix(160))
        let line = "la:start-failure {" +
            "\"alarmCount\":\(state.upcomingAlarms?.count ?? 0)," +
            "\"blockCount\":\(blocks.count)," +
            "\"errorClass\":\(laJsonString(LiveActivityStartRecovery.errorClass(error)))," +
            "\"errorCode\":\(nsError.code)," +
            "\"errorDomain\":\(laJsonString(nsError.domain))," +
            "\"errorMessage\":\(laJsonString(errorMessage))," +
            "\"firstStartAt\":\(firstStartJson)," +
            "\"groupId\":\(groupIdJson)," +
            "\"lastEndAt\":\(lastEndJson)," +
            "\"payloadBytes\":\(payloadBytes)," +
            "\"retryDecision\":\(laJsonString(retryDecision))," +
            "\"runId\":\(runIdJson)," +
            "\"spanMinutes\":\(spanMinutes)," +
            "\"state\":\(UIApplication.shared.applicationState.rawValue)," +
            "\"unfinishedBlockCount\":\(blocks.filter { !$0.done }.count)" +
            "}"
        WidgetSnapshotStore.diag(line)
    }

    @available(iOS 16.2, *)
    private func startScope(
        for state: TimeBlockActivityAttributes.ContentState
    ) -> String {
        if let runId = state.executionRunId, !runId.isEmpty { return runId }
        return "legacy"
    }

    @available(iOS 16.2, *)
    private func matchingRunId(
        for state: TimeBlockActivityAttributes.ContentState
    ) -> String? {
        guard let runId = state.executionRunId, !runId.isEmpty else { return nil }
        return runId
    }

    /// True when an activity belongs to the requested run lineage. A nil
    /// run id is the legacy single-run scope and matches everything. Legacy
    /// activities that predate run ids can be adopted through their group —
    /// either directly from the state being rendered or through the active
    /// run mapping in the current widget snapshot.
    @available(iOS 16.2, *)
    private func activityMatchesRun(
        _ activity: Activity<TimeBlockActivityAttributes>,
        runId: String?,
        fallbackGroupId: String? = nil
    ) -> Bool {
        guard let runId, !runId.isEmpty else { return true }
        let state = activity.content.state
        if let activityRunId = state.executionRunId, !activityRunId.isEmpty {
            return activityRunId == runId
        }
        if let fallbackGroupId, state.group.id == fallbackGroupId { return true }
        let snapshot = WidgetSnapshotStore.readSnapshot()
        if let mappedGroupId = snapshot?.executionRuns?.first(where: {
            $0.runId == runId
        })?.groupId {
            return state.group.id == mappedGroupId
        }
        if snapshot?.executionRunId == runId {
            return snapshot?.groups.first(where: { $0.executing })?.id == state.group.id
        }
        return false
    }

    @available(iOS 16.2, *)
    private func endMatchingNow(
        runId: String?,
        fallbackGroupId: String? = nil
    ) async {
        for activity in activities
        where activityMatchesRun(
            activity, runId: runId, fallbackGroupId: fallbackGroupId) {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    @available(iOS 16.2, *)
    @MainActor private func enqueueStart(
        state: TimeBlockActivityAttributes.ContentState,
        payloadBytes: Int,
        call: CAPPluginCall
    ) {
        let scope = startScope(for: state)
        pendingStartStates[scope] = (state: state, payloadBytes: payloadBytes)
        pendingStartCalls[scope, default: []].append(call)
        guard startCoordinators[scope] == nil else { return }
        let generation = startGenerations[scope] ?? 0
        startCoordinators[scope] = Task { @MainActor in
            // Request as soon as the app isn't .background: a seam
            // replacement while Notification Center is up (.inactive)
            // swaps live in front of the user if iOS accepts the request;
            // if it throws there, wait for .active and try again.
            var fresh: Activity<TimeBlockActivityAttributes>?
            var requestedState: TimeBlockActivityAttributes.ContentState?
            var lastError: Error?
            while !Task.isCancelled,
                  generation == (self.startGenerations[scope] ?? 0),
                  fresh == nil,
                  let pending = self.pendingStartStates[scope] {
                if UIApplication.shared.applicationState == .background {
                    await waitForActive()
                    continue
                }
                let state = pending.state
                do {
                    fresh = try requestActivity(state)
                    requestedState = state
                } catch {
                    lastError = error
                    let applicationState = UIApplication.shared.applicationState
                    let shouldEndAll = LiveActivityStartRecovery
                        .shouldEndAllAfterRequestFailure(error)
                    let retryDecision = applicationState == .active
                        ? (shouldEndAll ? "endall-retry" : "preserve-existing")
                        : "wait-active"
                    logStartFailure(
                        state: state,
                        payloadBytes: pending.payloadBytes,
                        error: error,
                        retryDecision: retryDecision)
                    if applicationState == .active {
                        // Only concurrency-cap failures can be cured by
                        // retiring existing activities. Multi-run starts retire
                        // only this run's predecessors; legitimate activities
                        // for sibling runs are not collateral damage. Payload/
                        // authorization failures are deterministic for the same
                        // request — ending a healthy visible activity would
                        // turn a failed replacement into a disappeared Live
                        // Activity.
                        if shouldEndAll {
                            WidgetSnapshotStore.diag(
                                "request concurrency-cap failure — retiring matching existing activities")
                            await endMatchingNow(
                                runId: matchingRunId(for: state),
                                fallbackGroupId: state.group.id)
                            do {
                                fresh = try requestActivity(state)
                                requestedState = state
                            } catch {
                                lastError = error
                                logStartFailure(
                                    state: state,
                                    payloadBytes: pending.payloadBytes,
                                    error: error,
                                    retryDecision: "cap-retry-failed")
                            }
                        }
                        break
                    }
                    await waitForActive()
                }
            }
            guard generation == (self.startGenerations[scope] ?? 0), !Task.isCancelled else {
                if let fresh {
                    await fresh.end(nil, dismissalPolicy: .immediate)
                }
                return
            }
            let calls = self.pendingStartCalls[scope] ?? []
            self.pendingStartCalls.removeValue(forKey: scope)
            self.pendingStartStates.removeValue(forKey: scope)
            self.startCoordinators.removeValue(forKey: scope)
            if let fresh, let requestedState {
                // The request can succeed while .inactive (drawer open),
                // but the FIRST update must land .active or the channel
                // bricks at birth. Hold the prime — and keep the old
                // activity alive meanwhile, since it stays the displayed,
                // primed-healthy surface for seam updates.
                unprimedActivityIds.insert(fresh.id)
                // Publish the per-activity APNs push token (and rotations)
                // to the web layer — seam pushes are sent by the backend
                // (server/ `la` function) and need the live token.
                // pushToken/pushTokenUpdates are iOS 17.2+.
                if #available(iOS 17.2, *) {
                    observedActivityIds.insert(fresh.id)
                    emitPushTokens(for: fresh)
                }
                if let data = try? JSONEncoder().encode(requestedState) {
                    let blocks = requestedState.group.blocks
                    let firstStart = blocks.map(\.startAt).min()
                    let lastEnd = blocks.map(\.endAt).max()
                    let firstStartJson = firstStart.map { laJsonString(laIso8601String($0)) } ?? "null"
                    let lastEndJson = lastEnd.map { laJsonString(laIso8601String($0)) } ?? "null"
                    let groupIdJson = laJsonString(String(requestedState.group.id.prefix(8)))
                    let runIdJson = requestedState.executionRunId.map { laJsonString(String($0.prefix(8))) } ?? "null"
                    let spanMinutes: Int
                    if let firstStart, let lastEnd {
                        spanMinutes = Int(lastEnd.timeIntervalSince(firstStart) / 60)
                    } else {
                        spanMinutes = 0
                    }
                    WidgetSnapshotStore.diag(
                        "la:apns-state {\"alarmCount\":\(requestedState.upcomingAlarms?.count ?? 0),\"blockCount\":\(blocks.count),\"firstStartAt\":\(firstStartJson),\"groupId\":\(groupIdJson),\"lastEndAt\":\(lastEndJson),\"payloadBytes\":\(data.count),\"runId\":\(runIdJson),\"spanMinutes\":\(spanMinutes)}")
                }
                await waitForActive()
                guard generation == (self.startGenerations[scope] ?? 0), !Task.isCancelled else {
                    await fresh.end(nil, dismissalPolicy: .immediate)
                    return
                }
                WidgetSnapshotStore.diag("primed activity \(fresh.id)")
                await fresh.update(
                    ActivityContent(
                        state: requestedState, staleDate: nil, relevanceScore: 100))
                unprimedActivityIds.remove(fresh.id)
                for old in activities
                where old.id != fresh.id && activityMatchesRun(
                    old,
                    runId: matchingRunId(for: requestedState),
                    fallbackGroupId: requestedState.group.id) {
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
            guard var state = decodeActivity(call) else {
                call.resolve(["count": -1])
                return
            }
            if state.executionRunId?.isEmpty != false,
               let runId = call.getString("runId"), !runId.isEmpty {
                state.executionRunId = runId
            }
            // Stray retire is scoped to this run: sibling runs' activities
            // are legitimate and must neither be updated nor ended here.
            // Within the run, an activity that renders another plan, holds
            // a token the backend already 410'd, or isn't the registered one
            // can only linger as a frozen card — end it instead of updating.
            // Unprimed activities get a grace pass: a request that hasn't
            // primed yet isn't the stray. `count` reports only activities
            // that took the update — 0 tells JS the activity is gone
            // (dismissed/expired) and it should restart.
            let keepId = call.getString("keepActivityId")
            let deadIds = Set(call.getArray("deadActivityIds") as? [String] ?? [])
            let updateRunId = matchingRunId(for: state)
            let live = activities
            NSLog("[TimeBlock] updateLiveActivity: %d activities", live.count)
            Task { @MainActor in
                let appActive = UIApplication.shared.applicationState == .active
                var updated = 0
                for activity in live {
                    if !activityMatchesRun(
                        activity,
                        runId: updateRunId,
                        fallbackGroupId: state.group.id) {
                        continue
                    }
                    let unprimed = unprimedActivityIds.contains(activity.id)
                    let isStray =
                        deadIds.contains(activity.id)
                        || (!unprimed && (
                            activity.attributes.groupName != state.group.name
                            || activity.attributes.groupColor != state.group.color
                            || (keepId != nil && activity.id != keepId)))
                    if isStray {
                        WidgetSnapshotStore.diag("retire stray activity \(activity.id)")
                        Task {
                            await activity.end(nil, dismissalPolicy: .immediate)
                        }
                        continue
                    }
                    // Kept activities count as live even when this update
                    // is suppressed — counting only updated ones would
                    // read 0 mid-prime and trigger a spurious restart.
                    updated += 1
                    // An update landing on an un-primed activity while the
                    // app isn't .active could become its bricking "first
                    // update" — drop it; the deferred prime is the safe
                    // first touch.
                    if !appActive && unprimed {
                        WidgetSnapshotStore.diag(
                            "update suppressed (unprimed) \(activity.id)")
                        continue
                    }
                    WidgetSnapshotStore.diag(
                        "app update → \(activity.id) state=\(activity.activityState)")
                    Task {
                        await activity.update(
                            ActivityContent(
                                state: state, staleDate: nil, relevanceScore: 100))
                    }
                }
                call.resolve(["count": updated])
            }
            return
        }
        #endif
        call.resolve(["count": -1])
    }

    @objc func endLiveActivity(_ call: CAPPluginCall) {
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let activityOnly = call.getBool("activityOnly") ?? false
            let runId = call.getString("runId")
            Task { @MainActor in
                await self.endLiveActivityNow(activityOnly: activityOnly, runId: runId)
                call.resolve()
            }
            return
        }
        #endif
        call.resolve()
    }

    #if canImport(ActivityKit)
    @available(iOS 16.2, *)
    @MainActor private func cancelPendingStart(runId: String? = nil) {
        func cancelScope(_ scope: String) {
            let nextGeneration = (startGenerations[scope] ?? 0) + 1
            startGenerations[scope] = nextGeneration
            startCoordinators[scope]?.cancel()
            startCoordinators.removeValue(forKey: scope)
            let calls = pendingStartCalls[scope] ?? []
            pendingStartCalls.removeValue(forKey: scope)
            pendingStartStates.removeValue(forKey: scope)
            calls.forEach {
                $0.reject(
                    "Live Activity start canceled because no plan is running",
                    nil,
                    nil)
            }
        }

        if let runId, !runId.isEmpty {
            cancelScope(runId)
            return
        }
        if runId != nil {
            cancelScope("legacy")
            return
        }
        for scope in Array(startCoordinators.keys) {
            cancelScope(scope)
        }
        for scope in Array(pendingStartCalls.keys) {
            cancelScope(scope)
        }
    }

    @available(iOS 16.2, *)
    private func endAllNow() async {
        for activity in activities {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }

    @available(iOS 16.2, *)
    @MainActor private func endLiveActivityNow(
        activityOnly: Bool = false,
        runId: String? = nil
    ) async {
        cancelPendingStart(runId: runId)
        let scopedRunId = runId?.isEmpty == false ? runId : nil
        let retiring = activities.filter {
            activityMatchesRun($0, runId: scopedRunId)
        }
        WidgetSnapshotStore.diag(
            "la-native-end count=\(retiring.count) activityOnly=\(activityOnly) runId=\(scopedRunId.map { String($0.prefix(8)) } ?? "all") ids=\(retiring.map { String($0.id.prefix(8)) }.joined(separator: ","))")
        for activity in retiring {
            let activityRunId = activity.content.state.executionRunId
            let publishRunId = activityRunId?.isEmpty == false ? activityRunId : scopedRunId
            var entry = ["activityId": activity.id]
            if !activityOnly, let publishRunId, !publishRunId.isEmpty {
                entry["runId"] = publishRunId
            }
            if activityOnly { entry["activityOnly"] = "1" }
            addPendingLaEnd(
                activityId: activity.id,
                runId: activityOnly ? nil : publishRunId,
                activityOnly: activityOnly)
            publishLaEnd(entry: entry)
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
    #endif
}
