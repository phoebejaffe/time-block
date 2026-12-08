import SwiftUI
import WidgetKit

@main
struct TimeBlockWidgetBundle: WidgetBundle {
    var body: some Widget {
        TimeBlockWidget()
        TimeBlockLiveActivity()
        if #available(iOSApplicationExtension 26.0, *) {
            TimeBlockAlarmLiveActivity()
        }
    }
}
