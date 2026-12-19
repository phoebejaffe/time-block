import XCTest
@testable import App

final class LiveActivityEndOutboxTests: XCTestCase {
    private var suiteName: String!
    private var defaults: UserDefaults!
    private var outbox: LiveActivityEndOutbox!

    override func setUpWithError() throws {
        suiteName = "LiveActivityEndOutboxTests.\(UUID().uuidString)"
        defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        outbox = LiveActivityEndOutbox(defaults: defaults)
    }

    override func tearDownWithError() throws {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        outbox = nil
        suiteName = nil
    }

    func testLegacyBareActivityIdsReadAsEntries() {
        defaults.set(["activity-a", "activity-b"], forKey: LiveActivityEndOutbox.defaultStorageKey)
        XCTAssertEqual(outbox.entries(), [
            ["activityId": "activity-a"],
            ["activityId": "activity-b"],
        ])
    }

    func testAddStoresRunScopeActivityScopeAndAccountStamp() {
        outbox.add(
            activityId: "activity-a",
            runId: "run-a",
            accountUid: "uid-a")
        XCTAssertEqual(outbox.entries(), [[
            "activityId": "activity-a",
            "runId": "run-a",
            "uid": "uid-a",
        ]])

        outbox.add(
            activityId: "activity-b",
            runId: nil,
            activityOnly: true,
            accountUid: nil)
        XCTAssertEqual(outbox.entries().last, [
            "activityId": "activity-b",
            "activityOnly": "1",
        ])
    }

    func testAddAllowsRunOnlyEndsAndRejectsEmptyEnds() {
        outbox.add(activityId: "", runId: "run-only", accountUid: nil)
        XCTAssertEqual(outbox.entries(), [["runId": "run-only"]])

        outbox.add(activityId: "", runId: nil, accountUid: nil)
        outbox.add(activityId: "", runId: "", accountUid: nil)
        XCTAssertEqual(outbox.entries().count, 1)
    }

    func testRunScopedEntriesDedupeByRunNotActivity() {
        outbox.save([
            ["activityId": "activity-first", "runId": "run-a", "attempts": "3"],
            ["activityId": "activity-second", "runId": "run-a"],
        ])
        XCTAssertEqual(outbox.entries(), [[
            "activityId": "activity-first",
            "runId": "run-a",
            "attempts": "3",
        ]])
    }

    func testActivityOnlyAndWholeActivityEndsAreDistinct() {
        outbox.save([
            ["activityId": "activity-a", "activityOnly": "1"],
            ["activityId": "activity-a"],
        ])
        XCTAssertEqual(outbox.entries().count, 2)
        XCTAssertEqual(
            Set(outbox.entries().map { LiveActivityEndOutbox.key(for: $0) }),
            ["activity-only:activity-a", "activity:activity-a"])
    }

    func testSaveKeepsTheNewestTwentyLogicalEntries() {
        outbox.save((0..<25).map { ["activityId": "activity-\($0)"] })
        let entries = outbox.entries()
        XCTAssertEqual(entries.count, 20)
        XCTAssertEqual(entries.first?["activityId"], "activity-5")
        XCTAssertEqual(entries.last?["activityId"], "activity-24")
    }

    func testActivityOnlyAcceptsCurrentAndLegacyBooleanEncodings() {
        XCTAssertTrue(LiveActivityEndOutbox.isActivityOnly(["activityOnly": "1"]))
        XCTAssertTrue(LiveActivityEndOutbox.isActivityOnly(["activityOnly": "true"]))
        XCTAssertFalse(LiveActivityEndOutbox.isActivityOnly(["activityOnly": "0"]))
        XCTAssertFalse(LiveActivityEndOutbox.isActivityOnly([:]))
    }

    func testIncrementAttemptUpdatesOnlyTheLogicalEntry() {
        outbox.save([
            ["activityId": "activity-a", "runId": "run-a"],
            ["activityId": "activity-b", "runId": "run-b"],
        ])
        let target = outbox.entries()[0]
        XCTAssertEqual(outbox.incrementAttempt(for: target), 1)
        XCTAssertEqual(outbox.entries()[0]["attempts"], "1")
        XCTAssertNil(outbox.entries()[1]["attempts"])

        XCTAssertEqual(outbox.incrementAttempt(for: outbox.entries()[0]), 2)
        XCTAssertEqual(outbox.entries()[0]["attempts"], "2")
    }

    func testRemoveUsesTheLogicalKey() {
        outbox.save([
            ["activityId": "activity-first", "runId": "run-a"],
            ["activityId": "activity-b", "runId": "run-b"],
        ])
        outbox.remove(["activityId": "different-activity", "runId": "run-a"])
        XCTAssertEqual(outbox.entries(), [[
            "activityId": "activity-b",
            "runId": "run-b",
        ]])
    }

    func testDurableRejectionsBelowBudgetKeepRetrying() {
        for strikes in 0..<LiveActivityEndOutbox.maxDurableRejections {
            XCTAssertFalse(
                LiveActivityEndOutbox.shouldRemoveAfterPublish(
                    outcome: .durablyRejected, durableRejections: strikes),
                "strikes=\(strikes) must keep the entry")
        }
    }

    func testDurableRejectionExactlyAtBudgetDropsTheEntry() {
        XCTAssertEqual(LiveActivityEndOutbox.maxDurableRejections, 6)
        XCTAssertTrue(
            LiveActivityEndOutbox.shouldRemoveAfterPublish(
                outcome: .durablyRejected, durableRejections: 6))
        XCTAssertTrue(
            LiveActivityEndOutbox.shouldRemoveAfterPublish(
                outcome: .durablyRejected, durableRejections: 7))
    }

    func testAcceptanceClearsTheEntryAtAnyStrikeCount() {
        for strikes in [0, 1, 5, 6, 20] {
            XCTAssertTrue(
                LiveActivityEndOutbox.shouldRemoveAfterPublish(
                    outcome: .accepted, durableRejections: strikes),
                "accepted must clear regardless of strikes=\(strikes)")
        }
    }

    func testInconclusiveAttemptsNeverDropTheEntry() {
        // Transport failures and non-accepting statuses establish nothing:
        // even an entry at the strike budget survives them, because only
        // durable rejections increment the count in the first place.
        for strikes in [0, 5, 6, 20] {
            XCTAssertFalse(
                LiveActivityEndOutbox.shouldRemoveAfterPublish(
                    outcome: .inconclusive, durableRejections: strikes),
                "inconclusive must never drop, strikes=\(strikes)")
        }
    }

    func testAccountScopingLeavesForeignEntriesDormant() {
        outbox.save([
            ["activityId": "activity-a", "uid": "uid-a"],
            ["activityId": "activity-b", "uid": "uid-b"],
            ["activityId": "legacy"],
        ])

        XCTAssertEqual(
            outbox.entriesEligibleForDrain(currentAccountUid: "uid-a").compactMap { $0["activityId"] },
            ["activity-a", "legacy"])
        XCTAssertEqual(
            outbox.entriesEligibleForDrain(currentAccountUid: "uid-b").compactMap { $0["activityId"] },
            ["activity-b", "legacy"])
        XCTAssertEqual(
            outbox.entriesEligibleForDrain(currentAccountUid: nil).compactMap { $0["activityId"] },
            ["activity-a", "activity-b", "legacy"])
        XCTAssertEqual(
            outbox.entriesEligibleForDrain(currentAccountUid: "").compactMap { $0["activityId"] },
            ["activity-a", "activity-b", "legacy"])
    }
}
