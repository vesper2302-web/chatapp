import SwiftUI
import UIKit

struct ContentView: View {
    private static let homeStorageKey = "xingyu.endpoint.home"
    private static let themeStorageKey = "xingyu.theme.dark"

    @State private var endpoint: Endpoint?
    @State private var reloadToken = UUID()
    @State private var isDarkTheme: Bool
    @State private var showSplash = true
    @State private var splashLeaving = false
    @State private var isHomeReady = false
    @State private var showConnectSheet = false
    @State private var connectionError: String?

    init() {
        let saved = UserDefaults.standard.string(forKey: Self.homeStorageKey) ?? ""
        if !saved.isEmpty, let parsed = try? Endpoint.parse(saved) {
            _endpoint = State(initialValue: parsed)
        } else if let prepair = Self.loadBundledPrepairURL(),
                  let parsed = try? Endpoint.parse(prepair) {
            _endpoint = State(initialValue: parsed)
        }
        if let savedDark = UserDefaults.standard.object(forKey: Self.themeStorageKey) as? Bool {
            _isDarkTheme = State(initialValue: savedDark)
        } else {
            _isDarkTheme = State(initialValue: UITraitCollection.current.userInterfaceStyle == .dark)
        }
    }

    private static func loadBundledPrepairURL() -> String? {
        if let raw = Bundle.main.object(forInfoDictionaryKey: "XingyuDefaultLaunchURL") as? String {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, !trimmed.hasPrefix("$(") {
                return trimmed
            }
        }
        if let fileURL = Bundle.main.url(forResource: "xingyu-prepair", withExtension: "txt"),
           let raw = try? String(contentsOf: fileURL, encoding: .utf8) {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return nil
    }

    var body: some View {
        ZStack {
            if let endpoint {
                XingyuWebView(
                    endpoint: endpoint,
                    reloadToken: reloadToken,
                    isDarkTheme: $isDarkTheme,
                    onHomeReady: {
                        if !isHomeReady { isHomeReady = true }
                    },
                    onNavigationError: { message in
                        if !isHomeReady { isHomeReady = true }
                        connectionError = message
                    },
                    onPageCommitted: { clean in
                        UserDefaults.standard.set(clean.home, forKey: Self.homeStorageKey)
                        connectionError = nil
                        if !isHomeReady { isHomeReady = true }
                    }
                )
                .ignoresSafeArea()
                .scaleEffect((showSplash && !splashLeaving) ? 0.985 : 1.0)
                .animation(.easeOut(duration: 0.38), value: splashLeaving)
            } else {
                ConnectView(
                    canCancel: false,
                    onConnect: { chosen in
                        endpoint = chosen
                        reloadToken = UUID()
                    },
                    onCancel: {}
                )
                .onAppear {
                    if !isHomeReady { isHomeReady = true }
                }
            }

            if showSplash {
                LaunchSplashOverlay(
                    isDark: isDarkTheme,
                    isReady: isHomeReady,
                    onBeginDismiss: {
                        splashLeaving = true
                    },
                    onDismissed: {
                        showSplash = false
                    }
                )
                .ignoresSafeArea()
                .zIndex(100)
            }
        }
        .preferredColorScheme(isDarkTheme ? .dark : .light)
        .onChange(of: isDarkTheme) { newValue in
            UserDefaults.standard.set(newValue, forKey: Self.themeStorageKey)
        }
        .sheet(isPresented: $showConnectSheet) {
            ConnectView(
                canCancel: endpoint != nil,
                onConnect: { chosen in
                    showConnectSheet = false
                    connectionError = nil
                    endpoint = chosen
                    reloadToken = UUID()
                },
                onCancel: {
                    showConnectSheet = false
                }
            )
        }
        .alert("暂时连不上星语", isPresented: Binding(
            get: { connectionError != nil },
            set: { if !$0 { connectionError = nil } }
        )) {
            Button("重新连接") {
                connectionError = nil
                reloadToken = UUID()
            }
            Button("更换入口") {
                connectionError = nil
                showConnectSheet = true
            }
            Button("关闭", role: .cancel) {
                connectionError = nil
            }
        } message: {
            Text(connectionError ?? "请确认电脑已启动星语 v2 网关，且设备与电脑处于同一局域网或 Tailscale / ZeroTier 网络。")
        }
        .onShakeOrMenu {
            if endpoint != nil {
                showConnectSheet = true
            }
        }
    }
}

private extension View {
    func onShakeOrMenu(_ action: @escaping () -> Void) -> some View {
        self.onReceive(NotificationCenter.default.publisher(for: .xingyuOpenConnectionMenu)) { _ in
            action()
        }
    }
}

extension Notification.Name {
    static let xingyuOpenConnectionMenu = Notification.Name("xingyu.openConnectionMenu")
}

private struct LaunchSplashOverlay: View {
    let isDark: Bool
    let isReady: Bool
    let onBeginDismiss: () -> Void
    let onDismissed: () -> Void

    @State private var appearedAt = Date()
    @State private var pulse = false
    @State private var showWordmark = false
    @State private var isLeaving = false
    @State private var dismissScheduled = false

    private let minDisplayDuration: TimeInterval = 0.42
    private let maxDisplayDuration: TimeInterval = 1.15

    var body: some View {
        ZStack {
            // Exact match to LaunchBackground & NativeHomeViewController background
            (isDark
                ? Color(red: 0.039, green: 0.043, blue: 0.059)
                : Color.white)
                .ignoresSafeArea()

            // Subtle ambient Star-Violet aura
            RadialGradient(
                gradient: Gradient(colors: [
                    Color(red: 0.608, green: 0.549, blue: 0.961).opacity(isDark ? 0.22 : 0.14),
                    Color.clear
                ]),
                center: .center,
                startRadius: 12,
                endRadius: 180
            )
            .scaleEffect(pulse ? 1.08 : 0.92)
            .opacity(isLeaving ? 0 : 1)
            .animation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true), value: pulse)

            // Centered Star-Knot Logo aligned 1:1 with UILaunchScreen UIImageName (104pt)
            Image("LaunchLogo")
                .resizable()
                .interpolation(.high)
                .frame(width: 104, height: 104)
                .shadow(
                    color: Color(red: 0.502, green: 0.431, blue: 0.878).opacity(isDark ? 0.34 : 0.20),
                    radius: 18,
                    x: 0,
                    y: 8
                )
                .scaleEffect(isLeaving ? 1.14 : (showWordmark ? 1.02 : 1.0))
                .opacity(isLeaving ? 0 : 1)

            // Bottom brand signature (QQ / Apple-style)
            VStack {
                Spacer()
                VStack(spacing: 4) {
                    Text("星 语")
                        .font(.system(size: 20, weight: .semibold))
                        .tracking(5)
                        .foregroundColor(
                            isDark
                                ? Color(red: 0.949, green: 0.953, blue: 0.980)
                                : Color(red: 0.137, green: 0.141, blue: 0.212)
                        )
                    Text("XINGYU")
                        .font(.system(size: 11, weight: .medium))
                        .tracking(3.5)
                        .foregroundColor(
                            isDark
                                ? Color(red: 0.647, green: 0.659, blue: 0.753).opacity(0.65)
                                : Color(red: 0.384, green: 0.400, blue: 0.502).opacity(0.72)
                        )
                }
                .padding(.bottom, 54)
                .opacity(isLeaving ? 0 : (showWordmark ? 1 : 0))
                .offset(y: isLeaving ? 10 : (showWordmark ? 0 : 8))
            }
        }
        .opacity(isLeaving ? 0 : 1)
        .allowsHitTesting(!isLeaving)
        .onAppear {
            appearedAt = Date()
            pulse = true
            withAnimation(.easeOut(duration: 0.36).delay(0.06)) {
                showWordmark = true
            }
            if isReady {
                scheduleDismiss()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + maxDisplayDuration) {
                scheduleDismiss()
            }
        }
        .onChange(of: isReady) { ready in
            if ready {
                scheduleDismiss()
            }
        }
    }

    private func scheduleDismiss() {
        guard !dismissScheduled else { return }
        dismissScheduled = true
        let elapsed = Date().timeIntervalSince(appearedAt)
        let wait = max(0, minDisplayDuration - elapsed)
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) {
            onBeginDismiss()
            withAnimation(.easeOut(duration: 0.38)) {
                isLeaving = true
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.41) {
                onDismissed()
            }
        }
    }
}
