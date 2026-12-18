#!/usr/bin/env bash
# Собирает портативный пакет Voicemod Studio:
#   Voicemod-Studio-Portable-<версия>.zip
#     Voicemod-Studio-Portable/
#       Voicemod-Studio-<версия>-portable.exe
#       VB-CABLE/                       (оригинальный пакет VB-Audio, без изменений)
#       Install-VB-CABLE.cmd
#       README-PORTABLE.txt, LICENSE
#
# Использование: scripts/package-portable.sh <portable.exe> <версия> <папка-вывода>
set -euo pipefail

EXE="${1:?укажите путь к portable .exe}"
VERSION="${2:?укажите версию}"
OUT="${3:?укажите папку вывода}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PACK="$ROOT/vendor/vb-cable/VBCABLE_Driver_Pack46.zip"

# пакет VB-CABLE обязан быть неизменённым — сверяем контрольную сумму
(cd "$ROOT/vendor/vb-cable" && sha256sum -c SHA256SUMS)

NAME="Voicemod-Studio-Portable"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
DIR="$STAGE/$NAME"
mkdir -p "$DIR/VB-CABLE" "$OUT"

cp "$EXE" "$DIR/Voicemod-Studio-${VERSION}-portable.exe"
unzip -q "$PACK" -d "$DIR/VB-CABLE"
cp "$ROOT/portable/Install-VB-CABLE.cmd" "$ROOT/portable/README-PORTABLE.txt" "$ROOT/LICENSE" "$DIR/"
# .cmd и .txt — с переводами строк Windows
sed -i 's/\r$//; s/$/\r/' "$DIR/Install-VB-CABLE.cmd" "$DIR/README-PORTABLE.txt"

ZIP="$(cd "$OUT" && pwd)/${NAME}-${VERSION}.zip"
rm -f "$ZIP"
(cd "$STAGE" && zip -qr -X "$ZIP" "$NAME")
echo "Готово: $ZIP"
unzip -l "$ZIP" | tail -n +1 | head -50
