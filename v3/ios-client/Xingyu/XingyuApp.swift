import SwiftUI
import UIKit

@main
struct XingyuApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

extension UIWindow {
    open override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        super.motionEnded(motion, with: event)
        if motion == .motionShake {
            NotificationCenter.default.post(name: .xingyuOpenConnectionMenu, object: nil)
        }
    }
}
