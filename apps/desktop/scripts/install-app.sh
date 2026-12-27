#!/usr/bin/env bash
# Builds the Saygoru desktop app for this computer and installs it for this user.
#   Linux: ~/.local/share/saygoru/app, added to the app menu. It installs the unpacked build,
#          which (unlike an AppImage) does not need FUSE.
#   macOS: Saygoru.app in /Applications (or ~/Applications when that isn't writable). The
#          build is signed for this Mac only ("ad hoc"), which is all a locally built app needs.
#   scripts/install-app.sh              build (after `pnpm build`) and install
#   scripts/install-app.sh --no-build   install the native build already in out/
#   scripts/install-app.sh --uninstall  remove it (Saygoru itself keeps running)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-}"
BUILDER="$HERE/node_modules/.bin/electron-builder"

install_linux() {
  local data="${XDG_DATA_HOME:-$HOME/.local/share}"
  local app_dir="$data/saygoru"
  local entry="$data/applications/saygoru.desktop"
  local icon="$data/icons/hicolor/512x512/apps/saygoru.png"
  if [[ "$MODE" == "--uninstall" ]]; then
    rm -rf "$app_dir/app" "$entry" "$icon"
    command -v update-desktop-database >/dev/null && update-desktop-database "$data/applications" || true
    echo "Saygoru desktop app removed."
    return
  fi
  [[ "$MODE" == "--no-build" ]] || (cd "$HERE" && "$BUILDER" --linux dir --publish never)
  local build="$HERE/out/linux-unpacked"
  [[ -x "$build/saygoru" ]] || { echo "No build in $build." >&2; exit 1; }

  mkdir -p "$app_dir" "$(dirname "$entry")" "$(dirname "$icon")"
  # Copy beside, then swap, so a running copy is never changed underneath itself.
  rm -rf "$app_dir/app.new" "$app_dir/app.old"
  cp -a "$build" "$app_dir/app.new"
  [[ -d "$app_dir/app" ]] && mv "$app_dir/app" "$app_dir/app.old"
  mv "$app_dir/app.new" "$app_dir/app"
  rm -rf "$app_dir/app.old"
  python3 - "$HERE/assets/icon.png" "$icon" <<'PY' 2>/dev/null || cp "$HERE/assets/icon.png" "$icon"
import sys
from PIL import Image
Image.open(sys.argv[1]).resize((512, 512), Image.LANCZOS).save(sys.argv[2])
PY
  cat >"$entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Saygoru
Comment=Your always-on AI team
Exec="$app_dir/app/saygoru" %U
Icon=saygoru
Terminal=false
Categories=Utility;
StartupWMClass=saygoru
DESKTOP
  command -v update-desktop-database >/dev/null && update-desktop-database "$data/applications" || true
  echo "Saygoru is in your app menu. Installed: $app_dir/app"
}

install_mac() {
  local dest="/Applications"
  [[ -w "$dest" ]] || dest="$HOME/Applications"
  if [[ "$MODE" == "--uninstall" ]]; then
    rm -rf "/Applications/Saygoru.app" "$HOME/Applications/Saygoru.app" 2>/dev/null || true
    echo "Saygoru desktop app removed."
    return
  fi
  local arch build
  staging=""
  case "$(uname -m)" in
    arm64) arch=arm64; build="$HERE/out/mac-arm64/Saygoru.app" ;;
    x86_64) arch=x64; build="$HERE/out/mac/Saygoru.app" ;;
    *) echo "Unsupported Mac architecture" >&2; exit 1 ;;
  esac
  if [[ "$MODE" != "--no-build" ]]; then
    (cd "$HERE" && CSC_IDENTITY_AUTO_DISCOVERY=false "$BUILDER" --mac dir "--$arch" --publish never \
      -c.mac.notarize=false -c.mac.identity=null)
  fi
  [[ -d "$build" && ! -L "$build" ]] || { echo "Missing $arch build at $build" >&2; exit 1; }

  mkdir -p "$dest"
  staging="$(mktemp -d "$dest/.saygoru.XXXXXXXX")"
  trap 'rm -rf -- "$staging"' EXIT
  ditto "$build" "$staging/Saygoru.app"
  codesign --force --deep --sign - "$staging/Saygoru.app"
  codesign --verify --deep --strict "$staging/Saygoru.app"
  # Only replace a verified bundle. Keep the previous copy until the move succeeds.
  trap - EXIT
  if [[ -e "$dest/Saygoru.app" ]]; then
    mv "$dest/Saygoru.app" "$staging/previous.app"
  fi
  if ! mv "$staging/Saygoru.app" "$dest/Saygoru.app"; then
    if [[ -d "$staging/previous.app" ]]; then
      mv "$staging/previous.app" "$dest/Saygoru.app" || echo "Previous version saved in $staging" >&2
    fi
    exit 1
  fi
  rm -rf -- "$staging"
  echo "Saygoru is in $dest. Open it from Launchpad or Spotlight."
}

case "$(uname -s)" in
  Linux) install_linux ;;
  Darwin) install_mac ;;
  *) echo "Build the Windows app with: pnpm --filter @saygoru/desktop pack" >&2; exit 1 ;;
esac
