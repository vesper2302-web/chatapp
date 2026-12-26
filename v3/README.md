# 星语 v3 (Xingyu v3)

> **吸收「曲水」的工程底座与细节体验 × 保留「星语」全套本地 CLI / 网页扩展 / 全局 MCP / 语音 / 多端超能力**

⚠️ **与现行 v2 完全隔离**：
- 星语 v3 默认监听端口 **`19330`**、独立数据库 **`v3/data/xingyu-v3.db`**、独立令牌 **`~/.xingyu-v3-token`**、独立计划任务 **`XingyuV3WinHostAdmin`**。
- 运行或试用 v3 时，**不会**影响当前稳定运行中的 `v2`（端口 `19310` / `XingyuV2WinHostAdmin`）。

---

## v3 相对 v2 的核心大刀阔斧升级（吸收自「曲水」）

| 维度 | v2（现行稳定版） | **v3（大改版）** |
|---|---|---|
| **持久化存储** | 单体 `store.json` 整文件读写 | **SQLite WAL**（Node 24 内置 `node:sqlite`，`synchronous=FULL` 防崩溃损坏）+ 全局单调 **`rev` 增量同步**（`GET /v1/sync?sinceRev=N`）+ **每日自动热备**（`VACUUM INTO`，保留近 7 份 + 一键手动热备） |
| **密钥与安全** | API Key 明文存于 JSON | **Windows DPAPI**（`ProtectedData::Protect`，CurrentUser 域）加密保险箱（非 Windows 回退 AES-256-GCM），数据库内零明文密钥 + **Origin/Host 跨站 CSRF 拦截** |
| **防误删与话题控制** | 直接硬删除；需清空才能换话题 | **30 分钟软删墓碑撤销**（撤回/删除后 Toast 带「撤销」按钮，`POST /v1/chats/:id/messages/:msgId/restore`）+ **「新话题」分隔线**（保留全部历史展示，AI 上下文自动从分隔线后重新起算） |
| **检索与群聊秩序** | 仅筛选侧栏群名 | **`Ctrl/⌘+K` 跨群聊全文检索**并高亮定位跳转；**点选顺序编号接力**（`1`、`2`、`3`）+ **全灭「随手记」备忘录模式**（仅记录文本/文件不唤醒 AI）+ **新建群聊首轮自动起名** |
| **大文件与文件夹上传** | Base64 10 MB 上限，拒绝文件夹 | **分块二进制上传**（`/v1/uploads/init` → 4 MB 分块 `PUT` → `/complete`，支持单文件 **500 MB** + SHA-256 校验）+ **拖拽整个文件夹递归解析** + **AI 附件已读回执**（`✓ GPT 已读`） |
| **离线富文本排版** | 轻量正则 Markdown | 完整本地化离线渲染管线（零 CDN）：**Marked + KaTeX 数学公式（`$...$`/`$$...$$`）+ Highlight.js 代码高亮 + 一键复制代码 + DOMPurify 防 XSS + 可点击 `[MM:SS]` 视频时间戳** |
| **离线可用 PWA** | `sw.js` 仅直通网络 | 真正的 **PWA App Shell + Vendor 缓存** + **IndexedDB 本地历史缓存**，主机休眠离线时手机/桌面端照常打开浏览历史 |
| **视觉与无障碍** | 单一「浅紫星结」主题 | 新增东方雅致 **「影青墨韵（Celadon Ink）」** 昼夜双配色（可与「浅紫星结」一键切换）+ `prefers-reduced-motion` + 键盘快捷键（`Ctrl+K` / `Ctrl+B` / `Ctrl+N` / `Ctrl+,` / `Alt+V`） |

---

## 完整保留的星语核心能力

- **三栖 AI 后端**：本地 CLI（`codex` / `agy` / `dsh` / `claude` / `ollama` / `lms`）+ 浏览器网页扩展 + HTTP API，每个角色自由切换。
- **全局 MCP（含 `cua-driver` 桌面/游戏操控）**：所有 AI 共用一套 MCP 配置与管理员 UAC 提权支持。
- **语音与视频**：本地 Whisper ASR + 角色定制 TTS + 自动读视频（链接/本地视频字幕+关键帧+语音转写）。
- **全端覆盖**：Windows / Mac 桌面端、iOS / iPad 客户端、Android 客户端与 Web PWA。

---

## 快速并行试用（不打扰正在运行的 v2）

```cmd
:: Windows 直接启动 v3（端口 19330，与 19310 的 v2 共存）
v3\Start-Xingyu-v3.cmd

:: 或以 Windows 管理员权限静默启动 v3（支持 cua-driver 操控管理员窗口）
v3\Start-Xingyu-v3-Admin.cmd

:: 停止 v3（仅停 19330，绝不碰 v2 的 19310）
v3\Stop-Xingyu-v3.cmd
```

启动后访问：`http://127.0.0.1:19330/desktop/`（桌面端）或 `http://127.0.0.1:19330/`（手机/iPad 端）。
