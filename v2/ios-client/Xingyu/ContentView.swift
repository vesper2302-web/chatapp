import SwiftUI

struct ContentView: View {
    private static let homeStorageKey = "xingyu.endpoint.home"

    @State private var endpoint: Endpoint?
    @State private var reloadToken = UUID()
    @State private var isDarkTheme = false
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
                    onNavigationError: { message in
                        connectionError = message
                    },
                    onPageCommitted: { clean in
                        UserDefaults.standard.set(clean.home, forKey: Self.homeStorageKey)
                        connectionError = nil
                    }
                )
                .ignoresSafeArea()
            } else {
                ConnectView(
                    canCancel: false,
                    onConnect: { chosen in
                        endpoint = chosen
                        reloadToken = UUID()
                    },
                    onCancel: {}
                )
            }
        }
        .preferredColorScheme(isDarkTheme ? .dark : .light)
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
            Text(connectionError ?? "请确认电脑已启动星语 v2 网关，且手机与电脑处于同一局域网或 Tailscale 网络。")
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
