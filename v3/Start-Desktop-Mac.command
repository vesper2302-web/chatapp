#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${XINGYU_PORT:-19310}"
LOG_DIR="$SCRIPT_DIR/local-logs"
CONFIG_PATH="$HOME/.xingyu-desktop-config.json"
mkdir -p "$LOG_DIR"

for d in \
  /opt/homebrew/bin /opt/homebrew/sbin /usr/local/bin \
  "$HOME/.local/bin" "$HOME/.opencode/bin" "$HOME/.lmstudio/bin" \
  "$HOME/.gemini/antigravity-cli/bin" "$HOME/.antigravity-ide/antigravity-ide/bin" \
  "$HOME/.npm-global/bin" "$HOME/.volta/bin" "$HOME/.fnm/current/bin" \
  "/Applications/Antigravity.app/Contents/Resources/app/bin"
do
  [ -d "$d" ] && case ":$PATH:" in *":$d:"*) ;; *) PATH="$d:$PATH" ;; esac
done
if [ -d "$HOME/.nvm/versions/node" ]; then
  latest_nvm=$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep '^v' | sort -V | tail -n 1 || true)
  [ -n "$latest_nvm" ] && [ -d "$HOME/.nvm/versions/node/$latest_nvm/bin" ] && PATH="$HOME/.nvm/versions/node/$latest_nvm/bin:$PATH"
fi
export PATH

NODE_BIN="${XINGYU_NODE_PATH:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
  echo "[星语 v2] 未找到 node，请先安装 Node.js (>= 20)。" >&2
  exit 1
fi
export XINGYU_NODE_PATH="$NODE_BIN"

# Check if configured in remote client mode (Windows host mode: do NOT run any local gateway/agent on Mac!)
REMOTE_MODE=0
if [ -n "${XINGYU_REMOTE_URL:-}" ] || [ "${XINGYU_CLIENT_ONLY:-0}" = "1" ]; then
  REMOTE_MODE=1
elif [ -f "$CONFIG_PATH" ] && grep -q '"mode"[[:space:]]*:[[:space:]]*"remote"' "$CONFIG_PATH" 2>/dev/null; then
  REMOTE_MODE=1
fi

is_healthy() {
  curl -fsS --max-time 1 "http://127.0.0.1:${PORT}/v1/health" >/dev/null 2>&1
}

if [ "$REMOTE_MODE" -eq 0 ]; then
  if ! is_healthy; then
    echo "[星语 v2] 正在启动本地网关（端口 ${PORT}）..."
    nohup "$NODE_BIN" "$SCRIPT_DIR/work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs" \
      --host 0.0.0.0 --port "$PORT" --mode auto \
      >> "$LOG_DIR/gateway.stdout.log" 2>> "$LOG_DIR/gateway.stderr.log" </dev/null &
    echo $! > "$LOG_DIR/gateway.pid"
    for _ in $(seq 1 40); do
      if is_healthy; then break; fi
      sleep 0.2
    done
  fi
else
  echo "[星语 v2] 远程客户端模式：连接 Windows 主机，不在 Mac 本机启动 Agent/网关。"
fi

NATIVE_APP="$HOME/Applications/星语.app"
if [ "${XINGYU_FOREGROUND:-0}" != "1" ] && [ -x "$NATIVE_APP/Contents/MacOS/Electron" ] && [ -f "$NATIVE_APP/Contents/Resources/app/main.cjs" ]; then
  echo "[星语 v2] 正在通过 LaunchServices 启动原生星语.app..."
  open -a "$NATIVE_APP"
  exit 0
fi

ELECTRON_BIN="$SCRIPT_DIR/desktop-app/node_modules/.bin/electron"
ELECTRON_APP="$SCRIPT_DIR/desktop-app/node_modules/electron/dist/Electron.app"
if [ -x "$ELECTRON_BIN" ]; then
  echo "[星语 v2] 正在打开星语 Electron 桌面端..."
  if [ "${XINGYU_FOREGROUND:-0}" = "1" ]; then
    exec "$ELECTRON_BIN" "$SCRIPT_DIR/desktop-app" >> "$LOG_DIR/desktop.log" 2>&1
  elif [ -d "$ELECTRON_APP" ]; then
    open -na "$ELECTRON_APP" --args "$SCRIPT_DIR/desktop-app"
    exit 0
  else
    nohup "$ELECTRON_BIN" "$SCRIPT_DIR/desktop-app" >> "$LOG_DIR/desktop.log" 2>&1 </dev/null &
    exit 0
  fi
fi

URL="http://127.0.0.1:${PORT}/desktop/"
if [ "$REMOTE_MODE" -eq 1 ] && [ -f "$CONFIG_PATH" ]; then
  REMOTE_URL=$("$NODE_BIN" -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const u=new URL(c.remoteUrl);console.log(u.origin+'/desktop/'+(u.hash||''));" "$CONFIG_PATH" 2>/dev/null || true)
  [ -n "$REMOTE_URL" ] && URL="$REMOTE_URL"
elif [ -f "$HOME/.openteam-mobile-token" ]; then
  TOKEN=$(tr -d '\r\n' < "$HOME/.openteam-mobile-token")
  [ -n "$TOKEN" ] && URL="${URL}#token=${TOKEN}"
fi

echo "[星语 v2] 正在打开：${URL}"
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args "--app=${URL}" "--window-size=1260,840"
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "Microsoft Edge" --args "--app=${URL}" "--window-size=1260,840"
else
  open "$URL"
fi
