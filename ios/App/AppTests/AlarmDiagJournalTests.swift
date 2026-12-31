import XCTest
@testable import App

final class AlarmDiagJournalTests: XCTestCase {
    private func date(_ seconds: TimeInterval) -> Date {
        TestFixtures.baseDate.addingTimeInterval(seconds)
    }

    private func iso(_ seconds: TimeInterval) -> String {
        AlarmDiagJournal.fireAtString(date(seconds))
    }

    private func obs(
        _ n: Int,
        state: String,
        fireAt: TimeInterval? = nil
    ) -> AlarmObservation {
        AlarmObservation(
            id: String(format: "00000000-0000-0000-0000-%012d", n).uppercased(),
            state: state,
            fireAt: fireAt.map { date($0) })
    }

    // MARK: - diffLines

    func testAddedAlarmProducesAddedLine() {
        let lines = AlarmDiagJournal.diffLines(previous: [:], next: [obs(1, state: "scheduled", fireAt: 60)])
        XCTAssertEqual(lines, [
            "alarm-observe-added id=00000000 state=scheduled fire=\(iso(60))",
        ])
    }

    func testUnchangedSnapshotProducesNoLines() {
        let alarm = obs(1, state: "scheduled", fireAt: 60)
        let lines = AlarmDiagJournal.diffLines(
            previous: [alarm.id: alarm], next: [alarm])
        XCTAssertEqual(lines, [])
    }

    func testStateTransitionProducesFromToLine() {
        let before = obs(1, state: "scheduled", fireAt: 60)
        let after = obs(1, state: "alerting", fireAt: 60)
        let lines = AlarmDiagJournal.diffLines(
            previous: [before.id: before], next: [after])
        XCTAssertEqual(lines, [
            "alarm-observe-state id=00000000 from=scheduled to=alerting fire=\(iso(60))",
        ])
    }

    func testRemovedAlarmReportsLastState() {
        let before = obs(1, state: "alerting", fireAt: 60)
        let lines = AlarmDiagJournal.diffLines(
            previous: [before.id: before], next: [])
        XCTAssertEqual(lines, [
            "alarm-observe-removed id=00000000 last=alerting",
        ])
    }

    func testRemovalAfterScheduledStateIsTheNeverPresentedSignature() {
        // The TB-51 discriminator: an alarm that disappears straight from
        // `scheduled` never reached `alerting` while observed.
        let before = obs(1, state: "scheduled", fireAt: 60)
        let lines = AlarmDiagJournal.diffLines(
            previous: [before.id: before], next: [])
        XCTAssertEqual(lines, [
            "alarm-observe-removed id=00000000 last=scheduled",
        ])
    }

    func testFireChangeWithoutStateChangeProducesFireLine() {
        let before = obs(1, state: "countdown", fireAt: 60)
        let after = obs(1, state: "countdown", fireAt: 120)
        let lines = AlarmDiagJournal.diffLines(
            previous: [before.id: before], next: [after])
        XCTAssertEqual(lines, [
            "alarm-observe-fire id=00000000 state=countdown from=\(iso(60)) to=\(iso(120))",
        ])
    }

    func testMixedDiffsAreSortedById() {
        let keep = obs(1, state: "scheduled", fireAt: 60)
        let keepAfter = obs(1, state: "alerting", fireAt: 60)
        let gone = obs(2, state: "scheduled", fireAt: 60)
        let added = obs(3, state: "scheduled", fireAt: 90)
        let lines = AlarmDiagJournal.diffLines(
            previous: [keep.id: keep, gone.id: gone],
            next: [added, keepAfter])
        XCTAssertEqual(lines, [
            "alarm-observe-state id=00000000 from=scheduled to=alerting fire=\(iso(60))",
            "alarm-observe-added id=00000000 state=scheduled fire=\(iso(90))",
            "alarm-observe-removed id=00000000 last=scheduled",
        ])
    }

    func testUnscheduledAlarmFormatsFireAsUnscheduled() {
        let lines = AlarmDiagJournal.diffLines(previous: [:], next: [obs(1, state: "scheduled")])
        XCTAssertEqual(lines, [
            "alarm-observe-added id=00000000 state=scheduled fire=unscheduled",
        ])
    }

    // MARK: - renderLine

    func testRenderLineUsesShortKeyAndIsoFire() {
        let line = AlarmDiagJournal.renderLine(
            key: "group-1:task-2:alarm-3", mode: "alert", fireAt: date(30))
        XCTAssertEqual(line, "alarm-render key=alarm-3 mode=alert fire=\(iso(30))")
    }

    func testRenderLineToleratesMissingFire() {
        let line = AlarmDiagJournal.renderLine(key: "k", mode: "countdown", fireAt: nil)
        XCTAssertEqual(line, "alarm-render key=k mode=countdown fire=unscheduled")
    }

    // MARK: - runRenderLine

    func testRunRenderLineCompactsIdsAndStaleFlag() {
        let line = AlarmDiagJournal.runRenderLine(
            groupId: "group-abcdef123456",
            currentBlockId: "block-9999ffff",
            isStale: true)
        XCTAssertEqual(line, "la-run-render gid=group-ab cur=block-99 stale=1")
    }

    func testRunRenderLineHandlesNoCurrentBlock() {
        let line = AlarmDiagJournal.runRenderLine(
            groupId: "group-abcdef123456",
            currentBlockId: nil,
            isStale: false)
        XCTAssertEqual(line, "la-run-render gid=group-ab cur=none stale=0")
    }
}
