#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${XINGYU_PORT:-19310}"
PLIST="$HOME/Library/LaunchAgents/ai.xingyu.v2.gateway.plist"

if [ -f "$PLIST" ]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
fi

PIDS=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)
STOPPED=0
for pid in $PIDS; do
  cmd=$(ps -p "$pid" -o command= 2>/dev/null || true)
  case "$cmd" in
    *openteam-mobile-gateway.mjs*)
      kill "$pid" 2>/dev/null || true
      STOPPED=$((STOPPED + 1))
      ;;
  esac
done

rm -f "$SCRIPT_DIR/local-logs/gateway.pid"

if [ "$STOPPED" -gt 0 ]; then
  echo "[星语 v2] 已停止端口 ${PORT} 上的星语网关（共 ${STOPPED} 个进程）。"
else
  echo "[星语 v2] 端口 ${PORT} 上没有运行中的星语网关。"
fi
