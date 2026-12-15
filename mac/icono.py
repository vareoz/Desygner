#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Convierte mac/icono.svg en mac/AppIcon.icns (el icono de la app).

Usa Chrome sin ventana para dibujar el SVG con fondo transparente y las utilidades
de macOS `sips` e `iconutil` para montar el archivo de icono.
"""
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from backend.chrome import Browser, Page  # noqa: E402


def main():
    work = HERE / ".icono"
    shutil.rmtree(str(work), ignore_errors=True)
    iconset = work / "Trazo.iconset"
    iconset.mkdir(parents=True)
    master = work / "icono-1024.png"

    browser = Browser()
    browser.ensure()
    try:
        with Page(browser, 1024, 1024, 1.0) as page:
            page.call("Emulation.setDefaultBackgroundColorOverride", {"color": {"r": 0, "g": 0, "b": 0, "a": 0}})
            page.goto((HERE / "icono.svg").as_uri(), settle=0.2)
            master.write_bytes(page.screenshot())
    finally:
        browser.stop()

    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            px = size * scale
            name = "icon_%dx%d%s.png" % (size, size, "@2x" if scale == 2 else "")
            subprocess.run(["sips", "-z", str(px), str(px), str(master), "--out", str(iconset / name)],
                           check=True, stdout=subprocess.DEVNULL)
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(HERE / "AppIcon.icns")], check=True)
    shutil.copy(str(master), str(HERE / "icono-1024.png"))
    shutil.rmtree(str(work), ignore_errors=True)
    print("Icono generado: %s" % (HERE / "AppIcon.icns"))


if __name__ == "__main__":
    main()
