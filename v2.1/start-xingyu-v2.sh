#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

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

PORT="${XINGYU_PORT:-19310}"
echo "============================================================"
echo "  星语 v2 (Xingyu v2) · GPT / Gemini / DeepSeek 多接口聊天服务"
echo "============================================================"
exec node "./work/openteam/packages/openteamcli/openteam-mobile-gateway.mjs" --host 0.0.0.0 --port "$PORT" --mode auto
