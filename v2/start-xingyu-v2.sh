#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${XINGYU_PORT:-19310}"
echo "============================================================"
echo "  星语 v2 (Xingyu v2) · GPT / Gemini / DeepSeek 多接口聊天服务"
echo "============================================================"
exec node "./work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs" --host 0.0.0.0 --port "$PORT" --mode auto
