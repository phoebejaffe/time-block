import Foundation
#if canImport(ActivityKit)
import ActivityKit

enum LiveActivityStartRecovery {
    static func shouldEndAllAfterRequestFailure(_ error: Error) -> Bool {
        guard let authError = error as? ActivityAuthorizationError else { return false }
        return authError == .targetMaximumExceeded
            || authError == .globalMaximumExceeded
    }

    static func errorClass(_ error: Error) -> String {
        if let authError = error as? ActivityAuthorizationError {
            switch authError {
            case .attributesTooLarge: return "attributesTooLarge"
            case .unsupported: return "unsupported"
            case .denied: return "denied"
            case .globalMaximumExceeded: return "globalMaximumExceeded"
            case .targetMaximumExceeded: return "targetMaximumExceeded"
            case .unsupportedTarget: return "unsupportedTarget"
            case .visibility: return "visibility"
            case .persistenceFailure: return "persistenceFailure"
            case .missingProcessIdentifier: return "missingProcessIdentifier"
            case .unentitled: return "unentitled"
            case .malformedActivityIdentifier: return "malformedActivityIdentifier"
            case .reconnectNotPermitted: return "reconnectNotPermitted"
            @unknown default: return "unknownActivityAuthorizationError"
            }
        }
        return "otherError"
    }
}
#endif
