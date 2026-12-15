# -*- coding: utf-8 -*-
"""Persistencia en disco: proyectos, versiones, sistemas de diseño y ajustes."""
import hashlib
import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from . import config as C


def now():
    return time.time()


def new_id(prefix="p"):
    return prefix + uuid.uuid4().hex[:10]


def safe_join(base, rel):
    """Une `rel` a `base` y rechaza cualquier ruta que escape de `base`."""
    rel = str(rel or "").replace("\\", "/").lstrip("/")
    base_r = Path(base).resolve()
    target = (base_r / rel).resolve()
    if target != base_r and base_r not in target.parents:
        raise ValueError("Ruta no permitida")
    return target


def clean_name(name, fallback="archivo"):
    """Nombre de archivo seguro: solo letras, números, punto, guion y guion bajo."""
    name = os.path.basename(str(name or "").replace("\\", "/"))
    stem, ext = os.path.splitext(name)
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", stem).strip("-.") or fallback
    ext = re.sub(r"[^A-Za-z0-9.]+", "", ext).lower()[:6]
    return stem[:60] + ext


def atomic_write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp" + uuid.uuid4().hex[:6])
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def write_json(path, obj):
    atomic_write(path, json.dumps(obj, ensure_ascii=False, indent=1).encode("utf-8"))


def read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


DEFAULT_SETTINGS = {
    "model": None,        # último modelo usado
    "fidelity": 2,        # pasadas de ajuste al recrear capturas
    "autoReview": False,  # revisión visual automática tras generar un diseño nuevo
    "theme": "auto",
}


class Store:
    def __init__(self):
        for d in (C.DATA_DIR, C.PROJECTS_DIR, C.SYSTEMS_DIR, C.TRASH_DIR, C.CACHE_DIR):
            d.mkdir(parents=True, exist_ok=True)
        self._locks = {}
        self._guard = threading.Lock()

    # ------------------------------------------------------------------ rutas
    def lock(self, pid):
        with self._guard:
            lk = self._locks.get(pid)
            if lk is None:
                lk = self._locks[pid] = threading.RLock()
            return lk

    @staticmethod
    def valid_id(pid):
        return bool(re.fullmatch(r"[a-z][a-z0-9]{6,20}", str(pid or "")))

    def project_dir(self, pid):
        if not self.valid_id(pid):
            raise KeyError(pid)
        return C.PROJECTS_DIR / pid

    def work_dir(self, pid):
        return self.project_dir(pid) / "work"

    def studio_dir(self, pid):
        return self.work_dir(pid) / C.STUDIO

    def versions_dir(self, pid):
        return self.project_dir(pid) / "versions"

    def version_files(self, pid, n):
        return self.versions_dir(pid) / str(int(n)) / "files"

    # --------------------------------------------------------------- proyectos
    def exists(self, pid):
        return self.valid_id(pid) and (self.project_dir(pid) / "project.json").is_file()

    def load(self, pid):
        proj = read_json(self.project_dir(pid) / "project.json")
        if not isinstance(proj, dict):
            raise KeyError(pid)
        return proj

    def save(self, proj):
        write_json(self.project_dir(proj["id"]) / "project.json", proj)

    def update(self, pid, fn):
        """Carga, aplica `fn(proj)` y guarda, todo bajo el candado del proyecto."""
        with self.lock(pid):
            proj = self.load(pid)
            fn(proj)
            proj["updatedAt"] = now()
            self.save(proj)
            return proj

    def create(self, name, template, mode, model, viewport, design_system=None, fidelity=2):
        pid = new_id("p")
        proj = {
            "id": pid,
            "name": name,
            "autoNamed": True,
            "createdAt": now(),
            "updatedAt": now(),
            "template": template,
            "mode": mode,                 # "design" | "recreate"
            "model": model,
            "designSystemId": design_system,
            "viewport": dict(viewport),
            "fidelity": fidelity,
            "conversationId": None,
            "reference": None,
            "score": None,
            "messages": [],
            "versions": [],
            "currentVersion": None,
            "notes": [],                  # avisos pendientes para el próximo turno del agente
        }
        self.work_dir(pid).mkdir(parents=True, exist_ok=True)
        self.studio_dir(pid).mkdir(parents=True, exist_ok=True)
        (self.work_dir(pid) / "assets").mkdir(exist_ok=True)
        self.save(proj)
        return proj

    def summary(self, proj):
        return {
            "id": proj["id"],
            "name": proj.get("name") or "Sin título",
            "template": proj.get("template"),
            "mode": proj.get("mode"),
            "createdAt": proj.get("createdAt"),
            "updatedAt": proj.get("updatedAt"),
            "versions": len(proj.get("versions") or []),
            "score": proj.get("score"),
            "hasThumb": (self.project_dir(proj["id"]) / "thumb.png").is_file(),
        }

    def list_projects(self):
        out = []
        if not C.PROJECTS_DIR.is_dir():
            return out
        for d in C.PROJECTS_DIR.iterdir():
            if not d.is_dir() or not self.valid_id(d.name):
                continue
            proj = read_json(d / "project.json")
            if isinstance(proj, dict) and proj.get("id") == d.name:
                out.append(self.summary(proj))
        out.sort(key=lambda p: p.get("updatedAt") or 0, reverse=True)
        return out

    def delete(self, pid):
        """Mueve el proyecto a la papelera de datos (se puede recuperar a mano)."""
        with self.lock(pid):
            src = self.project_dir(pid)
            if not src.is_dir():
                raise KeyError(pid)
            dest = C.TRASH_DIR / ("%s-%d" % (pid, int(now())))
            shutil.move(str(src), str(dest))

    def duplicate(self, pid):
        with self.lock(pid):
            proj = self.load(pid)
            new = new_id("p")
            shutil.copytree(str(self.project_dir(pid)), str(self.project_dir(new)), symlinks=False)
            proj["id"] = new
            proj["name"] = (proj.get("name") or "Sin título") + " (copia)"
            proj["autoNamed"] = False
            proj["createdAt"] = proj["updatedAt"] = now()
            proj["conversationId"] = None  # la copia empieza una conversación nueva con el agente
            proj.setdefault("notes", []).append(
                "This project is a copy of an earlier one. Read index.html before editing."
            )
            self.save(proj)
            return proj

    # ----------------------------------------------------------------- archivos
    def iter_user_files(self, root):
        """Archivos del diseño: todo menos las entradas internas del estudio."""
        root = Path(root)
        if not root.is_dir():
            return
        for dirpath, dirnames, filenames in os.walk(str(root)):
            d = Path(dirpath)
            rel_dir = d.relative_to(root)
            if rel_dir == Path("."):
                dirnames[:] = [n for n in dirnames if n not in C.INTERNAL_NAMES and not n.startswith(".")]
            else:
                dirnames[:] = [n for n in dirnames if not n.startswith(".")]
            dirnames.sort()
            for fn in sorted(filenames):
                if fn.startswith(".") or fn.endswith("~"):
                    continue
                if rel_dir == Path(".") and fn in C.INTERNAL_NAMES:
                    continue
                p = d / fn
                if p.is_symlink() or not p.is_file():
                    continue
                yield (p.relative_to(root).as_posix(), p)

    def list_files(self, pid):
        return [
            {"path": rel, "size": p.stat().st_size}
            for rel, p in self.iter_user_files(self.work_dir(pid))
        ]

    def tree_hash(self, root):
        h = hashlib.sha1()
        for rel, p in self.iter_user_files(root):
            h.update(rel.encode("utf-8") + b"\0")
            try:
                h.update(p.read_bytes())
            except OSError:
                pass
            h.update(b"\0")
        return h.hexdigest()

    def read_text(self, pid, rel):
        p = safe_join(self.work_dir(pid), rel)
        return p.read_text(encoding="utf-8", errors="replace")

    def write_text(self, pid, rel, text):
        p = safe_join(self.work_dir(pid), rel)
        top = Path(rel.replace("\\", "/").lstrip("/")).parts[:1]
        if top and top[0] in C.INTERNAL_NAMES:
            raise ValueError("Ese archivo es interno del estudio")
        atomic_write(p, text.encode("utf-8"))

    # ----------------------------------------------------------------- versiones
    @staticmethod
    def find_version(proj, n):
        for v in proj.get("versions") or []:
            if v.get("n") == n:
                return v
        return None

    def snapshot(self, pid, label, kind="agent"):
        """Guarda una versión si el diseño cambió. Devuelve la versión o None."""
        with self.lock(pid):
            proj = self.load(pid)
            work = self.work_dir(pid)
            files = list(self.iter_user_files(work))
            if not any(rel.lower().endswith((".html", ".htm")) for rel, _ in files):
                return None
            digest = self.tree_hash(work)
            cur = self.find_version(proj, proj.get("currentVersion"))
            if cur and cur.get("hash") == digest:
                return None
            n = max([v["n"] for v in proj["versions"]] or [0]) + 1
            dest = self.version_files(pid, n)
            for rel, p in files:
                target = dest / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(str(p), str(target))
            ver = {
                "n": n,
                "createdAt": now(),
                "label": (label or "").strip()[:140],
                "kind": kind,
                "hash": digest,
                "score": None,
            }
            proj["versions"].append(ver)
            proj["currentVersion"] = n
            proj["updatedAt"] = now()
            self.save(proj)
            return ver

    def restore(self, pid, n, note=True):
        with self.lock(pid):
            proj = self.load(pid)
            ver = self.find_version(proj, n)
            src = self.version_files(pid, n)
            if not ver or not src.is_dir():
                raise KeyError("versión %s" % n)
            work = self.work_dir(pid)
            for _, p in list(self.iter_user_files(work)):
                try:
                    p.unlink()
                except OSError:
                    pass
            shutil.copytree(str(src), str(work), dirs_exist_ok=True)
            proj["currentVersion"] = n
            proj["score"] = ver.get("score")
            if note:
                proj.setdefault("notes", []).append(
                    "The files were restored to version %d of the design. Read index.html again before editing." % n
                )
            proj["updatedAt"] = now()
            self.save(proj)
            return proj

    # ------------------------------------------------------------------ ajustes
    def settings(self):
        s = dict(DEFAULT_SETTINGS)
        stored = read_json(C.SETTINGS_FILE, {})
        if isinstance(stored, dict):
            s.update({k: v for k, v in stored.items() if k in DEFAULT_SETTINGS})
        return s

    def save_settings(self, patch):
        s = self.settings()
        s.update({k: v for k, v in (patch or {}).items() if k in DEFAULT_SETTINGS})
        write_json(C.SETTINGS_FILE, s)
        return s

    # ------------------------------------------------------ sistemas de diseño
    def list_systems(self):
        out = []
        for f in sorted(C.SYSTEMS_DIR.glob("*.json")):
            s = read_json(f)
            if isinstance(s, dict) and s.get("id"):
                out.append(s)
        out.sort(key=lambda s: s.get("updatedAt") or 0, reverse=True)
        return out

    def get_system(self, sid):
        if not sid or not re.fullmatch(r"[a-z][a-z0-9]{6,20}", str(sid)):
            return None
        s = read_json(C.SYSTEMS_DIR / (sid + ".json"))
        return s if isinstance(s, dict) else None

    def save_system(self, sid, name, content):
        s = self.get_system(sid) if sid else None
        if s is None:
            s = {"id": new_id("s"), "createdAt": now()}
        s["name"] = (name or "Sistema sin nombre").strip()[:80]
        s["content"] = (content or "")[:60000]
        s["updatedAt"] = now()
        write_json(C.SYSTEMS_DIR / (s["id"] + ".json"), s)
        return s

    def delete_system(self, sid):
        s = self.get_system(sid)
        if not s:
            raise KeyError(sid)
        (C.SYSTEMS_DIR / (sid + ".json")).unlink()
