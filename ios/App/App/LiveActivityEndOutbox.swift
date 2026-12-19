import Foundation

/// Persistent, account-scoped outbox for Live Activity end publishes. The
/// storage shape stays stringly typed because entries already exist in
/// UserDefaults on user devices and because v1 stored bare activity ids.
/// Keeping the mutation rules here makes them testable without networking,
/// ActivityKit, or a running webview.
struct LiveActivityEndOutbox {
    static let defaultStorageKey = "timeblock.pendingLaEndIds"
    static let entryLimit = 20

    let defaults: UserDefaults
    let storageKey: String

    init(
        defaults: UserDefaults = .standard,
        storageKey: String = LiveActivityEndOutbox.defaultStorageKey
    ) {
        self.defaults = defaults
        self.storageKey = storageKey
    }

    func entries() -> [[String: String]] {
        if let entries = defaults.array(forKey: storageKey) as? [[String: String]] {
            return entries.filter { !$0.isEmpty }
        }
        // v1 stored bare activity ids.
        return (defaults.stringArray(forKey: storageKey) ?? [])
            .map { ["activityId": $0] }
    }

    static func key(for entry: [String: String]) -> String {
        if let runId = entry["runId"], !runId.isEmpty { return "run:\(runId)" }
        let scope = entry["activityOnly"] == "1" ? "activity-only" : "activity"
        return "\(scope):\(entry["activityId"] ?? "")"
    }

    static func isActivityOnly(_ entry: [String: String]) -> Bool {
        entry["activityOnly"] == "1" || entry["activityOnly"] == "true"
    }

    func save(_ entries: [[String: String]]) {
        var seen = Set<String>()
        let unique = entries.filter { seen.insert(Self.key(for: $0)).inserted }
        defaults.set(Array(unique.suffix(Self.entryLimit)), forKey: storageKey)
    }

    func add(
        activityId: String,
        runId: String?,
        activityOnly: Bool = false,
        accountUid: String?
    ) {
        guard !activityId.isEmpty || runId?.isEmpty == false else { return }
        var entry = [String: String]()
        if !activityId.isEmpty { entry["activityId"] = activityId }
        if let runId, !runId.isEmpty { entry["runId"] = runId }
        if activityOnly { entry["activityOnly"] = "1" }
        if let accountUid, !accountUid.isEmpty { entry["uid"] = accountUid }
        save(entries() + [entry])
    }

    func remove(_ entry: [String: String]) {
        let key = Self.key(for: entry)
        save(entries().filter { Self.key(for: $0) != key })
    }

    /// Count one durable server non-acceptance against the entry, returning
    /// the new total. Transport failures stay uncounted: they retry on the
    /// next drain regardless, since connectivity eventually recovers.
    @discardableResult
    func incrementAttempt(for entry: [String: String]) -> Int {
        let key = Self.key(for: entry)
        var attempts = 0
        save(entries().map { candidate in
            guard Self.key(for: candidate) == key else { return candidate }
            var updated = candidate
            attempts = (Int(candidate["attempts"] ?? "") ?? 0) + 1
            updated["attempts"] = String(attempts)
            return updated
        })
        return attempts
    }

    /// Entries that may publish under the device credential's current account.
    /// Entries stamped for a different signed-in user stay dormant; unstamped
    /// legacy entries predate account scoping and remain drainable.
    func entriesEligibleForDrain(currentAccountUid: String?) -> [[String: String]] {
        entries().filter { entry in
            if let entryUid = entry["uid"], !entryUid.isEmpty,
               let current = currentAccountUid, !current.isEmpty,
               entryUid != current {
                return false
            }
            return true
        }
    }

    /// What one end-publish attempt established about the server-side end.
    enum PublishOutcome {
        /// 2xx without a body-level refusal — the end is durably recorded.
        case accepted
        /// The server definitively refused the end (2xx carrying
        /// `endedAccepted: false`): the target doc is almost always already
        /// gone, so the end's goal state is reached and retrying changes
        /// nothing. Non-2xx statuses are *not* durable refusals.
        case durablyRejected
        /// Transport failure or a non-accepting status — nothing was
        /// established, so the entry simply retries on the next drain.
        case inconclusive
    }

    /// Strikes a durably rejected entry accrues before being dropped. Without
    /// a budget, ends for already-gone docs retried forever at every wake
    /// (the overnight zombie-end storm, Dec 17 2026).
    static let maxDurableRejections = 6

    /// An entry's fate after one publish attempt. `durableRejections` is the
    /// entry's strike count *including* this attempt when the outcome was a
    /// durable rejection (and is ignored otherwise): accepted ends are
    /// removed at any count, inconclusive attempts never drop the entry.
    static func shouldRemoveAfterPublish(
        outcome: PublishOutcome, durableRejections: Int
    ) -> Bool {
        switch outcome {
        case .accepted:
            return true
        case .durablyRejected:
            return durableRejections >= maxDurableRejections
        case .inconclusive:
            return false
        }
    }
}
