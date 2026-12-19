import Foundation

/// Pure desired-set reconciliation for AlarmKit synchronization. The plugin
/// projects `AlarmKit.Alarm` values into plain-data `SystemAlarm` summaries,
/// asks for a plan, then performs every side effect (cancel/schedule) itself.
/// Keeping the rules here makes the reuse/replace/preserve/harvest decisions
/// testable without AlarmKit, a daemon, or a running device.
struct AlarmSyncPlan {
    /// Plain-data projection of one system alarm. `fixedFireAt` is nil for
    /// unscheduled alarms and non-fixed schedules, matching the original
    /// `guard case .fixed` reads.
    struct SystemAlarm: Equatable {
        var id: UUID
        var isAlerting: Bool
        var fixedFireAt: Date?
    }

    /// One desired alarm that must be (re)scheduled with a fresh UUID.
    /// Replacements intentionally receive a fresh UUID: AlarmKit
    /// presentations are Live-Activity-backed, and reusing a just-cancelled
    /// id can leave the system alert surface in a degraded state.
    struct ScheduleAttempt: Equatable {
        var alarm: DesiredAlarm
        var uuid: UUID
        var signature: String
    }

    /// Ordered per-desired-alarm work, in ascending fire order — the same
    /// sequence the original sync loop walked, so a maximumLimitReached
    /// break at index N drops exactly the same tail (including any reuse
    /// entries past the break).
    enum Action: Equatable {
        case reuse(key: String, uuid: UUID, signature: String)
        case schedule(ScheduleAttempt)
    }

    enum CancellationReason: String, Equatable {
        case storedNotReusable = "stored-not-reusable"
        case testAlarmStale = "test-alarm-stale"
        case systemNotDesired = "system-not-desired"
    }

    /// Ordered reconciliation work against stored/system state. The sequence
    /// matches the original two passes: stored entries first, then the
    /// system-alarm sweep in system list order.
    enum ReconciliationStep: Equatable {
        case cancel(id: UUID, reason: CancellationReason)
        case preserveStoredDue(key: String, id: UUID)
        case preserveUntrackedDue(id: UUID)
    }

    var actions: [Action]
    var reconciliation: [ReconciliationStep]
    /// Desired alarms still in the future, ascending fire order — the exact
    /// sequence `actions` walks.
    var futureAlarms: [DesiredAlarm]
    /// Stored entries whose system alarm is due/alerting right now — they
    /// seed the next sync state so the fire-time race never untracks them.
    var preservedEntries: [String: AlarmSyncState.Entry]
    var survivingTestAlarmIds: [String]
    /// Unique system alarm ids reused by exact-signature matches.
    var reusableIds: Set<UUID>
    var futureCount: Int
    var skippedCount: Int

    /// A routine desired-set sync can cross the fire instant while it is
    /// awaiting the daemon. Never let that race delete a one-shot alarm that
    /// is due right now; explicit cancelAlarms still removes it.
    static let duePreservationWindow: TimeInterval = 120

    static func isDueOrAlerting(_ alarm: SystemAlarm, now: Date) -> Bool {
        if alarm.isAlerting { return true }
        guard let fireAt = alarm.fixedFireAt else { return false }
        return fireAt <= now && now.timeIntervalSince(fireAt) <= duePreservationWindow
    }

    static func makePlan(
        desired: [DesiredAlarm],
        stored: AlarmSyncState,
        systemAlarms: [SystemAlarm],
        now: Date,
        makeUUID: () -> UUID = UUID.init
    ) -> AlarmSyncPlan {
        let future = desired
            .filter { $0.fireAt > now }
            .sorted { $0.fireAt < $1.fireAt }
        let systemIds = Set(systemAlarms.map { $0.id })
        let systemById = Dictionary(uniqueKeysWithValues: systemAlarms.map { ($0.id, $0) })

        // Reuse the existing system alarm only when this exact payload is
        // already active — same key, same signature, still registered.
        var reusableByKey: [String: (id: UUID, signature: String)] = [:]
        var reusableIds = Set<UUID>()
        for alarm in future {
            let signature = TimeBlockAlarmStore.signature(for: alarm)
            guard let entry = stored.alarms[alarm.key],
                  entry.signature == signature,
                  let id = UUID(uuidString: entry.uuid),
                  systemIds.contains(id)
            else { continue }
            reusableByKey[alarm.key] = (id, signature)
            reusableIds.insert(id)
        }

        var reconciliation: [ReconciliationStep] = []
        var cancelledIds = Set<UUID>()
        var preservedEntries: [String: AlarmSyncState.Entry] = [:]
        func planCancel(_ id: UUID, _ reason: CancellationReason) {
            guard !cancelledIds.contains(id), !reusableIds.contains(id) else { return }
            cancelledIds.insert(id)
            reconciliation.append(.cancel(id: id, reason: reason))
        }

        // Stored entries: due/alerting ones survive in state; everything else
        // is cancelled unless a desired alarm reuses it. Entries whose stored
        // uuid no longer parse are silently dropped from the next state.
        // (Iteration is key-sorted for determinism; the original dictionary
        // order was unspecified.)
        for key in stored.alarms.keys.sorted() {
            guard let entry = stored.alarms[key],
                  let id = UUID(uuidString: entry.uuid)
            else { continue }
            if let systemAlarm = systemById[id], isDueOrAlerting(systemAlarm, now: now) {
                preservedEntries[key] = entry
                reconciliation.append(.preserveStoredDue(key: key, id: id))
                continue
            }
            planCancel(id, .storedNotReusable)
        }

        // `syncAlarms` is a full desired-set reconciliation for this app's
        // AlarmKit namespace, so untracked system alarms are stale — except
        // ones due/alerting right now, which must survive the fire-time race.
        let testIds = Set(stored.testAlarmIds.compactMap { UUID(uuidString: $0) })
        var staleTestIds = Set<UUID>()
        for alarm in systemAlarms where !reusableIds.contains(alarm.id) {
            // Diagnostic test alarms aren't desired-set members: keep pending
            // and alerting ones, harvest registrations that fired and went stale.
            if testIds.contains(alarm.id) {
                let stillPending = alarm.fixedFireAt.map { $0 > now } ?? false
                if stillPending || isDueOrAlerting(alarm, now: now) {
                    continue
                }
                staleTestIds.insert(alarm.id)
                planCancel(alarm.id, .testAlarmStale)
                continue
            }
            if isDueOrAlerting(alarm, now: now) {
                reconciliation.append(.preserveUntrackedDue(id: alarm.id))
                continue
            }
            planCancel(alarm.id, .systemNotDesired)
        }

        let actions: [Action] = future.map { alarm in
            let signature = TimeBlockAlarmStore.signature(for: alarm)
            if let reusable = reusableByKey[alarm.key] {
                return .reuse(key: alarm.key, uuid: reusable.id, signature: reusable.signature)
            }
            return .schedule(ScheduleAttempt(alarm: alarm, uuid: makeUUID(), signature: signature))
        }

        return AlarmSyncPlan(
            actions: actions,
            reconciliation: reconciliation,
            futureAlarms: future,
            preservedEntries: preservedEntries,
            survivingTestAlarmIds: stored.testAlarmIds.filter { raw in
                guard let id = UUID(uuidString: raw) else { return false }
                return systemIds.contains(id) && !staleTestIds.contains(id)
            },
            reusableIds: reusableIds,
            futureCount: future.count,
            skippedCount: desired.count - future.count)
    }
}
