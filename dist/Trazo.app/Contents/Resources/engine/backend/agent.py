# -*- coding: utf-8 -*-
"""Envoltorio del CLI oficial de Antigravity (`agy`).

Trazo no toca credenciales: la sesión de Google la gestiona el propio CLI
(`agy login`) y cada turno se ejecuta con `agy -p`, restringido a leer y
escribir dentro de la carpeta del proyecto.
"""
import html
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path

from . import config as C

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)")

# Ajustes solo para la sesión (no se guardan en la configuración del CLI):
# el agente no puede ejecutar comandos ni manejar un navegador.
SESSION_SETTINGS = {"permissions": {"deny": ["command(*)", "execute_url(*)"]}}


def find_agy():
    env = os.environ.get("TRAZO_AGY")
    if env and os.access(env, os.X_OK):
        return env
    preferred = os.path.expanduser("~/.local/bin/agy")
    if os.access(preferred, os.X_OK):
        return preferred
    found = shutil.which("agy")
    if found:
        return found
    for cand in ("/usr/local/bin/agy", "/opt/homebrew/bin/agy"):
        if os.access(cand, os.X_OK):
            return cand
    return None


def classify_error(text):
    t = (text or "").lower()
    if "authentication required" in t or "not signed in" in t or "sign in" in t or "unauthenticated" in t:
        return "auth"
    if "quota" in t or "resource_exhausted" in t or "rate limit" in t or "limit reached" in t or "429" in t:
        return "quota"
    if "invalid model" in t:
        return "model"
    return "other"


class Turn:
    """Un turno del agente en modo no interactivo (`agy -p`)."""

    def __init__(self, agy, cwd, prompt, model=None, conversation=None, timeout=C.AGENT_TIMEOUT):
        self.agy = agy
        self.cwd = str(cwd)
        self.prompt = prompt
        self.model = model
        self.conversation = conversation
        self.timeout = timeout
        self.proc = None
        self.stopped = False
        self._stderr = []

    def _args(self):
        args = [
            self.agy.bin, "-p", self.prompt,
            "--output-format", "stream-json",
            "--mode", "accept-edits",
            "--settings", json.dumps(SESSION_SETTINGS),
            "--print-timeout", self.timeout,
        ]
        if self.model:
            args += ["--model", self.model]
        if self.conversation:
            args += ["--conversation", self.conversation]
        return args

    def _pump_stderr(self):
        try:
            for line in self.proc.stderr:
                line = ANSI.sub("", line).strip()
                if line:
                    self._stderr.append(line)
                    del self._stderr[:-30]
        except Exception:
            pass

    def run(self, on_event):
        """Ejecuta el turno. `on_event(evt)` recibe cada evento del CLI. Devuelve el resultado."""
        started = time.time()
        result = None
        conversation = self.conversation
        text = []
        try:
            self.proc = subprocess.Popen(
                self._args(), cwd=self.cwd, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
                start_new_session=True,
            )
        except OSError as e:
            return self._fail("No se pudo iniciar el CLI de Antigravity: %s" % e, conversation, started)
        threading.Thread(target=self._pump_stderr, daemon=True).start()
        try:
            for line in self.proc.stdout:
                line = line.strip()
                if not line or line[0] != "{":
                    continue
                try:
                    evt = json.loads(line)
                except ValueError:
                    continue
                kind = evt.get("event")
                if kind == "init":
                    conversation = evt.get("conversation_id") or conversation
                elif kind == "step_update":
                    su = evt.get("step_update") or {}
                    conversation = su.get("conversation_id") or conversation
                    if su.get("step_type") == "agent_response" and su.get("text_delta"):
                        text.append(su["text_delta"])
                elif kind == "result":
                    result = evt.get("result") or {}
                    conversation = result.get("conversation_id") or conversation
                try:
                    on_event(evt)
                except Exception:
                    pass
        finally:
            try:
                self.proc.wait(timeout=15)
            except Exception:
                self.stop()
        if self.stopped:
            out = self._fail("Detenido", conversation, started)
            out["errorKind"] = "stopped"
            out["response"] = "".join(text).strip()
            return out
        if result is None:
            tail = " ".join(self._stderr[-4:]) or "El CLI terminó sin dar resultado (código %s)" % self.proc.returncode
            return self._fail(tail, conversation, started)
        ok = result.get("status") == "SUCCESS"
        err = result.get("error") if not ok else None
        if not ok and not err:
            err = " ".join(self._stderr[-3:]) or ("El turno terminó con estado %s" % result.get("status"))
        return {
            "ok": ok,
            "status": result.get("status"),
            "response": (result.get("response") or "".join(text)).strip(),
            "error": err,
            "errorKind": classify_error(err) if err else None,
            "conversationId": conversation,
            "usage": result.get("usage") or {},
            "duration": time.time() - started,
        }

    def _fail(self, message, conversation, started):
        return {
            "ok": False, "status": "ERROR", "response": "", "error": message,
            "errorKind": classify_error(message), "conversationId": conversation,
            "usage": {}, "duration": time.time() - started,
        }

    def stop(self):
        self.stopped = True
        proc = self.proc
        if proc is None or proc.poll() is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.terminate()
            except OSError:
                pass
        try:
            proc.wait(timeout=4)
        except Exception:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass


class FakeTurn:
    """Agente simulado para probar la interfaz sin gastar cuota (`--fake-agent`)."""

    def __init__(self, cwd, prompt, conversation=None):
        self.cwd = Path(cwd)
        self.prompt = prompt
        self.conversation = conversation or "fake-" + os.urandom(4).hex()
        self.stopped = False

    def _step(self, on_event, index, tool, path, state):
        on_event({"event": "step_update", "step_update": {
            "conversation_id": self.conversation, "step_index": index, "state": state,
            "step_type": "tool", "tool_name": tool,
            "tool_info": {"name": tool, "parameters": {"Path": str(path)}},
        }})

    def run(self, on_event):
        started = time.time()
        on_event({"event": "init", "conversation_id": self.conversation, "init": {"model": "simulado"}})
        refine = "visual check" in self.prompt
        recreate = "recreate the reference" in self.prompt
        index = self.cwd / C.ENTRY
        steps = [("read_file", self.cwd / C.STUDIO / "reference.png")] if (recreate or refine) else []
        steps.append(("edit_file" if index.exists() else "write_file", index))
        for i, (tool, path) in enumerate(steps):
            if self.stopped:
                break
            self._step(on_event, i + 1, tool, path, "ACTIVE")
            time.sleep(0.5)
            if tool != "read_file":
                self._write(index, recreate or refine, refine)
            self._step(on_event, i + 1, tool, path, "DONE")
        reply = "Ajusté los detalles que no coincidían." if refine else "Listo: preparé una primera versión simulada del diseño."
        for word in reply.split(" "):
            if self.stopped:
                break
            on_event({"event": "step_update", "step_update": {
                "conversation_id": self.conversation, "step_index": 9, "state": "ACTIVE",
                "step_type": "agent_response", "text_delta": word + " ",
            }})
            time.sleep(0.04)
        usage = {"input_tokens": 1200, "output_tokens": 400, "total_tokens": 1600}
        return {
            "ok": not self.stopped, "status": "SUCCESS" if not self.stopped else "CANCELED",
            "response": reply, "error": None if not self.stopped else "Detenido",
            "errorKind": "stopped" if self.stopped else None,
            "conversationId": self.conversation, "usage": usage, "duration": time.time() - started,
        }

    def _write(self, index, recreate, refine):
        m = re.search(r'"""\n(.*?)\n"""', self.prompt, re.S)
        brief = html.escape((m.group(1) if m else "Diseño de prueba").strip()[:240])
        offset = 0 if refine else 6
        stamp = time.strftime("%H:%M:%S")
        if recreate:
            body = (
                '<div class="wrap"><div class="card"><span class="tag">PLAN TALLER</span><h1>Cuaderno Koru</h1>'
                '<p>Notas enlazadas para equipos pequeños.</p><div class="price">19 € <span>/ mes</span></div>'
                '<p>Hasta 7 personas, historial de 90 días.</p><span class="btn">Empezar prueba</span></div>'
                '<div class="side"><div class="row"><i class="dot"></i>Sincronización activa</div>'
                '<div class="row"><i class="dot y"></i>3 borradores pendientes</div>'
                '<div class="row"><i class="dot o"></i>1 conflicto por resolver</div></div></div>'
            )
        else:
            body = (
                '<div class="wrap"><div class="card"><span class="tag">SIMULADO</span><h1>Diseño de prueba</h1>'
                '<p>%s</p><div class="price">%s</div><span class="btn">Acción principal</span></div></div>'
            ) % (brief, stamp)
        index.write_text(
            """<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Diseño de prueba</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif;background:#F2F4F8;color:#101418}
.wrap{width:800px;height:500px;padding:%dpx;display:flex;gap:24px;align-items:flex-start}
.card{background:#fff;border:1px solid #D9DEE7;border-radius:16px;padding:28px;width:340px;box-shadow:0 8px 24px rgba(16,20,24,.08)}
h1{font-size:28px;margin:0 0 6px;letter-spacing:-.02em}.price{font-size:44px;font-weight:800;color:#3B5BFD;margin:14px 0}
.price span{font-size:15px;color:#5B6472;font-weight:500}p{margin:0;color:#5B6472;font-size:15px;line-height:1.5}
.btn{display:inline-block;margin-top:20px;background:#101418;color:#fff;padding:12px 20px;border-radius:999px;font-weight:600;font-size:14px}
.tag{display:inline-block;background:#FFE8A3;color:#6B4E00;font-size:12px;font-weight:700;padding:4px 10px;border-radius:6px;margin-bottom:14px}
.side{flex:1;display:grid;gap:12px}.row{height:56px;border-radius:12px;background:#fff;border:1px solid #D9DEE7;display:flex;align-items:center;padding:0 16px;font-weight:600;font-size:14px;gap:10px}
.dot{width:10px;height:10px;border-radius:50%%;background:#12A150}.dot.o{background:#E5484D}.dot.y{background:#F5A524}
</style></head><body>%s</body></html>
""" % (40 + offset, body),
            encoding="utf-8",
        )

    def stop(self):
        self.stopped = True


class Agy:
    def __init__(self, fake=False):
        self.bin = find_agy()
        self.fake = fake
        self._cache = {}
        self._lock = threading.Lock()
        self._login = None

    @property
    def installed(self):
        return self.fake or bool(self.bin)

    def _run(self, args, timeout=40):
        try:
            p = subprocess.run(
                [self.bin] + args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=timeout, text=True, encoding="utf-8", errors="replace",
            )
            return p.returncode, p.stdout or "", p.stderr or ""
        except subprocess.TimeoutExpired:
            return 124, "", "tiempo agotado"
        except OSError as e:
            return 127, "", str(e)

    def _cached(self, key, ttl, fn, force=False):
        with self._lock:
            hit = self._cache.get(key)
            if hit and not force and time.time() - hit[0] < ttl:
                return hit[1]
        value = fn()
        with self._lock:
            self._cache[key] = (time.time(), value)
        return value

    def invalidate(self, *keys):
        with self._lock:
            for k in keys or list(self._cache):
                self._cache.pop(k, None)

    # ------------------------------------------------------------------ cuenta
    def version(self):
        if self.fake or not self.bin:
            return None

        def fetch():
            code, out, _ = self._run(["--version"], timeout=15)
            return out.strip().split("\n")[0] if code == 0 else None

        return self._cached("version", 3600, fetch)

    def status(self, force=False):
        if self.fake:
            return {"signedIn": True, "account": "modo simulado", "detail": "Agente simulado"}
        if not self.bin:
            return {"signedIn": False, "account": None, "detail": "No encontré el CLI de Antigravity (agy)"}

        def fetch():
            code, out, err = self._run(["login", "--status"], timeout=25)
            text = ANSI.sub("", out or err).strip()
            m = re.search(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", text)
            return {"signedIn": code == 0, "account": m.group(0) if m else None, "detail": text[:300]}

        return self._cached("status", 20, fetch, force)

    def models(self, force=False):
        if self.fake:
            return [{"id": "simulado", "label": "Agente simulado"}]
        if not self.bin:
            return []

        def fetch():
            code, out, _ = self._run(["models"], timeout=45)
            models = []
            for line in out.splitlines():
                line = ANSI.sub("", line).rstrip()
                if "\t" in line:
                    slug, label = line.split("\t", 1)
                    if slug.strip():
                        models.append({"id": slug.strip(), "label": label.strip() or slug.strip()})
            order = {"low": 0, "medium": 1, "high": 2, "xhigh": 3, "max": 4}
            models.sort(key=lambda m: (m["id"].rsplit("-", 1)[0], order.get(m["id"].rsplit("-", 1)[-1], 9)))
            return models

        models = self._cached("models", 900, fetch, force)
        if not models:  # no guardes en caché un fallo
            self.invalidate("models")
        return models

    def default_model(self, models):
        ids = [m["id"] for m in models]
        for suffix in ("-high", "-medium"):
            for i in ids:
                if i.endswith(suffix):
                    return i
        return ids[0] if ids else None

    def usage(self, force=False):
        if self.fake or not self.bin:
            return None

        def fetch():
            code, out, _ = self._run(["usage", "--json"], timeout=30)
            try:
                data = json.loads(out)["command"]["data"]
            except (ValueError, KeyError, TypeError):
                return None
            buckets = []
            for g in data.get("groups") or []:
                for b in g.get("buckets") or []:
                    buckets.append({
                        "group": g.get("name"),
                        "id": b.get("id"),
                        "name": b.get("name"),
                        "window": b.get("window"),
                        "remaining": b.get("remaining_fraction"),
                        "reset": b.get("reset_time"),
                    })
            return {"buckets": buckets, "fetchedAt": time.time()}

        return self._cached("usage", 45, fetch, force)

    # ------------------------------------------------------------ iniciar sesión
    def login_start(self):
        """Lanza `agy login`: el CLI abre el navegador y Google gestiona el acceso."""
        if self.fake or not self.bin:
            return
        with self._lock:
            cur = self._login
            if cur and cur["proc"].poll() is None:
                return
            proc = subprocess.Popen(
                [self.bin, "login"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, encoding="utf-8", errors="replace", bufsize=1,
            )
            self._login = {"proc": proc, "lines": [], "started": time.time()}
            state = self._login

        def pump():
            try:
                for line in proc.stdout:
                    line = ANSI.sub("", line).strip()
                    if line:
                        state["lines"].append(line[:400])
                        del state["lines"][:-20]
            except Exception:
                pass
            self.invalidate("status", "models", "usage")

        threading.Thread(target=pump, daemon=True).start()

    def login_state(self):
        with self._lock:
            cur = self._login
        if not cur:
            return {"running": False, "lines": [], "exit": None}
        code = cur["proc"].poll()
        if code is None and time.time() - cur["started"] > 600:
            try:
                cur["proc"].terminate()
            except OSError:
                pass
        return {"running": code is None, "lines": list(cur["lines"]), "exit": code}

    def logout(self):
        if self.fake or not self.bin:
            return True
        code, _, _ = self._run(["logout"], timeout=30)
        self.invalidate()
        return code == 0

    # -------------------------------------------------------------------- turnos
    def turn(self, cwd, prompt, model=None, conversation=None):
        if self.fake:
            return FakeTurn(cwd, prompt, conversation)
        return Turn(self, cwd, prompt, model, conversation)
