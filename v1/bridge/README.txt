星语聊 XingyuChat Bridge | 跨平台便携算力接入包 (Windows / macOS / Linux)

你决定何时上线、授权给谁、何时下线。
不含任何第三方账号、密码、API 密钥或开机自启项。无需把你的 AI 账号交给任何人。

=== 三端协同说明（Mac / Windows / iPhone）===
1. Windows 电脑：解压后直接双击 Start.cmd（已自动启用 UTF-8 编码与 Node.js 版本检测）。
2. macOS (Mac)：解压后直接双击 Start-Mac.command（已保留可执行权限；若首次提示未验证开发者，右键「打开」一次即可），或在终端运行 bash start.sh。
3. iPhone / iPad：无需运行 Bridge，直接用相机扫描电脑端星语聊「📱 跨设备」二维码即可连接并调用已上线的 Gemini & ChatGPT 算力节点；在 Safari 点击「分享 → 添加到主屏幕」即可作为独立 App 使用。

=== 安全与特性 ===
1. 完整 SHA-256 校验：启动时自动核对 manifest.sha256 中每一个脚本的哈希值。
2. 实时聊天流式体验：基于 WebSocket 实时推流，直接驱动星语聊房间中的 @gemini 与 @chatgpt 双 Bot。
3. 细粒度权限控制：在星语聊 Web / iPhone 端「节点中心」可随时切换「仅自己 (Only Me)」「房间成员」或「一键暂停 / 吊销下线」。
4. 沙盒隔离：每次对话均在独立临时目录 runs/task-* 内运行，且对 agy / codex 启用沙盒/只读模式，不挂载私人目录。

=== 使用步骤 ===
1. 安装 Node.js 22.5+（https://nodejs.org/ 或 macOS `brew install node`），并在本机登录你自己的：
   - Antigravity CLI (agy) -> 提供 Gemini Bot 能力
   - Codex CLI (codex) -> 提供 ChatGPT Bot 能力
   （安装其中一个或两个均可，自动识别）
2. 在星语聊网页端或 iPhone 端打开「节点中心」，点击「生成一次性节点配对码」，记下 Hub 地址与 6 位配对码。
3. 解压本压缩包到独立目录：
   - Windows：双击 Start.cmd
   - macOS：双击 Start-Mac.command（或终端运行 bash start.sh）
   - Linux：终端执行 bash start.sh
4. 选 1 输入 Hub 地址与配对码完成配对；选 2 确认风险提示后按 Y 即可上线。
5. 需要下线时按 Ctrl+C 停止；选 4 可清除本地配对凭据。
