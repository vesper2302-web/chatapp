# 星语 v2.1 版本（Xingyu v2.1 · 桌面端 + iPhone + iPad + Android + 网页）

> **版本标注：`v2.1` 完整里程碑归档（对应内部构建 `2.5.0`，基于 commit `ebbe29d`）**
> 本目录为当前已验证稳定运行版本的独立完整快照，包含 Windows 主机多接口网关、Mac 纯远程桌面端、iPhone/iPad 通用 120Hz 原生客户端、QQ 风格星结 Logo 开屏隐去动效、多模态识图、语音转文字与回复可靠性修复。

基于 `lottechar045-blip/xingyu` 深度审查与二次开发升级，在保留原有 **浅紫星结（Star-Violet）美学、群聊接力、浏览器扩展网页复用与 Android 原生壳** 的基础上，全面新增：

1. **GPT / Gemini / DeepSeek / DSH CLI 多接口热切换**：
   - 每个角色均可独立在 **本地 CLI**（`codex`、`agy`、`dsh`、`gemini`、`ollama`、`lms`、`deepseek`、自定义命令模板）、**网页接口**（OpenTeam Chrome/Edge 扩展复用 ChatGPT / Gemini / DeepSeek 网页会话）、**HTTP API**（OpenAI / Gemini / DeepSeek 官方 / 本地 Ollama & LM Studio）之间实时切换，并支持一键连通性检测。
   - **独立开箱即用**：未连接浏览器扩展时自动切换为本地持久化独立模式（`data/xingyu-v2-store.json`），无需强依赖 Edge 扩展即可直接运行并聊天；连接扩展后仍完整保留网页会话复用能力。
2. **Win 主机 + Mac 纯客户端 + 实时推送更新同步（v2.1.0）**：
   - **Windows 作为单一主机**：运行 `Install-Win-Host-Service.cmd`（或 `Start-Xingyu-v2.cmd`）在 `0.0.0.0:19310` 托管所有本地 CLI / Agent 与聊天数据；Mac 桌面端通过 `~/.xingyu-desktop-config.json`（`mode: "remote"`）纯客户端直连 Windows 主机，**不在 Mac 本地运行任何网关或 Agent**。
   - **Apple HIG 圆角矩形 macOS Dock 图标 & 响应式适配**：内置带透明外边距的 `icon-macos.png`（1024×1024 squircle），彻底解决 macOS Dock 方块溢出，并优化 MacBook Air 屏幕三栏宽度与右侧面板底部留白。
   - **实时推送更新机制**：网关提供 `/v1/version`、`/v1/updates/check`、`/v1/updates/apply`、`/v1/updates/notify`，主机更新后通过 WebSocket `app.update` 实时向全部在线 Mac 桌面端与 iPhone/Android 手机端推送顶部同步横幅，各端一键同步最新界面与功能；Mac 客户端壳与图标可通过 `Update-Mac-Client.command` 一键同步。
3. **同风格桌面端（`desktop-app/`）**：
   - 与手机端统一的浅紫星结玻璃拟态设计、昼夜主题与三种阅读字体（清雅 / 温润楷 / 书卷宋），三栏桌面交互（左侧群聊/快捷私聊边栏 + 中央实时时间线 + 右侧接口切换与本机 CLI 检测面板），支持截图粘贴、一键复制手机/Mac 连接链接。
4. **iPhone / iPad 原生通用工程源码（`ios-client/`）**：
   - Universal SwiftUI + UIKit 120Hz ProMotion + `WKWebView` 原生 iOS/iPadOS 16+ 工程源码（含 `Xingyu.xcodeproj`），iPad 自动启用原生双栏分屏工作区、侧边栏一键折叠、外接键盘快捷键与 Popover 主机菜单；内置 `Endpoint.swift` 安全校验、原生剪贴板与 `AVFoundation` 扫码配对、安全区 / 主题 / Taptic 触感 / 相册保存桥接及 `XCTest` 单元测试。

---

## 快速启动

### Windows 主机一键启动与推送更新
- **后台常驻主机服务（推荐）**：运行 `Install-Win-Host-Service.cmd`（注册登录自启计划任务 `XingyuV2Host`，静默监听 `0.0.0.0:19310` 并放行防火墙端口）
- **前台终端启动网关**：双击 `Start-Xingyu-v2.cmd`（默认端口 `19310`，终端输出桌面端与局域网/ZeroTier 连接链接）
- **一键拉取更新并推送到 Mac 与手机**：双击 `Update-Xingyu-v2.cmd`（或在桌面端左下角点「🔄 更新与推送」）
- **一键打开星语桌面端窗口**：双击 `Start-Desktop.cmd`
- **一键下载离线语音识别模型**：双击 `Download-Voice-Models.cmd`（macOS/Linux 运行 `bash Download-Voice-Models.sh`，默认下载 `SenseVoice-Small` 约 158 MB 并自动检查 `sherpa-onnx`/`edge-tts`，也支持 `--model qwen3` / `--model all` 与断点续传）
- **停止服务**：双击 `Stop-Xingyu-v2.cmd`

### macOS 纯客户端连接 Windows 主机（不运行本机 Agent）
- **配置远程主机**：在 `星语.app` 菜单栏点「星语 → 主机连接设置…」（`⌘,`）或编辑 `~/.xingyu-desktop-config.json`：
  ```json
  { "mode": "remote", "remoteUrl": "http://<Windows主机IP>:19310/#token=<你的Token>" }
  ```
- **生成/更新 Spotlight 与 Dock 应用**：运行 `bash install-mac-app.sh`（使用圆角矩形 `icon-macos.png` 生成 `~/Applications/星语.app`）
- **同步最新客户端壳与图标**：双击 `Update-Mac-Client.command`（或在菜单栏点「星语 → 同步客户端更新…」）
- **停止旧版 Mac 本机服务**：双击 `Stop-Xingyu-v2-Mac.command`

### 目录结构
- `work/openteam/` — OpenTeam 浏览器扩展 + 升级版混合多接口网关（`local-cli-runner.mjs`、`local-store.mjs`、`openteam-mobile-gateway.mjs`、`mobile-web/`）
- `desktop-app/` — 星语桌面端（Electron 工程 + 星结浅紫三栏渲染端 `renderer/`）
- `ios-client/` — iPhone 原生 SwiftUI + `WKWebView` 工程源码（含 `project.yml`、`Package.swift`、`XingyuTests`）
- `android-client/` — Android 原生客户端工程源码
- `tray-app/` — Windows 托盘程序源码
- `voice-engine/` — 本地语音合成实验脚本
- `tools/` & `docs/` — UX-02 隔离预览工具与设计文档

---

## 测试验证
```bash
cd work/openteam
npm ci
npm run typecheck
npm test
```
OpenTeam 保留原有 [PolyForm Noncommercial 1.0.0 许可证](work/openteam/LICENSE)。
