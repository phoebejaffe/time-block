import XCTest
@testable import App

final class AlarmSyncPlanTests: XCTestCase {
    private let now = TestFixtures.baseDate

    private func uuid(_ n: Int) -> UUID {
        UUID(uuidString: String(format: "00000000-0000-0000-0000-%012d", n))!
    }

    private func desired(
        _ key: String,
        fireAt: TimeInterval,
        title: String = "Block",
        body: String = "",
        soundFile: String? = nil
    ) -> DesiredAlarm {
        DesiredAlarm(
            key: key,
            fireAt: now.addingTimeInterval(fireAt),
            title: title, body: body, soundFile: soundFile,
            groupId: "group", taskId: key)
    }

    private func system(
        _ n: Int,
        alerting: Bool = false,
        fireAt: TimeInterval? = nil
    ) -> AlarmSyncPlan.SystemAlarm {
        AlarmSyncPlan.SystemAlarm(
            id: uuid(n),
            isAlerting: alerting,
            fixedFireAt: fireAt.map { now.addingTimeInterval($0) })
    }

    private func entry(_ n: Int, signature: String) -> AlarmSyncState.Entry {
        AlarmSyncState.Entry(uuid: uuid(n).uuidString, signature: signature)
    }

    private func matchingSignature(for alarm: DesiredAlarm) -> String {
        TimeBlockAlarmStore.signature(for: alarm)
    }

    /// Sequential deterministic UUIDs stand in for the fresh replacement ids.
    private func makeUUIDGenerator(from start: Int = 1000) -> () -> UUID {
        var next = start
        return {
            next += 1
            return self.uuid(next)
        }
    }

    private func cancellations(
        _ plan: AlarmSyncPlan
    ) -> [(id: UUID, reason: AlarmSyncPlan.CancellationReason)] {
        plan.reconciliation.compactMap { step in
            if case .cancel(let id, let reason) = step { return (id, reason) }
            return nil
        }
    }

    private func scheduleAttempts(_ plan: AlarmSyncPlan) -> [AlarmSyncPlan.ScheduleAttempt] {
        plan.actions.compactMap { action in
            if case .schedule(let attempt) = action { return attempt }
            return nil
        }
    }

    // MARK: - due/alerting predicate

    func testDueWindowBoundaries() {
        XCTAssertTrue(AlarmSyncPlan.isDueOrAlerting(system(1, alerting: true), now: now))
        XCTAssertTrue(AlarmSyncPlan.isDueOrAlerting(system(1, fireAt: -120), now: now))
        XCTAssertFalse(AlarmSyncPlan.isDueOrAlerting(system(1, fireAt: -121), now: now))
        // Not yet fired and not alerting: a future fire time is never "due".
        XCTAssertFalse(AlarmSyncPlan.isDueOrAlerting(system(1, fireAt: 1), now: now))
        // Unscheduled or non-fixed alarms are never due.
        XCTAssertFalse(AlarmSyncPlan.isDueOrAlerting(system(1), now: now))
    }

    // MARK: - reuse on exact match

    func testExactSignatureMatchIsReusedNotRescheduled() {
        let alarm = desired("group:block:alarm", fireAt: 600)
        var stored = AlarmSyncState()
        stored.alarms[alarm.key] = entry(1, signature: matchingSignature(for: alarm))

        let plan = AlarmSyncPlan.makePlan(
            desired: [alarm],
            stored: stored,
            systemAlarms: [system(1, fireAt: 600)],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(plan.actions, [.reuse(
            key: alarm.key, uuid: uuid(1), signature: matchingSignature(for: alarm))])
        XCTAssertEqual(plan.reusableIds, [uuid(1)])
        XCTAssertTrue(cancellations(plan).isEmpty)
        XCTAssertTrue(scheduleAttempts(plan).isEmpty)
        XCTAssertEqual(plan.futureCount, 1)
        XCTAssertEqual(plan.skippedCount, 0)
    }

    func testReuseRequiresTheSystemRegistrationToStillExist() {
        let alarm = desired("group:block:alarm", fireAt: 600)
        var stored = AlarmSyncState()
        stored.alarms[alarm.key] = entry(1, signature: matchingSignature(for: alarm))

        let plan = AlarmSyncPlan.makePlan(
            desired: [alarm],
            stored: stored,
            systemAlarms: [], // registration is gone
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(scheduleAttempts(plan).count, 1)
        // The orphaned stored id is still cancelled (a no-op against the
        // system, but it is the original housekeeping behavior).
        XCTAssertEqual(
            cancellations(plan).map { $0.reason }, [.storedNotReusable])
    }

    // MARK: - replace on drift

    func testSignatureDriftReplacesWithAFreshUUID() {
        let alarm = desired("group:block:alarm", fireAt: 600)
        var stored = AlarmSyncState()
        stored.alarms[alarm.key] = entry(1, signature: "stale-signature")

        let plan = AlarmSyncPlan.makePlan(
            desired: [alarm],
            stored: stored,
            systemAlarms: [system(1, fireAt: 600)],
            now: now,
            makeUUID: makeUUIDGenerator())

        let attempts = scheduleAttempts(plan)
        XCTAssertEqual(attempts.count, 1)
        XCTAssertEqual(attempts.first?.uuid, uuid(1001))
        XCTAssertNotEqual(attempts.first?.uuid, uuid(1))
        XCTAssertEqual(attempts.first?.signature, matchingSignature(for: alarm))
        XCTAssertEqual(cancellations(plan).map { $0.id }, [uuid(1)])
        XCTAssertEqual(cancellations(plan).map { $0.reason }, [.storedNotReusable])
    }

    // MARK: - due/alerting preservation

    func testAlertingStoredAlarmIsPreservedEvenWhenUndesired() {
        var stored = AlarmSyncState()
        stored.alarms["group:block:alarm"] = entry(1, signature: "stale-signature")

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [system(1, alerting: true, fireAt: -5)],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(plan.preservedEntries["group:block:alarm"]?.uuid, uuid(1).uuidString)
        XCTAssertTrue(cancellations(plan).isEmpty)
        // Quirk pinned from the original two-pass loop: a preserved stored
        // alarm is *also* seen by the untracked sweep and logged again.
        XCTAssertEqual(plan.reconciliation, [
            .preserveStoredDue(key: "group:block:alarm", id: uuid(1)),
            .preserveUntrackedDue(id: uuid(1)),
        ])
    }

    func testStoredAlarmInsideDueWindowIsPreservedOutsideItIsCancelled() {
        var stored = AlarmSyncState()
        stored.alarms["due"] = entry(1, signature: "stale")
        stored.alarms["expired"] = entry(2, signature: "stale")

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [
                system(1, fireAt: -60),   // fired a minute ago — still due
                system(2, fireAt: -600),  // fired ten minutes ago — stale
            ],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(plan.preservedEntries["due"]?.uuid, uuid(1).uuidString)
        XCTAssertNil(plan.preservedEntries["expired"])
        XCTAssertEqual(cancellations(plan).map { $0.id }, [uuid(2)])
    }

    func testUnparseableStoredUUIDsAreSilentlyDropped() {
        var stored = AlarmSyncState()
        stored.alarms["broken"] = AlarmSyncState.Entry(
            uuid: "not-a-uuid", signature: "stale")

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertTrue(plan.reconciliation.isEmpty)
        XCTAssertTrue(plan.preservedEntries.isEmpty)
    }

    // MARK: - stale test-alarm harvest

    func testStaleTestAlarmIsHarvestedAndUntracked() {
        let testId = uuid(7)
        var stored = AlarmSyncState()
        stored.testAlarmIds = [testId.uuidString]

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [system(7, fireAt: -600)],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(cancellations(plan).map { $0.reason }, [.testAlarmStale])
        XCTAssertEqual(plan.survivingTestAlarmIds, [])
    }

    func testPendingAndAlertingTestAlarmsSurvive() {
        var stored = AlarmSyncState()
        stored.testAlarmIds = [uuid(7).uuidString, uuid(8).uuidString]

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [
                system(7, fireAt: 300),           // still pending
                system(8, alerting: true, fireAt: -600),  // ringing right now
            ],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertTrue(cancellations(plan).isEmpty)
        XCTAssertEqual(
            plan.survivingTestAlarmIds,
            [uuid(7).uuidString, uuid(8).uuidString])
    }

    func testTestAlarmMissingFromSystemIsDroppedWithoutACancel() {
        var stored = AlarmSyncState()
        stored.testAlarmIds = [uuid(7).uuidString, "not-a-uuid"]

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertTrue(cancellations(plan).isEmpty)
        XCTAssertEqual(plan.survivingTestAlarmIds, [])
    }

    // MARK: - untracked system sweep

    func testUntrackedSystemAlarmsAreCancelledUnlessDue() {
        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: AlarmSyncState(),
            systemAlarms: [
                system(1, fireAt: 3600),          // foreign future alarm
                system(2, alerting: true),        // ringing right now
                system(3, fireAt: -30),           // inside the due window
            ],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(cancellations(plan).map { $0.id }, [uuid(1)])
        XCTAssertEqual(cancellations(plan).map { $0.reason }, [.systemNotDesired])
        XCTAssertEqual(
            plan.reconciliation.filter {
                if case .preserveUntrackedDue = $0 { return true }
                return false
            }.count,
            2)
    }

    // MARK: - ordering and the maximumLimitReached break contract

    func testActionsAreInAscendingFireOrderInterleavingReuseAndSchedule() {
        let reused = desired("group:reused:alarm", fireAt: 900)
        var stored = AlarmSyncState()
        stored.alarms[reused.key] = entry(1, signature: matchingSignature(for: reused))

        let early = desired("group:early:alarm", fireAt: 300)
        let late = desired("group:late:alarm", fireAt: 1800)
        let plan = AlarmSyncPlan.makePlan(
            // Deliberately unordered input.
            desired: [late, reused, early],
            stored: stored,
            systemAlarms: [system(1, fireAt: 900)],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(plan.futureAlarms.map { $0.key }, [early.key, reused.key, late.key])
        XCTAssertEqual(plan.actions.count, 3)
        guard case .schedule = plan.actions[0],
              case .reuse = plan.actions[1],
              case .schedule = plan.actions[2]
        else {
            return XCTFail("expected schedule/reuse/schedule, got \(plan.actions)")
        }
        // The maximumLimitReached contract: the sync loop breaks at the
        // failing index, so every action past the break — including reuse
        // bookkeeping — is dropped from the next state. Ordering is what
        // makes that tail well-defined.
    }

    func testPastDesiredAlarmsAreSkippedNotScheduled() {
        let past = desired("group:past:alarm", fireAt: -60)
        let future = desired("group:future:alarm", fireAt: 600)

        let plan = AlarmSyncPlan.makePlan(
            desired: [past, future],
            stored: AlarmSyncState(),
            systemAlarms: [],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertEqual(plan.skippedCount, 1)
        XCTAssertEqual(plan.futureCount, 1)
        XCTAssertEqual(scheduleAttempts(plan).map { $0.alarm.key }, [future.key])
    }

    // MARK: - empty inputs

    func testEmptyInputsProduceNoWork() {
        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: AlarmSyncState(),
            systemAlarms: [],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertTrue(plan.actions.isEmpty)
        XCTAssertTrue(plan.reconciliation.isEmpty)
        XCTAssertTrue(plan.preservedEntries.isEmpty)
        XCTAssertEqual(plan.survivingTestAlarmIds, [])
        XCTAssertEqual(plan.futureCount, 0)
        XCTAssertEqual(plan.skippedCount, 0)
    }

    func testEmptyDesiredSetCancelsEverythingStored() {
        var stored = AlarmSyncState()
        stored.alarms["group:block:alarm"] = entry(1, signature: "stale")

        let plan = AlarmSyncPlan.makePlan(
            desired: [],
            stored: stored,
            systemAlarms: [system(1, fireAt: 600)],
            now: now,
            makeUUID: makeUUIDGenerator())

        XCTAssertTrue(plan.actions.isEmpty)
        XCTAssertEqual(cancellations(plan).map { $0.id }, [uuid(1)])
    }

    // MARK: - idempotency

    func testApplyingTheResultYieldsNoWorkOnTheSecondPass() {
        let alarmA = desired("group:a:alarm", fireAt: 600, title: "A")
        let alarmB = desired("group:b:alarm", fireAt: 1200, title: "B")

        var generated = 0
        let first = AlarmSyncPlan.makePlan(
            desired: [alarmA, alarmB],
            stored: AlarmSyncState(),
            systemAlarms: [],
            now: now,
            makeUUID: {
                generated += 1
                return self.uuid(1000 + generated)
            })
        XCTAssertEqual(scheduleAttempts(first).count, 2)

        // Simulate a fully successful sync: every scheduled alarm is live in
        // the system and recorded in the stored state.
        var stored = AlarmSyncState()
        var systemAfter: [AlarmSyncPlan.SystemAlarm] = []
        for attempt in scheduleAttempts(first) {
            stored.alarms[attempt.alarm.key] = AlarmSyncState.Entry(
                uuid: attempt.uuid.uuidString, signature: attempt.signature)
            systemAfter.append(AlarmSyncPlan.SystemAlarm(
                id: attempt.uuid,
                isAlerting: false,
                fixedFireAt: attempt.alarm.fireAt))
        }
        stored.testAlarmIds = first.survivingTestAlarmIds

        var secondGenerationCount = 0
        let second = AlarmSyncPlan.makePlan(
            desired: [alarmA, alarmB],
            stored: stored,
            systemAlarms: systemAfter,
            now: now,
            makeUUID: {
                secondGenerationCount += 1
                return self.uuid(2000 + secondGenerationCount)
            })

        XCTAssertEqual(second.actions.count, 2)
        for action in second.actions {
            guard case .reuse = action else {
                return XCTFail("second pass should only reuse, got \(action)")
            }
        }
        XCTAssertTrue(second.reconciliation.isEmpty)
        XCTAssertEqual(secondGenerationCount, 0)
    }
}
