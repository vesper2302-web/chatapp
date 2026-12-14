#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Enrich PATH when double-clicked from macOS Finder
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$HOME/.asdf/shims:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep '^v' | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" && -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]]; then
    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"
  fi
fi

# Ensure scripts are executable and clear macOS quarantine attribute if present
chmod +x ./Setup-Mac.command ./Start-Hub.command ./start-hub.sh ./bridge/Start-Mac.command ./bridge/start.sh ./bridge/bridge.mjs 2>/dev/null || true
if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine . 2>/dev/null || true
fi

echo "========================================================"
echo "  星语聊 XingyuChat · macOS 一键配置与启动向导"
echo "========================================================"

# 1. Check Node.js >= 22.5
if ! command -v node >/dev/null 2>&1; then
  echo "[缺少依赖] 未检测到 Node.js（需要 v22.5+）。"
  echo "  • Homebrew 安装: brew install node"
  echo "  • 官网安装包   : https://nodejs.org/"
  read -rp "安装完 Node.js 后按回车退出并重新运行..." _
  exit 1
fi

NODE_VER="$(node -v)"
if ! node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit(maj>22||(maj===22&&min>=5)?0:1)"; then
  echo "[版本过低] 当前 Node.js 为 $NODE_VER，星语聊需要 Node.js 22.5+（内置 node:sqlite）。"
  echo "  • 请执行: brew upgrade node 或从 https://nodejs.org/ 安装最新 LTS。"
  read -rp "按回车退出..." _
  exit 1
fi

echo "  Node.js    : $NODE_VER (OK)"

# 2. Detect Gemini (agy) & ChatGPT (codex) CLIs
if command -v agy >/dev/null 2>&1; then
  AGY_VER="$(agy --version 2>/dev/null | head -n 1 || echo 'OK')"
  echo "  Gemini CLI : OK ($AGY_VER)"
else
  echo "  Gemini CLI : 未检测到 agy（可在网页 Bot 设置中改填 Gemini API Key 或接入远程节点）"
fi

if command -v codex >/dev/null 2>&1; then
  CODEX_VER="$(codex --version 2>/dev/null | head -n 1 || echo 'OK')"
  echo "  ChatGPT CLI: OK ($CODEX_VER)"
else
  echo "  ChatGPT CLI: 未检测到 codex（可在网页 Bot 设置中改填 OpenAI API Key 或接入远程节点）"
fi

# 3. Build local Bridge ZIP so Hub web UI can offer 1-click download
if [[ ! -f "./dist/XingyuChat-Bridge.zip" ]]; then
  node ./scripts/pack-bridge.mjs >/dev/null 2>&1 || true
fi

if [[ "${1:-}" == "check" ]]; then
  exit 0
fi

while true; do
  echo ""
  echo "请选择本台 Mac 的运行模式："
  echo "  1 启动星语聊中心 Hub（推荐：Mac 做主机，iPhone/Windows 扫码或访问 .local 秒连）"
  echo "  2 仅作为 Bridge 算力节点（把本机 agy/codex 接入另一台电脑的星语聊 Hub）"
  echo "  3 运行完整自动化自检（npm test）"
  echo "  0 退出"
  read -rp "请输入选项 [0-3]: " choice
  case "$choice" in
    1)
      export XINGYU_PORT="${XINGYU_PORT:-3456}"
      echo ""
      echo "正在启动星语聊 Hub (端口 $XINGYU_PORT)，就绪后自动打开浏览器..."
      echo "提示：iPhone 与 Windows 连同一 Wi-Fi 后，在页面左下角点「📱 跨设备」扫码即可秒连。"
      echo "按 Ctrl+C 可随时停止服务。"
      node ./server/index.mjs --open || true
      ;;
    2)
      bash ./bridge/Start-Mac.command || true
      ;;
    3)
      node --test ./tests/*.test.mjs || true
      ;;
    0)
      exit 0
      ;;
    *)
      echo "无效选项，请输入 0-3。"
      ;;
  esac
done
