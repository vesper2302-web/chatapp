# 曲水（Qushui v1.0.1）源码归档

本目录收录「曲水 v1.0.1」完整源码、设计文档、前端静态资源、测试套件与打包构建工具：

- `说明.md`：用户使用说明
- `source/docs/DESIGN.md`：架构设计与协议约定
- `source/hub/`：Python 3.12 主机后端（`aiohttp` + `sqlite3` WAL + DPAPI 加密 + 分块上传 + 实时语音转写 + 视频/文档解析）
- `source/web/`：零构建原生 JS PWA 客户端（IndexedDB 离线缓存 + Service Worker + Web Push + KaTeX + Highlight.js）
- `source/host/`：C# / WebView2 Windows 原生桌面壳与热更新回滚看护
- `source/tests/`：四套自动化接口与语音测试
- `source/tools/build.py`：完整绿色版与增量更新包打包脚本

> **说明**：为遵循 Git 仓库规范与隐私安全，本目录已排除本机运行数据 `data/`（含聊天记录与 DPAPI 密钥）及超大二进制运行环境 `runtime/`（~440 MB）、`models/`（~228 MB）、`bin/`；需要构建独立绿色包时可参考 `source/tools/build.py`。