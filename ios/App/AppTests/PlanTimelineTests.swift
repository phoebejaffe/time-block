import XCTest
@testable import App

final class PlanTimelineTests: XCTestCase {
    func testOccurrenceBlocksRollExactlyAtBakedExpiryInstants() {
        let current = [TestFixtures.block("current", start: 0, end: 100)]
        let firstFuture = [TestFixtures.block("future-1", start: 100, end: 200)]
        let secondFuture = [TestFixtures.block("future-2", start: 200, end: 300)]
        let group = TestFixtures.group("group", blocks: current)
        let series = TestFixtures.series(
            currentExpiresAt: 100,
            futureOccurrences: [
                TestFixtures.occurrence(expiresAt: 200, blocks: firstFuture),
                TestFixtures.occurrence(expiresAt: 300, blocks: secondFuture),
            ])

        XCTAssertEqual(
            PlanTimeline.occurrenceBlocks(for: group, series: series, at: TestFixtures.time(99)).map(\.id),
            ["current"])
        XCTAssertEqual(
            PlanTimeline.occurrenceBlocks(for: group, series: series, at: TestFixtures.time(100)).map(\.id),
            ["future-1"])
        XCTAssertEqual(
            PlanTimeline.occurrenceBlocks(for: group, series: series, at: TestFixtures.time(199)).map(\.id),
            ["future-1"])
        XCTAssertEqual(
            PlanTimeline.occurrenceBlocks(for: group, series: series, at: TestFixtures.time(200)).map(\.id),
            ["future-2"])
        XCTAssertTrue(
            PlanTimeline.occurrenceBlocks(for: group, series: series, at: TestFixtures.time(300)).isEmpty)
    }

    func testOccurrenceBlocksWithoutSeriesKeepSnapshotBlocks() {
        let group = TestFixtures.group(
            "group",
            blocks: [TestFixtures.block("current", start: 0, end: 100)])
        XCTAssertEqual(
            PlanTimeline.occurrenceBlocks(for: group, series: nil, at: TestFixtures.time(500)).map(\.id),
            ["current"])
    }

    func testResolvePrefersExecutingGroupOverAnotherActiveGroup() {
        let executing = TestFixtures.group(
            "executing",
            executing: true,
            blocks: [TestFixtures.block("executing-block", start: 500, end: 600)])
        let active = TestFixtures.group(
            "active",
            blocks: [TestFixtures.block("active-block", start: 0, end: 100)])
        let snapshot = TestFixtures.snapshot(groups: [active, executing])

        let selection = PlanTimeline.resolve(snapshot, at: TestFixtures.time(50))
        XCTAssertEqual(selection.group?.id, "executing")
    }

    func testResolvePrefersCurrentlyActiveGroupOverLaterEndingInactiveGroup() {
        let active = TestFixtures.group(
            "active",
            blocks: [TestFixtures.block("active-block", start: 0, end: 100)])
        let laterEnding = TestFixtures.group(
            "later",
            blocks: [TestFixtures.block("later-block", start: 200, end: 1_000)])
        let snapshot = TestFixtures.snapshot(groups: [laterEnding, active])

        let selection = PlanTimeline.resolve(snapshot, at: TestFixtures.time(50))
        XCTAssertEqual(selection.group?.id, "active")
        XCTAssertEqual(selection.current?.id, "active-block")
    }

    func testResolveFallsBackToLatestEndingGroup() {
        let sooner = TestFixtures.group(
            "sooner",
            blocks: [TestFixtures.block("sooner-block", start: 200, end: 300)])
        let later = TestFixtures.group(
            "later",
            blocks: [TestFixtures.block("later-block", start: 400, end: 500)])
        let snapshot = TestFixtures.snapshot(groups: [sooner, later])

        let selection = PlanTimeline.resolve(snapshot, at: TestFixtures.time(50))
        XCTAssertEqual(selection.group?.id, "later")
        XCTAssertNil(selection.current)
        XCTAssertEqual(selection.next?.id, "later-block")
    }

    func testResolveAppliesOccurrenceRolloverBeforeChoosingGroup() {
        let current = TestFixtures.block("current", start: 0, end: 100)
        let future = TestFixtures.block("future", start: 100, end: 200)
        let group = TestFixtures.group("group", blocks: [current])
        let snapshot = TestFixtures.snapshot(
            groups: [group],
            occurrences: ["group": TestFixtures.series(
                currentExpiresAt: 100,
                futureOccurrences: [TestFixtures.occurrence(expiresAt: 200, blocks: [future])])])

        XCTAssertEqual(PlanTimeline.resolve(snapshot, at: TestFixtures.time(50)).group?.blocks.map(\.id), ["current"])
        XCTAssertEqual(PlanTimeline.resolve(snapshot, at: TestFixtures.time(100)).group?.blocks.map(\.id), ["future"])
    }

    func testCurrentAndNextBlocksIgnoreDoneBlocks() {
        let blocks = [
            TestFixtures.block("done-current", start: 0, end: 30, done: true),
            TestFixtures.block("done-future", start: 40, end: 50, done: true),
            TestFixtures.block("future", start: 60, end: 70),
        ]

        XCTAssertNil(PlanTimeline.currentBlock(in: blocks, at: TestFixtures.time(15)))
        XCTAssertEqual(
            PlanTimeline.nextBlock(in: blocks, at: TestFixtures.time(15))?.id,
            "future")
        XCTAssertEqual(
            PlanTimeline.upcomingBlocks(in: blocks, at: TestFixtures.time(15)).map(\.id),
            ["future"])
    }

    func testPreviousBlockIsTheBlockBeforeTheCurrentBlock() {
        let blocks = [
            TestFixtures.block("first", start: 0, end: 20),
            TestFixtures.block("second", start: 20, end: 40),
        ]
        XCTAssertNil(PlanTimeline.previousBlock(in: blocks, at: TestFixtures.time(10)))
        XCTAssertEqual(
            PlanTimeline.previousBlock(in: blocks, at: TestFixtures.time(25))?.id,
            "first")
    }

    func testPlanIntervalUsesFirstStartAndLastEnd() {
        let blocks = [
            TestFixtures.block("first", start: 10, end: 20),
            TestFixtures.block("second", start: 30, end: 40),
        ]
        let interval = PlanTimeline.planInterval(in: blocks)
        XCTAssertEqual(interval?.lowerBound, TestFixtures.time(10))
        XCTAssertEqual(interval?.upperBound, TestFixtures.time(40))
        XCTAssertNil(PlanTimeline.planInterval(in: []))
    }

    func testResolveOnlyPassesUpcomingAlarmsForExecutingGroups() {
        let alarms = [TestFixtures.alarm("alarm", taskId: "block", fireAt: 20)]
        let executing = TestFixtures.group(
            "executing",
            executing: true,
            blocks: [TestFixtures.block("block", start: 0, end: 30)])
        let passive = TestFixtures.group(
            "passive",
            blocks: [TestFixtures.block("block", start: 0, end: 30)])

        let executingSelection = PlanTimeline.resolve(
            TestFixtures.snapshot(groups: [executing], upcomingAlarms: alarms),
            at: TestFixtures.time(10))
        XCTAssertEqual(executingSelection.upcomingAlarms?.map(\.key), ["alarm"])

        let passiveSelection = PlanTimeline.resolve(
            TestFixtures.snapshot(groups: [passive], upcomingAlarms: alarms),
            at: TestFixtures.time(10))
        XCTAssertNil(passiveSelection.upcomingAlarms)
    }

    func testBoundaryDatesIncludeFutureBlockAndRolloverTimesOnly() {
        let currentBlock = TestFixtures.block("current", start: 40, end: 70)
        let futureBlock = TestFixtures.block("future", start: 80, end: 90)
        let group = TestFixtures.group("group", blocks: [currentBlock])
        let snapshot = TestFixtures.snapshot(
            groups: [group],
            occurrences: ["group": TestFixtures.series(
                currentExpiresAt: 60,
                futureOccurrences: [TestFixtures.occurrence(
                    expiresAt: 100,
                    blocks: [futureBlock])])])
        var pastOnly = TestFixtures.group("past", blocks: [
            TestFixtures.block("past", start: 10, end: 20),
        ])
        pastOnly.executing = false
        let withPast = TestFixtures.snapshot(
            groups: snapshot.groups + [pastOnly],
            occurrences: snapshot.occurrences)

        let dates = PlanTimeline.boundaryDates(in: withPast, now: TestFixtures.time(50))
        XCTAssertTrue(dates.contains(TestFixtures.time(50)))
        XCTAssertTrue(dates.contains(TestFixtures.time(60)))
        XCTAssertTrue(dates.contains(TestFixtures.time(70)))
        XCTAssertTrue(dates.contains(TestFixtures.time(80)))
        XCTAssertTrue(dates.contains(TestFixtures.time(90)))
        XCTAssertTrue(dates.contains(TestFixtures.time(100)))
        XCTAssertFalse(dates.contains(TestFixtures.time(10)))
        XCTAssertFalse(dates.contains(TestFixtures.time(20)))
        XCTAssertFalse(dates.contains(TestFixtures.time(40)))
    }
}
