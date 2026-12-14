#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$HOME/.asdf/shims:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  NVM_LATEST="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep '^v' | sort -V | tail -n 1 || true)"
  if [[ -n "$NVM_LATEST" && -d "$HOME/.nvm/versions/node/$NVM_LATEST/bin" ]]; then
    export PATH="$HOME/.nvm/versions/node/$NVM_LATEST/bin:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 22.5+ : https://nodejs.org/"
  exit 1
fi

if ! node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit(maj>22||(maj===22&&min>=5)?0:1)" ; then
  echo "[错误] 当前 Node.js 版本为 $(node -v)，需要 Node.js 22.5 及以上版本。"
  exit 1
fi

echo "========================================================"
echo "  星语聊 XingyuChat Bridge · macOS / Linux 便携算力接入包"
echo "========================================================"
node ./bridge.mjs check

if [[ "${1:-}" == "check" ]]; then
  exit 0
fi

while true; do
  echo ""
  echo "1 配对连接 Hub (Pair)   2 上线接单 (Go online)   3 查看状态 (Status)   4 退出配对 (Logout)   0 退出"
  read -rp "请选择 [0-4]: " choice
  case "$choice" in
    1)
      read -rp "请输入 XingyuChat Hub 地址 (例如 http://192.168.1.10:3456): " hub_url
      read -rp "请输入 6 位一次性节点配对码: " pair_code
      read -rp "给本机节点起个名字 (留空默认主机名): " node_name
      if [[ -n "$node_name" ]]; then
        node ./bridge.mjs pair --hub "$hub_url" --code "$pair_code" --name "$node_name"
      else
        node ./bridge.mjs pair --hub "$hub_url" --code "$pair_code"
      fi
      ;;
    2)
      echo ""
      echo "[安全确认] 上线后，获授权成员可通过聊天室调用本机 Gemini(agy) / ChatGPT(codex) 并消耗额度。"
      echo "随时按 Ctrl+C 立即下线，无开机自启。"
      read -rp "确认同意上线接单？[y/N]: " yn
      if [[ "$yn" =~ ^[Yy]$ ]]; then
        node ./bridge.mjs start --max-concurrent 1 || true
      fi
      ;;
    3)
      node ./bridge.mjs status
      ;;
    4)
      node ./bridge.mjs logout
      ;;
    0)
      exit 0
      ;;
    *)
      echo "无效选择"
      ;;
  esac
done
