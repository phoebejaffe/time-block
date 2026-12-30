import XCTest
#if canImport(ActivityKit)
import ActivityKit
#endif
@testable import App

final class WidgetSnapshotStoreTests: XCTestCase {
    override func setUpWithError() throws {
        guard WidgetSnapshotStore.container != nil else {
            throw XCTSkip("App Group container is unavailable in this test environment")
        }
        try WidgetSnapshotStore.writeSnapshot("")
        _ = WidgetSnapshotStore.drainPendingActions()
        WidgetSnapshotStore.clearDiag()
    }

    override func tearDownWithError() throws {
        try WidgetSnapshotStore.writeSnapshot("")
        _ = WidgetSnapshotStore.drainPendingActions()
        WidgetSnapshotStore.clearDiag()
    }

    func testSharedContainerDerivesFromAppBundleIdentifier() {
        XCTAssertEqual(WidgetSnapshotStore.appGroupId, "group.day.timeblock.app.snapshot")
        XCTAssertNotNil(WidgetSnapshotStore.container)
    }

    func testDecoderAcceptsJavaScriptMillisecondsAndPlainISO8601() throws {
        let json = """
        {
          "version": 1,
          "generatedAt": "2023-11-14T22:13:20Z",
          "groups": [{
            "id": "group",
            "name": "Morning",
            "color": "#0f6e56",
            "executing": false,
            "blocks": [{
              "id": "block",
              "title": "Write",
              "startAt": "2023-11-14T22:13:20.123Z",
              "endAt": "2023-11-14T22:43:20Z",
              "kind": "normal",
              "done": false
            }]
          }]
        }
        """
        let snapshot = try JSONDecoder.timeBlock.decode(
            WidgetSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snapshot.generatedAt.timeIntervalSince1970, 1_700_000_000)
        XCTAssertEqual(
            snapshot.groups[0].blocks[0].startAt.timeIntervalSince1970,
            1_700_000_000.123,
            accuracy: 0.0005)
        XCTAssertEqual(snapshot.groups[0].blocks[0].endAt.timeIntervalSince1970, 1_700_001_800)
    }

    func testDecoderKeepsAdditiveFieldsBackwardCompatible() throws {
        let json = """
        {
          "version": 1,
          "generatedAt": "2023-11-14T22:13:20.000Z",
          "upcomingAlarms": [{
            "key": "group:block:alarm",
            "fireAt": "2023-11-14T22:20:00.000Z",
            "blockTitle": "Write"
          }],
          "groups": []
        }
        """
        let snapshot = try JSONDecoder.timeBlock.decode(
            WidgetSnapshot.self, from: Data(json.utf8))
        XCTAssertNil(snapshot.upcomingAlarms?[0].taskId)
        XCTAssertNil(snapshot.occurrences)
        XCTAssertNil(snapshot.executionRunId)
    }

    func testSnapshotRoundTripPreservesContractFields() throws {
        let occurrence = TestFixtures.occurrence(
            expiresAt: 3_600,
            blocks: [TestFixtures.block("future", start: 3_000, end: 4_000)])
        let original = TestFixtures.snapshot(
            groups: [TestFixtures.group(
                "group",
                executing: true,
                blocks: [TestFixtures.block(
                    "block", start: 0, end: 1_800, color: "#ff0000")])],
            executionRunId: "run-1",
            upcomingAlarms: [TestFixtures.alarm("alarm-1", taskId: "block", fireAt: 900)],
            occurrences: ["group": TestFixtures.series(
                currentExpiresAt: 2_000,
                futureOccurrences: [occurrence])])
        let data = try JSONEncoder.timeBlock.encode(original)
        let decoded = try JSONDecoder.timeBlock.decode(WidgetSnapshot.self, from: data)
        XCTAssertEqual(decoded, original)
    }

    #if canImport(ActivityKit)
    func testLiveActivityContentStateDecodesMinimalAlarmInstants() throws {
        let json = """
        {
          "group": {
            "id": "group",
            "name": "Morning",
            "color": "#0f6e56",
            "executing": true,
            "blocks": []
          },
          "startedAt": "2023-11-14T22:13:20.000Z",
          "upcomingAlarms": [{
            "fireAt": "2023-11-14T22:20:00.000Z"
          }]
        }
        """
        let state = try JSONDecoder.timeBlock.decode(
            TimeBlockActivityAttributes.ContentState.self, from: Data(json.utf8))
        let alarm = try XCTUnwrap(state.upcomingAlarms?.first)
        XCTAssertEqual(
            alarm.fireAt.timeIntervalSince1970,
            1_700_000_400,
            accuracy: 0.0005)
        XCTAssertNil(alarm.key)
        XCTAssertNil(alarm.taskId)
        XCTAssertNil(alarm.blockTitle)
    }

    func testLiveActivityContentStateDecodesRunLineageAndAlarms() throws {
        let json = """
        {
          "group": {
            "id": "group",
            "name": "Morning",
            "color": "#0f6e56",
            "executing": true,
            "blocks": [{
              "id": "block",
              "title": "Write",
              "startAt": "2023-11-14T22:13:20.000Z",
              "endAt": "2023-11-14T22:43:20.000Z",
              "kind": "normal",
              "done": false
            }]
          },
          "startedAt": "2023-11-14T22:13:20.000Z",
          "executionRunId": "run-1",
          "upcomingAlarms": [{
            "key": "group:block:alarm",
            "taskId": "block",
            "fireAt": "2023-11-14T22:20:00.000Z",
            "blockTitle": "Write"
          }]
        }
        """
        let state = try JSONDecoder.timeBlock.decode(
            TimeBlockActivityAttributes.ContentState.self, from: Data(json.utf8))
        XCTAssertEqual(state.group.id, "group")
        XCTAssertEqual(state.executionRunId, "run-1")
        XCTAssertEqual(state.upcomingAlarms?.first?.taskId, "block")
    }
    #endif

    func testReadSnapshotTreatsUnknownVersionAsAbsent() throws {
        let json = """
        {"version":2,"generatedAt":"2023-11-14T22:13:20.000Z","groups":[]}
        """
        try WidgetSnapshotStore.writeSnapshot(json)
        XCTAssertNil(WidgetSnapshotStore.readSnapshot())
    }

    func testReadSnapshotPreservesJavaScriptMillisecondTimes() throws {
        let json = """
        {
          "version": 1,
          "generatedAt": "2023-11-14T22:13:20.000Z",
          "groups": [{
            "id": "group",
            "name": "Morning",
            "color": "#0f6e56",
            "executing": false,
            "blocks": [{
              "id": "block",
              "title": "Write",
              "startAt": "2023-11-14T22:13:20.123Z",
              "endAt": "2023-11-14T22:43:20.456Z",
              "kind": "normal",
              "done": false
            }]
          }]
        }
        """
        try WidgetSnapshotStore.writeSnapshot(json)
        let block = try XCTUnwrap(WidgetSnapshotStore.readSnapshot()?.groups.first?.blocks.first)
        XCTAssertEqual(block.startAt.timeIntervalSince1970, 1_700_000_000.123, accuracy: 0.0005)
        XCTAssertEqual(block.endAt.timeIntervalSince1970, 1_700_001_800.456, accuracy: 0.0005)
    }

    func testPendingActionsDrainInFIFOOrderAndClearQueue() throws {
        WidgetSnapshotStore.enqueueAction(
            PendingAction(type: "done", groupId: "group", taskId: "block"))
        WidgetSnapshotStore.enqueueAction(
            PendingAction(type: "openRun", groupId: "group", taskId: nil))

        let pending = WidgetSnapshotStore.pendingActions()
        XCTAssertEqual(pending.map(\.type), ["done", "openRun"])
        XCTAssertNotNil(pending[0].enqueuedAt)
        XCTAssertNotNil(pending[1].enqueuedAt)

        let drained = WidgetSnapshotStore.drainPendingActions()
        XCTAssertEqual(drained.count, 2)
        XCTAssertEqual(drained[0]["type"] as? String, "done")
        XCTAssertEqual(drained[0]["groupId"] as? String, "group")
        XCTAssertEqual(drained[0]["taskId"] as? String, "block")
        XCTAssertNotNil(drained[0]["enqueuedAt"] as? String)
        XCTAssertEqual(drained[1]["type"] as? String, "openRun")
        XCTAssertNil(drained[1]["taskId"])
        XCTAssertTrue(WidgetSnapshotStore.pendingActions().isEmpty)
    }

    func testPendingActionPreservesPrestampedEnqueueTime() throws {
        let stamped = Date(timeIntervalSince1970: 1_700_000_000)
        WidgetSnapshotStore.enqueueAction(
            PendingAction(
                type: "delay5",
                groupId: "group",
                taskId: "block",
                alarmFireAt: "2023-11-14T22:20:00.000Z",
                enqueuedAt: stamped))
        let action = try XCTUnwrap(WidgetSnapshotStore.pendingActions().first)
        XCTAssertEqual(action.enqueuedAt, stamped)
        XCTAssertEqual(action.jsObject["alarmFireAt"] as? String, "2023-11-14T22:20:00.000Z")
    }

    func testMarkDoneOnlyMutatesTheMatchingBlock() throws {
        let snapshot = TestFixtures.snapshot(groups: [
            TestFixtures.group("group", blocks: [
                TestFixtures.block("target", start: 0, end: 600),
                TestFixtures.block("other", start: 600, end: 1_200),
            ]),
        ])
        let data = try JSONEncoder.timeBlock.encode(snapshot)
        try WidgetSnapshotStore.writeSnapshot(String(data: data, encoding: .utf8)!)

        WidgetSnapshotStore.markDone(groupId: "group", taskId: "target")

        let stored = try XCTUnwrap(WidgetSnapshotStore.readSnapshot())
        XCTAssertTrue(stored.groups[0].blocks[0].done)
        XCTAssertFalse(stored.groups[0].blocks[1].done)
    }

    func testLegacyDiagnosticsMigrateIntoCachesAndDrainClearsThem() throws {
        let container = try XCTUnwrap(WidgetSnapshotStore.container)
        let legacyURL = container.appendingPathComponent("diag.log")
        let migratedURL = container
            .appendingPathComponent("Library/Caches", isDirectory: true)
            .appendingPathComponent("timeblock-diagnostics.log")
        try? FileManager.default.removeItem(at: legacyURL)
        try? FileManager.default.removeItem(at: migratedURL)
        try "legacy diagnostic".write(to: legacyURL, atomically: true, encoding: .utf8)

        let migrated = WidgetSnapshotStore.readDiag()
        XCTAssertTrue(migrated.contains("legacy diagnostic"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacyURL.path))

        WidgetSnapshotStore.diag("next diagnostic")
        let lines = WidgetSnapshotStore.drainDiag()
        XCTAssertTrue(lines.contains { $0.contains("legacy diagnostic") })
        XCTAssertTrue(lines.contains { $0.contains("next diagnostic") })
        XCTAssertEqual(WidgetSnapshotStore.readDiag(), "")
    }
    func testRepeatDiagnosticsAreSuppressedButCalendarWriteBoundariesAreNot() {
        WidgetSnapshotStore.diag("la:post-skip {\"reason\":\"no-endpoint\"}")
        WidgetSnapshotStore.diag("la:post-skip {\"reason\":\"no-endpoint\"}")
        WidgetSnapshotStore.diag("sync:calendar-auto-sync-write-start {\"source\":\"manual\"}")
        WidgetSnapshotStore.diag("sync:calendar-auto-sync-write-start {\"source\":\"manual\"}")

        let lines = WidgetSnapshotStore.readDiag().split(separator: "\n")
        XCTAssertEqual(
            lines.filter { $0.contains(" la:post-skip") }.count,
            1)
        let summary = lines.first { $0.contains("la:repeat-suppressed") }
        XCTAssertNotNil(summary)
        XCTAssertTrue(summary?.contains("\"suppressed\":1") == true)
        XCTAssertTrue(summary?.contains("\"occurrences\":2") == true)
        XCTAssertEqual(
            lines.filter { $0.contains("calendar-auto-sync-write-start") }.count,
            2)
    }

    func testDiagnosticTrimPreservesRareSyncLinesInsideAreaBudgets() throws {
        let container = try XCTUnwrap(WidgetSnapshotStore.container)
        let url = container
            .appendingPathComponent("Library/Caches", isDirectory: true)
            .appendingPathComponent("timeblock-diagnostics.log")
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let syncLine = "2026-01-02T03:04:05Z sync:calendar-auto-sync-manual-commit-result {\"sentinel\":true}"
        var lines = [syncLine]
        for index in 0..<3_200 {
            lines.append(
                "2026-01-02T03:04:05Z alarm:native-sync-returned " +
                String(repeating: "x", count: 100) + " index=\(index)")
        }
        try (lines.joined(separator: "\n") + "\n")
            .write(to: url, atomically: true, encoding: .utf8)

        WidgetSnapshotStore.diag("other final diagnostic")

        let trimmed = WidgetSnapshotStore.readDiag()
        XCTAssertTrue(trimmed.contains(syncLine))
        XCTAssertTrue(trimmed.contains("other final diagnostic"))
        XCTAssertLessThanOrEqual(trimmed.utf8.count, 256 * 1_024)
    }

    func testDiagnosticTrimPreservesRareLiveActivityLifecycleLines() throws {
        let container = try XCTUnwrap(WidgetSnapshotStore.container)
        let url = container
            .appendingPathComponent("Library/Caches", isDirectory: true)
            .appendingPathComponent("timeblock-diagnostics.log")
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let priorityLine = "2026-01-02T03:04:05Z la:start-failure {\"errorClass\":\"attributesTooLarge\"}"
        var lines = [priorityLine]
        for index in 0..<3_200 {
            lines.append(
                "2026-01-02T03:05:05Z la:publish-deferred " +
                String(repeating: "x", count: 100) + " index=\(index)")
        }
        try (lines.joined(separator: "\n") + "\n")
            .write(to: url, atomically: true, encoding: .utf8)

        WidgetSnapshotStore.diag("other final diagnostic")

        let trimmed = WidgetSnapshotStore.readDiag()
        XCTAssertTrue(trimmed.contains(priorityLine))
        XCTAssertTrue(trimmed.contains("other final diagnostic"))
        XCTAssertFalse(trimmed.contains("index=0\n"))
        XCTAssertLessThanOrEqual(trimmed.utf8.count, 256 * 1_024)
    }

}
