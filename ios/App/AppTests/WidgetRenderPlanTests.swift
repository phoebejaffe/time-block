import XCTest
@testable import App

final class WidgetRenderPlanTests: XCTestCase {
    private let now = TestFixtures.baseDate

    // MARK: - compact countdown target

    func testHourLongCurrentBlockUsesNarrowComponents() {
        // Boundary: exactly 3600s qualifies (>= comparison).
        let current = TestFixtures.block("a", start: 0, end: 3600)
        XCTAssertEqual(
            WidgetRenderPlan.compactCountdownTarget(current: current, next: nil),
            .narrowComponents(endAt: current.endAt))
    }

    func testShortCurrentBlockCountsDownToItsEndInSeconds() {
        let current = TestFixtures.block("a", start: 0, end: 3599)
        XCTAssertEqual(
            WidgetRenderPlan.compactCountdownTarget(current: current, next: nil),
            .timer(date: current.endAt))
    }

    func testShortCurrentBlockWinsOverNextBlock() {
        let current = TestFixtures.block("a", start: 0, end: 600)
        let next = TestFixtures.block("b", start: 900, end: 1500)
        XCTAssertEqual(
            WidgetRenderPlan.compactCountdownTarget(current: current, next: next),
            .timer(date: current.endAt))
    }

    func testLongCurrentBlockWinsOverNextBlock() {
        let current = TestFixtures.block("a", start: 0, end: 7200)
        let next = TestFixtures.block("b", start: 7200, end: 7800)
        XCTAssertEqual(
            WidgetRenderPlan.compactCountdownTarget(current: current, next: next),
            .narrowComponents(endAt: current.endAt))
    }

    func testGapBetweenBlocksCountsDownToTheNextStart() {
        let next = TestFixtures.block("b", start: 900, end: 1500)
        XCTAssertEqual(
            WidgetRenderPlan.compactCountdownTarget(current: nil, next: next),
            .timer(date: next.startAt))
    }

    func testNoCurrentAndNoNextRendersNothing() {
        XCTAssertNil(WidgetRenderPlan.compactCountdownTarget(current: nil, next: nil))
    }

    // MARK: - plan summary copy

    func testPlanSummaryNilWithoutAnInterval() {
        XCTAssertNil(WidgetRenderPlan.planSummary(interval: nil))
    }

    func testPlanSummaryCopyWrapsThePlanSpan() {
        let interval = now...now.addingTimeInterval(8 * 3600)
        let summary = WidgetRenderPlan.planSummary(interval: interval)
        // The times are locale-formatted, so pin the invariant copy:
        // fixed prefix, fixed connective, non-empty rendered times.
        XCTAssertNotNil(summary)
        XCTAssertTrue(summary?.hasPrefix("Plan started at ") == true)
        XCTAssertTrue(summary?.contains(" and ended at ") == true)
        let parts = summary?.components(separatedBy: " and ended at ")
        XCTAssertEqual(parts?.count, 2)
        XCTAssertFalse(parts?[0].replacingOccurrences(of: "Plan started at ", with: "").isEmpty ?? true)
        XCTAssertFalse(parts?[1].isEmpty ?? true)
    }

    // MARK: - widget timeline planning

    func testTimelineEntriesCoverBoundariesInsideTheHorizonSorted() {
        let boundaries: Set<Date> = [
            now,
            now.addingTimeInterval(600),
            now.addingTimeInterval(300),
            now.addingTimeInterval(25 * 3600), // beyond a 24h horizon
        ]
        let plan = WidgetRenderPlan.timeline(
            boundaries: boundaries,
            now: now,
            horizon: now.addingTimeInterval(24 * 3600))

        XCTAssertEqual(plan.entryDates, [
            now,
            now.addingTimeInterval(300),
            now.addingTimeInterval(600),
        ])
    }

    func testTimelineReloadIsTheNextBoundaryEvenBeyondTheHorizon() {
        // The reload date is deliberately not clamped to the horizon: a plan
        // whose next boundary is days out must not wake uselessly at +24h.
        let farBoundary = now.addingTimeInterval(48 * 3600)
        let plan = WidgetRenderPlan.timeline(
            boundaries: [now, farBoundary],
            now: now,
            horizon: now.addingTimeInterval(24 * 3600))

        XCTAssertEqual(plan.reloadAfter, farBoundary)
    }

    func testTimelineReloadFallsBackToTheHorizonWithNoFutureBoundary() {
        let plan = WidgetRenderPlan.timeline(
            boundaries: [now],
            now: now,
            horizon: now.addingTimeInterval(24 * 3600))

        XCTAssertEqual(plan.reloadAfter, now.addingTimeInterval(24 * 3600))
    }

    func testBoundaryExactlyAtTheHorizonIsMaterialized() {
        let horizon = now.addingTimeInterval(24 * 3600)
        let plan = WidgetRenderPlan.timeline(
            boundaries: [now, horizon],
            now: now,
            horizon: horizon)

        XCTAssertTrue(plan.entryDates.contains(horizon))
    }

    // MARK: - Delay-5 target field selection

    func testDelayFiveTargetCarriesAllMetadataFields() {
        let fireAt = Date(timeIntervalSince1970: 1_700_000_000)
        let intent = DelayFiveMinutesIntent(
            alarmId: "alarm-id",
            targetGroupId: "group",
            targetTaskId: "block",
            targetFireAt: fireAt)

        XCTAssertEqual(intent.alarmId, "alarm-id")
        XCTAssertEqual(intent.groupId, "group")
        XCTAssertEqual(intent.taskId, "block")
        XCTAssertEqual(intent.alarmFireAt, "2023-11-14T22:13:20.000Z")
    }

    func testDelayFiveTargetFallsBackToEmptyStringsWithoutMetadata() {
        let intent = DelayFiveMinutesIntent(
            alarmId: "alarm-id",
            targetGroupId: nil,
            targetTaskId: nil,
            targetFireAt: nil)

        XCTAssertEqual(intent.groupId, "")
        XCTAssertEqual(intent.taskId, "")
        XCTAssertEqual(intent.alarmFireAt, "")
    }

    func testIsoFireAtStringUsesFractionalSeconds() {
        let withFraction = Date(timeIntervalSince1970: 1_700_000_000.25)
        XCTAssertEqual(
            DelayFiveMinutesIntent.isoFireAtString(withFraction),
            "2023-11-14T22:13:20.250Z")
    }
}
