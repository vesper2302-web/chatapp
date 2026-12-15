# 星语 iPhone 原生客户端 (`ios-client`)

面向 **iOS 16+** 的原生 SwiftUI + `WKWebView` 工程源码，与 `android-client` 保持一致的安全与桥接边界，并针对 iPhone 生态进行了原生体验适配。

## 核心特性
- **原生 SwiftUI 配对页（星结浅紫风格）**：支持一键粘贴剪贴板、`AVFoundation` 原生扫码连接、实时校验局域网 / Tailscale / HTTPS 链接。
- **与 Android 端等价的安全边界（`Endpoint.swift`）**：
  - 明文 HTTP 仅允许私有局域网 IPv4（`10.x`、`172.16-31.x`、`192.168.x`）与 Tailscale（`100.64-127.x`），公网仅允许 HTTPS。
  - `UserDefaults` 仅保存去除了 `#token` 的 origin + path，且强制同源导航（`endpoint.owns(url)`）。
- **原生桥接（`ios-shell.js` + `XingyuWebView.swift`）**：
  - 自动注入灵动岛 / 刘海 / 底部安全区 `--safe-top`、`--safe-bottom`。
  - 实时同步昼夜主题至 iOS 状态栏（`preferredColorScheme`）。
  - 桥接原生 Taptic Engine 触感反馈（`UIImpactFeedbackGenerator` / `UINotificationFeedbackGenerator`）。
  - 原生保存群聊图片至 iPhone 相册（`PHPhotoLibrary`）。
  - 支持摇一摇随时呼出更换入口 / 重连面板。

## 在 macOS / Xcode 中生成并构建
```bash
cd v2/ios-client

# 1. 运行 Endpoint 单元测试（Swift Package Manager）
swift test

# 2. 使用 XcodeGen 生成 Xingyu.xcodeproj（如未安装：brew install xcodegen）
xcodegen generate

# 3. 使用 Xcode 打开或命令行编译模拟器版本
open Xingyu.xcodeproj
# 或：
xcodebuild -project Xingyu.xcodeproj -scheme Xingyu -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```
