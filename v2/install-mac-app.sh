#!/usr/bin/env bash
set -euo pipefail

V2_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_PATH="${1:-$HOME/Applications/星语.app}"
ICON_SRC="$V2_DIR/work/openteam/packages/openteamcli/mobile-web/icon-macos.png"
if [ ! -f "$ICON_SRC" ]; then
  ICON_SRC="$V2_DIR/work/openteam/packages/openteamcli/mobile-web/icon-512.png"
fi

mkdir -p "$(dirname "$APP_PATH")"
rm -rf "$APP_PATH"
mkdir -p "$APP_PATH/Contents/MacOS" "$APP_PATH/Contents/Resources"

if [ -f "$ICON_SRC" ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  TMP_ICONSET="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$TMP_ICONSET"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$ICON_SRC" --out "$TMP_ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "$TMP_ICONSET" -o "$APP_PATH/Contents/Resources/AppIcon.icns" || true
  rm -rf "$(dirname "$TMP_ICONSET")"
fi

cat > "$APP_PATH/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>星语</string>
  <key>CFBundleExecutable</key>
  <string>XingyuLauncher</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>ai.xingyu.v2.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>星语</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>2.1.0</string>
  <key>CFBundleVersion</key>
  <string>210</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>星语需要使用麦克风进行语音转文字输入。</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$APP_PATH/Contents/MacOS/XingyuLauncher" <<LAUNCHER
#!/usr/bin/env bash
set -euo pipefail
export XINGYU_V2_DIR="$V2_DIR"
export XINGYU_FOREGROUND=1
exec "$V2_DIR/Start-Desktop-Mac.command"
LAUNCHER

chmod +x "$APP_PATH/Contents/MacOS/XingyuLauncher" "$V2_DIR/Start-Desktop-Mac.command" "$V2_DIR/Stop-Xingyu-v2-Mac.command" "$V2_DIR/start-xingyu-v2.sh" "$V2_DIR/Update-Mac-Client.command" 2>/dev/null || true
touch "$APP_PATH"
echo "[星语 v2] 已生成带 macOS 圆角图标的桌面应用：$APP_PATH -> $V2_DIR"
