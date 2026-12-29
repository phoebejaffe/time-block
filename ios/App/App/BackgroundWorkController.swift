import UIKit

/// Owns one finite background-task assertion for pending or in-flight work.
/// Assertions do not start merely because that work exists in the foreground;
/// they start when active work intersects a background transition so the work
/// gets a bounded chance to finish.
final class BackgroundWorkController {
    private let beginTask: (@escaping () -> Void) -> UIBackgroundTaskIdentifier
    private let endTask: (UIBackgroundTaskIdentifier) -> Void
    private let diagnosticName: String
    private let onDiagnostic: ((String) -> Void)?

    private var workActive = false
    private var inBackground = false
    private var taskIdentifier: UIBackgroundTaskIdentifier = .invalid
    private var assertionEpoch = 0

    init(
        beginTask: @escaping (@escaping () -> Void) -> UIBackgroundTaskIdentifier,
        endTask: @escaping (UIBackgroundTaskIdentifier) -> Void,
        diagnosticName: String,
        onDiagnostic: ((String) -> Void)? = nil
    ) {
        self.beginTask = beginTask
        self.endTask = endTask
        self.diagnosticName = diagnosticName
        self.onDiagnostic = onDiagnostic
    }

    func setWorkActive(_ active: Bool) {
        workActive = active
        reconcileAssertion()
    }

    func enterBackground() {
        inBackground = true
        reconcileAssertion()
    }

    func enterForeground() {
        inBackground = false
        reconcileAssertion()
    }

    private func reconcileAssertion() {
        if workActive && inBackground {
            beginAssertionIfNeeded()
        } else if !workActive {
            endAssertion(reason: "work-inactive")
        } else {
            endAssertion(reason: "foreground")
        }
    }

    private func beginAssertionIfNeeded() {
        guard taskIdentifier == .invalid else { return }
        assertionEpoch += 1
        let epoch = assertionEpoch
        taskIdentifier = beginTask { [weak self] in
            self?.backgroundTaskExpired(epoch: epoch)
        }
        if taskIdentifier != .invalid {
            onDiagnostic?("\(diagnosticName) background task began")
        }
    }

    private func backgroundTaskExpired(epoch: Int) {
        guard epoch == assertionEpoch, taskIdentifier != .invalid else { return }
        endAssertion(reason: "expired")
    }

    private func endAssertion(reason: String) {
        guard taskIdentifier != .invalid else { return }
        let identifier = taskIdentifier
        taskIdentifier = .invalid
        onDiagnostic?("\(diagnosticName) background task ended:\(reason)")
        endTask(identifier)
    }
}

enum CalendarSyncBackgroundWork {
    static let controller = BackgroundWorkController(
        beginTask: { expiration in
            UIApplication.shared.beginBackgroundTask(expirationHandler: expiration)
        },
        endTask: { identifier in
            UIApplication.shared.endBackgroundTask(identifier)
        },
        diagnosticName: "calendar sync",
        onDiagnostic: { line in
            WidgetSnapshotStore.diag(line)
        })
}

enum LiveActivityPublishBackgroundWork {
    static let controller = BackgroundWorkController(
        beginTask: { expiration in
            UIApplication.shared.beginBackgroundTask(expirationHandler: expiration)
        },
        endTask: { identifier in
            UIApplication.shared.endBackgroundTask(identifier)
        },
        diagnosticName: "Live Activity publish",
        onDiagnostic: { line in
            WidgetSnapshotStore.diag(line)
        })
}
