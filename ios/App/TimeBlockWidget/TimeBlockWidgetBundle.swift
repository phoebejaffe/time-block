import SwiftUI
import WidgetKit

@main
struct TimeBlockWidgetBundle: WidgetBundle {
    var body: some Widget {
        TimeBlockWidget()
        TimeBlockLiveActivity()
    }
}
