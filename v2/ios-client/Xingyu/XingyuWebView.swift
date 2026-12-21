import SwiftUI
import WebKit
import Photos
import UIKit
import AVFoundation

struct XingyuWebView: UIViewRepresentable {
    let endpoint: Endpoint
    let reloadToken: UUID
    @Binding var isDarkTheme: Bool
    let onNavigationError: (String) -> Void
    let onPageCommitted: (Endpoint) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = false

        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "xingyuTheme")
        controller.add(context.coordinator, name: "xingyuHaptic")
        controller.add(context.coordinator, name: "xingyuSaveImage")
        controller.add(context.coordinator, name: "xingyuVoice")

        if let shellURL = Bundle.main.url(forResource: "ios-shell", withExtension: "js"),
           let shellSource = try? String(contentsOf: shellURL, encoding: .utf8) {
            let script = WKUserScript(source: shellSource, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            controller.addUserScript(script)
        }
        config.userContentController = controller

        let webView = SafeAreaAwareWebView(frame: .zero, configuration: config)
        webView.onSafeAreaInsetsChanged = { [weak coordinator = context.coordinator] view in
            coordinator?.pushSafeAreaInsets(to: view)
        }
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = true
        webView.backgroundColor = isDarkTheme
            ? UIColor(red: 0.067, green: 0.071, blue: 0.102, alpha: 1.0)
            : UIColor(red: 0.965, green: 0.957, blue: 0.988, alpha: 1.0)
        webView.scrollView.backgroundColor = webView.backgroundColor

        context.coordinator.webView = webView
        context.coordinator.load(endpoint: endpoint)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.lastReloadToken != reloadToken || context.coordinator.currentEndpoint != endpoint {
            context.coordinator.lastReloadToken = reloadToken
            context.coordinator.load(endpoint: endpoint)
        }
        context.coordinator.pushSafeAreaInsets(to: uiView)
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        let controller = uiView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "xingyuTheme")
        controller.removeScriptMessageHandler(forName: "xingyuHaptic")
        controller.removeScriptMessageHandler(forName: "xingyuSaveImage")
        controller.removeScriptMessageHandler(forName: "xingyuVoice")
        coordinator.cancelNativeVoice()
        uiView.navigationDelegate = nil
        uiView.uiDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var parent: XingyuWebView
        weak var webView: WKWebView?
        var currentOrigin: String = ""
        var lastReloadToken: UUID
        var currentEndpoint: Endpoint
        private var audioRecorder: AVAudioRecorder?
        private var audioFileURL: URL?

        init(_ parent: XingyuWebView) {
            self.parent = parent
            self.lastReloadToken = parent.reloadToken
            self.currentEndpoint = parent.endpoint
        }

        func load(endpoint: Endpoint) {
            currentEndpoint = endpoint
            currentOrigin = endpoint.origin
            guard let url = URL(string: endpoint.launch) else {
                parent.onNavigationError("无效的星语链接")
                return
            }
            webView?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
        }

        func pushSafeAreaInsets(to webView: WKWebView) {
            let viewInsets = webView.safeAreaInsets
            let windowInsets = webView.window?.safeAreaInsets ?? .zero
            let insets = UIEdgeInsets(
                top: max(viewInsets.top, windowInsets.top),
                left: max(viewInsets.left, windowInsets.left),
                bottom: max(viewInsets.bottom, windowInsets.bottom),
                right: max(viewInsets.right, windowInsets.right)
            )
            let js = "window.starInsets?.(\(insets.left),\(insets.top),\(insets.right),\(insets.bottom));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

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
            pushSafeAreaInsets(to: webView)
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

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let webView, let url = webView.url?.absoluteString, currentEndpoint.owns(url) else { return }
            switch message.name {
            case "xingyuTheme":
                let dark = (message.body as? String) == "dark"
                DispatchQueue.main.async {
                    self.parent.isDarkTheme = dark
                    webView.backgroundColor = dark
                        ? UIColor(red: 0.071, green: 0.075, blue: 0.110, alpha: 1.0)
                        : UIColor(red: 0.953, green: 0.953, blue: 0.969, alpha: 1.0)
                    webView.scrollView.backgroundColor = webView.backgroundColor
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
            default:
                break
            }
        }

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
                        self.emitVoiceEvent(["type": "error", "message": "请在 iPhone 设置 → 隐私与安全性 → 麦克风 中允许「星语」使用麦克风"])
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

private final class SafeAreaAwareWebView: WKWebView {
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
