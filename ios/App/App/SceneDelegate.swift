import UIKit
import Capacitor
import WidgetKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = CAPBridgeViewController()
        window?.makeKeyAndVisible()

        connectionOptions.userActivities.forEach(enqueueOpenRunIfLiveActivity)
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func sceneWillResignActive(_ scene: UIScene) {
        CalendarSyncBackgroundWork.controller.enterBackground()
        LiveActivityPublishBackgroundWork.controller.enterBackground()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        CalendarSyncBackgroundWork.controller.enterBackground()
        LiveActivityPublishBackgroundWork.controller.enterBackground()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        CalendarSyncBackgroundWork.controller.enterForeground()
        LiveActivityPublishBackgroundWork.controller.enterForeground()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        enqueueOpenRunIfLiveActivity(userActivity)
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    /// A Live Activity tap carries no URL when the activity doesn't set a
    /// deep link — open the run sheet through the same FIFO as native buttons
    /// so cold and warm launches converge in the web app.
    private func enqueueOpenRunIfLiveActivity(_ userActivity: NSUserActivity) {
        guard userActivity.activityType == NSUserActivityTypeLiveActivity else { return }
        let groupId = WidgetSnapshotStore.readSnapshot()?.groups.first {
            $0.executing
        }?.id ?? ""
        WidgetSnapshotStore.enqueueAction(
            PendingAction(type: "openRun", groupId: groupId, taskId: nil))
    }
}
