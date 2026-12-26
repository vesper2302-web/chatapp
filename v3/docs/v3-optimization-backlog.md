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

- [ ] **Sprint 6（`v3.10.0`）— 全端代码深度审计、快捷键面板（`?`）与终极 A11y/视觉验收**
  - **Desktop & Mobile UX**：新增全局快捷键一览弹窗（按 `?` 或 `Ctrl+/` 呼出）、消息字数/会话统计微面板（总消息数、AI 回复均耗时、SQLite 体积与备份状态一目了然）。
  - **Cross-Platform Audit**：全面审查 `v3/ios-client/` Swift 源码、`v3/android-client/` Java 源码（跑通 `EndpointTest.java`）、`v3/desktop-app/main.cjs` Electron 断网重连与安全配置、以及 `v3/tray-app/Program.cs` 重新编译验证。
  - **Final E2E**：全量 Vitest 套件 + Desktop（1440×900 昼/夜）/ iPhone（390×844）/ iPad（1024×768）真机无头 Edge CDP 全回归 + 对比度与控制台零报错验收。
