# -*- coding: utf-8 -*-
"""Chrome sin ventana, controlado con el protocolo DevTools usando solo la biblioteca estándar.

Se usa para tres cosas: capturar el diseño tal como se ve, exportarlo a PDF y
procesar imágenes (paleta, rejilla, recortes y comparación) en una página auxiliar.
"""
import base64
import json
import os
import queue
import shutil
import socket
import struct
import subprocess
import threading
import time
from pathlib import Path

from . import config as C


class CDPError(Exception):
    pass


class ScriptError(CDPError):
    """El script de la página lanzó una excepción (no es un fallo de Chrome)."""


CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
]
PATH_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]


def find_chrome():
    env = os.environ.get("TRAZO_CHROME")
    if env and os.access(env, os.X_OK):
        return env
    for cand in CANDIDATES:
        p = os.path.expanduser(cand)
        if os.access(p, os.X_OK):
            return p
    for name in PATH_NAMES:
        p = shutil.which(name)
        if p:
            return p
    return None


def _mask(data, key):
    n = len(data)
    if not n:
        return b""
    k = (key * (n // 4 + 1))[:n]
    return (int.from_bytes(data, "big") ^ int.from_bytes(k, "big")).to_bytes(n, "big")


class WebSocket:
    """Cliente WebSocket mínimo (RFC 6455): mensajes de texto, sin extensiones."""

    def __init__(self, host, port, path, timeout=10.0):
        self.closed = False
        self.sock = socket.create_connection((host, port), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            "GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n"
        ) % (path, host, port, key)
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise CDPError("Chrome cerró la conexión durante el saludo")
            buf += chunk
            if len(buf) > 65536:
                raise CDPError("Respuesta de saludo demasiado larga")
        head, rest = buf.split(b"\r\n\r\n", 1)
        status = head.split(b"\r\n", 1)[0]
        if b" 101" not in status:
            raise CDPError("Chrome rechazó la conexión: %s" % status.decode("latin-1"))
        self._buf = bytearray(rest)
        self.sock.settimeout(None)
        self._wlock = threading.Lock()

    def _read(self, n):
        while len(self._buf) < n:
            chunk = self.sock.recv(max(65536, n - len(self._buf)))
            if not chunk:
                raise ConnectionError("socket cerrado")
            self._buf += chunk
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _frame(self, opcode, payload):
        n = len(payload)
        head = bytearray([0x80 | opcode])
        if n < 126:
            head.append(0x80 | n)
        elif n < 65536:
            head.append(0x80 | 126)
            head += struct.pack(">H", n)
        else:
            head.append(0x80 | 127)
            head += struct.pack(">Q", n)
        key = os.urandom(4)
        with self._wlock:
            self.sock.sendall(bytes(head) + key + _mask(payload, key))

    def send(self, text):
        self._frame(0x1, text.encode("utf-8"))

    def recv(self):
        """Devuelve el siguiente mensaje completo o None si se cerró."""
        parts = []
        while True:
            b1, b2 = self._read(2)
            fin, op, n = b1 & 0x80, b1 & 0x0F, b2 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            key = self._read(4) if b2 & 0x80 else None
            payload = self._read(n) if n else b""
            if key:
                payload = _mask(payload, key)
            if op == 0x8:
                return None
            if op == 0x9:
                self._frame(0xA, payload)
                continue
            if op == 0xA:
                continue
            parts.append(payload)
            if fin:
                return b"".join(parts).decode("utf-8", "replace")

    def close(self):
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def _pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


class Browser:
    def __init__(self, binary=None):
        self.binary = binary or find_chrome()
        self.profile = C.CACHE_DIR / ("chrome-%d" % os.getpid())
        self.proc = None
        self.ws = None
        self.version = None
        self._id = 0
        self._pending = {}
        self._listeners = {}
        self._lock = threading.Lock()
        self._start_lock = threading.Lock()

    @property
    def available(self):
        return bool(self.binary)

    def alive(self):
        return (
            self.proc is not None
            and self.proc.poll() is None
            and self.ws is not None
            and not self.ws.closed
        )

    def ensure(self):
        with self._start_lock:
            if self.alive():
                return
            self._shutdown()
            self._start()

    def _clean_stale_profiles(self):
        try:
            for d in C.CACHE_DIR.glob("chrome-*"):
                pid = d.name.split("-", 1)[1]
                if pid.isdigit() and int(pid) != os.getpid() and not _pid_alive(int(pid)):
                    shutil.rmtree(str(d), ignore_errors=True)
        except OSError:
            pass

    def _start(self):
        if not self.binary:
            raise CDPError("No encontré Google Chrome en este equipo")
        C.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        self._clean_stale_profiles()
        shutil.rmtree(str(self.profile), ignore_errors=True)
        self.profile.mkdir(parents=True, exist_ok=True)
        port_file = self.profile / "DevToolsActivePort"
        args = [
            self.binary,
            "--headless=new",
            "--remote-debugging-port=0",
            "--user-data-dir=%s" % self.profile,
            "--no-first-run",
            "--no-default-browser-check",
            "--hide-scrollbars",
            "--mute-audio",
            "--disable-extensions",
            "--disable-sync",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-default-apps",
            "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
            "--force-color-profile=srgb",
            "--password-store=basic",
            "--use-mock-keychain",
            "--window-size=1280,800",
            "about:blank",
        ]
        self.proc = subprocess.Popen(
            args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        deadline = time.time() + 25
        port = path = None
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise CDPError("Chrome terminó al arrancar (código %s)" % self.proc.returncode)
            try:
                lines = port_file.read_text().strip().split("\n")
                if len(lines) >= 2 and lines[0].strip().isdigit():
                    port, path = int(lines[0].strip()), lines[1].strip()
                    break
            except OSError:
                pass
            time.sleep(0.05)
        if port is None:
            self._shutdown()
            raise CDPError("Chrome no abrió el puerto de depuración")
        self.ws = WebSocket("127.0.0.1", port, path)
        threading.Thread(target=self._read_loop, args=(self.ws,), daemon=True).start()
        self.version = self.call("Browser.getVersion").get("product")

    def _read_loop(self, ws):
        try:
            while True:
                raw = ws.recv()
                if raw is None:
                    break
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if "id" in msg:
                    with self._lock:
                        slot = self._pending.get(msg["id"])
                    if slot:
                        slot[1] = msg
                        slot[0].set()
                else:
                    with self._lock:
                        q = self._listeners.get(msg.get("sessionId"))
                    if q is not None:
                        q.put(msg)
        except Exception:
            pass
        finally:
            ws.closed = True
            with self._lock:
                slots = list(self._pending.values())
            for slot in slots:
                if slot[1] is None:
                    slot[1] = {"error": {"message": "Chrome se desconectó"}}
                slot[0].set()

    def call(self, method, params=None, session=None, timeout=30.0):
        ws = self.ws
        if ws is None or ws.closed:
            raise CDPError("Chrome no está conectado")
        with self._lock:
            self._id += 1
            mid = self._id
            slot = [threading.Event(), None]
            self._pending[mid] = slot
        msg = {"id": mid, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        try:
            ws.send(json.dumps(msg))
        except OSError as e:
            with self._lock:
                self._pending.pop(mid, None)
            raise CDPError("No se pudo hablar con Chrome: %s" % e)
        ok = slot[0].wait(timeout)
        with self._lock:
            self._pending.pop(mid, None)
        if not ok:
            raise CDPError("Chrome tardó demasiado en responder a %s" % method)
        res = slot[1] or {}
        if "error" in res:
            raise CDPError(res["error"].get("message") or "Error de Chrome")
        return res.get("result") or {}

    def listen(self, session):
        q = queue.Queue()
        with self._lock:
            self._listeners[session] = q
        return q

    def unlisten(self, session):
        with self._lock:
            self._listeners.pop(session, None)

    def _shutdown(self):
        ws, proc = self.ws, self.proc
        self.ws = self.proc = None
        if ws is not None:
            ws.close()
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=4)
            except Exception:
                try:
                    proc.kill()
                except OSError:
                    pass
        shutil.rmtree(str(self.profile), ignore_errors=True)

    def stop(self):
        with self._start_lock:
            self._shutdown()


SETTLE_JS = """
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, sleep(4000)]); } catch (e) {}
  const pending = Array.from(document.images).filter((i) => !i.complete);
  if (pending.length) {
    await Promise.race([
      Promise.all(pending.map((i) => new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r); }))),
      sleep(5000),
    ]);
  }
  await sleep(%d);
  const de = document.documentElement, b = document.body;
  return {
    width: Math.max(de.scrollWidth, b ? b.scrollWidth : 0),
    height: Math.max(de.scrollHeight, b ? b.scrollHeight : 0),
    title: document.title || '',
    hasPageRule: (() => {
      try {
        return Array.from(document.styleSheets).some((s) => {
          try { return Array.from(s.cssRules).some((r) => r.type === 8); } catch (e) { return false; }
        });
      } catch (e) { return false; }
    })(),
    broken: Array.from(document.images).filter((i) => i.complete && !i.naturalWidth).map((i) => i.getAttribute('src')).slice(0, 10),
  };
})()
"""


class Page:
    """Una pestaña temporal con tamaño de pantalla emulado."""

    def __init__(self, browser, width, height, dpr=1.0, mobile=False):
        self.b = browser
        self.errors = []
        self.target = browser.call("Target.createTarget", {"url": "about:blank"})["targetId"]
        try:
            self.session = browser.call(
                "Target.attachToTarget", {"targetId": self.target, "flatten": True}
            )["sessionId"]
            self.events = browser.listen(self.session)
            self.call("Page.enable")
            self.call("Runtime.enable")
            self.call(
                "Emulation.setDeviceMetricsOverride",
                {
                    "width": int(width),
                    "height": int(height),
                    "deviceScaleFactor": float(dpr),
                    "mobile": bool(mobile),
                },
            )
        except Exception:
            self.close()
            raise

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def call(self, method, params=None, timeout=30.0):
        return self.b.call(method, params, session=self.session, timeout=timeout)

    def _note(self, msg):
        method = msg.get("method")
        params = msg.get("params") or {}
        if method == "Runtime.exceptionThrown":
            d = params.get("exceptionDetails") or {}
            text = (d.get("exception") or {}).get("description") or d.get("text") or ""
            if text:
                self.errors.append(text.split("\n")[0][:300])
        elif method == "Runtime.consoleAPICalled" and params.get("type") == "error":
            bits = []
            for a in params.get("args") or []:
                bits.append(str(a.get("value") if "value" in a else a.get("description") or ""))
            text = " ".join(bits).strip()
            if text:
                self.errors.append(text[:300])

    def wait_event(self, name, timeout):
        deadline = time.time() + timeout
        while True:
            left = deadline - time.time()
            if left <= 0:
                return False
            try:
                msg = self.events.get(timeout=left)
            except queue.Empty:
                return False
            self._note(msg)
            if msg.get("method") == name:
                return True

    def drain(self):
        while True:
            try:
                self._note(self.events.get_nowait())
            except queue.Empty:
                return

    def speed_up_animations(self):
        try:
            self.call("Animation.enable")
            self.call("Animation.setPlaybackRate", {"playbackRate": 30})
        except CDPError:
            pass

    def goto(self, url, timeout=25.0, settle=0.35):
        self.speed_up_animations()
        self.call("Page.navigate", {"url": url})
        loaded = self.wait_event("Page.loadEventFired", timeout)
        self.speed_up_animations()
        info = self.evaluate(SETTLE_JS % int(settle * 1000), timeout=25.0) or {}
        self.drain()
        info["loaded"] = loaded
        return info

    def evaluate(self, expression, timeout=30.0):
        r = self.call(
            "Runtime.evaluate",
            {"expression": expression, "awaitPromise": True, "returnByValue": True},
            timeout=timeout,
        )
        if r.get("exceptionDetails"):
            d = r["exceptionDetails"]
            raise ScriptError((d.get("exception") or {}).get("description") or d.get("text") or "Error de script")
        return (r.get("result") or {}).get("value")

    def screenshot(self, clip=None):
        params = {"format": "png", "fromSurface": True}
        if clip:
            params["captureBeyondViewport"] = True
            params["clip"] = {"x": 0, "y": 0, "width": clip[0], "height": clip[1], "scale": 1}
        r = self.call("Page.captureScreenshot", params, timeout=60.0)
        return base64.b64decode(r["data"])

    def close(self):
        try:
            self.b.unlisten(getattr(self, "session", None))
            self.b.call("Target.closeTarget", {"targetId": self.target}, timeout=5.0)
        except Exception:
            pass


class Renderer:
    """Operaciones de alto nivel. Una a la vez: Chrome sin ventana no las paraleliza bien."""

    def __init__(self, preview_base):
        self.preview_base = preview_base.rstrip("/")
        self.browser = Browser()
        self.lock = threading.Lock()

    @property
    def available(self):
        return self.browser.available

    def _with_retry(self, fn):
        with self.lock:
            last = None
            for attempt in range(2):
                try:
                    self.browser.ensure()
                    return fn()
                except ScriptError:
                    raise
                except (CDPError, ConnectionError, OSError) as e:
                    last = e
                    self.browser.stop()
            raise CDPError(str(last))

    def capture(self, url, width, height, dpr=1.0, full=False, clip_height=None, mobile=False):
        """Captura una página. Devuelve dict con `png` (bytes) y medidas del documento."""

        def run():
            with Page(self.browser, width, height, dpr, mobile) as page:
                info = page.goto(url)
                clip = None
                if clip_height:
                    clip = (int(width), int(clip_height))
                elif full:
                    h = max(int(height), min(int(info.get("height") or height), C.MAX_PAGE_HEIGHT))
                    clip = (int(width), h)
                png = page.screenshot(clip)
                page.drain()
                info["png"] = png
                info["errors"] = page.errors[:8]
                return info

        return self._with_retry(run)

    def pdf(self, url, width, height):
        def run():
            with Page(self.browser, width, height, 1.0) as page:
                info = page.goto(url)
                params = {"printBackground": True, "preferCSSPageSize": True}
                if not info.get("hasPageRule"):
                    # Sin tamaño de página propio: una sola página con la forma del diseño.
                    page.call("Emulation.setEmulatedMedia", {"media": "screen"})
                    doc_h = max(int(height), min(int(info.get("height") or height), 19000))
                    params.update(
                        {
                            "paperWidth": width / 96.0,
                            "paperHeight": doc_h / 96.0,
                            "marginTop": 0,
                            "marginBottom": 0,
                            "marginLeft": 0,
                            "marginRight": 0,
                        }
                    )
                r = page.call("Page.printToPDF", params, timeout=90.0)
                return base64.b64decode(r["data"])

        return self._with_retry(run)

    def tool(self, fn, *args, **kw):
        """Ejecuta `T.<fn>(...args)` en la página de herramientas de imagen."""
        timeout = kw.get("timeout", 120.0)
        expr = "T.%s(%s)" % (fn, ", ".join(json.dumps(a) for a in args))

        def run():
            with Page(self.browser, 800, 600, 1.0) as page:
                page.goto(self.preview_base + "/__trazo/tools.html", settle=0.0)
                return page.evaluate(expr, timeout=timeout)

        return self._with_retry(run)

    def stop(self):
        self.browser.stop()


def data_url_bytes(data_url):
    """Convierte una data URL en bytes."""
    if not data_url or "," not in data_url:
        raise ValueError("Imagen no válida")
    head, body = data_url.split(",", 1)
    if ";base64" in head:
        return base64.b64decode(body)
    from urllib.parse import unquote_to_bytes

    return unquote_to_bytes(body)
