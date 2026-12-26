# 星语桌面端 (Xingyu Desktop v2)

与星语手机端采用统一的**浅紫星结（Star-Violet）玻璃拟态视觉语言**，适配桌面宽屏的三栏交互（左侧群聊/快捷私聊边栏 + 中央实时消息区 + 右侧接口切换与 CLI 面板），支持昼夜主题与三种中文字体风格（清雅 / 温润楷 / 书卷宋）。

## 两种启动方式

### 方式一：Windows 零依赖一键桌面窗口（推荐，即点即用）
在 `v2/` 根目录直接双击 **`Start-Desktop.cmd`**：
- 自动检测并拉起 `19310` 端口的星语 v2 网关（本地 CLI / 网页扩展 / HTTP API 混合模式）
- 自动以独立无地址栏桌面应用窗口打开星语桌面端，并自动完成本地 Token 配对

### 方式二：完整 Electron 跨平台桌面应用（Windows / macOS）
```bash
cd v2/desktop-app
npm install
npm start
```
Electron 版内置系统托盘图标、关闭窗口自动最小化到托盘以及网关进程托管。
