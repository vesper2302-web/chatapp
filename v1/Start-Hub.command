#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# Enrich PATH when launched via macOS Finder double-click
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$HOME/.asdf/shims:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep '^v' | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" && -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]]; then
    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 22.5+："
  echo "  • Homebrew: brew install node"
  echo "  • 官网安装: https://nodejs.org/"
  read -rp "按回车键退出..." _
  exit 1
fi

if ! node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit(maj>22||(maj===22&&min>=5)?0:1)" ; then
  echo "[错误] 当前 Node.js 版本为 $(node -v)，星语聊需要 Node.js 22.5 及以上版本。"
  read -rp "按回车键退出..." _
  exit 1
fi

export XINGYU_PORT="${XINGYU_PORT:-3456}"
echo "正在启动星语聊 XingyuChat Hub (端口 $XINGYU_PORT)..."
exec node ./server/index.mjs --open
