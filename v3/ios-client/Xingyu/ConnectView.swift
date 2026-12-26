import SwiftUI
import UIKit

struct ConnectView: View {
    let canCancel: Bool
    let onConnect: (Endpoint) -> Void
    let onCancel: () -> Void

    @State private var inputURL: String = ""
    @State private var errorMessage: String?
    @State private var showScanner = false

    private var previewOrigin: String? {
        try? Endpoint.parse(inputURL).origin
    }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.906, green: 0.898, blue: 1.0),
                    Color(red: 0.969, green: 0.961, blue: 0.996),
                    Color(red: 0.973, green: 0.902, blue: 0.988),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            VStack(spacing: 20) {
                if canCancel {
                    HStack {
                        Spacer()
                        Button("取消") { onCancel() }
                            .foregroundStyle(Color(red: 0.455, green: 0.341, blue: 0.733))
                    }
                    .padding(.horizontal, 20)
                }

                Spacer(minLength: 10)

                ZStack {
                    RoundedRectangle(cornerRadius: 24, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [Color(red: 0.67, green: 0.57, blue: 0.95), Color(red: 0.51, green: 0.40, blue: 0.82)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 72, height: 72)
                        .shadow(color: Color(red: 0.52, green: 0.39, blue: 0.86, opacity: 0.28), radius: 14, y: 6)
                    Image(systemName: "sparkles")
                        .font(.system(size: 32, weight: .semibold))
                        .foregroundStyle(.white)
                }

                VStack(spacing: 6) {
                    Text("连接星语 v3")
                        .font(.title2.bold())
                        .foregroundStyle(Color(red: 0.122, green: 0.133, blue: 0.200))
                    Text("粘贴电脑星语桌面端或终端复制的配对链接，支持局域网 IP、Tailscale 与 HTTPS。")
                        .font(.subheadline)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(Color(red: 0.384, green: 0.400, blue: 0.502))
                        .padding(.horizontal, 28)
                }
                .frame(maxWidth: 460)

                VStack(alignment: .leading, spacing: 12) {
                    SecureField("粘贴完整星语链接（含 #token=...）", text: $inputURL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .textContentType(.none)
                        .padding(14)
                        .background(Color.white.opacity(0.92))
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .stroke(Color(red: 0.608, green: 0.549, blue: 0.961).opacity(0.35), lineWidth: 1)
                        )

                    if let origin = previewOrigin {
                        Label("将连接到 \(origin)", systemImage: "checkmark.seal.fill")
                            .font(.footnote)
                            .foregroundStyle(Color(red: 0.133, green: 0.659, blue: 0.463))
                    }

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(Color(red: 0.878, green: 0.337, blue: 0.400))
                    }

                    HStack(spacing: 10) {
                        Button {
                            if let clip = UIPasteboard.general.string {
                                inputURL = clip.trimmingCharacters(in: .whitespacesAndNewlines)
                                errorMessage = nil
                            }
                        } label: {
                            Label("粘贴剪贴板", systemImage: "doc.on.clipboard")
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 11)
                        }
                        .background(Color.white.opacity(0.85))
                        .foregroundStyle(Color(red: 0.31, green: 0.26, blue: 0.50))
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

                        Button {
                            showScanner = true
                        } label: {
                            Label("扫码连接", systemImage: "qrcode.viewfinder")
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 11)
                        }
                        .background(Color.white.opacity(0.85))
                        .foregroundStyle(Color(red: 0.31, green: 0.26, blue: 0.50))
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }

                    Button {
                        submit()
                    } label: {
                        Text("连接星语群聊")
                            .font(.headline)
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                            .background(
                                LinearGradient(
                                    colors: [Color(red: 0.655, green: 0.573, blue: 0.973), Color(red: 0.514, green: 0.412, blue: 0.886)],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    }
                }
                .padding(18)
                .background(.ultraThinMaterial)
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .frame(maxWidth: 460)
                .padding(.horizontal, 20)

                Spacer()
            }
        }
        .sheet(isPresented: $showScanner) {
            QRScannerView(
                onScanned: { code in
                    showScanner = false
                    inputURL = code
                    submit()
                },
                onDismiss: { showScanner = false }
            )
        }
    }

    private func submit() {
        do {
            let parsed = try Endpoint.parse(inputURL)
            errorMessage = nil
            inputURL = ""
            onConnect(parsed)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
