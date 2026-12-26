# 星语 v3 自动化深度优化迭代路线图（Backlog）

本清单由 `win-gemini` 自主维护，用于 Multica 定时唤醒（`issue wakeup`）持续自动推进 **星语 `v3`** 的工程优化、体验打磨、全量自动化测试与真机无头浏览器（Microsoft Edge CDP）实测。

> **铁律**：
> 1. 严禁修改 `v2/`、`v2.1/` 目录内任何文件；严禁停止或重启正在 `127.0.0.1:19310` 运行的现行 `v2` 服务（`XingyuV2WinHostAdmin`）。
> 2. 每次迭代必须通过全量 Vitest 单元测试 + 真实无头 Edge CDP E2E 检查（0 Console Error / 0 Failed Request），并推送干净代码到 `vesper2302-web/chatapp` `main` 的 `v3/`。
> 3. 完成一个 Sprint 后在此文件打勾并更新 `v3/version.json`，下一次定时唤醒自动拾取下一个未勾选 Sprint。

---

## 已完成里程碑

- [x] **v3.0.0 – v3.4.0**：SQLite WAL + FTS5 全文搜索 + Windows DPAPI 密钥保险箱 + 500MB 分块上传 + AI 附件已读回执 + 「影青墨韵」昼夜双套配色 + Markdown/KaTeX/代码高亮 + Service Worker & IndexedDB 离线缓存 + Desktop/iPhone/iPad 全端能力对齐 + 原生 Windows v3 托盘。
- [x] **Sprint 1（`v3.5.0`）— 极速增量同步、生成遥测与效率模板**
  - 后端记录并透传 AI 回复 `elapsedMs`（耗时）与 `charCount`（字数），Desktop / Mobile / iPad 气泡元数据展示遥测胶囊。
  - Desktop 与 Mobile/iPad 接入基于 `rev` 的断线重连 & 切回增量同步（`GET /v1/sync?sinceRev=N`），唤醒零闪烁。
  - 桌面端新增「⚡ 模板」快捷提问面板，以及 `Shift+点击` / `/export json` 双格式导出。

---

## 待执行自动化冲刺队列

- [x] **Sprint 2（`v3.6.0`）— 消息收藏夹（⭐ 书签）与收藏筛选视图**
  - **SQLite & API**：为 `messages` 新增 `starred` / `starred_at` 持久化字段、索引与热迁移；新增 `POST /v1/chats/:id/messages/:msgId/star` 与 `GET /v1/bookmarks`（支持跨群聊/单群聊筛选与 Markdown 摘要净化）；同步修复增量 `sync` 删除墓碑处理。
  - **Desktop & Mobile/iPad UI**：桌面端新增消息收藏按钮、`★ 已收藏` 标记、`⭐ 收藏` 独立弹窗（全部/当前群聊切换、一键直达、快捷取消收藏）及 `/bookmarks` 指令；手机/iPad 端同步补齐气泡一键收藏、长按菜单收藏与搜索/收藏夹双标签页。
  - **验证**：新增 `v3-bookmarks.test.mjs`，全量 16 组 Vitest 套件（52 passed, 0 failed）与无头 Edge CDP Desktop/iPhone/iPad 实测 + 视觉审查全通过。

- [x] **Sprint 3（`v3.7.0`）— 对话分叉（🔀 从此处分叉新会话）**
  - **Backend**：新增 `POST /v1/chats/:id/fork` 事务级分叉引擎，支持按 `upToMessageId` 与可选新标题复制截至该节点的上下文顺序、附件引用、自定义角色与人设配置，彻底隔离原会话与新分支。
  - **Desktop & Mobile/iPad UI**：桌面端消息操作栏新增「🔀 分叉」按钮与 `/fork` 斜杠指令；手机/iPad 端气泡菜单同步加入「🔀 分叉」，一键创建并自动切入新分支会话。
  - **验证**：新增 `v3-fork.test.mjs`，全量 17 组 Vitest 套件（53 passed, 0 failed）与无头 Edge CDP Desktop/iPhone/iPad 实测全通过。

- [x] **Sprint 4（`v3.8.0`）— 超长对话性能压测、分页加载与前端渲染优化**
  - **Backend & Frontend**：`GET /v1/chats/:id/messages` 新增 `tail=1` 末尾窗口与 `beforeSeq` 逆向游标分页；Desktop 与 Mobile/iPad 首屏仅加载最新 80 条消息，向上滚动或点击按钮无缝懒加载更早历史并精准锁定滚动锚点（搜索/收藏跳转自动按需回溯）；双端时间线启用 CSS `content-visibility: auto` 离屏渲染跳过。
  - **Benchmark & Stress Test**：新增 `v3-perf-stress.test.mjs` 压测 1,500 条消息无损分页与 FTS5 混合检索 P95 延迟（< 30ms），全量 18 组 Vitest 套件 + 无头 Edge CDP 140 条长聊实测全通过。

- [x] **Sprint 5（`v3.9.0`）— 移动端/iPad 行内编辑与回复重生对齐 + 冷启动中断恢复加固**
  - **Mobile/iPad Parity**：手机/iPad 端全面补齐「✏️ 编辑已发消息（仅保存 / 保存并重问 AI）」弹窗与「🔄 一键重新生成 AI 回复」气泡按钮/菜单项，同步透传并展示 `已编辑` 标记。
  - **Backend Resilience**：加固未完成 `pending` 占位实时单行落盘、重启后孤儿 `pending/sent` 自动恢复为可重试错误气泡、可选 `autoResumeInterrupted` 自动续跑、优雅关闭清理，并新增 `v3-recovery.test.mjs`（含崩溃重启、并发重试去重与语音降级测试），全量 19 组 Vitest 套件 + Edge CDP 多端实测全通过。

- [x] **Sprint 6（`v3.10.0`）— 全端代码深度审计、快捷键面板（`?`）与终极 A11y/视觉验收**
  - **Desktop & Mobile UX**：桌面端新增 `?` / `Ctrl+/` / `/stats` 全局快捷键与斜杠指令一览 + 实时会话/SQLite 存储统计仪表盘（含一键热备）；手机/iPad 端设置页同步补齐 SQLite 实时状态与一键热备。
  - **Cross-Platform Audit**：审查并加固 `desktop-app/main.cjs`（来源白名单麦克风权限校验 + `powerMonitor` 休眠唤醒自动重连）、对齐 `ios-client/XingyuTests/EndpointTests.swift` 至 `19330`、完成 `tray-app/Program.cs` `.NET csc.exe` 零告警编译验证。
  - **Final E2E**：全量 19 组 Vitest 套件 + Desktop（1440×900 昼/夜）/ iPhone（390×844）/ iPad（1024×768）无头 Edge CDP 全回归 + 仪表盘截图视觉复核通过。

---

## 第二阶段深度进化冲刺队列（Phase 2）

- [x] **Sprint 7（`v3.11.0`）— 会话级导入/恢复（Import JSON）与一键整库迁移校验**
  - **Backend**：增强 JSON 导出保留完整角色人设与遥测元数据；新增 `POST /v1/chats/import`（最高 20MB，严格 Schema 校验、自动剥离外部 `apiKey`、原子落盘 SQLite WAL + FTS5 实时索引）。
  - **Desktop & Mobile/iPad UI**：桌面端仪表盘与 `/import` 指令、手机/iPad 设置页均支持一键导入 `.json` 会话备份并自动切入；新增 `v3-import-export.test.mjs` 验证无损往返与畸形 JSON 400 防护，全量 20 组 Vitest 套件 + Edge CDP 多端实测全通过。

- [x] **Sprint 8（`v3.12.0`）— 多模型回复横向对比视图（⚖️ 同题并排对照）**
  - **Desktop & Mobile/iPad UI**：同一提问收到 >=2 位 AI 角色回复时自动提供「⚖️ 对比(N)」按钮与 `/compare` 指令；桌面端弹出多列自适应并排对比卡片（含「⚡ 最快」徽章、耗时/字数、完整 KaTeX/代码高亮渲染、卡片内直接收藏/复制/一键从此回答分叉）；手机/iPad 端同步上线横向滑动对齐对比弹窗。
  - **验证**：全量 20 组 Vitest 套件 + 无头 Edge CDP 真实双 AI（GPT + Gemini）并行回答并排对比实测 + 独立视觉审查通过。

- [x] **Sprint 9（`v3.13.0`）— 高级搜索过滤器（按角色 / 仅收藏 / 仅含附件）与高亮上下文预览**
  - **Backend & SQLite**：升级 `sqlite-store.mjs` `searchMessages()` 与 `GET /v1/search`，支持 `roleName`（含 `我` / 用户消息）、`starredOnly=1`、`hasAttachment=1`、`chatId` 任意组合条件过滤及无关键词纯条件浏览，Markdown 净化上下文摘要并透传 `starred` / `hasAttachment` / `attachmentCount` 标记，保持 FTS5 毫秒级检索。
  - **Desktop & Mobile/iPad UI**：桌面端（`Ctrl+K`）与手机/iPad 端全局搜索弹窗同步上线快捷筛选胶囊（仅当前群 / ⭐ 仅收藏 / 📎 仅含附件）、动态角色下拉器、匹配条数提示与 `★` / `📎` 结果角标；新增 `v3-search-filters.test.mjs`，全量 21 组 Vitest 套件 + 无头 Edge CDP 实测 + 独立视觉复核通过。

- [x] **Sprint 10（`v3.14.0`）— 自定义快捷提示词模板持久化（SQLite CRUD）与跨端同步**
  - **Backend & SQLite**：新增 SQLite 持久化表 `prompt_templates`（首次初始化自动内置 5 套精选模板且支持置顶排序，删除后重启不重复回填）与 REST CRUD 接口 `GET / POST / PATCH / DELETE /v1/templates`。
  - **Desktop & Mobile/iPad UI**：桌面端「⚡ 模板」升级为动态 SQLite 列表并新增「⚙️ 管理 / 新建自定义模板」弹窗与 `/templates` 斜杠指令；手机/iPad 端顶栏与附件菜单同步上线「⚡ 快捷提示词模板」抽屉实现跨端实时同步与增删置顶。
  - **验证**：新增 `v3-templates.test.mjs`，全量 22 组 Vitest 套件（60 passed, 0 failed）+ 无头 Edge CDP 桌面创建→手机实时同步实测 + 独立视觉复核通过。

- [x] **Sprint 11（`v3.15.0`）— 群聊内 AI 角色批量配置、系统人设预设库与置顶群聊排序**
  - **Backend & API**：新增 `GET /v1/personas/presets`（8 套精选系统人设 + 3 套多模型协作编队）、`POST /v1/chats/:id/pin` 置顶持久化切换与 `POST /v1/chats/:id/roles/batch-personas` 一键批量编队接口，并确保 `GET /v1/chats` 始终按置顶优先返回。
  - **Desktop & Mobile/iPad UI**：桌面端右侧角色卡片与新建角色弹窗新增「✨ 一键套用人设预设」下拉器与「🏛️ 架构评审团 / 🚀 产品落地组 / 🧹 清空人设」一键编队条；手机/iPad 端同步上线首页群聊置顶按钮与置顶排序，以及设置页角色系统提示词编辑、人设预设库与群聊编队。
  - **验证**：新增 `v3-pin-presets.test.mjs`，全量 23 组 Vitest 套件（61 passed, 0 failed）+ 无头 Edge CDP 桌面一键编队（4/4 角色生效）与 iPhone 首页置顶排序实测通过。

- [x] **Sprint 12（`v3.16.0`）— 消息引用上下文溯源高亮、长代码块一键折叠/展开与全局字号持久化**
  - **Shared Renderer & Cross-Device UI**：升级桌面与手机/iPad 共享渲染器 `rich-render.js`，自动为 >= 14 行长代码块添加行数徽标（`lang · N 行`）、默认折叠视窗与一键「展开/折叠」切换条（同步加入 DOMPurify 安全白名单）；双端回复气泡均上线可点击「↩ 回复原消息」溯源跳转按钮（自动跨分页回溯并脉冲高亮原消息）；桌面端新增「紧凑 / 标准 / 舒适 / 舒展」4 档持久化字号与 `Ctrl+=` / `Ctrl+-` / `Ctrl+0` 实时字号快捷键。
  - **验证**：新增 `v3-rich-ux.test.mjs`，全量 24 组 Vitest 套件（62 passed, 0 failed）+ 无头 Edge CDP 18 行代码折叠展开/引用脉冲跳转/XL 字号全端实测 + 独立视觉复核通过。

- [x] **Sprint 13（`v3.17.0`）— 会话标签分类筛选（工作 / 开发 / 灵感 / 归档）与聊天列表极速过滤**
  - **Backend & SQLite**：为 `chats` 表热迁移新增 `tag` 字段（兼容旧库无损升级），`GET / POST / PATCH /v1/chats` 及增量同步均完整支持分类标签读写与 `?tag=` 过滤，重启 100% 持久化。
  - **Desktop & Mobile/iPad UI**：桌面端左侧边栏与手机/iPad 首页会话列表上线「全部 / 💻 开发 / 💼 工作 / 💡 灵感 / 📦 归档」一键过滤胶囊及会话标签徽标；右侧面板与手机群聊设置同步上线一键设标/清标交互。
  - **验证**：新增 `v3-chat-tags.test.mjs`，全量 25 组 Vitest 套件（63 passed, 0 failed）+ 无头 Edge CDP 桌面设标→手机/iPad 实时分类过滤实测 + 独立视觉复核通过。

- [x] **Sprint 14（`v3.18.0`）— 精美排版独立 HTML 归档导出 + 群聊内多模型对比统计分析面板**
  - **Backend**：升级 `GET /v1/chats/:id/export?format=html` 生成自包含、高颜值「影青墨韵」昼夜自适应可打印独立 HTML 归档页（含话题目录索引、角色/收藏徽标、耗时遥测、代码块排版与完整 XSS 转义防护），新增 `GET /v1/chats/:id/analytics` 输出全量会话各 AI 角色回复数、平均耗时、累计字数、占比与最快/最详尽模型。
  - **Desktop & Mobile/iPad UI**：桌面端统计面板新增「🤖 本群多模型效率对比」进度条看板与「📄 导出排版 HTML」按钮（同步支持 `/export html` 指令），手机/iPad 设置页同步支持一键导出 HTML 归档。
  - **验证**：新增 `v3-export-analytics.test.mjs`，全量 26 组 Vitest 套件（64 passed, 0 failed）+ 无头 Edge CDP 4 模型统计看板实测 + 独立视觉复核通过。

- [x] **Sprint 15（`v3.19.0`）— 群聊置顶知识便签/项目背景（Pinned Context Note）持久化与自动注入 AI 上下文**
  - **Backend & SQLite**：为 `chats` 表热迁移新增 `context_note` 字段（兼容旧库无损升级，分叉会话自动继承，HTML/JSON 导出同步包含）；`local-store.mjs` 在构造 CLI 与 HTTP API 提示词时自动注入本群共享项目背景（清空后立即停止注入）。
  - **Desktop & Mobile/iPad UI**：桌面端顶栏新增「📌 背景」按钮与可折叠编辑横幅（含 4000 字计数与 `/note` 斜杠指令），手机/iPad 端聊天气泡顶部与群聊设置页同步展示与编辑，跨端实时同步。
  - **验证**：新增 `v3-context-note.test.mjs`，全量 27 组 Vitest 套件（65 passed, 0 failed）+ 无头 Edge CDP 桌面保存→iPhone/iPad 横幅同步展示实测 + 独立视觉复核通过。

- [x] **Sprint 16（`v3.20.0`）— 消息批量多选操作模式（批量合并复制 / 批量收藏 / 批量删除与撤销）**
  - **Backend**：`local-store.mjs` 新增原子级 `batchOperateMessages()`（支持 `star` / `unstar` / `delete` / `restore`，删除时自动中止进行中生成并保留 30 分钟 SQLite 软删除墓碑），新增 `POST /v1/chats/:id/messages/batch` 接口并实时广播增量同步事件。
  - **Desktop & Mobile/iPad UI**：桌面端顶栏新增「☑️ 多选」按钮与 `/select` 指令、勾选高亮与底部浮层操作栏（全选当前 / 清空 / 📋 合并复制 Markdown / ⭐ 批量收藏 / 🗑️ 批量删除与 30 分钟撤销全部）；手机/iPad 端同步上线多选模式与底部贴靠批量操作条。
  - **验证**：新增 `v3-batch-ops.test.mjs`，全量 28 组 Vitest 套件（66 passed, 0 failed）+ 无头 Edge CDP 桌面批量收藏→手机收藏夹跨端同步及手机端多选操作实测 + 独立视觉复核通过。

- [x] **Sprint 17（`v3.21.0`）— 存储与数据库自检中心（SQLite `quick_check` / `VACUUM` 压缩 / 孤儿附件垃圾回收）**
  - **Backend & SQLite**：新增 `GET /v1/storage/audit`（执行 SQLite `PRAGMA quick_check` 完整性校验、`page_count`/`freelist_count` 碎片与 WAL 体积统计、扫描未引用孤儿附件及过期软删除墓碑）与 `POST /v1/storage/cleanup`（安全清理过期墓碑与孤儿附件、严格保护 30 分钟撤销池内附件、执行 `WAL checkpoint(TRUNCATE)` + `VACUUM` 空间压缩）。
  - **Desktop & Mobile/iPad UI**：桌面端统计与存储仪表盘（支持 `/cleanup` 指令）及手机/iPad 设置页上线「🩺 存储健康体检与一键清理」卡片与按钮，展示完整性状态、库/WAL/碎片/孤儿体积并支持一键压缩刷新；新增 `v3-storage-maintenance.test.mjs`，全量 29 组 Vitest 套件（67 passed, 0 failed）+ 无头 Edge CDP 全端实测 + 独立视觉复核通过。

- [x] **Sprint 18（`v3.22.0`）— 智能 `@角色` 提及补全弹层 + 语音朗读倍速调节（0.8×–2.0×）**
  - **Desktop & Mobile/iPad UX**：桌面端与手机/iPad 端输入框键入 `@` 自动弹出本群 AI 角色（及 `✦ 全体 AI`）快捷补全弹层，支持鼠标点击与键盘 `↑/↓/Enter/Tab/Esc` 极速选择，选中后自动锁定或追加目标 AI 发言人；双端同步上线 TTS 语音朗读倍速调节（`0.8× / 1.0× / 1.25× / 1.5× / 2.0×`，持久化至 `localStorage` 并支持朗读中实时变速，兼容 Web Audio 降级路径）。
  - **验证**：新增 `v3-mentions-tts.test.mjs`，全量 30 组 Vitest 套件（69 passed, 0 failed）+ 无头 Edge CDP 双端 `@ge` 补全与倍速持久化实测（0 Console Error / 0 Failed Request）+ 独立视觉复核通过。

- [x] **Sprint 19（`v3.23.0` · 5 小时冲刺收官版）— 系统一键脱敏诊断报告（`GET /v1/system/diagnostics`）+ 全量端到端文档/脚本终极验收**
  - **Backend & Stability**：新增 `GET /v1/system/diagnostics`（输出运行环境、版本、Node/OS/RSS、SQLite WAL 完整性与碎片、FTS5/保险箱、会话与 MCP 摘要及即用 Markdown 诊断报告，严格零令牌/零 API Key/零 MCP 密钥/零本机路径泄露）；顺手加固 `voice-service.mjs` `child.stdin` EPIPE 异常防护。
  - **Desktop / Mobile / Docs**：桌面端统计面板（支持 `/diag` 指令）与手机/iPad 端设置页上线「📋 复制脱敏诊断」一键按钮；全面刷新 `v3/README.md` 覆盖 `v3.0–v3.23` 全部 19 轮冲刺能力矩阵；通过 `v3-diagnostics.test.mjs`、全量 **31 组 Vitest（70 passed, 0 failed）**、`.NET csc.exe` 原生托盘零告警编译、无头 Edge CDP 全端回归（0 Console Error / 0 Failed Request / 0 横向溢出）与现行 `v2`（`19310`）零干扰实测。
