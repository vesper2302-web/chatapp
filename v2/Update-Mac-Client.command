#!/usr/bin/env bash
set -euo pipefail

# 星语 Mac 客户端同步更新脚本（纯客户端模式：不启动本机网关/Agent）
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_URL="${XINGYU_REPO_URL:-https://github.com/vesper2302-web/chatapp.git}"
RELAUNCH=0
if [[ "${1:-}" == "--relaunch" ]]; then
  RELAUNCH=1
fi

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
  [[ -n "$LATEST_NVM" ]] && export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
fi

echo "==> 同步星语 Mac 客户端（纯客户端模式，不启动本机 Agent）"

if git -C "$SCRIPT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  REPO_TOP="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
  echo "  -> git pull ($REPO_TOP)"
  git -C "$REPO_TOP" pull --ff-only origin main || git -C "$REPO_TOP" -c http.version=HTTP/1.1 pull --ff-only origin main
else
  TMP_DIR="$(mktemp -d /tmp/xingyu-mac-sync.XXXXXX)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  echo "  -> 从 $REPO_URL 拉取最新客户端文件..."
  git clone --depth 1 --branch main "$REPO_URL" "$TMP_DIR/repo" >/dev/null 2>&1 \
    || git -c http.version=HTTP/1.1 clone --depth 1 --branch main "$REPO_URL" "$TMP_DIR/repo" >/dev/null
  rsync -a --delete \
    --exclude 'node_modules' \
    --exclude '.DS_Store' \
    "$TMP_DIR/repo/v2/desktop-app/" "$SCRIPT_DIR/desktop-app/"
  mkdir -p "$SCRIPT_DIR/work/openteam/packages/openteamcli/mobile-web"
  cp -f "$TMP_DIR/repo/v2/version.json" "$SCRIPT_DIR/version.json"
  cp -f "$TMP_DIR/repo/v2/install-mac-app.sh" "$SCRIPT_DIR/install-mac-app.sh"
  cp -f "$TMP_DIR/repo/v2/Start-Desktop-Mac.command" "$SCRIPT_DIR/Start-Desktop-Mac.command"
  cp -f "$TMP_DIR/repo/v2/Update-Mac-Client.command" "$SCRIPT_DIR/Update-Mac-Client.command"
  cp -f "$TMP_DIR/repo/v2/work/openteam/packages/openteamcli/mobile-web/icon-macos.png" \
    "$SCRIPT_DIR/work/openteam/packages/openteamcli/mobile-web/icon-macos.png"
  cp -f "$TMP_DIR/repo/v2/work/openteam/packages/openteamcli/mobile-web/icon-512.png" \
    "$SCRIPT_DIR/work/openteam/packages/openteamcli/mobile-web/icon-512.png"
  cp -f "$TMP_DIR/repo/v2/work/openteam/packages/openteamcli/mobile-web/icon-192.png" \
    "$SCRIPT_DIR/work/openteam/packages/openteamcli/mobile-web/icon-192.png"
  chmod +x "$SCRIPT_DIR/install-mac-app.sh" "$SCRIPT_DIR/Start-Desktop-Mac.command" "$SCRIPT_DIR/Update-Mac-Client.command"
fi

if [[ ! -d "$SCRIPT_DIR/desktop-app/node_modules/electron" ]]; then
  echo "  -> 安装 Electron 依赖..."
  npm --prefix "$SCRIPT_DIR/desktop-app" install --no-audit --no-fund
fi

echo "  -> 重新生成原生 ~/Applications/星语.app 与圆角矩形 Dock 图标..."
if [[ "$RELAUNCH" == "1" ]]; then
  osascript -e 'tell application "星语" to quit' >/dev/null 2>&1 || true
  sleep 1
fi
bash "$SCRIPT_DIR/install-mac-app.sh"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREGISTER" && -d "$HOME/Applications/星语.app" ]]; then
  "$LSREGISTER" -f "$HOME/Applications/星语.app" >/dev/null 2>&1 || true
fi

if [[ "$RELAUNCH" == "1" ]]; then
  echo "  -> 重新启动星语.app..."
  (sleep 1 && open -a "$HOME/Applications/星语.app") >/dev/null 2>&1 &
fi

echo "✓ Mac 客户端已同步至最新版本。"
