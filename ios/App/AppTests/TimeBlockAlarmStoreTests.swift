import XCTest
@testable import App

final class TimeBlockAlarmStoreTests: XCTestCase {
    override func setUpWithError() throws {
        guard WidgetSnapshotStore.container != nil else {
            throw XCTSkip("App Group container is unavailable in this test environment")
        }
        TimeBlockAlarmStore.clearState()
    }

    override func tearDownWithError() throws {
        TimeBlockAlarmStore.clearState()
    }

    private func desiredAlarm(
        fireAt: TimeInterval = 1_700_000_000.1234,
        key: String = "group:task:alarm",
        title: String = "Start deep work",
        body: String = "in 5 minutes",
        soundFile: String? = "bell.caf",
        groupId: String = "group",
        taskId: String = "task"
    ) -> DesiredAlarm {
        DesiredAlarm(
            key: key,
            fireAt: Date(timeIntervalSince1970: fireAt),
            title: title,
            body: body,
            soundFile: soundFile,
            groupId: groupId,
            taskId: taskId)
    }

    func testSignatureMatchesTheStableCanonicalPayloadHash() {
        XCTAssertEqual(
            TimeBlockAlarmStore.signature(for: desiredAlarm()),
            "b28b9fdb4d0ec737af7afd89b2d3ac678d68537ef793108ec2e90b24a4764aee")
    }

    func testSignatureRoundsFireTimeToMilliseconds() {
        let first = desiredAlarm(fireAt: 1_700_000_000.1231)
        let second = desiredAlarm(fireAt: 1_700_000_000.1234)
        XCTAssertEqual(
            TimeBlockAlarmStore.signature(for: first),
            TimeBlockAlarmStore.signature(for: second))
    }

    func testSignatureChangesForEverySemanticAlarmField() {
        let original = desiredAlarm()
        let variants = [
            desiredAlarm(key: "group:task:other"),
            desiredAlarm(fireAt: 1_700_000_001.1234),
            desiredAlarm(title: "Other title"),
            desiredAlarm(body: "other body"),
            desiredAlarm(soundFile: "other.caf"),
            desiredAlarm(soundFile: nil),
            desiredAlarm(groupId: "other-group"),
            desiredAlarm(taskId: "other-task"),
        ]
        let originalSignature = TimeBlockAlarmStore.signature(for: original)
        for variant in variants {
            XCTAssertNotEqual(TimeBlockAlarmStore.signature(for: variant), originalSignature)
        }
    }

    func testDecodeDesiredAlarmsAcceptsJavaScriptISODates() throws {
        let json = """
        [{
          "key": "group:task:alarm",
          "fireAt": "2023-11-14T22:13:20.123Z",
          "title": "Start deep work",
          "body": "in 5 minutes",
          "soundFile": "bell.caf",
          "groupId": "group",
          "taskId": "task"
        }]
        """
        let alarms = try TimeBlockAlarmStore.decodeDesiredAlarms(json)
        XCTAssertEqual(alarms.count, 1)
        XCTAssertEqual(alarms[0].fireAt.timeIntervalSince1970, 1_700_000_000.123, accuracy: 0.0005)
        XCTAssertEqual(alarms[0].soundFile, "bell.caf")
    }

    func testDecodeDesiredAlarmsRejectsInvalidDates() {
        let json = """
        [{
          "key": "group:task:alarm",
          "fireAt": "not a date",
          "title": "Start deep work",
          "body": "in 5 minutes",
          "groupId": "group",
          "taskId": "task"
        }]
        """
        XCTAssertThrowsError(try TimeBlockAlarmStore.decodeDesiredAlarms(json))
    }

    func testStateRoundTripsEntriesAndTestAlarmIds() throws {
        var state = AlarmSyncState()
        state.alarms["group:task:alarm"] = AlarmSyncState.Entry(
            uuid: "4F2A62D6-7C0D-4D0E-9F30-0A93F022C9D8",
            signature: "signature")
        state.testAlarmIds = ["33D50D69-55B6-4E17-8091-40F8A9C9DAB6"]

        TimeBlockAlarmStore.writeState(state)
        let stored = TimeBlockAlarmStore.readState()
        XCTAssertEqual(stored.alarms.count, 1)
        XCTAssertEqual(
            stored.alarms["group:task:alarm"]?.uuid,
            "4F2A62D6-7C0D-4D0E-9F30-0A93F022C9D8")
        XCTAssertEqual(stored.alarms["group:task:alarm"]?.signature, "signature")
        XCTAssertEqual(stored.testAlarmIds, state.testAlarmIds)
    }

    func testEmptyStateDeletesFileOnlyWhenNoTestAlarmsRemain() throws {
        let container = try XCTUnwrap(WidgetSnapshotStore.container)
        let stateURL = container.appendingPathComponent("alarm-sync-state.json")

        var testOnly = AlarmSyncState()
        testOnly.testAlarmIds = ["33D50D69-55B6-4E17-8091-40F8A9C9DAB6"]
        TimeBlockAlarmStore.writeState(testOnly)
        XCTAssertTrue(FileManager.default.fileExists(atPath: stateURL.path))

        TimeBlockAlarmStore.writeState(AlarmSyncState())
        XCTAssertFalse(FileManager.default.fileExists(atPath: stateURL.path))
    }
}
