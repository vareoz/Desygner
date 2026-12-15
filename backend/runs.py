# -*- coding: utf-8 -*-
"""Orquestación de una ejecución: turnos del agente, capturas, comparación y versiones.

Cada ejecución publica eventos (texto en directo, herramientas, versiones, puntuación)
que la interfaz recibe por un flujo HTTP.
"""
import hashlib
import json
import math
import os
import re
import shutil
import struct
import threading
import time
import traceback
from pathlib import Path

from . import config as C
from . import prompts
from .chrome import CDPError, data_url_bytes
from .store import atomic_write, clean_name, new_id, now

READ_TOOLS = {
    "read_file", "view_file", "list_dir", "find_by_name", "grep_search", "search_web",
    "read_url", "read_url_content", "read_resource", "list_resources",
}
RESPONSIVE_TEMPLATES = {"blank", "landing", "palette"}


class Busy(Exception):
    pass


class Stop(Exception):
    pass


def png_ppm(data):
    """Píxeles por metro declarados en un PNG (bloque pHYs), o None."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos = 8
    while pos + 8 <= len(data):
        length, ctype = struct.unpack(">I4s", data[pos:pos + 8])
        if ctype == b"pHYs" and length >= 9:
            xppm, _, unit = struct.unpack(">IIB", data[pos + 8:pos + 17])
            return xppm if unit == 1 else None
        if ctype in (b"IDAT", b"IEND"):
            return None
        pos += 12 + length
    return None


def guess_dpr(data, pw, ph):
    """Estima a qué escala se capturó una imagen (1x, 2x, 3x)."""
    ppm = png_ppm(data)
    portrait = ph > pw * 1.25
    if ppm:
        if 5400 <= ppm <= 5900:
            return 2  # 144 ppp: captura Retina de macOS
        if 8200 <= ppm <= 8800:
            return 3
        if 2700 <= ppm <= 2950 and not portrait:
            return 1  # 72 ppp en horizontal: pantalla sin Retina
    if portrait:
        if pw >= 1080:
            return 3
        if pw >= 640:
            return 2
        return 1
    return 2 if pw > 1920 else 1


class Run:
    def __init__(self, mgr, pid, kind, payload):
        self.id = new_id("r")
        self.mgr = mgr
        self.store = mgr.store
        self.agy = mgr.agy
        self.renderer = mgr.renderer
        self.preview = mgr.preview_base
        self.pid = pid
        self.kind = kind
        self.payload = payload or {}
        self.events = []
        self.cond = threading.Condition()
        self.active = True
        self.cancelled = False
        self.turn = None
        self.work = self.store.work_dir(pid)
        self.studio = self.store.studio_dir(pid)
        self.thread = threading.Thread(target=self._main, name="run-" + pid, daemon=True)

    # ------------------------------------------------------------------ eventos
    def emit(self, t, **data):
        evt = dict(data)
        evt["t"] = t
        with self.cond:
            self.events.append(evt)
            self.cond.notify_all()

    def phase(self, key, label, **extra):
        self.emit("phase", phase=key, label=label, **extra)

    def check(self):
        if self.cancelled:
            raise Stop()

    def stop(self):
        self.cancelled = True
        turn = self.turn
        if turn is not None:
            turn.stop()

    def _main(self):
        status = "ok"
        try:
            getattr(self, "_do_" + self.kind)()
            if self.cancelled:
                status = "stopped"
        except Stop:
            status = "stopped"
        except Exception as e:  # noqa: BLE001 — cualquier fallo debe llegar a la interfaz
            status = "error"
            traceback.print_exc()
            self.emit("error", message=str(e) or e.__class__.__name__)
        finally:
            with self.cond:
                self.events.append({"t": "done", "status": status})
                self.active = False
                self.cond.notify_all()
            self.mgr.finished(self)

    # --------------------------------------------------------------- utilidades
    def _url(self, rel):
        return "%s/p/%s/%s?t=%d" % (self.preview, self.pid, rel, int(time.time() * 1000))

    def _studio_url(self, name):
        return self._url(C.STUDIO + "/" + name)

    def _has_index(self):
        return (self.work / C.ENTRY).is_file()

    def _take_notes(self):
        """Devuelve y vacía los avisos pendientes para el agente."""
        taken = []

        def fn(p):
            taken.extend(p.get("notes") or [])
            p["notes"] = []

        self.store.update(self.pid, fn)
        return taken

    def _write_rules(self, with_system=True):
        proj = self.store.load(self.pid)
        system = self.store.get_system(proj.get("designSystemId")) if with_system else None
        self.work.mkdir(parents=True, exist_ok=True)
        atomic_write(self.work / C.RULES_FILE, prompts.agents_md(proj, system).encode("utf-8"))
        sys_file = self.work / C.SYSTEM_FILE
        if system and (system.get("content") or "").strip():
            atomic_write(sys_file, system["content"].encode("utf-8"))
        elif sys_file.exists():
            sys_file.unlink()

    def _save_attachments(self, items):
        out = []
        assets = self.work / "assets"
        for it in items or []:
            try:
                data = data_url_bytes(it.get("dataUrl") or "")
            except Exception:
                continue
            if not data or len(data) > C.MAX_IMAGE:
                continue
            name = clean_name(it.get("name") or "imagen.png", "imagen")
            if "." not in name:
                name += ".png"
            stem, ext = os.path.splitext(name)
            target, k = assets / name, 2
            while target.exists():
                target = assets / ("%s-%d%s" % (stem, k, ext))
                k += 1
            atomic_write(target, data)
            out.append({
                "name": target.name,
                "path": "assets/" + target.name,
                "width": int(it.get("width") or 0),
                "height": int(it.get("height") or 0),
            })
        return out

    # ------------------------------------------------------------- referencia
    def _prepare_reference(self, upload):
        if not self.renderer.available:
            raise RuntimeError("Para recrear capturas necesito Google Chrome instalado en este equipo.")
        data = data_url_bytes(upload.get("dataUrl") or "")
        if not data:
            raise RuntimeError("La captura está vacía.")
        if len(data) > C.MAX_IMAGE:
            raise RuntimeError("La captura pesa demasiado (máximo %d MB)." % (C.MAX_IMAGE // (1024 * 1024)))
        self.studio.mkdir(parents=True, exist_ok=True)
        for old in self.studio.iterdir():
            if old.is_file():
                old.unlink()
        ext = os.path.splitext(clean_name(upload.get("name") or "captura.png"))[1] or ".png"
        original = self.studio / ("original" + ext)
        atomic_write(original, data)
        norm = self.renderer.tool("normalize", self._studio_url(original.name), C.MAX_REF_SIDE)
        atomic_write(self.studio / "reference.png", data_url_bytes(norm["png"]))
        pw, ph = int(norm["width"]), int(norm["height"])
        dpr = upload.get("dpr")
        try:
            dpr = float(dpr) if dpr else None
        except (TypeError, ValueError):
            dpr = None
        if not dpr or dpr <= 0 or dpr > 4:
            dpr = guess_dpr(data, pw, ph) if norm.get("scale", 1) == 1 else 1
        dpr = int(dpr) if float(dpr).is_integer() else float(dpr)
        w, h = int(math.ceil(pw / dpr)), int(math.ceil(ph / dpr))
        prep = self.renderer.tool("prepare", self._studio_url("reference.png"), dpr, {})
        atomic_write(self.studio / "reference-grid.png", data_url_bytes(prep["grid"]))
        tiles = []
        for t in prep.get("tiles") or []:
            atomic_write(self.studio / t["name"], data_url_bytes(t["png"]))
            tiles.append({"name": t["name"], "box": t["box"]})
        long_page = h > 1600
        ref = {
            "name": upload.get("name") or "captura",
            "pxWidth": pw, "pxHeight": ph, "dpr": dpr,
            "width": w, "height": h,
            "step": prep["step"],
            "tileStep": prep.get("tileStep") or prep["step"],
            "tileZoom": prep.get("tileZoom") or 1,
            "edge": prep.get("edge") or 1.5,
            "palette": prep["palette"],
            "tiles": tiles,
            "long": long_page,
            "viewportHeight": min(h, 1000) if long_page else h,
            "at": now(),
        }

        def fn(p):
            p["reference"] = ref
            p["mode"] = "recreate"
            p["viewport"] = {"width": w, "height": ref["viewportHeight"]}
            p["score"] = None
            p["cropsHash"] = None

        self.store.update(self.pid, fn)
        self.emit("reference", reference=ref)
        return ref

    def _process_crops(self):
        """Recorta de la referencia las imágenes que el agente pidió en crops.json."""
        proj = self.store.load(self.pid)
        ref = proj.get("reference")
        f = self.work / C.CROPS_FILE
        if not ref or not f.is_file() or not self.renderer.available:
            return
        raw = f.read_bytes()
        digest = hashlib.sha1(raw + str(ref.get("at")).encode()).hexdigest()
        try:
            items = json.loads(raw.decode("utf-8", "replace"))
        except ValueError:
            items = None
        if not isinstance(items, list):
            self._note("`crops.json` is not valid JSON (expected a list); no crops were made.")
            return
        dpr, area = ref["dpr"], float(ref["width"] * ref["height"])
        plan, ignored = [], []
        for it in items[:24]:
            if not isinstance(it, dict):
                continue
            name = str(it.get("file") or "").replace("\\", "/")
            try:
                x, y = float(it.get("x", 0)), float(it.get("y", 0))
                w, h = float(it.get("width", 0)), float(it.get("height", 0))
            except (TypeError, ValueError):
                ignored.append("%s (invalid numbers)" % name)
                continue
            if not name.startswith("assets/") or not name.lower().endswith(".png") or w < 2 or h < 2:
                ignored.append("%s (must be assets/<name>.png with a real size)" % (name or "?"))
                continue
            if w * h > 0.5 * area:
                ignored.append("%s (larger than half the image: build it with HTML and CSS)" % name)
                continue
            plan.append((clean_name(name[7:], "recorte"), [x * dpr, y * dpr, w * dpr, h * dpr]))
        missing = any(not (self.work / "assets" / n).is_file() for n, _ in plan)
        if plan and (digest != proj.get("cropsHash") or missing):
            res = self.renderer.tool("crops", self._studio_url("reference.png"), [b for _, b in plan])
            for (name, _), piece in zip(plan, res or []):
                atomic_write(self.work / "assets" / name, data_url_bytes(piece["png"]))
            self.store.update(self.pid, lambda p: p.update(cropsHash=digest))
        if ignored:
            self._note("These entries of `crops.json` were ignored: " + "; ".join(ignored[:6]) + ".")

    def _note(self, text):
        self.store.update(self.pid, lambda p: p.setdefault("notes", []).append(text))

    # ------------------------------------------------------------------ agente
    def _agent_turn(self, prompt, kind, label):
        """Ejecuta un turno del agente retransmitiendo su actividad. Devuelve (resultado, pasos)."""
        self.check()
        proj = self.store.load(self.pid)
        self.emit("turn", kind=kind, label=label)
        steps = {}
        work = str(self.work.resolve())

        def on_event(evt):
            if evt.get("event") != "step_update":
                return
            su = evt.get("step_update") or {}
            stype = su.get("step_type")
            if stype == "agent_response":
                if su.get("text_delta"):
                    self.emit("delta", text=su["text_delta"], step=su.get("step_index"))
                return
            if stype != "tool":
                return
            info = su.get("tool_info") or {}
            name = su.get("tool_name") or info.get("name") or "tool"
            params = info.get("parameters") or {}
            path = ""
            for key in ("Path", "path", "AbsolutePath", "TargetFile", "File", "file"):
                if isinstance(params.get(key), str):
                    path = params[key]
                    break
            if path.startswith(work):
                path = path[len(work):].lstrip("/")
            item = {
                "i": su.get("step_index"),
                "name": name,
                "path": path,
                "state": su.get("state") or "ACTIVE",
                "error": ((info.get("error") or {}).get("message") or "")[:300] or None,
            }
            if isinstance(params.get("CommandLine"), str):
                item["command"] = params["CommandLine"][:200]
            steps[item["i"]] = item
            self.emit("tool", **item)
            if item["state"] == "DONE" and name not in READ_TOOLS and not path.startswith(C.STUDIO):
                self.emit("file", path=path)

        def attempt(conversation, text):
            turn = self.agy.turn(self.work, text, proj.get("model"), conversation)
            self.turn = turn
            try:
                return turn.run(on_event)
            finally:
                self.turn = None

        result = attempt(proj.get("conversationId"), prompt)
        err = (result.get("error") or "").lower()
        if not result["ok"] and proj.get("conversationId") and "conversation" in err and "not found" in err:
            # El CLI ya no guarda la conversación anterior: se empieza otra.
            steps.clear()
            self.store.update(self.pid, lambda p: p.update(conversationId=None))
            result = attempt(None, "Studio note: the earlier conversation is no longer available. "
                                   "Read index.html (if it exists) before anything else.\n\n" + prompt)
        if result.get("conversationId"):
            self.store.update(self.pid, lambda p: p.update(conversationId=result["conversationId"]))
        ordered = [steps[k] for k in sorted(steps, key=lambda v: (v is None, v))]
        return result, ordered

    def _store_message(self, msg):
        msg.setdefault("id", new_id("m"))
        msg.setdefault("createdAt", now())
        self.store.update(self.pid, lambda p: p["messages"].append(msg))
        self.emit("message", message=msg)
        return msg

    def _store_assistant(self, result, steps, kind, **extra):
        status = "ok" if result["ok"] else ("stopped" if result.get("errorKind") == "stopped" else "error")
        msg = {
            "role": "assistant",
            "kind": kind,
            "text": result.get("response") or "",
            "steps": steps,
            "status": status,
            "error": None if result["ok"] else result.get("error"),
            "errorKind": result.get("errorKind"),
            "usage": result.get("usage") or {},
            "duration": round(result.get("duration") or 0, 1),
        }
        msg.update(extra)
        return self._store_message(msg)

    # ------------------------------------------------------- después del turno
    def _auto_name(self):
        proj = self.store.load(self.pid)
        if not proj.get("autoNamed") or len(proj.get("versions") or []) != 1:
            return
        try:
            html_text = (self.work / C.ENTRY).read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        m = re.search(r"<title[^>]*>(.*?)</title>", html_text, re.I | re.S)
        title = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
        title = re.sub(r"&amp;", "&", title)
        if 3 <= len(title) <= 70 and title.lower() not in ("document", "untitled", "index", "página", "title"):
            proj2 = self.store.update(self.pid, lambda p: p.update(name=title))
            self.emit("project", name=proj2["name"])

    def _snapshot(self, label, kind):
        if self.store.load(self.pid).get("mode") == "recreate":
            try:
                self._process_crops()
            except CDPError as e:
                self._note("The studio could not cut the crops: %s" % e)
        ver = self.store.snapshot(self.pid, label, kind)
        if ver:
            self.emit("version", version=ver)
            self._auto_name()
        return ver

    def _save_thumb(self, png):
        proj = self.store.load(self.pid)
        atomic_write(self.store.project_dir(self.pid) / "thumb.png", png)
        n = proj.get("currentVersion")
        if n:
            atomic_write(self.store.versions_dir(self.pid) / str(n) / "thumb.png", png)
        self.emit("thumb", version=n)

    def _thumb(self):
        if not self.renderer.available or not self._has_index():
            return None
        proj = self.store.load(self.pid)
        vp = proj.get("viewport") or C.DEFAULT_VIEWPORT
        try:
            cap = self.renderer.capture(
                self._url(C.ENTRY), vp["width"], vp["height"], 1.0, mobile=vp["width"] <= 500
            )
            self._save_thumb(cap["png"])
        except Exception as e:  # noqa: BLE001 — la miniatura nunca debe tumbar una ejecución
            self.emit("warn", message="No pude capturar la miniatura: %s" % (str(e) or e.__class__.__name__))
            return None
        return cap

    def _compare(self):
        """Compara con la referencia sin dejar que un fallo de Chrome tumbe la ejecución."""
        try:
            return self._compare_raw()
        except Stop:
            raise
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self.emit("warn", message="No pude comparar con la captura: %s" % (str(e) or e.__class__.__name__))
            return None

    def _compare_raw(self):
        """Renderiza el diseño al tamaño de la referencia y lo compara con ella."""
        proj = self.store.load(self.pid)
        ref = proj.get("reference")
        if not ref or not self._has_index() or not self.renderer.available:
            return None
        self.phase("compare", "Comparando con la captura…")
        cap = self.renderer.capture(
            self._url(C.ENTRY), ref["width"], ref.get("viewportHeight") or ref["height"],
            ref["dpr"], clip_height=ref["height"],
        )
        atomic_write(self.studio / "render.png", cap["png"])
        res = self.renderer.tool(
            "compare", self._studio_url("reference.png"), self._studio_url("render.png"),
            ref["dpr"], {"step": ref.get("step"), "zooms": 4},
        )
        for old in self.studio.glob("zoom-*.png"):
            old.unlink()
        atomic_write(self.studio / "diff.png", data_url_bytes(res["diff"]))
        atomic_write(self.studio / "render-grid.png", data_url_bytes(res["renderGrid"]))
        zooms = []
        for z in res.get("zooms") or []:
            atomic_write(self.studio / z["name"], data_url_bytes(z["png"]))
            zooms.append({"name": z["name"], "box": z["box"], "pct": z["pct"]})
        score = {"global": res["global"], "detail": res["detail"], "sigma": res.get("sigma") or 0, "at": now()}
        n = proj.get("currentVersion")

        def fn(p):
            p["score"] = score
            v = self.store.find_version(p, n)
            if v is not None:
                v["score"] = score

        self.store.update(self.pid, fn)
        self._save_thumb(cap["png"])
        self.emit("score", score=score, version=n)
        return {
            "global": res["global"], "detail": res["detail"], "zooms": zooms, "version": n, "sigma": res.get("sigma") or 0,
            "docHeight": cap.get("height"), "errors": cap.get("errors") or [], "broken": cap.get("broken") or [],
        }

    def _refine_loop(self, cmp, passes, force=False):
        """Pasadas de ajuste: el agente ve las diferencias y corrige. Se conserva la mejor versión."""
        if cmp is None or passes <= 0:
            return
        ref = self.store.load(self.pid)["reference"]
        best = {"detail": cmp["detail"], "n": cmp["version"]}
        stall = 0
        for i in range(1, passes + 1):
            self.check()
            if cmp["detail"] >= C.TARGET_DETAIL and not (force and i == 1):
                break
            self.phase("refine", "Ajuste visual %d de %d…" % (i, passes), index=i, total=passes)
            before = cmp
            result, steps = self._agent_turn(
                prompts.refine(ref, cmp, i, passes, self._take_notes()), "refine", "Ajuste visual %d de %d" % (i, passes)
            )
            if not result["ok"]:
                self._store_assistant(result, steps, "refine", index=i, total=passes)
                return
            ver = self._snapshot("Ajuste visual %d" % i, "refine")
            if ver is None:
                self._store_assistant(result, steps, "refine", index=i, total=passes, unchanged=True)
                break
            cmp = self._compare()
            if cmp is None:
                self._store_assistant(result, steps, "refine", index=i, total=passes, version=ver["n"])
                return
            self._store_assistant(
                result, steps, "refine", index=i, total=passes, version=ver["n"],
                scoreBefore=before["detail"], scoreAfter=cmp["detail"],
            )
            if cmp["detail"] > best["detail"] + 0.05:
                best = {"detail": cmp["detail"], "n": cmp["version"]}
                stall = 0
            else:
                stall += 1
                if stall >= 2:
                    break
        proj = self.store.load(self.pid)
        if best["n"] and best["n"] != proj.get("currentVersion") and cmp["detail"] < best["detail"] - 0.3:
            # La última pasada empeoró el resultado: se vuelve a la mejor versión.
            self.store.restore(self.pid, best["n"])
            self.emit("restored", version=best["n"], reason="best")
            self._compare()

    # ---------------------------------------------------------------- acciones
    def _do_message(self):
        p = self.payload
        text = (p.get("text") or "").strip()
        upload = p.get("reference")
        files = self._save_attachments(p.get("attachments"))
        if upload:
            self.phase("analyze", "Analizando la captura…")
            self._prepare_reference(upload)
            self.check()
        proj = self.store.load(self.pid)
        recreate = bool(upload)
        had_index = self._has_index()
        self._store_message({
            "role": "user",
            "text": text,
            "attachments": files,
            "reference": bool(upload),
            "selection": p.get("selection") or None,
        })
        self._write_rules()
        notes = self._take_notes()
        if recreate:
            prompt = prompts.recreate_first(proj["reference"], text, files, notes)
            label = "Recreando la captura"
        elif not had_index:
            prompt = prompts.design_first(text, files, notes)
            label = "Diseñando"
        else:
            prompt = prompts.design_followup(text, files, notes, p.get("selection"))
            label = "Aplicando cambios"
        self.phase("agent", label + "…")
        result, steps = self._agent_turn(prompt, "design", label)
        if not result["ok"]:
            self._store_assistant(result, steps, "design")
            if self._has_index():
                self._snapshot(text or label, "agent")
            return
        self.phase("render", "Renderizando…")
        ver = self._snapshot(text or ("Captura recreada" if recreate else "Diseño"), "agent")
        cmp = None
        if proj.get("mode") == "recreate" and proj.get("reference") and self._has_index():
            cmp = self._compare()
        else:
            self._thumb()
        extra = {"version": ver["n"] if ver else None}
        if cmp:
            extra["scoreAfter"] = cmp["detail"]
        self._store_assistant(result, steps, "design", **extra)
        if recreate and cmp:
            self._refine_loop(cmp, int(p.get("passes") if p.get("passes") is not None else proj.get("fidelity") or 0))
        elif not had_index and ver and self.store.settings().get("autoReview"):
            self._review()

    def _do_refine(self):
        proj = self.store.load(self.pid)
        if not proj.get("reference") or not self._has_index():
            raise RuntimeError("Este proyecto no tiene una captura de referencia con la que comparar.")
        self._write_rules()
        cmp = self._compare()
        if cmp is None:
            raise RuntimeError("No pude comparar el diseño con la captura.")
        self._refine_loop(cmp, max(1, min(6, int(self.payload.get("passes") or 1))), force=True)

    def _do_touch(self):
        """Tras una edición manual o restaurar una versión: refresca miniatura y puntuación."""
        proj = self.store.load(self.pid)
        if not self._has_index():
            return
        if proj.get("mode") == "recreate" and proj.get("reference"):
            self._compare()
        else:
            self._thumb()

    def _review(self):
        """Revisión visual: el agente mira capturas de su página y corrige fallos evidentes."""
        proj = self.store.load(self.pid)
        if not self.renderer.available or not self._has_index():
            return
        self.phase("review", "Revisando el resultado…")
        vp = proj.get("viewport") or C.DEFAULT_VIEWPORT
        self.studio.mkdir(parents=True, exist_ok=True)
        shots, errors, broken = [], [], []
        cap = self.renderer.capture(self._url(C.ENTRY), vp["width"], vp["height"], 1.0, full=True, mobile=vp["width"] <= 500)
        atomic_write(self.studio / "review-desktop.png", cap["png"])
        shots.append({"name": "review-desktop.png", "label": "full page at %dpx wide" % vp["width"]})
        errors, broken = cap.get("errors") or [], cap.get("broken") or []
        if proj.get("template") in RESPONSIVE_TEMPLATES and vp["width"] > 600:
            cap2 = self.renderer.capture(self._url(C.ENTRY), 390, 844, 2.0, full=True, mobile=True)
            atomic_write(self.studio / "review-mobile.png", cap2["png"])
            shots.append({"name": "review-mobile.png", "label": "full page on a 390px wide phone"})
        self._write_rules()
        result, steps = self._agent_turn(
            prompts.review(shots, errors, broken, self._take_notes()), "review", "Revisión visual"
        )
        ver = self._snapshot("Revisión visual", "review") if result["ok"] else None
        self._store_assistant(result, steps, "review", version=ver["n"] if ver else None)
        if ver:
            self._thumb()

    def _do_review(self):
        if not self._has_index():
            raise RuntimeError("Todavía no hay diseño que revisar.")
        if not self.renderer.available:
            raise RuntimeError("La revisión visual necesita Google Chrome instalado.")
        self._review()

    def _do_system(self):
        """Guarda el estilo del diseño actual como sistema de diseño reutilizable."""
        if not self._has_index():
            raise RuntimeError("Todavía no hay diseño del que extraer el estilo.")
        name = (self.payload.get("name") or "").strip() or self.store.load(self.pid).get("name") or "Sistema"
        self._write_rules(with_system=False)
        target = self.work / C.SYSTEM_FILE
        self.phase("agent", "Extrayendo el sistema de diseño…")
        result, steps = self._agent_turn(prompts.extract_system(name), "system", "Sistema de diseño")
        system = None
        if result["ok"] and target.is_file():
            content = target.read_text(encoding="utf-8", errors="replace").strip()
            if content:
                system = self.store.save_system(None, name, content)
                self.emit("system", system={"id": system["id"], "name": system["name"]})
        self._write_rules()
        self._store_assistant(result, steps, "system", systemId=system["id"] if system else None)
        if result["ok"] and not system:
            raise RuntimeError("El agente no generó el sistema de diseño.")


class RunManager:
    def __init__(self, store, agy, renderer, preview_base):
        self.store = store
        self.agy = agy
        self.renderer = renderer
        self.preview_base = preview_base
        self.runs = {}
        self.lock = threading.Lock()

    def start(self, pid, kind, payload=None):
        with self.lock:
            cur = self.runs.get(pid)
            if cur is not None and cur.active:
                raise Busy()
            run = Run(self, pid, kind, payload)
            self.runs[pid] = run
        run.thread.start()
        return run

    def get(self, pid):
        return self.runs.get(pid)

    def is_active(self, pid):
        r = self.runs.get(pid)
        return bool(r and r.active)

    def finished(self, run):
        self.agy.invalidate("usage")

    def stop_all(self):
        for r in list(self.runs.values()):
            if r.active:
                r.stop()
