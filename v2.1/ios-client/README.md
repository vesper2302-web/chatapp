# 星语 iPhone / iPad 原生通用客户端 (`ios-client`)

面向 **iOS 16+ / iPadOS 16+** 的原生通用（Universal `TARGETED_DEVICE_FAMILY = 1,2`）SwiftUI + UIKit 120Hz ProMotion + `WKWebView` 工程源码，针对 iPhone 与 iPad 均做了原生级界面与交互适配。

## 核心特性
- **iPad 原生双栏分屏工作区（`XingyuRootViewController`）**：
  - iPad 常规宽屏（横屏 / 竖屏 / 2/3 分屏 / 台前调度）自动启用 **左侧 120Hz 原生会话列表 + 右侧实时聊天画布** 双栏布局，选中会话带星结浅紫高亮卡片，支持侧边栏一键折叠/展开全屏沉浸阅读。
  - 进入 iPad 侧拉（Slide Over）或窄分屏时自动无缝切换为单栏导航栈，保持当前会话与 WebSocket 连接不重载。
  - 完整支持外接键盘快捷键：`⌘\`（显隐侧边栏）、`⌘K`（搜索会话）、`⌘N`（新建群聊）、`⌘R`（刷新列表）、`⌘,`（主机与连接设置）、`⌥⌘↑/↓`（切换会话）。
  - 点击左上角星结图标即可通过 iPad 原生 Popover 菜单随时切换主机或扫码配对。
- **iPhone 原生 120Hz ProMotion 体验**：
  - 完整保留原生 `UINavigationController` 120Hz 侧滑返回、QQ 风格星结开屏隐去动效、原生录音语音转文字与 Taptic 触感反馈。
- **原生 SwiftUI 配对页（星结浅紫风格）**：iPad 自动居中玻璃卡片（`maxWidth: 460`），支持一键粘贴剪贴板、`AVFoundation` 原生扫码连接、实时校验局域网 / Tailscale / HTTPS 链接。
- **与 Android 端等价的安全边界（`Endpoint.swift`）**：
  - 明文 HTTP 仅允许私有局域网 IPv4（`10.x`、`172.16-31.x`、`192.168.x`）与 Tailscale（`100.64-127.x`），公网仅允许 HTTPS。
  - `UserDefaults` 仅保存去除了 `#token` 的 origin + path，且强制同源导航（`endpoint.owns(url)`）。
- **原生桥接（`ios-shell.js` + `XingyuWebView.swift`）**：
  - 自动注入灵动岛 / 刘海 / 底部安全区 `--safe-top`、`--safe-bottom`。
  - 实时同步昼夜主题至 iOS 状态栏（`preferredColorScheme`）。
  - 桥接原生 Taptic Engine 触感反馈（`UIImpactFeedbackGenerator` / `UINotificationFeedbackGenerator`）。
  - 原生保存群聊图片至 iPhone 相册（`PHPhotoLibrary`）。
  - 支持摇一摇随时呼出更换入口 / 重连面板。

## 在 macOS / Xcode 中打开并构建

仓库已预生成完整的 `Xingyu.xcodeproj`（含 `Xingyu` App 与 `XingyuTests` 测试 Target、AppIcon 及共享 Scheme），可直接用 Xcode 打开编译运行：

```bash
cd v2/ios-client

# 1. 运行 Endpoint 单元测试（Swift Package Manager）
swift test

# 2. 直接用 Xcode 打开工程
open Xingyu.xcodeproj

# 3. 命令行编译 iOS 模拟器版本（含测试 Target）
xcodebuild -project Xingyu.xcodeproj -scheme Xingyu -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Xingyu.xcodeproj -scheme Xingyu -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build-for-testing

# 如修改了 project.yml，可使用 XcodeGen 重新生成工程（brew install xcodegen）
xcodegen generate
```
