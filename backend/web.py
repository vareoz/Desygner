# -*- coding: utf-8 -*-
"""Servidores HTTP locales: la app con su API y, en otro puerto, la vista previa.

La vista previa vive en un origen distinto para que el código generado no pueda
llamar a la API del estudio. La API solo acepta peticiones de la propia app.
"""
import base64
import io
import json
import mimetypes
import re
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, quote, unquote, urlsplit

from . import config as C
from .chrome import CDPError
from .runs import Busy
from .store import now, safe_join

for _ext, _type in {
    ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
    ".json": "application/json", ".webp": "image/webp", ".avif": "image/avif", ".woff2": "font/woff2",
    ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".md": "text/markdown",
    ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".wasm": "application/wasm",
}.items():
    mimetypes.add_type(_type, _ext)

TEXT_TYPES = ("text/", "application/json", "image/svg+xml")


class Context:
    def __init__(self, store, agy, renderer, runs, app_port, preview_port, verbose=False):
        self.store = store
        self.agy = agy
        self.renderer = renderer
        self.runs = runs
        self.app_port = app_port
        self.preview_port = preview_port
        self.verbose = verbose


class HttpError(Exception):
    def __init__(self, code, message):
        Exception.__init__(self, message)
        self.code = code
        self.message = message


def content_type(name):
    ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
    if ctype.startswith(TEXT_TYPES) and "charset" not in ctype:
        ctype += "; charset=utf-8"
    return ctype


class Base(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = C.APP_NAME
    sys_version = ""
    ctx = None
    port = 0

    def log_message(self, fmt, *args):
        if self.ctx and self.ctx.verbose:
            BaseHTTPRequestHandler.log_message(self, fmt, *args)

    def host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        return host in ("127.0.0.1:%d" % self.port, "localhost:%d" % self.port, "[::1]:%d" % self.port)

    def send_bytes(self, code, body, ctype, headers=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, code=200):
        self.send_bytes(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def fail(self, code, message):
        self.send_json({"error": message}, code)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > C.MAX_BODY:
            raise HttpError(413, "La petición es demasiado grande")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise HttpError(400, "JSON no válido")
        if not isinstance(data, dict):
            raise HttpError(400, "Se esperaba un objeto JSON")
        return data


# ============================================================================ exportación
LOCAL_RE = re.compile(r"^(?:[a-z][a-z0-9+.\-]*:|//|#)", re.I)


def _local(url):
    url = (url or "").strip()
    return bool(url) and not LOCAL_RE.match(url)


def _data_uri(base, rel):
    rel = re.split(r"[?#]", rel.strip(), 1)[0]
    try:
        p = safe_join(base, unquote(rel))
    except ValueError:
        return None
    if not p.is_file() or p.stat().st_size > 20 * 1024 * 1024:
        return None
    ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
    return "data:%s;base64,%s" % (ctype, base64.b64encode(p.read_bytes()).decode("ascii"))


def _read_local(base, rel):
    rel = re.split(r"[?#]", rel.strip(), 1)[0]
    try:
        p = safe_join(base, unquote(rel))
    except ValueError:
        return None
    if not p.is_file():
        return None
    return p.read_text(encoding="utf-8", errors="replace")


def _inline_css_urls(css, base, css_dir=""):
    def repl(m):
        url = m.group(2)
        if not _local(url) or url.startswith("data:"):
            return m.group(0)
        uri = _data_uri(base, (css_dir + "/" + url) if css_dir else url)
        return "url(%s)" % uri if uri else m.group(0)

    return re.sub(r"url\(\s*(['\"]?)([^'\")]+)\1\s*\)", repl, css)


def standalone_html(base, entry=C.ENTRY):
    """Devuelve el HTML con los recursos locales incrustados: un solo archivo que funciona en cualquier sitio."""
    text = safe_join(base, entry).read_text(encoding="utf-8", errors="replace")

    def link(m):
        tag = m.group(0)
        href = re.search(r"\bhref\s*=\s*([\"'])(.*?)\1", tag, re.I | re.S)
        rel = re.search(r"\brel\s*=\s*([\"'])(.*?)\1", tag, re.I | re.S)
        if not href or not _local(href.group(2)):
            return tag
        kind = (rel.group(2) if rel else "").lower()
        if "stylesheet" in kind:
            css = _read_local(base, href.group(2))
            if css is None:
                return tag
            sub = re.split(r"[?#]", href.group(2), 1)[0]
            css_dir = sub.rsplit("/", 1)[0] if "/" in sub else ""
            return "<style>\n%s\n</style>" % _inline_css_urls(css, base, css_dir).replace("</style", "<\\/style")
        if "icon" in kind:
            uri = _data_uri(base, href.group(2))
            return tag.replace(href.group(0), 'href="%s"' % uri) if uri else tag
        return tag

    text = re.sub(r"<link\b[^>]*>", link, text, flags=re.I)

    def script(m):
        attrs = m.group(1)
        src = re.search(r"\bsrc\s*=\s*([\"'])(.*?)\1", attrs, re.I | re.S)
        if not src or not _local(src.group(2)):
            return m.group(0)
        code = _read_local(base, src.group(2))
        if code is None:
            return m.group(0)
        rest = attrs.replace(src.group(0), "")
        return "<script%s>\n%s\n</script>" % (rest.rstrip(), code.replace("</script", "<\\/script"))

    text = re.sub(r"<script\b([^>]*)>\s*</script>", script, text, flags=re.I)

    def attr(m):
        if not _local(m.group(3)):
            return m.group(0)
        uri = _data_uri(base, m.group(3))
        return "%s%s%s%s" % (m.group(1), m.group(2), uri, m.group(2)) if uri else m.group(0)

    text = re.sub(r"(\b(?:src|poster|data-src|xlink:href)\s*=\s*)([\"'])([^\"']+)\2", attr, text, flags=re.I)
    return _inline_css_urls(text, base)


def zip_project(store, pid):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for rel, p in store.iter_user_files(store.work_dir(pid)):
            if rel.split("/", 1)[0] in C.EXPORT_EXCLUDE:
                continue
            z.write(str(p), rel)
    return buf.getvalue()


def file_slug(name):
    slug = re.sub(r"[^A-Za-z0-9áéíóúüñÁÉÍÓÚÜÑ _-]+", "", name or "").strip().replace(" ", "-")
    return slug[:60] or "diseno"


def attachment(name):
    ascii_name = re.sub(r"[^A-Za-z0-9._-]+", "-", name)
    return {"Content-Disposition": "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (ascii_name, quote(name))}


# ================================================================================== app
def auto_name(text, reference):
    text = re.sub(r"\s+", " ", (text or "").strip())
    if text:
        words = text.split(" ")
        name = " ".join(words[:7])
        if len(name) > 52:
            name = name[:52].rsplit(" ", 1)[0]
        name = name.rstrip(".,;:")
        return name[:1].upper() + name[1:] + ("…" if len(words) > 7 else "")
    if reference:
        base = re.sub(r"\.[A-Za-z0-9]{2,5}$", "", str(reference.get("name") or "")).strip()
        return ("Captura · " + base)[:60] if base else "Captura recreada"
    return "Diseño sin título"


class AppHandler(Base):
    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def do_OPTIONS(self):
        self.fail(403, "No permitido")

    def origin_ok(self, method):
        allowed = ("http://127.0.0.1:%d" % self.port, "http://localhost:%d" % self.port, "http://[::1]:%d" % self.port)
        origin = self.headers.get("Origin")
        if origin and origin.lower() not in allowed:
            return False
        site = self.headers.get("Sec-Fetch-Site")
        if site and site not in ("same-origin", "none"):
            return False
        if method != "GET" and self.headers.get("X-Trazo") != "1":
            return False
        return True

    def dispatch(self, method):
        try:
            if not self.host_ok():
                return self.fail(403, "Host no permitido")
            url = urlsplit(self.path)
            path = unquote(url.path)
            self.query = {k: v[-1] for k, v in parse_qs(url.query).items()}
            if path.startswith("/api/"):
                if not self.origin_ok(method):
                    return self.fail(403, "Origen no permitido")
                for m, rx, fn in ROUTES:
                    if m != method:
                        continue
                    match = rx.fullmatch(path)
                    if match:
                        return fn(self, *match.groups())
                return self.fail(404, "No existe")
            if method != "GET":
                return self.fail(405, "Método no permitido")
            return self.static(path)
        except HttpError as e:
            self.fail(e.code, e.message)
        except KeyError:
            self.fail(404, "No existe")
        except Busy:
            self.fail(409, "Ya hay una tarea en marcha en este proyecto")
        except ValueError as e:
            self.fail(400, str(e) or "Petición no válida")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except CDPError as e:
            self.fail(502, "Chrome no respondió: %s" % e)
        except Exception as e:  # noqa: BLE001
            import traceback

            traceback.print_exc()
            try:
                self.fail(500, "Error interno: %s" % (str(e) or e.__class__.__name__))
            except Exception:
                pass

    def static(self, path):
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        try:
            target = safe_join(C.APP_DIR, rel)
        except ValueError:
            return self.fail(404, "No existe")
        if not target.is_file():
            return self.fail(404, "No existe")
        headers = {}
        if target.name == "index.html":
            pv = self.ctx.preview_port
            headers["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob: http://127.0.0.1:%d http://localhost:%d; "
                "frame-src http://127.0.0.1:%d http://localhost:%d; connect-src 'self'; "
                "object-src 'none'; base-uri 'none'; form-action 'none'" % (pv, pv, pv, pv)
            )
            headers["Referrer-Policy"] = "no-referrer"
        self.send_bytes(200, target.read_bytes(), content_type(target.name), headers)

    # ---------------------------------------------------------------- utilidades
    def project(self, pid):
        if not self.ctx.store.exists(pid):
            raise KeyError(pid)
        return self.ctx.store.load(pid)

    def full(self, proj):
        ctx, pid = self.ctx, proj["id"]
        out = dict(proj)
        out.pop("notes", None)
        out["files"] = ctx.store.list_files(pid)
        run = ctx.runs.get(pid)
        out["run"] = {
            "active": bool(run and run.active),
            "id": run.id if run else None,
            "kind": run.kind if run else None,
        }
        out["hasThumb"] = (ctx.store.project_dir(pid) / "thumb.png").is_file()
        return out

    def start_run(self, pid, kind, payload=None):
        if not self.ctx.agy.installed and kind not in ("touch", "compare"):
            raise HttpError(400, "No encontré el CLI de Antigravity (agy) en este equipo")
        run = self.ctx.runs.start(pid, kind, payload)
        return run


def _parallel(*fns):
    out = [None] * len(fns)

    def call(i, fn):
        try:
            out[i] = fn()
        except Exception:  # noqa: BLE001
            out[i] = None

    threads = [threading.Thread(target=call, args=(i, fn)) for i, fn in enumerate(fns)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return out


# ------------------------------------------------------------------------- estado y cuenta
def api_state(h):
    ctx = h.ctx
    status, models, usage = _parallel(ctx.agy.status, ctx.agy.models, ctx.agy.usage)
    status = status or {"signedIn": False, "account": None, "detail": ""}
    models = models or []
    settings = ctx.store.settings()
    ids = [m["id"] for m in models]
    default_model = settings.get("model") if settings.get("model") in ids else ctx.agy.default_model(models)
    h.send_json({
        "app": {"name": C.APP_NAME, "version": C.VERSION},
        "agy": {"installed": ctx.agy.installed, "version": ctx.agy.version(), "fake": ctx.agy.fake},
        "auth": status,
        "models": models if status["signedIn"] else [],
        "defaultModel": default_model,
        "usage": usage if status["signedIn"] else None,
        "chrome": {"available": ctx.renderer.available},
        "previewPort": ctx.preview_port,
        "templates": [{k: t[k] for k in ("id", "name", "placeholder", "viewport")} for t in C.TEMPLATES],
        "fidelity": C.FIDELITY_LEVELS,
        "settings": settings,
        "target": C.TARGET_DETAIL,
    })


def api_usage(h):
    h.send_json({"usage": h.ctx.agy.usage(force=h.query.get("force") == "1")})


def api_login_start(h):
    if not h.ctx.agy.installed:
        raise HttpError(400, "No encontré el CLI de Antigravity (agy) en este equipo")
    h.ctx.agy.login_start()
    h.send_json({"ok": True})


def api_login_state(h):
    state = h.ctx.agy.login_state()
    h.send_json({"login": state, "auth": h.ctx.agy.status(force=True)})


def api_logout(h):
    ok = h.ctx.agy.logout()
    h.send_json({"ok": ok, "auth": h.ctx.agy.status(force=True)})


def api_settings(h):
    h.send_json({"settings": h.ctx.store.save_settings(h.read_json())})


# ------------------------------------------------------------------------------ proyectos
def api_projects(h):
    ctx = h.ctx
    items = ctx.store.list_projects()
    for it in items:
        it["running"] = ctx.runs.is_active(it["id"])
    h.send_json({"projects": items})


def _valid_model(ctx, model):
    ids = [m["id"] for m in ctx.agy.models()]
    return model if model in ids else ctx.agy.default_model(ctx.agy.models())


def api_project_create(h):
    ctx = h.ctx
    body = h.read_json()
    text = (body.get("text") or "").strip()
    reference = body.get("reference") if isinstance(body.get("reference"), dict) else None
    attachments = body.get("attachments") if isinstance(body.get("attachments"), list) else []
    if not text and not reference and not attachments:
        raise HttpError(400, "Escribe qué quieres diseñar o adjunta una captura")
    if not ctx.agy.installed:
        raise HttpError(400, "No encontré el CLI de Antigravity (agy) en este equipo")
    template = body.get("template") if body.get("template") in C.TEMPLATES_BY_ID else "blank"
    if reference:
        template = "recreate"
    elif template == "recreate":
        template = "blank"
    model = _valid_model(ctx, body.get("model"))
    try:
        passes = max(0, min(6, int(body.get("passes", ctx.store.settings().get("fidelity", 2)))))
    except (TypeError, ValueError):
        passes = 2
    system = body.get("designSystemId") if ctx.store.get_system(body.get("designSystemId")) else None
    proj = ctx.store.create(
        auto_name(text, reference), template, "recreate" if reference else "design", model,
        C.TEMPLATES_BY_ID[template]["viewport"], system, passes,
    )
    ctx.store.save_settings({"model": model, "fidelity": passes} if reference else {"model": model})
    run = h.start_run(proj["id"], "message", {
        "text": text, "attachments": attachments, "reference": reference, "passes": passes,
    })
    out = h.full(proj)
    out["run"] = {"active": True, "id": run.id, "kind": run.kind}
    h.send_json({"project": out}, 201)


def api_project_get(h, pid):
    h.send_json({"project": h.full(h.project(pid))})


def api_project_patch(h, pid):
    ctx = h.ctx
    h.project(pid)
    body = h.read_json()

    def fn(p):
        if isinstance(body.get("name"), str) and body["name"].strip():
            p["name"] = body["name"].strip()[:80]
            p["autoNamed"] = False
        if "model" in body:
            p["model"] = _valid_model(ctx, body.get("model"))
        if "designSystemId" in body:
            p["designSystemId"] = body["designSystemId"] if ctx.store.get_system(body["designSystemId"]) else None
        if "fidelity" in body:
            p["fidelity"] = max(0, min(6, int(body["fidelity"])))
        vp = body.get("viewport")
        if isinstance(vp, dict) and vp.get("width") and vp.get("height"):
            p["viewport"] = {
                "width": max(240, min(3840, int(vp["width"]))),
                "height": max(240, min(4000, int(vp["height"]))),
            }

    h.send_json({"project": h.full(ctx.store.update(pid, fn))})


def api_project_delete(h, pid):
    ctx = h.ctx
    h.project(pid)
    run = ctx.runs.get(pid)
    if run and run.active:
        run.stop()
        run.thread.join(timeout=8)
    ctx.store.delete(pid)
    h.send_json({"ok": True})


def api_project_duplicate(h, pid):
    h.project(pid)
    if h.ctx.runs.is_active(pid):
        raise Busy()
    h.send_json({"project": h.full(h.ctx.store.duplicate(pid))}, 201)


def api_message(h, pid):
    ctx = h.ctx
    h.project(pid)
    body = h.read_json()
    text = (body.get("text") or "").strip()
    attachments = body.get("attachments") if isinstance(body.get("attachments"), list) else []
    reference = body.get("reference") if isinstance(body.get("reference"), dict) else None
    if not text and not attachments and not reference:
        raise HttpError(400, "El mensaje está vacío")
    if ctx.runs.is_active(pid):
        raise Busy()
    if body.get("model"):
        model = _valid_model(ctx, body.get("model"))
        ctx.store.update(pid, lambda p: p.update(model=model))
        ctx.store.save_settings({"model": model})
    payload = {
        "text": text, "attachments": attachments, "reference": reference,
        "selection": body.get("selection") if isinstance(body.get("selection"), dict) else None,
    }
    if reference and body.get("passes") is not None:
        payload["passes"] = max(0, min(6, int(body["passes"])))
    run = h.start_run(pid, "message", payload)
    h.send_json({"runId": run.id}, 202)


def _simple_run(kind, fields=()):
    def handler(h, pid):
        h.project(pid)
        body = h.read_json()
        run = h.start_run(pid, kind, {k: body.get(k) for k in fields})
        h.send_json({"runId": run.id}, 202)

    return handler


def api_stop(h, pid):
    h.project(pid)
    run = h.ctx.runs.get(pid)
    if run and run.active:
        run.stop()
    h.send_json({"ok": True})


def api_events(h, pid):
    """Flujo de eventos (formato SSE) de la ejecución actual del proyecto."""
    h.project(pid)
    run = h.ctx.runs.get(pid)
    wanted = h.query.get("run")
    try:
        seq = max(0, int(h.query.get("from") or 0))
    except ValueError:
        seq = 0
    h.send_response(200)
    h.send_header("Content-Type", "text/event-stream; charset=utf-8")
    h.send_header("Cache-Control", "no-store")
    h.send_header("Connection", "close")
    h.send_header("X-Accel-Buffering", "no")
    h.end_headers()
    h.close_connection = True

    def write(obj, n=None):
        chunk = ("id: %d\n" % n if n is not None else "") + "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"
        h.wfile.write(chunk.encode("utf-8"))

    try:
        if run is None or (wanted and wanted != run.id):
            write({"t": "done", "status": "gone"})
            h.wfile.flush()
            return
        while True:
            with run.cond:
                if len(run.events) <= seq and run.active:
                    run.cond.wait(timeout=15)
                batch = run.events[seq:]
                active = run.active
            if not batch:
                if not active:
                    break
                h.wfile.write(b": ping\n\n")
                h.wfile.flush()
                continue
            for evt in batch:
                seq += 1
                write(evt, seq)
            h.wfile.flush()
            if not active and seq >= len(run.events):
                break
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass


def api_file_get(h, pid):
    h.project(pid)
    rel = h.query.get("path") or C.ENTRY
    try:
        text = h.ctx.store.read_text(pid, rel)
    except (OSError, ValueError):
        raise HttpError(404, "Ese archivo no existe")
    h.send_json({"path": rel, "content": text})


def api_file_put(h, pid):
    ctx = h.ctx
    h.project(pid)
    if ctx.runs.is_active(pid):
        raise Busy()
    rel = h.query.get("path") or C.ENTRY
    body = h.read_json()
    if not isinstance(body.get("content"), str):
        raise HttpError(400, "Falta el contenido")
    ctx.store.write_text(pid, rel, body["content"])
    ver = ctx.store.snapshot(pid, "Edición manual de %s" % rel, "manual")
    if ver:
        ctx.store.update(pid, lambda p: p.setdefault("notes", []).append(
            "The person edited `%s` by hand. Read it again before editing." % rel))
        try:
            ctx.runs.start(pid, "touch")
        except Busy:
            pass
    h.send_json({"version": ver, "project": h.full(ctx.store.load(pid))})


def api_restore(h, pid, n):
    ctx = h.ctx
    h.project(pid)
    if ctx.runs.is_active(pid):
        raise Busy()
    ctx.store.restore(pid, int(n))
    try:
        ctx.runs.start(pid, "touch")
    except Busy:
        pass
    h.send_json({"project": h.full(ctx.store.load(pid))})


def api_thumb(h, pid):
    ctx = h.ctx
    h.project(pid)
    base = ctx.store.project_dir(pid)
    n = h.query.get("version")
    target = (ctx.store.versions_dir(pid) / str(int(n)) / "thumb.png") if n and n.isdigit() else base / "thumb.png"
    if not target.is_file():
        target = base / "thumb.png"
    if not target.is_file():
        return h.fail(404, "Sin miniatura")
    h.send_bytes(200, target.read_bytes(), "image/png")


def api_export(h, pid):
    ctx = h.ctx
    proj = h.project(pid)
    fmt = (h.query.get("format") or "html").lower()
    work = ctx.store.work_dir(pid)
    if not (work / C.ENTRY).is_file():
        raise HttpError(404, "Todavía no hay diseño que exportar")
    slug = file_slug(proj.get("name"))
    if fmt == "html":
        body = standalone_html(work).encode("utf-8")
        return h.send_bytes(200, body, "text/html; charset=utf-8", attachment(slug + ".html"))
    if fmt == "zip":
        return h.send_bytes(200, zip_project(ctx.store, pid), "application/zip", attachment(slug + ".zip"))
    if fmt not in ("png", "pdf"):
        raise HttpError(400, "Formato no disponible")
    if not ctx.renderer.available:
        raise HttpError(400, "Para exportar a %s necesito Google Chrome instalado" % fmt.upper())
    vp = proj.get("viewport") or C.DEFAULT_VIEWPORT
    url = "http://127.0.0.1:%d/p/%s/%s?t=%d" % (ctx.preview_port, pid, C.ENTRY, int(time.time() * 1000))
    if fmt == "png":
        cap = ctx.renderer.capture(url, vp["width"], vp["height"], 2.0, full=True, mobile=vp["width"] <= 500)
        return h.send_bytes(200, cap["png"], "image/png", attachment(slug + ".png"))
    return h.send_bytes(200, ctx.renderer.pdf(url, vp["width"], vp["height"]), "application/pdf", attachment(slug + ".pdf"))


# --------------------------------------------------------------------- sistemas de diseño
def api_systems(h):
    h.send_json({"systems": h.ctx.store.list_systems()})


def api_system_create(h):
    body = h.read_json()
    if not (body.get("content") or "").strip():
        raise HttpError(400, "El sistema de diseño está vacío")
    h.send_json({"system": h.ctx.store.save_system(None, body.get("name"), body.get("content"))}, 201)


def api_system_put(h, sid):
    if not h.ctx.store.get_system(sid):
        raise KeyError(sid)
    body = h.read_json()
    h.send_json({"system": h.ctx.store.save_system(sid, body.get("name"), body.get("content"))})


def api_system_delete(h, sid):
    h.ctx.store.delete_system(sid)
    h.send_json({"ok": True})


PID = r"([a-z][a-z0-9]{6,20})"
ROUTES = [(m, re.compile(rx), fn) for m, rx, fn in [
    ("GET", r"/api/state", api_state),
    ("GET", r"/api/usage", api_usage),
    ("POST", r"/api/auth/login", api_login_start),
    ("GET", r"/api/auth/login", api_login_state),
    ("POST", r"/api/auth/logout", api_logout),
    ("PATCH", r"/api/settings", api_settings),
    ("GET", r"/api/projects", api_projects),
    ("POST", r"/api/projects", api_project_create),
    ("GET", r"/api/projects/%s" % PID, api_project_get),
    ("PATCH", r"/api/projects/%s" % PID, api_project_patch),
    ("DELETE", r"/api/projects/%s" % PID, api_project_delete),
    ("POST", r"/api/projects/%s/duplicate" % PID, api_project_duplicate),
    ("POST", r"/api/projects/%s/messages" % PID, api_message),
    ("POST", r"/api/projects/%s/stop" % PID, api_stop),
    ("POST", r"/api/projects/%s/refine" % PID, _simple_run("refine", ("passes",))),
    ("POST", r"/api/projects/%s/review" % PID, _simple_run("review")),
    ("POST", r"/api/projects/%s/compare" % PID, _simple_run("compare")),
    ("POST", r"/api/projects/%s/system" % PID, _simple_run("system", ("name",))),
    ("GET", r"/api/projects/%s/events" % PID, api_events),
    ("GET", r"/api/projects/%s/file" % PID, api_file_get),
    ("PUT", r"/api/projects/%s/file" % PID, api_file_put),
    ("POST", r"/api/projects/%s/versions/(\d+)/restore" % PID, api_restore),
    ("GET", r"/api/projects/%s/thumb" % PID, api_thumb),
    ("GET", r"/api/projects/%s/export" % PID, api_export),
    ("GET", r"/api/systems", api_systems),
    ("POST", r"/api/systems", api_system_create),
    ("PUT", r"/api/systems/%s" % PID, api_system_put),
    ("DELETE", r"/api/systems/%s" % PID, api_system_delete),
]]


# =========================================================================== vista previa
EMPTY_PAGE = """<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Sin diseño todavía</title>
<style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#f5f6f8;color:#6b7483;
font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}@media(prefers-color-scheme:dark){body{background:#14171d;color:#8b94a3}}
p{max-width:28ch;text-align:center}</style></head><body><p>El diseño aparecerá aquí en cuanto el agente lo escriba.</p></body></html>"""

BRIDGE_TAG = '<script src="/__trazo/bridge.js"></script>'


def inject_bridge(html_bytes):
    text = html_bytes.decode("utf-8", errors="replace")
    idx = text.lower().rfind("</body>")
    if idx == -1:
        return (text + "\n" + BRIDGE_TAG).encode("utf-8")
    return (text[:idx] + BRIDGE_TAG + "\n" + text[idx:]).encode("utf-8")


class PreviewHandler(Base):
    def do_GET(self):
        self.serve()

    def do_HEAD(self):
        self.serve()

    def serve(self):
        try:
            if not self.host_ok():
                return self.send_bytes(403, b"Host no permitido", "text/plain; charset=utf-8")
            url = urlsplit(self.path)
            path = unquote(url.path)
            query = parse_qs(url.query)
            store = self.ctx.store
            if path.startswith("/__trazo/"):
                target = safe_join(C.TOOLS_DIR, path[len("/__trazo/"):])
                if not target.is_file():
                    return self.send_bytes(404, b"No existe", "text/plain; charset=utf-8")
                return self.send_bytes(200, target.read_bytes(), content_type(target.name))
            m = re.fullmatch(r"/p/([a-z][a-z0-9]{6,20})(?:/(.*))?", path)
            v = re.fullmatch(r"/v/([a-z][a-z0-9]{6,20})/(\d+)(?:/(.*))?", path)
            if m:
                base, rel = store.work_dir(m.group(1)), m.group(2)
            elif v:
                base, rel = store.version_files(v.group(1), v.group(2)), v.group(3)
            else:
                return self.send_bytes(404, b"No existe", "text/plain; charset=utf-8")
            rel = rel or C.ENTRY
            if rel.endswith("/"):
                rel += C.ENTRY
            target = safe_join(base, rel)
            if target.is_dir():
                target = target / C.ENTRY
            framed = self.headers.get("Sec-Fetch-Dest") == "iframe" or "__studio" in query
            if not target.is_file():
                if target.name == C.ENTRY:
                    body = EMPTY_PAGE.encode("utf-8")
                    return self.send_bytes(200, inject_bridge(body) if framed else body, "text/html; charset=utf-8")
                return self.send_bytes(404, b"No existe", "text/plain; charset=utf-8")
            body = target.read_bytes()
            ctype = content_type(target.name)
            if framed and ctype.startswith("text/html"):
                body = inject_bridge(body)
            self.send_bytes(200, body, ctype)
        except (ValueError, KeyError):
            try:
                self.send_bytes(404, b"No existe", "text/plain; charset=utf-8")
            except Exception:
                pass
        except (BrokenPipeError, ConnectionResetError):
            pass


def make_handler(base_cls, ctx, port):
    return type(base_cls.__name__ + "Bound", (base_cls,), {"ctx": ctx, "port": port})
