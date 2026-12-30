import XCTest
import ActivityKit
@testable import App

final class LiveActivityStartRecoveryTests: XCTestCase {
    func testActivityConcurrencyCapsAllowRetiringExistingActivities() {
        XCTAssertTrue(
            LiveActivityStartRecovery.shouldEndAllAfterRequestFailure(
                ActivityAuthorizationError.targetMaximumExceeded))
        XCTAssertTrue(
            LiveActivityStartRecovery.shouldEndAllAfterRequestFailure(
                ActivityAuthorizationError.globalMaximumExceeded))
    }

    func testDeterministicRequestFailuresPreserveExistingActivities() {
        XCTAssertFalse(
            LiveActivityStartRecovery.shouldEndAllAfterRequestFailure(
                NSError(domain: NSCocoaErrorDomain, code: NSFileReadUnknownError)))
        XCTAssertFalse(
            LiveActivityStartRecovery.shouldEndAllAfterRequestFailure(
                ActivityAuthorizationError.attributesTooLarge))
    }

    func testErrorClassesAreStableAndMachineReadable() {
        XCTAssertEqual(
            LiveActivityStartRecovery.errorClass(
                ActivityAuthorizationError.attributesTooLarge),
            "attributesTooLarge")
        XCTAssertEqual(
            LiveActivityStartRecovery.errorClass(
                ActivityAuthorizationError.targetMaximumExceeded),
            "targetMaximumExceeded")
        XCTAssertEqual(
            LiveActivityStartRecovery.errorClass(
                NSError(domain: NSCocoaErrorDomain, code: NSFileReadUnknownError)),
            "otherError")
    }
}
