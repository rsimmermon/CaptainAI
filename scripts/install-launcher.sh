#!/bin/sh
set -eu

bundle=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
data_dir=${XDG_DATA_HOME:-"$HOME/.local/share"}
icons="$data_dir/icons/hicolor/512x512/apps"
apps="$data_dir/applications"
mkdir -p "$icons" "$apps"
install -m 644 "$bundle/resources/app/web/icon-512.png" "$icons/captainai.png"

# Desktop entries apply string escaping before parsing the quoted Exec argument.
executable=$(printf '%s' "$bundle/CaptainAI" | sed 's/[%]/%%/g; s/["`$\\]/\\&/g; s/\\/\\\\/g')
cat > "$apps/captainai.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=CaptainAI
Exec="$executable"
Icon=captainai
StartupWMClass=CaptainAI
Categories=Development;
Terminal=false
EOF
