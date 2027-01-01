import XCTest
@testable import App

final class LiveActivityLineageTests: XCTestCase {
    private func snapshot(
        executingGroupId: String? = "group",
        executionRunId: String? = "run-current"
    ) -> WidgetSnapshot {
        TestFixtures.snapshot(
            groups: [TestFixtures.group(
                executingGroupId ?? "inactive",
                executing: executingGroupId != nil,
                blocks: [TestFixtures.block("block", start: 0, end: 60)])],
            executionRunId: executionRunId)
    }

    func testMissingSnapshotIsUnjudgableAndSurvives() {
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "run-old",
                activityGroupId: "other",
                snapshot: nil))
    }

    func testMatchingRunIdsAreLegitimateEvenWhenGroupDoesNotMatch() {
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "run-current",
                activityGroupId: "other",
                snapshot: snapshot()))
    }

    func testMismatchedRunIdsAreZombiesEvenWhenGroupMatches() {
        XCTAssertTrue(
            LiveActivityLineage.isZombie(
                activityRunId: "run-old",
                activityGroupId: "group",
                snapshot: snapshot()))
    }

    func testMissingActivityRunIdFallsBackToExecutingGroupMatch() {
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: nil,
                activityGroupId: "group",
                snapshot: snapshot()))
        XCTAssertTrue(
            LiveActivityLineage.isZombie(
                activityRunId: nil,
                activityGroupId: "other",
                snapshot: snapshot()))
    }

    func testMissingSnapshotRunIdFallsBackToExecutingGroupMatch() {
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "run-old",
                activityGroupId: "group",
                snapshot: snapshot(executionRunId: nil)))
        XCTAssertTrue(
            LiveActivityLineage.isZombie(
                activityRunId: "run-old",
                activityGroupId: "other",
                snapshot: snapshot(executionRunId: nil)))
    }

    func testEmptyRunIdsAreTreatedAsMissing() {
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "",
                activityGroupId: "group",
                snapshot: snapshot(executionRunId: "")))
    }

    func testNoExecutingGroupFailsLegacyGroupFallback() {
        XCTAssertTrue(
            LiveActivityLineage.isZombie(
                activityRunId: nil,
                activityGroupId: "inactive",
                snapshot: snapshot(executingGroupId: nil, executionRunId: nil)))
    }

    func testEveryConcurrentRunIdIsLegitimate() {
        let multi = TestFixtures.snapshot(
            groups: [
                TestFixtures.group(
                    "group-a", executing: true,
                    blocks: [TestFixtures.block("block-a", start: 0, end: 60)]),
                TestFixtures.group(
                    "group-b", executing: true,
                    blocks: [TestFixtures.block("block-b", start: 0, end: 60)]),
            ],
            executionRunId: "run-a",
            executionRuns: [
                WidgetSnapshot.ExecutionRun(runId: "run-a", groupId: "group-a"),
                WidgetSnapshot.ExecutionRun(runId: "run-b", groupId: "group-b"),
            ])
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "run-a",
                activityGroupId: "group-a",
                snapshot: multi))
        XCTAssertFalse(
            LiveActivityLineage.isZombie(
                activityRunId: "run-b",
                activityGroupId: "group-b",
                snapshot: multi))
        XCTAssertTrue(
            LiveActivityLineage.isZombie(
                activityRunId: "run-ended",
                activityGroupId: "group-a",
                snapshot: multi))
    }
}
