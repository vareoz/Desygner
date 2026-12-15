# -*- coding: utf-8 -*-
"""Rutas, constantes y plantillas de Trazo."""
import os
from pathlib import Path

# Para cambiar el nombre de la app basta con tocar esta línea.
APP_NAME = "Trazo"
VERSION = "0.1.0"

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "app"
TOOLS_DIR = ROOT / "tools"
DATA_DIR = Path(os.environ.get("TRAZO_DATA") or (ROOT / "data"))
PROJECTS_DIR = DATA_DIR / "projects"
SYSTEMS_DIR = DATA_DIR / "systems"
TRASH_DIR = DATA_DIR / "trash"
CACHE_DIR = DATA_DIR / ".cache"
SETTINGS_FILE = DATA_DIR / "settings.json"

# Nombres dentro de la carpeta de trabajo de cada proyecto.
STUDIO = "_studio"            # entradas de solo lectura para el agente
RULES_FILE = "AGENTS.md"      # reglas que el CLI carga en cada turno
SYSTEM_FILE = "DESIGN_SYSTEM.md"
CROPS_FILE = "crops.json"
ENTRY = "index.html"

# No forman parte del diseño: no se versionan ni se exportan.
INTERNAL_NAMES = {STUDIO, RULES_FILE, SYSTEM_FILE, ".agents", ".DS_Store"}
EXPORT_EXCLUDE = INTERNAL_NAMES | {CROPS_FILE}

MAX_BODY = 80 * 1024 * 1024       # tamaño máximo de una petición
MAX_IMAGE = 30 * 1024 * 1024      # tamaño máximo de una imagen adjunta
MAX_REF_SIDE = 12000              # lado máximo (px) de una captura de referencia
MAX_PAGE_HEIGHT = 12000           # alto máximo (px CSS) al capturar página completa

DEFAULT_PORT = 4747
AGENT_TIMEOUT = "30m"
TARGET_DETAIL = 97.0              # % de coincidencia en contenido con el que se deja de ajustar

DEFAULT_VIEWPORT = {"width": 1440, "height": 900}

TEMPLATES = [
    {
        "id": "recreate",
        "name": "Recrear captura",
        "placeholder": "Suelta una captura y la recreo idéntica en código. Puedes añadir notas: «es una web hecha con Tailwind», «la fuente es Inter»…",
        "viewport": DEFAULT_VIEWPORT,
        "brief": "",
    },
    {
        "id": "blank",
        "name": "En blanco",
        "placeholder": "Describe lo que quieres diseñar…",
        "viewport": DEFAULT_VIEWPORT,
        "brief": "",
    },
    {
        "id": "landing",
        "name": "Landing page",
        "placeholder": "¿Qué producto o servicio presenta la landing? Público, tono, secciones que necesitas…",
        "viewport": DEFAULT_VIEWPORT,
        "brief": (
            "A marketing landing page: navigation, a hero with one clear call to action, three to five "
            "content sections that fit this product, and a footer. Design desktop-first at 1440px wide "
            "and make it fully responsive down to 360px."
        ),
    },
    {
        "id": "app",
        "name": "App móvil",
        "placeholder": "¿Qué pantalla o flujo de la app diseñamos? Plataforma, estilo, datos que muestra…",
        "viewport": {"width": 390, "height": 844},
        "brief": (
            "A mobile app design. Default: one screen that fills a 390x844 viewport, designed as native "
            "mobile UI (bottom tab bar or navigation as appropriate, touch targets of at least 44px, safe "
            "areas). If the person asks for several screens or a flow, build a board page that shows each "
            "screen in its own 390x844 frame side by side, and keep them interactive when it is a prototype."
        ),
    },
    {
        "id": "dashboard",
        "name": "Dashboard",
        "placeholder": "¿Qué datos y acciones tiene el panel? Usuarios, métricas, tablas, filtros…",
        "viewport": DEFAULT_VIEWPORT,
        "brief": (
            "A data-dense web application screen at 1440x900: sidebar or top navigation, realistic data, "
            "charts drawn with inline SVG (no chart libraries), tables with sorting and empty/loading/"
            "selected states."
        ),
    },
    {
        "id": "slides",
        "name": "Presentación",
        "placeholder": "Tema de la presentación, audiencia y número aproximado de diapositivas…",
        "viewport": {"width": 1280, "height": 720},
        "brief": (
            "A slide deck in a single HTML file. Every slide is a 1920x1080 section scaled to fit the "
            "viewport (letterboxed), with keyboard navigation (left/right arrows and space), a slide "
            "counter, and print CSS so each slide prints as one landscape page "
            "(`@page { size: 1920px 1080px; margin: 0 }`). The first slide must be visible on load."
        ),
    },
    {
        "id": "doc",
        "name": "Documento",
        "placeholder": "¿Qué documento necesitas? Informe, propuesta, currículum, one-pager…",
        "viewport": {"width": 1100, "height": 900},
        "brief": (
            "A document laid out as A4 pages (210x297mm) centered on a neutral background, with careful "
            "typography and print CSS (`@page { size: A4; margin: 0 }`) so it exports cleanly to PDF."
        ),
    },
    {
        "id": "wireframe",
        "name": "Wireframe",
        "placeholder": "¿Qué pantallas o flujo quieres bocetar en baja fidelidad?",
        "viewport": DEFAULT_VIEWPORT,
        "brief": (
            "Low-fidelity wireframes: grayscale only, simple boxes and lines, image areas drawn as crossed "
            "rectangles, short annotation notes. Focus on structure, hierarchy and flow, not visual polish."
        ),
    },
    {
        "id": "animation",
        "name": "Animación",
        "placeholder": "Describe la pieza animada: qué se mueve, ritmo, duración, estilo…",
        "viewport": {"width": 1280, "height": 720},
        "brief": (
            "A motion piece built with CSS animations, the Web Animations API or canvas. It should loop "
            "cleanly in roughly 5 to 10 seconds, include a replay control, and show a meaningful static "
            "frame when `prefers-reduced-motion` is set."
        ),
    },
    {
        "id": "email",
        "name": "Email HTML",
        "placeholder": "¿Qué email diseñamos? Newsletter, bienvenida, recibo, promoción…",
        "viewport": {"width": 800, "height": 900},
        "brief": (
            "An HTML email: 600px wide, table-based layout, inline styles, web-safe fonts with fallbacks, "
            "bulletproof buttons, preheader text, no JavaScript and no external CSS. It must degrade "
            "gracefully in Outlook."
        ),
    },
    {
        "id": "3d",
        "name": "Objeto 3D",
        "placeholder": "Describe el objeto o la escena 3D: forma, materiales, luz, interacción…",
        "viewport": {"width": 1280, "height": 800},
        "brief": (
            "An interactive 3D object or scene with three.js, loaded as an ES module from a CDN through an "
            "import map with a pinned version, with orbit controls, considered lighting and materials, and "
            "a responsive canvas. Build the model procedurally in code from geometry."
        ),
    },
    {
        "id": "palette",
        "name": "Color + tipografía",
        "placeholder": "Marca, sector o sensación que buscas para la paleta y las fuentes…",
        "viewport": DEFAULT_VIEWPORT,
        "brief": (
            "A color and type pairing board: palette swatches with hex values and roles, type specimens "
            "for the chosen families (Google Fonts), sample interface components that use them, and light "
            "and dark variants."
        ),
    },
]

TEMPLATES_BY_ID = {t["id"]: t for t in TEMPLATES}

# Pasadas de ajuste visual tras recrear una captura.
FIDELITY_LEVELS = [
    {"passes": 0, "name": "Borrador", "hint": "Una sola pasada, sin ajuste"},
    {"passes": 2, "name": "Alta", "hint": "Hasta 2 ajustes comparando con la captura"},
    {"passes": 4, "name": "Máxima", "hint": "Hasta 4 ajustes; más lento y gasta más cuota"},
]
