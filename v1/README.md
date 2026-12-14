# 星语聊 XingyuChat — 跨设备 AI 协作聊天软件（Gemini & ChatGPT 双 Bot）

**星语聊（XingyuChat）** 是在参考 `Xingyu-Windows-x64.zip`（星语协作实验室本地 CLI 接入包）安全协作理念基础上，全新打造并全面升级的**自托管、跨设备、实时双 AI 聊天软件**。

它不仅完整保留并升级了“零账号共享 + SHA-256 校验 + 沙盒隔离 + 权限随时收回”的便携算力桥接体验，还直接提供了**桌面 + 手机 PWA 实时聊天室、双 Bot 协同（Gemini & ChatGPT）、扫码秒连多设备**以及**三通道灵活后端（远程 Bridge 节点 / 云端流式 API / 本机 CLI）**。

---

## 与 `Xingyu-Windows-x64.zip` 的对比升级

| 维度 | `Xingyu-Windows-x64.zip` | 星语聊 XingyuChat |
| --- | --- | --- |
| **产品形态** | 仅命令行接入脚本，依赖第三方云端工单界面 | **完整跨设备实时聊天软件（Web + 手机 PWA）+ 便携算力 Bridge 包** |
| **Bot 角色协作** | 单任务异步工单 | **原生接入 Gemini (`@gemini`) 与 ChatGPT (`@chatgpt`) 双角色**，支持 `@both` 并行回答、`/debate` 圆桌辩论、`/collab` 接力协作、独立私聊室 |
| **实时与多设备** | 无实时流式聊天 | **原生 WebSocket 实时推流、手机扫码 10 分钟免密配对、多设备在线状态与远程踢出** |
| **接入方式** | 仅 Multica 云端 + 本地 CLI | **三合一自动调度**：远程好友 Bridge 节点 / 本机 `agy`+`codex` CLI（零 API 费用）/ 官方与兼容 HTTP 流式 API（Gemini / OpenAI / OpenRouter / Ollama） |
| **平台支持** | 仅 Windows x64 | **Windows / macOS / Linux + iOS / Android 浏览器 & PWA**，零外部 npm 运行依赖 |
| **安全与可控性** | 固定单个工作区、手工改权限 | **全量 SHA-256 `manifest.sha256` 校验 + 可视化节点中心（`仅自己`/`房间成员`/`指定成员`/一键暂停/强制吊销）+ 独立任务沙盒目录** |

---

## 快速启动（零 `npm install`，仅需 Node.js 22.5+）

### 1. 启动聊天中心（Hub · 支持 Mac / Windows 宿主机）
- **Windows**：直接双击 `Start-Hub.cmd`（已自动启用 UTF-8 编码与 Node.js 版本检测，启动就绪后自动打开浏览器），或终端运行：
  ```powershell
  node server/index.mjs --open
  ```
- **macOS (Mac)**：直接双击 `Start-Hub.command`（Finder 自动打开终端、补全 Homebrew/nvm PATH 并在就绪后自动打开浏览器），或终端运行：
  ```bash
  bash start-hub.sh --open
  ```
- 启动后终端会打印本机、局域网 Wi-Fi IP、Apple `.local` mDNS 域名及 Tailscale/VPN 地址（默认端口 `3456`，可通过 `XINGYU_PORT=8080` 修改；如需原生 HTTPS 可配置 `XINGYU_TLS_CERT` 与 `XINGYU_TLS_KEY`）。

### 2. Mac / Windows / iPhone 三端秒连
1. 在宿主机电脑浏览器打开 `http://127.0.0.1:3456` 注册首个管理员账号。
2. 点击左下角 **「📱 跨设备」**，页面会自动生成 **二维码 + 6 位一次性配对码**，并支持点击切换局域网 IP / `.local` / Tailscale / 公网地址。
3. **iPhone / iPad**：
   - 连入同一 Wi-Fi（或 Tailscale / 公网穿透），直接用相机扫码并在 Safari 打开即可免密秒登、实时同步消息；
   - 点击 Safari 底部 **分享按钮 (↑) →「添加到主屏幕」**，即可作为独立全屏 App 运行（已适配灵动岛/刘海安全区、原生 PNG 图标、`visualViewport` 键盘防遮挡、防输入框自动放大、局域网 HTTP 剪贴板兜底、锁屏唤醒自动重连与漏消息补拉）；
   - 如局域网无法连接，请在 iPhone「设置 → Safari 浏览器 → 本地网络」确认开启权限。
4. **Mac**：
   - 浏览器访问局域网 IP 或 `http://<宿主机名>.local:3456`；Safari 菜单栏点击 **「文件 → 添加到程序坞」** 可作为独立桌面应用；
   - 作为远程算力节点时，解压 `XingyuChat-Bridge.zip` 后直接双击 **`Start-Mac.command`**（ZIP 打包器已自动写入 Unix `0755` 可执行权限并强制 LF 换行，即使在 Windows 构建也可在 Mac 直接运行）。
5. **Windows**：
   - Edge / Chrome 可点击地址栏右侧「安装应用」或界面顶栏「安装」按钮装为桌面 PWA；
   - 作为远程算力节点时，解压 `XingyuChat-Bridge.zip` 后直接双击 **`Start.cmd`**；
   - 若 Mac 或 iPhone 无法连入 Windows 宿主机，请在 Windows Defender 防火墙放行 Node.js 的专用网络访问（或管理员 PowerShell 执行 `New-NetFirewallRule -DisplayName "XingyuChat" -Direction Inbound -Protocol TCP -LocalPort 3456 -Action Allow`）。

---

## 接入 Gemini 与 ChatGPT 双 Bot（三种方式任选/混用）

点击页面左下角 **「🤖 Bot设置」** 或顶栏的 `✦ Gemini` / `◈ ChatGPT` 状态徽章即可随时切换：

1. **方式 A：本机 CLI 直连（零 API 费用，与星语包同款）**
   - 本机安装并登录 `agy`（Antigravity CLI → 驱动 **Gemini**）和/或 `codex`（OpenAI Codex CLI → 驱动 **ChatGPT**）。
   - Hub 会自动检测并沙盒化调用，无需配置任何 API Key。
2. **方式 B：远程好友 Bridge 算力节点（升级版 `Xingyu-Windows-x64`）**
   - 运行 `npm run pack:bridge` 生成 `dist/XingyuChat-Bridge.zip`（含完整 `manifest.sha256` 校验清单）。
   - 在页面 **「🖥️ 节点中心」** 点击「下载 XingyuChat-Bridge.zip」并生成 **6 位一次性节点配对码**。
   - 在任意 Windows/macOS/Linux 电脑解压运行 `Start.cmd` 或 `start.sh`，配对上线后即可安全贡献本地 Gemini/ChatGPT 算力，并随时在界面切换 `仅自己 (Only Me)` / `房间成员` / `暂停` / `吊销`。
3. **方式 C：云端流式 API（支持官方与中转 / Ollama）**
   - 在 **Bot 设置** 中填入 Gemini API Key 或 OpenAI / 兼容 API Key，或通过环境变量注入：
     ```bash
     GEMINI_API_KEY=... OPENAI_API_KEY=... node server/index.mjs
     ```

---

## 群聊玩法与快捷指令

- `@gemini <问题>` — 单独召唤 Gemini
- `@chatgpt <问题>`（或 `@gpt`）— 单独召唤 ChatGPT
- `@both <问题>`（或输入框上方点击 `⚡ 双 Bot 并行`）— 同时让 Gemini 与 ChatGPT 并行回答并对比
- `/debate <话题>` — **圆桌辩论**：Gemini 先提出核心观点，ChatGPT 针对其观点展开思辨与反驳/补充
- `/collab <任务>` — **双脑协作**：Gemini 输出创意与框架，ChatGPT 接力补充执行清单与边界风险
- 左侧 **「Gemini 私聊」** / **「ChatGPT 私聊」** — 一对一专属频道，直接发言无需 `@`

---

## 运行自动化测试与打包 Bridge

```bash
# 运行完整端到端测试（认证、多设备实时同步、双Bot API流式、Bridge节点权限与任务路由、二维码与SHA-256校验）
npm test

# 构建便携远程节点包 dist/XingyuChat-Bridge.zip
npm run pack:bridge
```
