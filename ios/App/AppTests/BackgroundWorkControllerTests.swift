import XCTest
@testable import App

final class BackgroundWorkControllerTests: XCTestCase {
    private final class Harness {
        var beginCount = 0
        var endedIdentifiers: [Int] = []
        var expirationHandlers: [() -> Void] = []
        lazy var controller = BackgroundWorkController(
            beginTask: { [weak self] expiration in
                guard let self else { return .invalid }
                beginCount += 1
                expirationHandlers.append(expiration)
                return UIBackgroundTaskIdentifier(rawValue: beginCount)
            },
            endTask: { [weak self] identifier in
                self?.endedIdentifiers.append(identifier.rawValue)
            },
            diagnosticName: "test work")

        func expireLastTask() {
            expirationHandlers.last?()
        }
    }

    func testActiveWorkDoesNotStartAnAssertionWhileForeground() {
        let harness = Harness()

        harness.controller.setWorkActive(true)

        XCTAssertEqual(harness.beginCount, 0)
    }

    func testWorkMarkedActiveBeforeBackgroundingStartsAssertionOnBackgroundEntry() {
        let harness = Harness()
        harness.controller.setWorkActive(true)

        harness.controller.enterBackground()

        XCTAssertEqual(harness.beginCount, 1)
    }

    func testWorkThatBecomesActiveWhileBackgroundedStartsAssertion() {
        let harness = Harness()
        harness.controller.enterBackground()

        harness.controller.setWorkActive(true)

        XCTAssertEqual(harness.beginCount, 1)
    }

    func testInactiveWorkDoesNotStartAnAssertionInTheBackground() {
        let harness = Harness()

        harness.controller.enterBackground()

        XCTAssertEqual(harness.beginCount, 0)
    }

    func testEndingWorkEndsTheAssertion() {
        let harness = Harness()
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()

        harness.controller.setWorkActive(false)

        XCTAssertEqual(harness.endedIdentifiers, [1])
    }

    func testReturningForegroundEndsTheAssertionEvenWhileWorkContinues() {
        let harness = Harness()
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()

        harness.controller.enterForeground()

        XCTAssertEqual(harness.endedIdentifiers, [1])
    }

    func testBackgroundingAgainAfterForegroundCanStartAFreshAssertion() {
        let harness = Harness()
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()
        harness.controller.enterForeground()

        harness.controller.enterBackground()

        XCTAssertEqual(harness.beginCount, 2)
    }

    func testExpirationEndsTheAssertionOnce() {
        let harness = Harness()
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()

        harness.expireLastTask()
        harness.controller.setWorkActive(false)

        XCTAssertEqual(harness.endedIdentifiers, [1])
        XCTAssertEqual(harness.beginCount, 1)
    }

    func testStaleExpirationDoesNotEndAFreshAssertion() {
        let harness = Harness()
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()
        harness.controller.enterForeground()
        harness.controller.enterBackground()

        harness.expirationHandlers.first?()

        XCTAssertEqual(harness.beginCount, 2)
        XCTAssertEqual(harness.endedIdentifiers, [1])
    }

    func testRepeatedActiveUpdatesDoNotStartDuplicateAssertions() {
        let harness = Harness()
        harness.controller.enterBackground()

        harness.controller.setWorkActive(true)
        harness.controller.setWorkActive(true)
        harness.controller.enterBackground()

        XCTAssertEqual(harness.beginCount, 1)
    }
}
