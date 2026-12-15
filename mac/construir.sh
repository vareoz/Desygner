#!/bin/bash
# Genera la app de Mac: dist/Trazo.app y el instalador dist/Trazo.dmg.
#
#   ./mac/construir.sh
#
# Necesita las herramientas de línea de comandos de Apple (swiftc), que ya traen Python 3.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
OUT="$ROOT/dist"
APP="$OUT/Trazo.app"
ARCH="$(uname -m)"
VERSION="$(/usr/bin/python3 -c 'import sys; sys.path.insert(0, "."); from backend import config; print(config.VERSION)')"
# Carpeta donde la app guardará los proyectos: por defecto, data/ junto a este código.
DATA="${TRAZO_DATA_DIR:-$ROOT/data}"

echo "→ Compilando la app nativa ($ARCH, versión $VERSION)…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/engine"
swiftc -O -swift-version 5 -target "$ARCH-apple-macos12.0" \
  -framework Cocoa -framework WebKit \
  "$ROOT/mac/main.swift" -o "$APP/Contents/MacOS/Trazo"

echo "→ Copiando el motor y la interfaz…"
cp "$ROOT/server.py" "$APP/Contents/Resources/engine/"
rsync -a --exclude '__pycache__' --exclude '.DS_Store' \
  "$ROOT/backend" "$ROOT/app" "$ROOT/tools" "$APP/Contents/Resources/engine/"

echo "→ Icono…"
if [ ! -f "$ROOT/mac/AppIcon.icns" ] || [ "$ROOT/mac/icono.svg" -nt "$ROOT/mac/AppIcon.icns" ]; then
  /usr/bin/python3 "$ROOT/mac/icono.py"
fi
cp "$ROOT/mac/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"

sed "s/__VERSION__/$VERSION/g" "$ROOT/mac/Info.plist" > "$APP/Contents/Info.plist"
plutil -replace TrazoDataDirectory -string "$DATA" "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" > /dev/null

echo "→ Firmando la app (firma local, sin cuenta de desarrollador)…"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

echo "→ Creando el instalador…"
STAGE="$OUT/.instalador"
rm -rf "$STAGE" "$OUT/Trazo.dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Aplicaciones"
hdiutil create -volname "Trazo" -srcfolder "$STAGE" -ov -format UDZO "$OUT/Trazo.dmg" > /dev/null
rm -rf "$STAGE"

echo ""
echo "Listo:"
echo "  App          $APP"
echo "  Instalador   $OUT/Trazo.dmg"
echo "  Proyectos    $DATA"
