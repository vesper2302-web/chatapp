import SwiftUI
import WebKit
import Photos
import UIKit
import AVFoundation

struct XingyuWebView: UIViewControllerRepresentable {
    let endpoint: Endpoint
    let reloadToken: UUID
    @Binding var isDarkTheme: Bool
    let onHomeReady: () -> Void
    let onNavigationError: (String) -> Void
    let onPageCommitted: (Endpoint) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIViewController(context: Context) -> XingyuRootViewController {
        let coordinator = context.coordinator
        let homeVC = NativeHomeViewController(coordinator: coordinator)
        coordinator.homeVC = homeVC

        let nav = UINavigationController(rootViewController: homeVC)
        nav.isNavigationBarHidden = true
        nav.delegate = coordinator
        nav.interactivePopGestureRecognizer?.isEnabled = true
        nav.interactivePopGestureRecognizer?.delegate = coordinator
        coordinator.navigationController = nav

        let rootVC = XingyuRootViewController(coordinator: coordinator, homeVC: homeVC, stackNav: nav)
        coordinator.rootVC = rootVC

        rootVC.applyTheme(isDark: isDarkTheme)
        coordinator.startInitialLoad(endpoint: endpoint)
        return rootVC
    }

    func updateUIViewController(_ root: XingyuRootViewController, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.lastReloadToken != reloadToken || coordinator.currentEndpoint != endpoint {
            coordinator.lastReloadToken = reloadToken
            coordinator.startInitialLoad(endpoint: endpoint)
        }
        root.applyTheme(isDark: isDarkTheme)
        if let webView = coordinator.webView {
            coordinator.pushSafeAreaInsets(to: webView)
        }
    }

    static func dismantleUIViewController(_ root: XingyuRootViewController, coordinator: Coordinator) {
        if let webView = coordinator.webView {
            let controller = webView.configuration.userContentController
            controller.removeScriptMessageHandler(forName: "xingyuTheme")
            controller.removeScriptMessageHandler(forName: "xingyuHaptic")
            controller.removeScriptMessageHandler(forName: "xingyuSaveImage")
            controller.removeScriptMessageHandler(forName: "xingyuVoice")
            controller.removeScriptMessageHandler(forName: "xingyuNav")
            webView.navigationDelegate = nil
            webView.uiDelegate = nil
        }
        coordinator.cancelNativeVoice()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
        private static let lastChatStorageKey = "xingyu.lastActiveChatId.v1"

        var parent: XingyuWebView
        weak var webView: SafeAreaAwareWebView?
        weak var rootVC: XingyuRootViewController?
        weak var navigationController: UINavigationController?
        weak var homeVC: NativeHomeViewController?
        var chatVC: NativeChatViewController?

        var currentOrigin: String = ""
        var currentToken: String = ""
        var activeChatId: String = ""
        var lastReloadToken: UUID
        var currentEndpoint: Endpoint

        private var audioRecorder: AVAudioRecorder?
        private var audioFileURL: URL?
        private var hasNotifiedHomeReady = false
        private var pendingWebViewLoad = false
        private var pendingSplitOpenChatId: String?
        private var webPageFinished = false

        init(_ parent: XingyuWebView) {
            self.parent = parent
            self.lastReloadToken = parent.reloadToken
            self.currentEndpoint = parent.endpoint
            super.init()
        }

        func notifyHomeReady() {
            guard !hasNotifiedHomeReady else { return }
            hasNotifiedHomeReady = true
            DispatchQueue.main.async { [weak self] in
                self?.parent.onHomeReady()
            }
        }

        @discardableResult
        func ensureWebViewReady() -> SafeAreaAwareWebView {
            if let existing = webView { return existing }
            let wv = createWebView()
            let vc = NativeChatViewController(webView: wv)
            chatVC = vc
            if rootVC?.isSplitMode == true {
                vc.attachWebView(wv)
                rootVC?.mountDetailChat(vc)
            } else {
                homeVC?.mountBackgroundWebView(wv)
            }
            return wv
        }

        func createWebView() -> SafeAreaAwareWebView {
            let config = WKWebViewConfiguration()
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            config.preferences.javaScriptCanOpenWindowsAutomatically = false

            let controller = WKUserContentController()
            controller.add(self, name: "xingyuTheme")
            controller.add(self, name: "xingyuHaptic")
            controller.add(self, name: "xingyuSaveImage")
            controller.add(self, name: "xingyuVoice")
            controller.add(self, name: "xingyuNav")

            let isPad = UIDevice.current.userInterfaceIdiom == .pad
            let isSplit = rootVC?.isSplitMode ?? false
            let collapsed = rootVC?.isSidebarCollapsed ?? false
            let bootNavScript = WKUserScript(
                source: """
                window.__xingyuNativeNav = true;
                window.__xingyuLayout = { isPad: \(isPad ? "true" : "false"), isSplit: \(isSplit ? "true" : "false"), sidebarCollapsed: \(collapsed ? "true" : "false") };
                document.documentElement.classList.add('native-nav');
                if (\(isPad ? "true" : "false")) document.documentElement.classList.add('ipad-layout');
                if (\(isSplit ? "true" : "false")) document.documentElement.classList.add('ipad-split');
                if (\(collapsed ? "true" : "false")) document.documentElement.classList.add('ipad-sidebar-collapsed');
                """,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            controller.addUserScript(bootNavScript)

            if let shellURL = Bundle.main.url(forResource: "ios-shell", withExtension: "js"),
               let shellSource = try? String(contentsOf: shellURL, encoding: .utf8) {
                let script = WKUserScript(source: shellSource, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
                controller.addUserScript(script)
            }
            config.userContentController = controller

            let webView = SafeAreaAwareWebView(frame: UIScreen.main.bounds, configuration: config)
            webView.onSafeAreaInsetsChanged = { [weak self] view in
                self?.pushSafeAreaInsets(to: view)
            }
            webView.navigationDelegate = self
            webView.uiDelegate = self
            webView.allowsBackForwardNavigationGestures = false
            webView.scrollView.bounces = false
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.isOpaque = true
            let bg = parent.isDarkTheme
                ? UIColor(red: 0.055, green: 0.059, blue: 0.078, alpha: 1.0)
                : UIColor(red: 0.965, green: 0.961, blue: 0.980, alpha: 1.0)
            webView.backgroundColor = bg
            webView.scrollView.backgroundColor = bg
            self.webView = webView
            return webView
        }

        private func extractToken(from launch: String) -> String {
            if let range = launch.range(of: "token=") {
                let tail = launch[range.upperBound...]
                let raw = tail.split(separator: "&", maxSplits: 1).first.map(String.init) ?? ""
                return raw.removingPercentEncoding ?? raw
            }
            return ""
        }

        func startInitialLoad(endpoint: Endpoint) {
            currentEndpoint = endpoint
            currentOrigin = endpoint.origin
            let extracted = extractToken(from: endpoint.launch)
            if !extracted.isEmpty { currentToken = extracted }
            homeVC?.configureOrigin(endpoint.origin)
            fetchChatsDirectly()
            if webView != nil {
                loadWebView(endpoint: endpoint)
            } else if !pendingWebViewLoad {
                pendingWebViewLoad = true
                // Defer heavy WKWebView WebContent process spawn by 1 frame so launch renders at 120fps
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
                    guard let self else { return }
                    self.pendingWebViewLoad = false
                    let target = self.currentEndpoint
                    _ = self.ensureWebViewReady()
                    self.loadWebView(endpoint: target)
                }
            }
        }

        func loadWebView(endpoint: Endpoint) {
            guard let url = URL(string: endpoint.launch) else {
                parent.onNavigationError("无效的星语链接")
                return
            }
            webPageFinished = false
            webView?.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 15))
        }

        func fetchChatsDirectly() {
            guard !currentOrigin.isEmpty, !currentToken.isEmpty,
                  let url = URL(string: "\(currentOrigin)/v1/chats") else { return }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
            req.setValue("Bearer \(currentToken)", forHTTPHeaderField: "Authorization")
            URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
                guard let self else { return }
                defer { self.notifyHomeReady() }
                guard let data,
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let rawChats = obj["chats"] as? [[String: Any]] else { return }
                let parsed = rawChats.compactMap(NativeChatSummary.init(dict:))
                if let encoded = try? JSONSerialization.data(withJSONObject: rawChats) {
                    UserDefaults.standard.set(encoded, forKey: NativeHomeViewController.cachedChatsKey)
                }
                DispatchQueue.main.async {
                    self.homeVC?.updateChats(parsed)
                    self.ensureSplitDefaultChatSelected()
                }
            }.resume()
        }

        func pushLayoutStateToWeb() {
            guard let webView else { return }
            let isPad = UIDevice.current.userInterfaceIdiom == .pad
            let isSplit = rootVC?.isSplitMode ?? false
            let collapsed = rootVC?.isSidebarCollapsed ?? false
            let js = "window.__xingyuSetLayout?.({ isPad: \(isPad ? "true" : "false"), isSplit: \(isSplit ? "true" : "false"), sidebarCollapsed: \(collapsed ? "true" : "false") });"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        func ensureSplitDefaultChatSelected() {
            guard rootVC?.isSplitMode == true else { return }
            if !activeChatId.isEmpty {
                homeVC?.setActiveChatId(activeChatId)
                return
            }
            let saved = UserDefaults.standard.string(forKey: Self.lastChatStorageKey)
            guard let initialId = homeVC?.preferredInitialChatId(savedId: saved) else { return }
            activeChatId = initialId
            homeVC?.setActiveChatId(initialId)
            pendingSplitOpenChatId = initialId
            if webPageFinished {
                openChatFromNative(initialId)
            }
        }

        func openChatFromNative(_ chatId: String) {
            activeChatId = chatId
            UserDefaults.standard.set(chatId, forKey: Self.lastChatStorageKey)
            homeVC?.setActiveChatId(chatId)
            let webView = ensureWebViewReady()
            guard let chatVC else { return }
            if webView.url == nil {
                loadWebView(endpoint: currentEndpoint)
            }
            let escaped = chatId
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "'", with: "\\'")

            if rootVC?.isSplitMode == true {
                chatVC.attachWebView(webView)
                rootVC?.mountDetailChat(chatVC)
                chatVC.view.layoutIfNeeded()
                pushSafeAreaInsets(to: webView)
                pushLayoutStateToWeb()
                if webPageFinished {
                    pendingSplitOpenChatId = nil
                    webView.evaluateJavaScript("window.__xingyuOpenChat?.('\(escaped)');", completionHandler: nil)
                } else {
                    pendingSplitOpenChatId = chatId
                }
                return
            }

            guard let nav = navigationController else { return }
            chatVC.attachWebView(webView)
            chatVC.view.layoutIfNeeded()
            pushSafeAreaInsets(to: webView)
            pushLayoutStateToWeb()
            webView.evaluateJavaScript("window.__xingyuOpenChat?.('\(escaped)');", completionHandler: nil)
            if !nav.viewControllers.contains(chatVC) {
                nav.pushViewController(chatVC, animated: true)
            }
        }

        func toggleThemeFromNative() {
            webView?.evaluateJavaScript("window.__xingyuToggleTheme?.();", completionHandler: nil)
        }

        func refreshChatsFromNative() {
            fetchChatsDirectly()
            webView?.evaluateJavaScript("window.__xingyuRefreshChats?.();", completionHandler: nil)
        }

        func createGroupFromNative(name: String) {
            let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            guard let data = try? JSONSerialization.data(withJSONObject: [trimmed]),
                  let arrJson = String(data: data, encoding: .utf8) else { return }
            webView?.evaluateJavaScript("window.__xingyuCreateChat?.((\(arrJson))[0]);", completionHandler: nil)
        }

        func pushSafeAreaInsets(to webView: WKWebView) {
            let viewInsets = webView.safeAreaInsets
            let windowInsets = webView.window?.safeAreaInsets ?? .zero
            let sidebarVisible = (rootVC?.isSplitMode == true) && (rootVC?.isSidebarCollapsed == false)
            let insets = UIEdgeInsets(
                top: max(viewInsets.top, windowInsets.top),
                left: sidebarVisible ? viewInsets.left : max(viewInsets.left, windowInsets.left),
                bottom: max(viewInsets.bottom, windowInsets.bottom),
                right: max(viewInsets.right, windowInsets.right)
            )
            let js = "window.starInsets?.(\(insets.left),\(insets.top),\(insets.right),\(insets.bottom));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        // MARK: - UINavigationControllerDelegate & UIGestureRecognizerDelegate (120Hz native interactive pop)

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let nav = navigationController else { return false }
            return nav.viewControllers.count > 1
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            return gestureRecognizer === navigationController?.interactivePopGestureRecognizer
        }

        func navigationController(_ navigationController: UINavigationController, didShow viewController: UIViewController, animated: Bool) {
            if viewController === homeVC {
                viewController.view.endEditing(true)
                refreshChatsFromNative()
            } else if viewController === chatVC, let webView {
                pushSafeAreaInsets(to: webView)
            }
        }

        // MARK: - WKNavigationDelegate

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if navigationAction.targetFrame?.isMainFrame == false {
                decisionHandler(.allow)
                return
            }
            if currentEndpoint.owns(url.absoluteString) {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let url = webView.url?.absoluteString, currentEndpoint.owns(url) else { return }
            webPageFinished = true
            pushSafeAreaInsets(to: webView)
            pushLayoutStateToWeb()
            if rootVC?.isSplitMode == true {
                if let pending = pendingSplitOpenChatId, !pending.isEmpty {
                    pendingSplitOpenChatId = nil
                    openChatFromNative(pending)
                } else {
                    ensureSplitDefaultChatSelected()
                }
            }
            if let clean = try? Endpoint.parse(currentEndpoint.home) {
                parent.onPageCommitted(clean)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let nsError = error as NSError
            if nsError.code == NSURLErrorCancelled { return }
            parent.onNavigationError(error.localizedDescription)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            let nsError = error as NSError
            if nsError.code == NSURLErrorCancelled { return }
            parent.onNavigationError(error.localizedDescription)
        }

        // MARK: - WKScriptMessageHandler

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let webView, let url = webView.url?.absoluteString, currentEndpoint.owns(url) else { return }
            switch message.name {
            case "xingyuTheme":
                let dark = (message.body as? String) == "dark"
                DispatchQueue.main.async {
                    self.parent.isDarkTheme = dark
                    let bg = dark
                        ? UIColor(red: 0.055, green: 0.059, blue: 0.078, alpha: 1.0)
                        : UIColor(red: 0.965, green: 0.961, blue: 0.980, alpha: 1.0)
                    webView.backgroundColor = bg
                    webView.scrollView.backgroundColor = bg
                    self.rootVC?.applyTheme(isDark: dark)
                    self.chatVC?.view.backgroundColor = bg
                }
            case "xingyuHaptic":
                let kind = (message.body as? String) ?? "tap"
                DispatchQueue.main.async {
                    if kind == "send" {
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    } else if kind == "hold" {
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    } else {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    }
                }
            case "xingyuSaveImage":
                guard let dataUrl = message.body as? String else { return }
                saveDataURLImage(dataUrl)
            case "xingyuVoice":
                let action = (message.body as? String) ?? ""
                handleNativeVoice(action: action)
            case "xingyuNav":
                guard let dict = message.body as? [String: Any],
                      let type = dict["type"] as? String else { return }
                DispatchQueue.main.async {
                    self.handleNavMessage(type: type, dict: dict)
                }
            default:
                break
            }
        }

        private func handleNavMessage(type: String, dict: [String: Any]) {
            switch type {
            case "pop":
                if rootVC?.isSplitMode == true {
                    rootVC?.toggleSidebar(animated: true)
                } else if let nav = navigationController, nav.viewControllers.count > 1 {
                    nav.popViewController(animated: true)
                }
            case "toggleSidebar":
                if rootVC?.isSplitMode == true {
                    rootVC?.toggleSidebar(animated: true)
                }
            case "push":
                if rootVC?.isSplitMode == true {
                    if let chatVC, let webView {
                        chatVC.attachWebView(webView)
                        rootVC?.mountDetailChat(chatVC)
                        chatVC.view.layoutIfNeeded()
                    }
                } else if let nav = navigationController, let chatVC, let webView {
                    chatVC.attachWebView(webView)
                    chatVC.view.layoutIfNeeded()
                    if !nav.viewControllers.contains(chatVC) {
                        nav.pushViewController(chatVC, animated: true)
                    }
                }
            case "needPairing":
                if rootVC?.isSplitMode == true {
                    if let chatVC, let webView {
                        chatVC.attachWebView(webView)
                        rootVC?.mountDetailChat(chatVC)
                        chatVC.view.layoutIfNeeded()
                    }
                } else if let nav = navigationController, let chatVC, let webView {
                    chatVC.attachWebView(webView)
                    chatVC.view.layoutIfNeeded()
                    if !nav.viewControllers.contains(chatVC) {
                        nav.pushViewController(chatVC, animated: false)
                    }
                }
            case "syncState":
                if let tok = dict["token"] as? String, !tok.isEmpty {
                    currentToken = tok
                }
                if let origin = dict["origin"] as? String, !origin.isEmpty {
                    currentOrigin = origin
                    homeVC?.configureOrigin(origin)
                }
                if let theme = dict["theme"] as? String {
                    let dark = theme == "dark"
                    if parent.isDarkTheme != dark {
                        parent.isDarkTheme = dark
                    }
                    rootVC?.applyTheme(isDark: dark)
                }
                if let active = dict["activeChatId"] as? String, !active.isEmpty {
                    if pendingSplitOpenChatId == nil || pendingSplitOpenChatId == active {
                        activeChatId = active
                        UserDefaults.standard.set(active, forKey: Self.lastChatStorageKey)
                        homeVC?.setActiveChatId(active)
                    }
                }
                if let rawChats = dict["chats"] as? [[String: Any]] {
                    if let encoded = try? JSONSerialization.data(withJSONObject: rawChats) {
                        UserDefaults.standard.set(encoded, forKey: NativeHomeViewController.cachedChatsKey)
                    }
                    let parsed = rawChats.compactMap(NativeChatSummary.init(dict:))
                    homeVC?.updateChats(parsed)
                    ensureSplitDefaultChatSelected()
                }
            default:
                break
            }
        }

        // MARK: - Native Voice Recording

        private func emitVoiceEvent(_ payload: [String: Any]) {
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript("window.__xingyuNativeVoiceEvent?.(\(json));", completionHandler: nil)
            }
        }

        func cancelNativeVoice() {
            audioRecorder?.stop()
            audioRecorder = nil
            if let url = audioFileURL {
                try? FileManager.default.removeItem(at: url)
                audioFileURL = nil
            }
        }

        private func handleNativeVoice(action: String) {
            if action == "cancel" {
                cancelNativeVoice()
                emitVoiceEvent(["type": "cancelled"])
                return
            }
            if action == "stop" {
                guard let recorder = audioRecorder, let fileURL = audioFileURL else {
                    emitVoiceEvent(["type": "error", "message": "not_recording"])
                    return
                }
                recorder.stop()
                audioRecorder = nil
                audioFileURL = nil
                defer { try? FileManager.default.removeItem(at: fileURL) }
                do {
                    let wavData = try Data(contentsOf: fileURL)
                    emitVoiceEvent([
                        "type": "result",
                        "ok": true,
                        "mimeType": "audio/wav",
                        "audioBase64": wavData.base64EncodedString(),
                    ])
                } catch {
                    emitVoiceEvent(["type": "error", "message": error.localizedDescription])
                }
                return
            }
            if action == "start" {
                let session = AVAudioSession.sharedInstance()
                session.requestRecordPermission { [weak self] granted in
                    guard let self else { return }
                    guard granted else {
                        self.emitVoiceEvent(["type": "error", "message": "请在系统设置 → 隐私与安全性 → 麦克风 中允许「星语」使用麦克风"])
                        return
                    }
                    DispatchQueue.main.async {
                        self.beginNativeRecording()
                    }
                }
            }
        }

        private func beginNativeRecording() {
            cancelNativeVoice()
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
                try session.setActive(true)
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("xingyu-voice-\(UUID().uuidString).wav")
                let settings: [String: Any] = [
                    AVFormatIDKey: Int(kAudioFormatLinearPCM),
                    AVSampleRateKey: 16000.0,
                    AVNumberOfChannelsKey: 1,
                    AVLinearPCMBitDepthKey: 16,
                    AVLinearPCMIsBigEndianKey: false,
                    AVLinearPCMIsFloatKey: false,
                ]
                let recorder = try AVAudioRecorder(url: url, settings: settings)
                recorder.record()
                audioRecorder = recorder
                audioFileURL = url
                emitVoiceEvent(["type": "started"])
            } catch {
                cancelNativeVoice()
                emitVoiceEvent(["type": "error", "message": error.localizedDescription])
            }
        }

        @available(iOS 15.0, *)
        func webView(
            _ webView: WKWebView,
            requestMediaCapturePermissionFor origin: WKSecurityOrigin,
            initiatedByFrame frame: WKFrameInfo,
            type: WKMediaCaptureType,
            decisionHandler: @escaping (WKPermissionDecision) -> Void
        ) {
            decisionHandler(.grant)
        }

        private func saveDataURLImage(_ dataUrl: String) {
            guard let comma = dataUrl.firstIndex(of: ",") else { return }
            let base64 = String(dataUrl[dataUrl.index(after: comma)...])
            guard let data = Data(base64Encoded: base64), let image = UIImage(data: data) else { return }
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                guard status == .authorized || status == .limited else { return }
                PHPhotoLibrary.shared().performChanges({
                    PHAssetChangeRequest.creationRequestForAsset(from: image)
                }, completionHandler: nil)
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            let alert = UIAlertController(title: "星语", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "知道了", style: .default) { _ in completionHandler() })
            if let presenter = topViewController() {
                presenter.present(alert, animated: true)
            } else {
                completionHandler()
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            let alert = UIAlertController(title: "星语", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
            if let presenter = topViewController() {
                presenter.present(alert, animated: true)
            } else {
                completionHandler(false)
            }
        }

        private func topViewController() -> UIViewController? {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let root = scenes.first(where: { $0.activationState == .foregroundActive })?.windows.first(where: { $0.isKeyWindow })?.rootViewController
            var top = root
            while let presented = top?.presentedViewController { top = presented }
            return top
        }
    }
}

// MARK: - Native Chat Models & Avatar Cache

struct NativeRoleSummary {
    let name: String
    let site: String
}

struct NativeChatSummary {
    let id: String
    let name: String
    let isGroup: Bool
    let roles: [NativeRoleSummary]
    let preview: String
    let lastAt: TimeInterval

    init?(dict: [String: Any]) {
        guard let id = dict["id"] as? String else { return nil }
        self.id = id
        self.name = (dict["name"] as? String) ?? id
        let rawRoles = (dict["roles"] as? [[String: Any]]) ?? []
        self.roles = rawRoles.map {
            NativeRoleSummary(
                name: ($0["name"] as? String) ?? "",
                site: ($0["site"] as? String) ?? "chatgpt"
            )
        }
        let kind = (dict["kind"] as? String) ?? ""
        self.isGroup = kind == "group" || (kind != "dm" && self.roles.count > 1)
        let lastPreview = (dict["lastPreview"] as? String) ?? ""
        if !lastPreview.isEmpty {
            self.preview = lastPreview
        } else if !self.isGroup {
            self.preview = "点击开始私聊"
        } else {
            let names = self.roles.map(\.name).filter { !$0.isEmpty }.joined(separator: " · ")
            self.preview = names.isEmpty ? "群聊对话" : names
        }
        if let ms = dict["lastAt"] as? Double {
            self.lastAt = ms / 1000.0
        } else if let ms = dict["lastAt"] as? Int {
            self.lastAt = Double(ms) / 1000.0
        } else {
            self.lastAt = 0
        }
    }
}

final class NativeImageLoader {
    static let shared = NativeImageLoader()
    private let cache = NSCache<NSString, UIImage>()
    private let diskDir: URL? = {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        let dir = base?.appendingPathComponent("xingyu-img-cache", isDirectory: true)
        if let dir {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return dir
    }()

    private func diskFileURL(for urlString: String) -> URL? {
        guard let diskDir else { return nil }
        let safe = Data(urlString.utf8).base64EncodedString()
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "=", with: "")
        return diskDir.appendingPathComponent(safe + ".img")
    }

    static func bundledImage(for role: NativeRoleSummary) -> UIImage? {
        let s = "\(role.site) \(role.name)".lowercased()
        if s.contains("gemini") || s.contains("google") { return UIImage(named: "AvatarGemini") }
        if s.contains("deepseek") || s.contains("dsh") { return UIImage(named: "AvatarDeepSeek") }
        return UIImage(named: "AvatarGPT")
    }

    func load(urlString: String, completion: @escaping (UIImage?) -> Void) {
        let key = urlString as NSString
        if let cached = cache.object(forKey: key) {
            completion(cached)
            return
        }
        if let fileURL = diskFileURL(for: urlString),
           let data = try? Data(contentsOf: fileURL),
           let diskImg = UIImage(data: data) {
            cache.setObject(diskImg, forKey: key)
            completion(diskImg)
            return
        }
        guard let url = URL(string: urlString) else {
            completion(nil)
            return
        }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data, let image = UIImage(data: data) else {
                DispatchQueue.main.async { completion(nil) }
                return
            }
            self?.cache.setObject(image, forKey: key)
            if let fileURL = self?.diskFileURL(for: urlString) {
                try? data.write(to: fileURL, options: .atomic)
            }
            DispatchQueue.main.async { completion(image) }
        }.resume()
    }

    static func avatarPath(for role: NativeRoleSummary) -> String {
        let s = "\(role.site) \(role.name)".lowercased()
        if s.contains("gemini") || s.contains("google") { return "/avatar-gemini.png" }
        if s.contains("deepseek") || s.contains("dsh") { return "/avatar-deepseek.png" }
        return "/avatar-gpt.png"
    }
}

// MARK: - Adaptive iPadOS Split / iPhone Stack Root Container

final class XingyuRootViewController: UIViewController {
    private weak var coordinator: XingyuWebView.Coordinator?
    let homeVC: NativeHomeViewController
    let stackNav: UINavigationController

    private let splitContainer = UIView()
    private let sidebarContainer = UIView()
    private let dividerView = UIView()
    private let detailContainer = UIView()
    private let emptyDetailView = UIView()
    private let emptyLogoView = UIImageView()
    private let emptyTitleLabel = UILabel()
    private let emptySubLabel = UILabel()

    private var sidebarWidthConstraint: NSLayoutConstraint?
    private(set) var isSplitMode = false
    private(set) var isSidebarCollapsed = false
    private var hasAppliedInitialLayout = false
    private var isDark = false

    private var isPadDevice: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    private var shouldUseSplitLayout: Bool {
        let width = view.bounds.width > 0 ? view.bounds.width : UIScreen.main.bounds.width
        return isPadDevice && traitCollection.horizontalSizeClass == .regular && width >= 680
    }

    private func preferredSidebarWidth(for totalWidth: CGFloat) -> CGFloat {
        return totalWidth >= 1000 ? 344 : 316
    }

    init(coordinator: XingyuWebView.Coordinator, homeVC: NativeHomeViewController, stackNav: UINavigationController) {
        self.coordinator = coordinator
        self.homeVC = homeVC
        self.stackNav = stackNav
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var canBecomeFirstResponder: Bool { true }

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = [
            UIKeyCommand(title: "搜索会话", action: #selector(cmdFocusSearch), input: "k", modifierFlags: .command),
            UIKeyCommand(title: "新建群聊", action: #selector(cmdNewGroup), input: "n", modifierFlags: .command),
            UIKeyCommand(title: "刷新消息列表", action: #selector(cmdRefreshChats), input: "r", modifierFlags: .command),
            UIKeyCommand(title: "连接与主机设置", action: #selector(cmdOpenConnection), input: ",", modifierFlags: .command),
            UIKeyCommand(title: "上一个会话", action: #selector(cmdPrevChat), input: UIKeyCommand.inputUpArrow, modifierFlags: [.command, .alternate]),
            UIKeyCommand(title: "下一个会话", action: #selector(cmdNextChat), input: UIKeyCommand.inputDownArrow, modifierFlags: [.command, .alternate]),
        ]
        if isSplitMode {
            cmds.insert(
                UIKeyCommand(title: "显示/隐藏会话列表", action: #selector(cmdToggleSidebar), input: "\\", modifierFlags: .command),
                at: 0
            )
        }
        return cmds
    }

    @objc private func cmdToggleSidebar() {
        toggleSidebar(animated: true)
    }

    @objc private func cmdFocusSearch() {
        if isSplitMode && isSidebarCollapsed {
            toggleSidebar(animated: true)
        }
        homeVC.focusSearchField()
    }

    @objc private func cmdNewGroup() {
        homeVC.triggerNewGroupPrompt()
    }

    @objc private func cmdRefreshChats() {
        coordinator?.refreshChatsFromNative()
    }

    @objc private func cmdOpenConnection() {
        NotificationCenter.default.post(name: .xingyuOpenConnectionMenu, object: nil)
    }

    @objc private func cmdPrevChat() {
        homeVC.selectRelativeChat(delta: -1)
    }

    @objc private func cmdNextChat() {
        homeVC.selectRelativeChat(delta: 1)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupSplitChrome()
        applyTheme(isDark: isDark)
        updateLayoutModeIfNeeded(force: true)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateLayoutModeIfNeeded(force: false)
        if isSplitMode && !isSidebarCollapsed {
            let target = preferredSidebarWidth(for: view.bounds.width)
            if let c = sidebarWidthConstraint, abs(c.constant - target) > 0.5 {
                c.constant = target
            }
        }
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        updateLayoutModeIfNeeded(force: false)
    }

    private func setupSplitChrome() {
        splitContainer.translatesAutoresizingMaskIntoConstraints = false
        splitContainer.isHidden = true
        view.addSubview(splitContainer)

        sidebarContainer.translatesAutoresizingMaskIntoConstraints = false
        sidebarContainer.clipsToBounds = true
        splitContainer.addSubview(sidebarContainer)

        detailContainer.translatesAutoresizingMaskIntoConstraints = false
        detailContainer.clipsToBounds = true
        splitContainer.addSubview(detailContainer)

        dividerView.translatesAutoresizingMaskIntoConstraints = false
        splitContainer.addSubview(dividerView)

        emptyDetailView.translatesAutoresizingMaskIntoConstraints = false
        detailContainer.addSubview(emptyDetailView)

        emptyLogoView.translatesAutoresizingMaskIntoConstraints = false
        emptyLogoView.image = UIImage(named: "LaunchLogo")
        emptyLogoView.contentMode = .scaleAspectFit
        emptyLogoView.alpha = 0.85
        emptyDetailView.addSubview(emptyLogoView)

        emptyTitleLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyTitleLabel.text = "星语 · iPad"
        emptyTitleLabel.font = UIFont.systemFont(ofSize: 18, weight: .semibold)
        emptyTitleLabel.textAlignment = .center
        emptyDetailView.addSubview(emptyTitleLabel)

        emptySubLabel.translatesAutoresizingMaskIntoConstraints = false
        emptySubLabel.text = "从左侧选择一个群聊或私聊开始对话"
        emptySubLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .regular)
        emptySubLabel.textAlignment = .center
        emptyDetailView.addSubview(emptySubLabel)

        let widthConstraint = sidebarContainer.widthAnchor.constraint(equalToConstant: 330)
        sidebarWidthConstraint = widthConstraint

        NSLayoutConstraint.activate([
            splitContainer.topAnchor.constraint(equalTo: view.topAnchor),
            splitContainer.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            splitContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            splitContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            sidebarContainer.topAnchor.constraint(equalTo: splitContainer.topAnchor),
            sidebarContainer.bottomAnchor.constraint(equalTo: splitContainer.bottomAnchor),
            sidebarContainer.leadingAnchor.constraint(equalTo: splitContainer.leadingAnchor),
            widthConstraint,

            detailContainer.topAnchor.constraint(equalTo: splitContainer.topAnchor),
            detailContainer.bottomAnchor.constraint(equalTo: splitContainer.bottomAnchor),
            detailContainer.leadingAnchor.constraint(equalTo: sidebarContainer.trailingAnchor),
            detailContainer.trailingAnchor.constraint(equalTo: splitContainer.trailingAnchor),

            dividerView.topAnchor.constraint(equalTo: splitContainer.topAnchor),
            dividerView.bottomAnchor.constraint(equalTo: splitContainer.bottomAnchor),
            dividerView.leadingAnchor.constraint(equalTo: sidebarContainer.trailingAnchor),
            dividerView.widthAnchor.constraint(equalToConstant: 0.5),

            emptyDetailView.topAnchor.constraint(equalTo: detailContainer.topAnchor),
            emptyDetailView.bottomAnchor.constraint(equalTo: detailContainer.bottomAnchor),
            emptyDetailView.leadingAnchor.constraint(equalTo: detailContainer.leadingAnchor),
            emptyDetailView.trailingAnchor.constraint(equalTo: detailContainer.trailingAnchor),

            emptyLogoView.centerXAnchor.constraint(equalTo: emptyDetailView.centerXAnchor),
            emptyLogoView.centerYAnchor.constraint(equalTo: emptyDetailView.centerYAnchor, constant: -30),
            emptyLogoView.widthAnchor.constraint(equalToConstant: 72),
            emptyLogoView.heightAnchor.constraint(equalToConstant: 72),

            emptyTitleLabel.topAnchor.constraint(equalTo: emptyLogoView.bottomAnchor, constant: 14),
            emptyTitleLabel.centerXAnchor.constraint(equalTo: emptyDetailView.centerXAnchor),

            emptySubLabel.topAnchor.constraint(equalTo: emptyTitleLabel.bottomAnchor, constant: 6),
            emptySubLabel.centerXAnchor.constraint(equalTo: emptyDetailView.centerXAnchor),
        ])
    }

    func applyTheme(isDark dark: Bool) {
        isDark = dark
        homeVC.applyTheme(isDark: dark)
        guard isViewLoaded else { return }
        let rootBg = dark
            ? UIColor(red: 0.039, green: 0.043, blue: 0.059, alpha: 1.0)
            : UIColor.white
        let detailBg = dark
            ? UIColor(red: 0.055, green: 0.059, blue: 0.078, alpha: 1.0)
            : UIColor(red: 0.965, green: 0.961, blue: 0.980, alpha: 1.0)
        view.backgroundColor = rootBg
        splitContainer.backgroundColor = rootBg
        sidebarContainer.backgroundColor = rootBg
        detailContainer.backgroundColor = detailBg
        emptyDetailView.backgroundColor = detailBg
        dividerView.backgroundColor = dark
            ? UIColor.white.withAlphaComponent(0.09)
            : UIColor(red: 0.078, green: 0.082, blue: 0.110, alpha: 0.09)
        emptyTitleLabel.textColor = dark
            ? UIColor(red: 0.949, green: 0.953, blue: 0.980, alpha: 1.0)
            : UIColor(red: 0.137, green: 0.141, blue: 0.212, alpha: 1.0)
        emptySubLabel.textColor = dark
            ? UIColor(red: 0.560, green: 0.576, blue: 0.651, alpha: 1.0)
            : UIColor(red: 0.451, green: 0.467, blue: 0.545, alpha: 1.0)
        overrideUserInterfaceStyle = dark ? .dark : .light
    }

    func toggleSidebar(animated: Bool = true) {
        guard isSplitMode else { return }
        isSidebarCollapsed.toggle()
        let width = view.bounds.width > 0 ? view.bounds.width : UIScreen.main.bounds.width
        sidebarWidthConstraint?.constant = isSidebarCollapsed ? 0 : preferredSidebarWidth(for: width)
        dividerView.isHidden = isSidebarCollapsed
        if animated {
            UIView.animate(
                withDuration: 0.30,
                delay: 0,
                usingSpringWithDamping: 0.92,
                initialSpringVelocity: 0.2,
                options: [.allowUserInteraction, .beginFromCurrentState]
            ) {
                self.view.layoutIfNeeded()
            }
        } else {
            view.layoutIfNeeded()
        }
        coordinator?.pushLayoutStateToWeb()
        if let webView = coordinator?.webView {
            coordinator?.pushSafeAreaInsets(to: webView)
        }
    }

    func mountDetailChat(_ chatVC: NativeChatViewController) {
        loadViewIfNeeded()
        if chatVC.parent !== self {
            detachChild(chatVC)
            addChild(chatVC)
            chatVC.view.translatesAutoresizingMaskIntoConstraints = false
            detailContainer.addSubview(chatVC.view)
            NSLayoutConstraint.activate([
                chatVC.view.topAnchor.constraint(equalTo: detailContainer.topAnchor),
                chatVC.view.bottomAnchor.constraint(equalTo: detailContainer.bottomAnchor),
                chatVC.view.leadingAnchor.constraint(equalTo: detailContainer.leadingAnchor),
                chatVC.view.trailingAnchor.constraint(equalTo: detailContainer.trailingAnchor),
            ])
            chatVC.didMove(toParent: self)
        }
        emptyDetailView.isHidden = true
    }

    private func detachChild(_ vc: UIViewController) {
        if vc.parent != nil {
            vc.willMove(toParent: nil)
            vc.view.removeFromSuperview()
            vc.removeFromParent()
            vc.view.translatesAutoresizingMaskIntoConstraints = true
            vc.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        }
    }

    private func embedChild(_ vc: UIViewController, into container: UIView) {
        if vc.parent === self && vc.view.superview === container { return }
        detachChild(vc)
        addChild(vc)
        vc.view.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(vc.view)
        NSLayoutConstraint.activate([
            vc.view.topAnchor.constraint(equalTo: container.topAnchor),
            vc.view.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            vc.view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            vc.view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
        ])
        vc.didMove(toParent: self)
    }

    func updateLayoutModeIfNeeded(force: Bool) {
        let targetSplit = shouldUseSplitLayout
        if hasAppliedInitialLayout && targetSplit == isSplitMode && !force { return }
        let wasInitialized = hasAppliedInitialLayout
        hasAppliedInitialLayout = true
        isSplitMode = targetSplit

        if targetSplit {
            stackNav.setViewControllers([], animated: false)
            detachChild(stackNav)
            splitContainer.isHidden = false
            embedChild(homeVC, into: sidebarContainer)
            homeVC.setSplitMode(true)
            let w = view.bounds.width > 0 ? view.bounds.width : UIScreen.main.bounds.width
            sidebarWidthConstraint?.constant = isSidebarCollapsed ? 0 : preferredSidebarWidth(for: w)
            dividerView.isHidden = isSidebarCollapsed
            if let chatVC = coordinator?.chatVC, let webView = coordinator?.webView {
                chatVC.attachWebView(webView)
                mountDetailChat(chatVC)
            }
            coordinator?.ensureSplitDefaultChatSelected()
        } else {
            let shouldRestoreChat = wasInitialized && !(coordinator?.activeChatId.isEmpty ?? true) && coordinator?.chatVC != nil
            detachChild(homeVC)
            if let chatVC = coordinator?.chatVC {
                detachChild(chatVC)
            }
            splitContainer.isHidden = true
            homeVC.setSplitMode(false)
            embedChild(stackNav, into: view)
            if shouldRestoreChat, let chatVC = coordinator?.chatVC, let webView = coordinator?.webView {
                chatVC.attachWebView(webView)
                stackNav.setViewControllers([homeVC, chatVC], animated: false)
            } else {
                stackNav.setViewControllers([homeVC], animated: false)
                if let webView = coordinator?.webView {
                    homeVC.mountBackgroundWebView(webView)
                }
            }
        }

        coordinator?.pushLayoutStateToWeb()
        if let webView = coordinator?.webView {
            coordinator?.pushSafeAreaInsets(to: webView)
        }
    }
}

// MARK: - Native 120Hz ProMotion Home ViewController

final class NativeHomeViewController: UIViewController, UITableViewDataSource, UITableViewDelegate, UITextFieldDelegate {
    static let cachedChatsKey = "xingyu.cachedChats.v1"

    private weak var coordinator: XingyuWebView.Coordinator?
    private var allChats: [NativeChatSummary] = []
    private var filteredChats: [NativeChatSummary] = []
    private var lastChatsSignature: String = ""
    private var origin: String = ""
    private var isDark = false
    private var appliedDarkTheme: Bool?
    private var isSplitMode = false
    private var activeChatId: String = ""

    private let headerContainer = UIView()
    private let brandCircle = UIView()
    private let brandImageView = UIImageView()
    private let onlineDot = UIView()
    private let titleLabel = UILabel()
    private let themeButton = UIButton(type: .system)
    private let newGroupButton = UIButton(type: .system)
    private let searchContainer = UIView()
    private let searchIcon = UIImageView()
    private let searchField = UITextField()
    private let tableView = UITableView(frame: .zero, style: .plain)
    private let refreshControl = UIRefreshControl()
    private let bgWebHost = UIView()

    init(coordinator: XingyuWebView.Coordinator) {
        self.coordinator = coordinator
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupViews()
        if let data = UserDefaults.standard.data(forKey: Self.cachedChatsKey),
           let raw = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
            let cached = raw.compactMap(NativeChatSummary.init(dict:))
            if !cached.isEmpty {
                allChats = cached
                filteredChats = cached
                lastChatsSignature = Self.chatsSignature(cached)
                coordinator?.notifyHomeReady()
            }
        }
        applyTheme(isDark: isDark)
    }

    private static func chatsSignature(_ chats: [NativeChatSummary]) -> String {
        chats.map { "\($0.id)|\($0.name)|\($0.preview)|\($0.lastAt)|\($0.roles.count)" }.joined(separator: "\n")
    }

    func mountBackgroundWebView(_ webView: WKWebView) {
        loadViewIfNeeded()
        bgWebHost.subviews.forEach { $0.removeFromSuperview() }
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.alpha = 0.01
        webView.isUserInteractionEnabled = false
        bgWebHost.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: bgWebHost.topAnchor),
            webView.bottomAnchor.constraint(equalTo: bgWebHost.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: bgWebHost.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: bgWebHost.trailingAnchor),
        ])
    }

    func configureOrigin(_ newOrigin: String) {
        let changed = origin != newOrigin
        origin = newOrigin
        if brandImageView.image == nil {
            brandImageView.image = UIImage(named: "LaunchLogo")
        }
        if !origin.isEmpty && brandImageView.image == nil {
            NativeImageLoader.shared.load(urlString: "\(origin)/icon-192.png") { [weak self] img in
                if let img { self?.brandImageView.image = img }
            }
        }
        if changed && isViewLoaded && !filteredChats.isEmpty {
            tableView.reloadData()
        }
    }

    func setSplitMode(_ split: Bool) {
        guard isSplitMode != split else { return }
        isSplitMode = split
        if isViewLoaded {
            tableView.reloadData()
        }
    }

    func setActiveChatId(_ id: String) {
        guard activeChatId != id else { return }
        activeChatId = id
        if isViewLoaded && isSplitMode {
            tableView.reloadData()
        }
    }

    func preferredInitialChatId(savedId: String?) -> String? {
        if let savedId, !savedId.isEmpty, allChats.contains(where: { $0.id == savedId }) {
            return savedId
        }
        return allChats.first?.id
    }

    func selectRelativeChat(delta: Int) {
        guard !filteredChats.isEmpty else { return }
        let currentIdx = filteredChats.firstIndex(where: { $0.id == activeChatId }) ?? -1
        let nextIdx: Int
        if currentIdx < 0 {
            nextIdx = 0
        } else {
            nextIdx = max(0, min(filteredChats.count - 1, currentIdx + delta))
        }
        let target = filteredChats[nextIdx]
        coordinator?.openChatFromNative(target.id)
        tableView.scrollToRow(at: IndexPath(row: nextIdx, section: 0), at: .none, animated: true)
    }

    func focusSearchField() {
        searchField.becomeFirstResponder()
    }

    func triggerNewGroupPrompt() {
        onTapNewGroup()
    }

    func updateChats(_ chats: [NativeChatSummary]) {
        let sig = Self.chatsSignature(chats)
        let changed = sig != lastChatsSignature
        allChats = chats
        lastChatsSignature = sig
        if changed {
            applyFilter()
        }
        if refreshControl.isRefreshing {
            refreshControl.endRefreshing()
        }
        coordinator?.notifyHomeReady()
    }

    private func applyFilter() {
        let q = (searchField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty {
            filteredChats = allChats
        } else {
            filteredChats = allChats.filter { chat in
                if chat.name.lowercased().contains(q) { return true }
                if chat.preview.lowercased().contains(q) { return true }
                return chat.roles.contains { $0.name.lowercased().contains(q) }
            }
        }
        tableView.reloadData()
    }

    func applyTheme(isDark dark: Bool) {
        isDark = dark
        guard isViewLoaded else { return }
        if appliedDarkTheme == dark { return }
        appliedDarkTheme = dark
        let bg = dark
            ? UIColor(red: 0.039, green: 0.043, blue: 0.059, alpha: 1.0) // #0A0B0F OLED Obsidian
            : UIColor.white
        let titleColor = dark
            ? UIColor(red: 0.953, green: 0.957, blue: 0.973, alpha: 1.0)
            : UIColor(red: 0.078, green: 0.082, blue: 0.110, alpha: 1.0)
        let iconColor = dark
            ? UIColor(red: 0.812, green: 0.824, blue: 0.875, alpha: 1.0)
            : UIColor(red: 0.227, green: 0.239, blue: 0.302, alpha: 1.0)
        let searchBg = dark
            ? UIColor(red: 0.086, green: 0.090, blue: 0.122, alpha: 1.0) // #16171F
            : UIColor(red: 0.949, green: 0.953, blue: 0.969, alpha: 1.0) // #F2F3F7
        let placeholderColor = dark
            ? UIColor(red: 0.400, green: 0.416, blue: 0.490, alpha: 1.0)
            : UIColor(red: 0.557, green: 0.573, blue: 0.643, alpha: 1.0)

        view.backgroundColor = bg
        headerContainer.backgroundColor = bg
        tableView.backgroundColor = bg
        titleLabel.textColor = titleColor
        themeButton.tintColor = iconColor
        newGroupButton.tintColor = iconColor
        let symCfg = UIImage.SymbolConfiguration(pointSize: 18, weight: .regular)
        themeButton.setImage(UIImage(systemName: dark ? "sun.max" : "moon", withConfiguration: symCfg), for: .normal)

        brandCircle.backgroundColor = dark
            ? UIColor(red: 0.106, green: 0.106, blue: 0.149, alpha: 1.0)
            : UIColor(red: 0.957, green: 0.945, blue: 0.996, alpha: 1.0)
        brandCircle.layer.borderColor = (dark
            ? UIColor(red: 0.769, green: 0.714, blue: 1.0, alpha: 0.16)
            : UIColor(red: 0.518, green: 0.447, blue: 0.831, alpha: 0.18)).cgColor
        onlineDot.layer.borderColor = bg.cgColor

        searchContainer.backgroundColor = searchBg
        searchContainer.layer.borderColor = (dark ? UIColor.white.withAlphaComponent(0.06) : UIColor.clear).cgColor
        searchIcon.tintColor = placeholderColor
        searchField.textColor = titleColor
        searchField.attributedPlaceholder = NSAttributedString(
            string: "搜索",
            attributes: [.foregroundColor: placeholderColor]
        )
        overrideUserInterfaceStyle = dark ? .dark : .light
        tableView.reloadData()
    }

    private func setupViews() {
        bgWebHost.translatesAutoresizingMaskIntoConstraints = false
        bgWebHost.isUserInteractionEnabled = false
        view.addSubview(bgWebHost)

        headerContainer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(headerContainer)

        // Left Star-Knot Brand Medallion + Emerald Online Dot (tap for host/connection menu on iPad & iPhone)
        brandCircle.translatesAutoresizingMaskIntoConstraints = false
        brandCircle.layer.cornerRadius = 18
        brandCircle.layer.borderWidth = 0.5
        brandCircle.clipsToBounds = false
        brandCircle.isUserInteractionEnabled = true
        brandCircle.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(onTapBrandMenu)))
        headerContainer.addSubview(brandCircle)

        brandImageView.translatesAutoresizingMaskIntoConstraints = false
        brandImageView.image = UIImage(named: "LaunchLogo")
        brandImageView.contentMode = .scaleAspectFill
        brandImageView.layer.cornerRadius = 17
        brandImageView.clipsToBounds = true
        brandCircle.addSubview(brandImageView)

        onlineDot.translatesAutoresizingMaskIntoConstraints = false
        onlineDot.backgroundColor = UIColor(red: 0.157, green: 0.784, blue: 0.510, alpha: 1.0) // #28C882
        onlineDot.layer.cornerRadius = 5
        onlineDot.layer.borderWidth = 2
        brandCircle.addSubview(onlineDot)

        // Centered iOS Navigation Title
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = "消息"
        titleLabel.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
        titleLabel.textAlignment = .center
        headerContainer.addSubview(titleLabel)

        // Right Borderless SF Symbol Actions
        let plusCfg = UIImage.SymbolConfiguration(pointSize: 19, weight: .regular)
        themeButton.translatesAutoresizingMaskIntoConstraints = false
        themeButton.addTarget(self, action: #selector(onTapTheme), for: .touchUpInside)
        headerContainer.addSubview(themeButton)

        newGroupButton.translatesAutoresizingMaskIntoConstraints = false
        newGroupButton.setImage(UIImage(systemName: "plus", withConfiguration: plusCfg), for: .normal)
        newGroupButton.addTarget(self, action: #selector(onTapNewGroup), for: .touchUpInside)
        headerContainer.addSubview(newGroupButton)

        // Apple Pill Search Bar
        searchContainer.translatesAutoresizingMaskIntoConstraints = false
        searchContainer.layer.cornerRadius = 18
        searchContainer.layer.borderWidth = 0.5
        headerContainer.addSubview(searchContainer)

        let magCfg = UIImage.SymbolConfiguration(pointSize: 14, weight: .medium)
        searchIcon.translatesAutoresizingMaskIntoConstraints = false
        searchIcon.image = UIImage(systemName: "magnifyingglass", withConfiguration: magCfg)
        searchIcon.contentMode = .scaleAspectFit
        searchContainer.addSubview(searchIcon)

        searchField.translatesAutoresizingMaskIntoConstraints = false
        searchField.font = UIFont.systemFont(ofSize: 15)
        searchField.clearButtonMode = .whileEditing
        searchField.returnKeyType = .search
        searchField.delegate = self
        searchField.addTarget(self, action: #selector(onSearchChanged), for: .editingChanged)
        searchContainer.addSubview(searchField)

        // Native 120Hz UITableView
        tableView.translatesAutoresizingMaskIntoConstraints = false
        tableView.dataSource = self
        tableView.delegate = self
        tableView.separatorStyle = .none
        tableView.rowHeight = 76
        tableView.keyboardDismissMode = .onDrag
        tableView.register(NativeChatCell.self, forCellReuseIdentifier: NativeChatCell.reuseId)
        refreshControl.addTarget(self, action: #selector(onPullRefresh), for: .valueChanged)
        tableView.refreshControl = refreshControl
        view.addSubview(tableView)

        NSLayoutConstraint.activate([
            bgWebHost.topAnchor.constraint(equalTo: view.topAnchor),
            bgWebHost.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            bgWebHost.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bgWebHost.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            headerContainer.topAnchor.constraint(equalTo: view.topAnchor),
            headerContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            headerContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            brandCircle.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            brandCircle.leadingAnchor.constraint(equalTo: headerContainer.leadingAnchor, constant: 16),
            brandCircle.widthAnchor.constraint(equalToConstant: 36),
            brandCircle.heightAnchor.constraint(equalToConstant: 36),

            brandImageView.centerXAnchor.constraint(equalTo: brandCircle.centerXAnchor),
            brandImageView.centerYAnchor.constraint(equalTo: brandCircle.centerYAnchor),
            brandImageView.widthAnchor.constraint(equalToConstant: 34),
            brandImageView.heightAnchor.constraint(equalToConstant: 34),

            onlineDot.trailingAnchor.constraint(equalTo: brandCircle.trailingAnchor, constant: 1),
            onlineDot.bottomAnchor.constraint(equalTo: brandCircle.bottomAnchor, constant: 1),
            onlineDot.widthAnchor.constraint(equalToConstant: 10),
            onlineDot.heightAnchor.constraint(equalToConstant: 10),

            titleLabel.centerYAnchor.constraint(equalTo: brandCircle.centerYAnchor),
            titleLabel.centerXAnchor.constraint(equalTo: headerContainer.centerXAnchor),

            newGroupButton.centerYAnchor.constraint(equalTo: brandCircle.centerYAnchor),
            newGroupButton.trailingAnchor.constraint(equalTo: headerContainer.trailingAnchor, constant: -14),
            newGroupButton.widthAnchor.constraint(equalToConstant: 36),
            newGroupButton.heightAnchor.constraint(equalToConstant: 36),

            themeButton.centerYAnchor.constraint(equalTo: brandCircle.centerYAnchor),
            themeButton.trailingAnchor.constraint(equalTo: newGroupButton.leadingAnchor, constant: -2),
            themeButton.widthAnchor.constraint(equalToConstant: 36),
            themeButton.heightAnchor.constraint(equalToConstant: 36),

            searchContainer.topAnchor.constraint(equalTo: brandCircle.bottomAnchor, constant: 12),
            searchContainer.leadingAnchor.constraint(equalTo: headerContainer.leadingAnchor, constant: 16),
            searchContainer.trailingAnchor.constraint(equalTo: headerContainer.trailingAnchor, constant: -16),
            searchContainer.heightAnchor.constraint(equalToConstant: 36),
            searchContainer.bottomAnchor.constraint(equalTo: headerContainer.bottomAnchor, constant: -10),

            searchIcon.leadingAnchor.constraint(equalTo: searchContainer.leadingAnchor, constant: 13),
            searchIcon.centerYAnchor.constraint(equalTo: searchContainer.centerYAnchor),
            searchIcon.widthAnchor.constraint(equalToConstant: 16),
            searchIcon.heightAnchor.constraint(equalToConstant: 16),

            searchField.leadingAnchor.constraint(equalTo: searchIcon.trailingAnchor, constant: 8),
            searchField.trailingAnchor.constraint(equalTo: searchContainer.trailingAnchor, constant: -10),
            searchField.topAnchor.constraint(equalTo: searchContainer.topAnchor),
            searchField.bottomAnchor.constraint(equalTo: searchContainer.bottomAnchor),

            tableView.topAnchor.constraint(equalTo: headerContainer.bottomAnchor),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    @objc private func onTapBrandMenu() {
        let subtitle = origin.isEmpty ? "管理星语主机连接" : "当前主机：\(origin)"
        let sheet = UIAlertController(title: "星语", message: subtitle, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "更换主机入口 / 扫码连接", style: .default) { _ in
            NotificationCenter.default.post(name: .xingyuOpenConnectionMenu, object: nil)
        })
        sheet.addAction(UIAlertAction(title: "刷新消息列表", style: .default) { [weak self] _ in
            self?.coordinator?.refreshChatsFromNative()
        })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = brandCircle
            popover.sourceRect = brandCircle.bounds
            popover.permittedArrowDirections = [.up, .left]
        }
        present(sheet, animated: true)
    }

    @objc private func onTapTheme() {
        coordinator?.toggleThemeFromNative()
    }

    @objc private func onTapNewGroup() {
        let alert = UIAlertController(title: "新建群聊", message: "默认包含 GPT、Gemini 与 DeepSeek", preferredStyle: .alert)
        alert.addTextField { tf in
            tf.placeholder = "输入群聊名称"
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "创建", style: .default) { [weak self] _ in
            if let name = alert.textFields?.first?.text {
                self?.coordinator?.createGroupFromNative(name: name)
            }
        })
        present(alert, animated: true)
    }

    @objc private func onSearchChanged() {
        applyFilter()
    }

    @objc private func onPullRefresh() {
        coordinator?.refreshChatsFromNative()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            if self?.refreshControl.isRefreshing == true {
                self?.refreshControl.endRefreshing()
            }
        }
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        textField.resignFirstResponder()
        return true
    }

    // MARK: - UITableViewDataSource & Delegate

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        filteredChats.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        guard let cell = tableView.dequeueReusableCell(withIdentifier: NativeChatCell.reuseId, for: indexPath) as? NativeChatCell else {
            return UITableViewCell()
        }
        let item = filteredChats[indexPath.row]
        let isActive = isSplitMode && item.id == activeChatId
        let nextIsActive = isSplitMode && (indexPath.row + 1 < filteredChats.count) && filteredChats[indexPath.row + 1].id == activeChatId
        let isLast = indexPath.row == filteredChats.count - 1
        cell.configure(item: item, origin: origin, isDark: isDark, hideDivider: isLast || isActive || nextIsActive, isActive: isActive)
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        searchField.resignFirstResponder()
        let item = filteredChats[indexPath.row]
        coordinator?.openChatFromNative(item.id)
    }
}

// MARK: - Native Chat List Cell

final class NativeChatCell: UITableViewCell {
    static let reuseId = "NativeChatCell"

    private static let timeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let dateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "M/d"
        return f
    }()

    private let selectionCard = UIView()
    private let avatarContainer = UIView()
    private let singleAvatar = UIImageView()
    private var mosaicViews: [UIImageView] = []
    private let nameLabel = UILabel()
    private let timeLabel = UILabel()
    private let previewLabel = UILabel()
    private let groupBadge = UILabel()
    private let divider = UIView()
    private var currentChatId: String = ""

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        let selectedBg = UIView()
        selectedBg.backgroundColor = UIColor.label.withAlphaComponent(0.06)
        selectedBackgroundView = selectedBg

        selectionCard.translatesAutoresizingMaskIntoConstraints = false
        selectionCard.layer.cornerRadius = 13
        selectionCard.isHidden = true
        contentView.addSubview(selectionCard)

        avatarContainer.translatesAutoresizingMaskIntoConstraints = false
        avatarContainer.clipsToBounds = true
        avatarContainer.layer.borderWidth = 0.5
        contentView.addSubview(avatarContainer)

        singleAvatar.translatesAutoresizingMaskIntoConstraints = false
        singleAvatar.contentMode = .scaleAspectFill
        singleAvatar.clipsToBounds = true
        avatarContainer.addSubview(singleAvatar)

        for _ in 0..<4 {
            let iv = UIImageView()
            iv.contentMode = .scaleAspectFill
            iv.clipsToBounds = true
            iv.layer.cornerRadius = 5
            avatarContainer.addSubview(iv)
            mosaicViews.append(iv)
        }

        nameLabel.translatesAutoresizingMaskIntoConstraints = false
        nameLabel.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
        contentView.addSubview(nameLabel)

        timeLabel.translatesAutoresizingMaskIntoConstraints = false
        timeLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        timeLabel.setContentHuggingPriority(.required, for: .horizontal)
        timeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        contentView.addSubview(timeLabel)

        previewLabel.translatesAutoresizingMaskIntoConstraints = false
        previewLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .regular)
        contentView.addSubview(previewLabel)

        groupBadge.translatesAutoresizingMaskIntoConstraints = false
        groupBadge.text = "群"
        groupBadge.font = UIFont.systemFont(ofSize: 10.5, weight: .medium)
        groupBadge.textAlignment = .center
        groupBadge.layer.cornerRadius = 5
        groupBadge.clipsToBounds = true
        groupBadge.setContentHuggingPriority(.required, for: .horizontal)
        groupBadge.setContentCompressionResistancePriority(.required, for: .horizontal)
        contentView.addSubview(groupBadge)

        divider.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(divider)

        NSLayoutConstraint.activate([
            selectionCard.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 8),
            selectionCard.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -8),
            selectionCard.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 3),
            selectionCard.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -3),

            avatarContainer.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
            avatarContainer.centerYAnchor.constraint(equalTo: contentView.centerYAnchor),
            avatarContainer.widthAnchor.constraint(equalToConstant: 50),
            avatarContainer.heightAnchor.constraint(equalToConstant: 50),

            singleAvatar.topAnchor.constraint(equalTo: avatarContainer.topAnchor),
            singleAvatar.bottomAnchor.constraint(equalTo: avatarContainer.bottomAnchor),
            singleAvatar.leadingAnchor.constraint(equalTo: avatarContainer.leadingAnchor),
            singleAvatar.trailingAnchor.constraint(equalTo: avatarContainer.trailingAnchor),

            nameLabel.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 16),
            nameLabel.leadingAnchor.constraint(equalTo: avatarContainer.trailingAnchor, constant: 13),
            nameLabel.trailingAnchor.constraint(lessThanOrEqualTo: timeLabel.leadingAnchor, constant: -8),

            timeLabel.centerYAnchor.constraint(equalTo: nameLabel.centerYAnchor),
            timeLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),

            previewLabel.topAnchor.constraint(equalTo: nameLabel.bottomAnchor, constant: 5),
            previewLabel.leadingAnchor.constraint(equalTo: nameLabel.leadingAnchor),
            previewLabel.trailingAnchor.constraint(lessThanOrEqualTo: groupBadge.leadingAnchor, constant: -8),

            groupBadge.centerYAnchor.constraint(equalTo: previewLabel.centerYAnchor),
            groupBadge.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
            groupBadge.widthAnchor.constraint(equalToConstant: 20),
            groupBadge.heightAnchor.constraint(equalToConstant: 17),

            divider.leadingAnchor.constraint(equalTo: nameLabel.leadingAnchor),
            divider.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
            divider.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            divider.heightAnchor.constraint(equalToConstant: 0.5),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let pad: CGFloat = 2.5
        let gap: CGFloat = 2
        let tile = (50 - pad * 2 - gap) / 2
        let frames = [
            CGRect(x: pad, y: pad, width: tile, height: tile),
            CGRect(x: pad + tile + gap, y: pad, width: tile, height: tile),
            CGRect(x: pad, y: pad + tile + gap, width: tile, height: tile),
            CGRect(x: pad + tile + gap, y: pad + tile + gap, width: tile, height: tile),
        ]
        for (idx, iv) in mosaicViews.enumerated() {
            iv.frame = frames[idx]
        }
    }

    func configure(item: NativeChatSummary, origin: String, isDark: Bool, hideDivider: Bool, isActive: Bool = false) {
        currentChatId = item.id
        nameLabel.text = item.name
        previewLabel.text = item.preview
        timeLabel.text = Self.formatTime(item.lastAt)
        groupBadge.isHidden = !item.isGroup
        divider.isHidden = hideDivider
        selectionCard.isHidden = !isActive
        selectionCard.backgroundColor = isDark
            ? UIColor(red: 0.698, green: 0.635, blue: 0.988, alpha: 0.16)
            : UIColor(red: 0.518, green: 0.447, blue: 0.831, alpha: 0.12)

        if isActive {
            nameLabel.textColor = isDark
                ? UIColor(red: 0.875, green: 0.839, blue: 1.0, alpha: 1.0)
                : UIColor(red: 0.349, green: 0.255, blue: 0.620, alpha: 1.0)
        } else {
            nameLabel.textColor = isDark
                ? UIColor(red: 0.953, green: 0.957, blue: 0.973, alpha: 1.0)
                : UIColor(red: 0.078, green: 0.082, blue: 0.110, alpha: 1.0)
        }
        previewLabel.textColor = isDark
            ? UIColor(red: 0.518, green: 0.533, blue: 0.604, alpha: 1.0)
            : UIColor(red: 0.486, green: 0.502, blue: 0.573, alpha: 1.0)
        timeLabel.textColor = isDark
            ? UIColor(red: 0.376, green: 0.392, blue: 0.459, alpha: 1.0)
            : UIColor(red: 0.608, green: 0.627, blue: 0.698, alpha: 1.0)
        divider.backgroundColor = isDark
            ? UIColor.white.withAlphaComponent(0.065)
            : UIColor(red: 0.078, green: 0.082, blue: 0.110, alpha: 0.065)
        groupBadge.backgroundColor = isDark
            ? UIColor(red: 0.698, green: 0.635, blue: 0.988, alpha: 0.14)
            : UIColor(red: 0.518, green: 0.447, blue: 0.831, alpha: 0.11)
        groupBadge.textColor = isDark
            ? UIColor(red: 0.749, green: 0.690, blue: 1.0, alpha: 1.0)
            : UIColor(red: 0.424, green: 0.325, blue: 0.678, alpha: 1.0)

        avatarContainer.backgroundColor = isDark
            ? UIColor(red: 0.118, green: 0.122, blue: 0.165, alpha: 1.0)
            : UIColor(red: 0.933, green: 0.922, blue: 0.984, alpha: 1.0)
        avatarContainer.layer.borderColor = (isDark
            ? UIColor.white.withAlphaComponent(0.09)
            : UIColor(red: 0.078, green: 0.082, blue: 0.110, alpha: 0.08)).cgColor

        if !item.isGroup {
            avatarContainer.layer.cornerRadius = 25
            singleAvatar.isHidden = false
            mosaicViews.forEach { $0.isHidden = true }
            if let role = item.roles.first {
                if let bundled = NativeImageLoader.bundledImage(for: role) {
                    singleAvatar.image = bundled
                } else {
                    singleAvatar.image = nil
                    if !origin.isEmpty {
                        let targetId = item.id
                        let urlStr = origin + NativeImageLoader.avatarPath(for: role)
                        NativeImageLoader.shared.load(urlString: urlStr) { [weak self] img in
                            guard self?.currentChatId == targetId else { return }
                            self?.singleAvatar.image = img
                        }
                    }
                }
            } else {
                singleAvatar.image = nil
            }
        } else {
            avatarContainer.layer.cornerRadius = 14
            singleAvatar.isHidden = true
            let members = Array(item.roles.prefix(4))
            for (idx, iv) in mosaicViews.enumerated() {
                if idx < members.count {
                    iv.isHidden = false
                    if let bundled = NativeImageLoader.bundledImage(for: members[idx]) {
                        iv.image = bundled
                    } else {
                        iv.image = nil
                        if !origin.isEmpty {
                            let targetId = item.id
                            let urlStr = origin + NativeImageLoader.avatarPath(for: members[idx])
                            NativeImageLoader.shared.load(urlString: urlStr) { [weak self] img in
                                guard self?.currentChatId == targetId else { return }
                                iv.image = img
                            }
                        }
                    }
                } else {
                    iv.isHidden = true
                    iv.image = nil
                }
            }
        }
    }

    private static func formatTime(_ ts: TimeInterval) -> String {
        guard ts > 0 else { return "" }
        let d = Date(timeIntervalSince1970: ts)
        let cal = Calendar.current
        if cal.isDateInToday(d) {
            return timeFormatter.string(from: d)
        }
        if cal.isDateInYesterday(d) {
            return "昨天"
        }
        return dateFormatter.string(from: d)
    }
}

// MARK: - Native Chat Container Hosting Persistent Pre-Warmed WKWebView

final class NativeChatViewController: UIViewController {
    private let webView: SafeAreaAwareWebView

    init(webView: SafeAreaAwareWebView) {
        self.webView = webView
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = webView.backgroundColor
    }

    func attachWebView(_ wv: SafeAreaAwareWebView) {
        loadViewIfNeeded()
        if wv.superview !== view {
            wv.removeFromSuperview()
            wv.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(wv)
            NSLayoutConstraint.activate([
                wv.topAnchor.constraint(equalTo: view.topAnchor),
                wv.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            ])
        }
        wv.alpha = 1.0
        wv.isUserInteractionEnabled = true
        view.backgroundColor = wv.backgroundColor
    }
}

final class SafeAreaAwareWebView: WKWebView {
    var onSafeAreaInsetsChanged: ((WKWebView) -> Void)?

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        onSafeAreaInsetsChanged?(self)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            onSafeAreaInsetsChanged?(self)
        }
    }
}
