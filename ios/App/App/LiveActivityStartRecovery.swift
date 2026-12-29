import Foundation
#if canImport(ActivityKit)
import ActivityKit

enum LiveActivityStartRecovery {
    static func shouldEndAllAfterRequestFailure(_ error: Error) -> Bool {
        guard let authError = error as? ActivityAuthorizationError else { return false }
        return authError == .targetMaximumExceeded
            || authError == .globalMaximumExceeded
    }
}
#endif
