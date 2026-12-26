#!/usr/bin/env bash
set -euo pipefail

V2_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_PATH="${1:-$HOME/Applications/星语.app}"
ELECTRON_APP="$V2_DIR/desktop-app/node_modules/electron/dist/Electron.app"
BUNDLE_ID="ai.xingyu.v2.desktop"
APP_NAME="星语"

export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin:$PATH"
if [[ -d "$HOME/.nvm/versions/node" ]]; then
  LATEST_NVM="$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | grep '^v' | sort -V | tail -n 1 || true)"
  [[ -n "$LATEST_NVM" ]] && export PATH="$HOME/.nvm/versions/node/$LATEST_NVM/bin:$PATH"
fi

if [[ ! -d "$ELECTRON_APP" ]]; then
  echo "[星语 v2] 未找到 Electron.app，正在安装 Electron 依赖..."
  npm --prefix "$V2_DIR/desktop-app" install --no-audit --no-fund
fi

if [[ ! -d "$ELECTRON_APP" ]]; then
  echo "[星语 v2] 错误：未找到 Electron.app 模板：$ELECTRON_APP" >&2
  exit 1
fi

ICON_SRC="$V2_DIR/work/openteam/packages/openteamcli/mobile-web/icon-macos.png"
if [[ ! -f "$ICON_SRC" ]]; then
  ICON_SRC="$V2_DIR/work/openteam/packages/openteamcli/mobile-web/icon-512.png"
fi

APP_VERSION="2.2.1"
if [[ -f "$V2_DIR/version.json" ]] && command -v node >/dev/null 2>&1; then
  PARSED_VER="$(node -e "try{const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).version;if(v)console.log(v)}catch{}" "$V2_DIR/version.json" 2>/dev/null || true)"
  [[ -n "$PARSED_VER" ]] && APP_VERSION="$PARSED_VER"
fi
APP_BUILD="${APP_VERSION//./}"
[[ "$APP_BUILD" =~ ^[0-9]+$ ]] || APP_BUILD="221"

TMP_ROOT="$(mktemp -d /tmp/xingyu-app-build.XXXXXX)"
trap 'rm -rf "$TMP_ROOT"' EXIT

STAGED_APP="$TMP_ROOT/星语.app"
echo "[星语 v2] 正在基于原生 Electron.app 构建独立应用包..."
ditto "$ELECTRON_APP" "$STAGED_APP"

# Bundle desktop-app directly inside Contents/Resources/app
RES_DIR="$STAGED_APP/Contents/Resources"
APP_RES_DIR="$RES_DIR/app"
rm -rf "$RES_DIR/default_app.asar" "$RES_DIR/electron.icns" "$APP_RES_DIR"
mkdir -p "$APP_RES_DIR/assets"

for f in package.json main.cjs preload.cjs connect.html; do
  if [[ -f "$V2_DIR/desktop-app/$f" ]]; then
    cp -f "$V2_DIR/desktop-app/$f" "$APP_RES_DIR/$f"
  fi
done
if [[ -d "$V2_DIR/desktop-app/renderer" ]]; then
  ditto "$V2_DIR/desktop-app/renderer" "$APP_RES_DIR/renderer"
fi
for icon_name in icon-macos.png icon-512.png icon-192.png; do
  src_icon="$V2_DIR/work/openteam/packages/openteamcli/mobile-web/$icon_name"
  if [[ -f "$src_icon" ]]; then
    cp -f "$src_icon" "$APP_RES_DIR/assets/$icon_name"
  fi
done
printf '%s\n' "$V2_DIR" > "$APP_RES_DIR/v2-root.txt"

# Generate Apple HIG rounded AppIcon.icns
if [[ -f "$ICON_SRC" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  TMP_ICONSET="$TMP_ROOT/AppIcon.iconset"
  mkdir -p "$TMP_ICONSET"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "$TMP_ICONSET" -o "$RES_DIR/AppIcon.icns" || true
fi

plist_set() {
  local plist="$1"
  local key="$2"
  local type="$3"
  local val="$4"
  /usr/libexec/PlistBuddy -c "Set :$key $val" "$plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :$key $type $val" "$plist"
}

MAIN_PLIST="$STAGED_APP/Contents/Info.plist"
plist_set "$MAIN_PLIST" "CFBundleDevelopmentRegion" "string" "zh_CN"
plist_set "$MAIN_PLIST" "CFBundleDisplayName" "string" "$APP_NAME"
plist_set "$MAIN_PLIST" "CFBundleName" "string" "$APP_NAME"
plist_set "$MAIN_PLIST" "CFBundleIdentifier" "string" "$BUNDLE_ID"
plist_set "$MAIN_PLIST" "CFBundleIconFile" "string" "AppIcon"
plist_set "$MAIN_PLIST" "CFBundleShortVersionString" "string" "$APP_VERSION"
plist_set "$MAIN_PLIST" "CFBundleVersion" "string" "$APP_BUILD"
plist_set "$MAIN_PLIST" "NSMicrophoneUsageDescription" "string" "星语需要使用麦克风进行语音转文字输入。"
plist_set "$MAIN_PLIST" "NSAudioCaptureUsageDescription" "string" "星语需要使用麦克风进行语音转文字输入。"
plist_set "$MAIN_PLIST" "NSHighResolutionCapable" "bool" "true"
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" "$MAIN_PLIST" 2>/dev/null || true
plist_set "$MAIN_PLIST" "NSAppTransportSecurity:NSAllowsArbitraryLoads" "bool" "true"

# Align Helper app bundle IDs under ai.xingyu.v2.desktop so macOS TCC attributes audio capture cleanly
if [[ -d "$STAGED_APP/Contents/Frameworks" ]]; then
  for helper_app in "$STAGED_APP/Contents/Frameworks/"*"Helper"*.app; do
    [[ -d "$helper_app" ]] || continue
    helper_plist="$helper_app/Contents/Info.plist"
    [[ -f "$helper_plist" ]] || continue
    base_name="$(basename "$helper_app" .app)"
    suffix="helper"
    case "$base_name" in
      *"(Renderer)"*) suffix="helper.Renderer" ;;
      *"(GPU)"*)      suffix="helper.GPU" ;;
      *"(Plugin)"*)   suffix="helper.Plugin" ;;
    esac
    plist_set "$helper_plist" "CFBundleIdentifier" "string" "${BUNDLE_ID}.${suffix}"
  done
fi

# Strip extended attributes before code signing
xattr -cr "$STAGED_APP" 2>/dev/null || true

ENTITLEMENTS="$TMP_ROOT/entitlements.plist"
cat > "$ENTITLEMENTS" <<'ENT'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
  <key>com.apple.security.device.audio-input</key>
  <true/>
</dict>
</plist>
ENT

echo "[星语 v2] 正在为原生 Electron 应用包执行 ad-hoc 签名（含 audio-input 权限）..."
codesign --force --deep --sign - --entitlements "$ENTITLEMENTS" "$STAGED_APP"
codesign --verify --deep --strict "$STAGED_APP"

mkdir -p "$(dirname "$APP_PATH")"
rm -rf "$APP_PATH"
mv "$STAGED_APP" "$APP_PATH"
touch "$APP_PATH"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [[ -x "$LSREGISTER" ]]; then
  "$LSREGISTER" -f "$APP_PATH" >/dev/null 2>&1 || true
fi

chmod +x "$V2_DIR/Start-Desktop-Mac.command" "$V2_DIR/Stop-Xingyu-v2-Mac.command" "$V2_DIR/start-xingyu-v2.sh" "$V2_DIR/Update-Mac-Client.command" 2>/dev/null || true
echo "[星语 v2] 已生成原生 Electron 桌面应用：$APP_PATH (v${APP_VERSION}, ${BUNDLE_ID})"
