#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Trazo: estudio de diseño local sobre el CLI oficial de Antigravity.

    python3 server.py            arranca y abre el navegador
    python3 server.py --help     opciones

Solo usa la biblioteca estándar de Python 3.9 o superior.
"""
import argparse
import atexit
import json
import os
import signal
import sys
import threading
import time
import webbrowser
from http.server import ThreadingHTTPServer

if sys.version_info < (3, 8):
    sys.exit("Trazo necesita Python 3.8 o superior.")

from backend import config as C
from backend.agent import Agy
from backend.chrome import Renderer
from backend.runs import RunManager
from backend.store import Store
from backend.web import AppHandler, Context, PreviewHandler, make_handler


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64


def bind_pair(port, preview_port, strict):
    """Reserva dos puertos locales: el de la app y el de la vista previa."""
    last = None
    for offset in range(0, 1 if strict else 40, 2):
        a = port + offset
        b = preview_port + offset if preview_port else a + 1
        first = None
        try:
            first = Server(("127.0.0.1", a), AppHandler)
            second = Server(("127.0.0.1", b), PreviewHandler)
            return first, second
        except OSError as e:
            last = e
            if first is not None:
                first.server_close()
    raise SystemExit("No pude abrir los puertos %d y %d: %s" % (port, preview_port or port + 1, last))


def main():
    ap = argparse.ArgumentParser(description="%s: estudio de diseño local con tu cuenta de Gemini." % C.APP_NAME)
    ap.add_argument("--port", type=int, default=None, help="puerto de la app (por defecto %d)" % C.DEFAULT_PORT)
    ap.add_argument("--preview-port", type=int, default=None, help="puerto de la vista previa (por defecto, el siguiente)")
    ap.add_argument("--no-open", action="store_true", help="no abrir el navegador al arrancar")
    ap.add_argument("--fake-agent", action="store_true", help="agente simulado, para probar la interfaz sin gastar cuota")
    ap.add_argument("--parent-pid", type=int, default=0, help="(app de Mac) salir cuando termine el proceso indicado")
    ap.add_argument("--verbose", action="store_true", help="mostrar cada petición HTTP")
    args = ap.parse_args()

    store = Store()
    agy = Agy(fake=args.fake_agent)
    app_srv, prev_srv = bind_pair(args.port or C.DEFAULT_PORT, args.preview_port, strict=args.port is not None)
    app_port, preview_port = app_srv.server_address[1], prev_srv.server_address[1]
    preview_base = "http://127.0.0.1:%d" % preview_port
    renderer = Renderer(preview_base)
    runs = RunManager(store, agy, renderer, preview_base)
    ctx = Context(store, agy, renderer, runs, app_port, preview_port, verbose=args.verbose)
    app_srv.RequestHandlerClass = make_handler(AppHandler, ctx, app_port)
    prev_srv.RequestHandlerClass = make_handler(PreviewHandler, ctx, preview_port)

    cleaned = threading.Event()

    def cleanup():
        if cleaned.is_set():
            return
        cleaned.set()
        runs.stop_all()
        renderer.stop()

    atexit.register(cleanup)

    def on_signal(signum, frame):
        raise KeyboardInterrupt()

    for sig in (signal.SIGTERM, signal.SIGHUP):
        try:
            signal.signal(sig, on_signal)
        except (ValueError, OSError):
            pass

    if args.parent_pid:
        # Embebido en la app de Mac: si la app desaparece, el motor no debe quedarse huérfano.
        def watch_parent():
            while True:
                time.sleep(1.5)
                try:
                    os.kill(args.parent_pid, 0)
                except ProcessLookupError:
                    cleanup()
                    os._exit(0)
                except OSError:
                    pass

        threading.Thread(target=watch_parent, name="parent-watch", daemon=True).start()

    threading.Thread(target=prev_srv.serve_forever, name="preview", daemon=True).start()
    url = "http://127.0.0.1:%d/" % app_port
    print("")
    print("  %s %s" % (C.APP_NAME, C.VERSION))
    print("  Abre       %s" % url)
    print("  Datos      %s" % C.DATA_DIR)
    if args.fake_agent:
        print("  Agente     simulado (no gasta cuota)")
    elif not agy.installed:
        print("  Agente     no encontré el CLI de Antigravity (agy)")
    else:
        print("  Agente     %s" % agy.bin)
    print("  Chrome     %s" % (renderer.browser.binary or "no encontrado: sin capturas ni comparación"))
    print("  Para salir pulsa Ctrl+C")
    print("")
    # Línea que lee la app de Mac para saber dónde escucha el motor.
    print("TRAZO_READY " + json.dumps({"port": app_port, "preview": preview_port}))
    sys.stdout.flush()
    if not args.no_open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        app_srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        cleanup()
        app_srv.server_close()
        prev_srv.server_close()


if __name__ == "__main__":
    main()
