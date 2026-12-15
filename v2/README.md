# 星语 v2（Xingyu v2）· 多接口 AI 协作聊天平台（桌面端 + iPhone + Android + 网页）

基于 `lottechar045-blip/xingyu` 深度审查与二次开发升级，在保留原有 **浅紫星结（Star-Violet）美学、群聊接力、浏览器扩展网页复用与 Android 原生壳** 的基础上，全面新增：

1. **GPT / Gemini / DeepSeek 多接口热切换**：
   - 每个角色均可独立在 **本地 CLI**（`codex`、`agy`、`gemini`、`ollama`、`lms`、`deepseek`、自定义命令模板）、**网页接口**（OpenTeam Chrome/Edge 扩展复用 ChatGPT / Gemini / DeepSeek 网页会话）、**HTTP API**（OpenAI / Gemini / DeepSeek 官方 / 本地 Ollama & LM Studio）之间实时切换，并支持一键连通性检测。
   - **独立开箱即用**：未连接浏览器扩展时自动切换为本地持久化独立模式（`data/xingyu-v2-store.json`），无需强依赖 Edge 扩展即可直接运行并聊天；连接扩展后仍完整保留网页会话复用能力。
2. **同风格桌面端（`desktop-app/`）**：
   - 与手机端统一的浅紫星结玻璃拟态设计、昼夜主题与三种阅读字体（清雅 / 温润楷 / 书卷宋），三栏桌面交互（左侧群聊/快捷私聊边栏 + 中央实时时间线 + 右侧接口切换与本机 CLI 检测面板），支持截图粘贴、一键复制手机配对链接。
   - 提供 Windows 零依赖一键独立桌面窗（`Start-Desktop.cmd`）以及完整跨平台 Electron 桌面工程（`desktop-app/`）。
3. **iPhone 原生工程源码（`ios-client/`）**：
   - SwiftUI + `WKWebView` 原生 iOS 16+ 工程源码，内置 `Endpoint.swift` 安全校验、原生剪贴板与 `AVFoundation` 扫码配对、安全区 / 主题 / Taptic 触感 / 相册保存桥接及 `XCTest` 单元测试。

---

## 快速启动

### Windows 一键启动
- **启动后台网关 + 手机/网页访问**：双击 `Start-Xingyu-v2.cmd`（默认端口 `19310`，终端输出桌面端与局域网手机连接链接）
- **一键打开星语桌面端窗口**：双击 `Start-Desktop.cmd`（自动检测并启动网关后拉起独立桌面窗口）
- **停止服务**：双击 `Stop-Xingyu-v2.cmd`

### macOS 一键启动与桌面应用
- **双击打开星语桌面端**：双击 `Start-Desktop-Mac.command`（自动补全 Homebrew / nvm / Antigravity / Codex / OpenCode / LM Studio `PATH`，拉起 `19310` 网关并启动 Electron 桌面窗口）
- **生成 Spotlight / 程序坞应用**：运行 `bash install-mac-app.sh` 生成 `~/Applications/星语.app`（带星结 `.icns` 图标）
- **仅终端启动网关**：`bash start-xingyu-v2.sh`
- **停止服务**：双击 `Stop-Xingyu-v2-Mac.command`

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
