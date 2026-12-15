# -*- coding: utf-8 -*-
"""Instrucciones para el agente: reglas del proyecto (AGENTS.md) y mensajes de cada turno.

Las reglas van en inglés porque es donde el modelo las sigue con más precisión;
el agente responde siempre en el idioma de la persona.
"""
from . import config as C

BASE_RULES = """# {app} design agent

You are the design agent inside {app}, a local design studio. The person talks to you through the studio chat. Next to the chat they see a live preview of the page you write. You design by writing code: the deliverable is always a web page.

## Working rules
- The design is `index.html` in this folder. Create it if it is missing. If it exists, change it with targeted edits and rewrite the whole file only when most of it has to change.
- Keep the page self-contained: CSS in a `<style>` tag, JavaScript in a `<script>` tag, icons and simple illustrations as inline SVG. No build step, no package manager, nothing that needs bundling.
- External resources: Google Fonts through `<link>` is fine. Load a library from a CDN only when the task needs it (three.js for 3D, for example) and pin its version. Never hotlink images from the web and never use placeholder-image services.
- Local images go in `assets/` and are referenced with relative paths. Images the person attached are already saved there when a message says so.
- `{studio}/` holds read-only inputs from the studio: reference images, renders of your page, comparison boards. Read them. Never write there and never link to anything inside `{studio}/` from the page.
- Terminal commands, local servers and browser tools are blocked here. Do not try them. The studio renders your page and sends you screenshots when a visual check is needed.
- Do not create extra files such as notes, plans or READMEs.
- Do not ask questions before producing a first version. Make sensible assumptions and mention the important ones in your answer.
- Finish every turn with a short answer in the person's language (one to three sentences): what you built or changed and anything they should decide next. No code, no file paths and no links in that answer.
"""

CRAFT_RULES = """
## Craft
- Pick a clear visual direction before writing (type pairing, palette, spacing rhythm, shape language) and hold it across the page. Avoid the generic look: default purple-to-blue gradients, emoji used as icons, everything centered in identical cards.
- Write real, specific content that fits the brief: names, numbers, copy. Never lorem ipsum.
- Put design tokens in CSS custom properties on `:root` (colors, type scale, spacing, radii, shadows) and use them everywhere.
- Let typography carry the hierarchy: at most two families, deliberate sizes and weights, comfortable line length.
- Lay out with CSS grid and flexbox. Unless the brief fixes a canvas size, the page must work from 360px wide to large desktops with no horizontal scroll.
- Interactive elements need hover, focus and active states. Prototypes must really work (tabs switch, menus open, forms validate) with small vanilla JavaScript.
- Keep motion subtle and never hide content behind entrance animations: the page must look complete when it is captured right after load. Honor `prefers-reduced-motion`.
- Accessibility: semantic elements, labels, alt text, visible focus, and body-text contrast of at least 4.5:1.
"""

RECREATE_RULES = """
## Reference recreation
This project recreates a reference image as code. Success means that a render of `index.html` at the reference size cannot be told apart from the reference.
- Reference: `{studio}/reference.png`, {pw}x{ph} image pixels captured at {dpr}x, so the canvas is {w}x{h} CSS px. Divide every measurement you take from the image by {dpr}.
- `{studio}/reference-grid.png` is the same image with a coordinate grid labeled in CSS px (a line every {step}px). Read positions and sizes from it instead of guessing.
- `{studio}/tile-*.png`, when present, are enlarged pieces of the reference with the same grid, for small text, icons and fine detail.
- Use the sampled colors listed in the message exactly. Do not estimate a color by eye when a sampled value exists.
- Copy every text exactly as it appears: wording, capitalization, punctuation, accents and language. Do not translate or correct it.
- Reproduce everything visible, including window frames, status bars or backgrounds around the interface, and add nothing that is not in the image.
- Fonts: use the system UI stack when the reference shows a system font. Load the family from Google Fonts when it is available there. Otherwise choose the closest available family and match size, weight, letter spacing and line height to the reference.
- Icons and simple graphics: redraw them as inline SVG with the same shape, stroke width, size and color.
- Photos, complex illustrations and logos that cannot be redrawn: list them in `crops.json` and the studio cuts them out of the reference into `assets/`. Format: `[{{"file": "assets/name.png", "x": 0, "y": 0, "width": 100, "height": 100}}]`, with coordinates in CSS px on the grid. Then use `<img src="assets/name.png" width="100" height="100" alt="...">`. Never crop text or interface parts that HTML and CSS can draw; crops larger than half the image are ignored.
- Structure the page like a real one (semantic sections, flexbox and grid), but lock the outer frame to {w}px wide{tall} and use explicit pixel values so the layout is exact at that size. Use absolute positioning only for elements the layout cannot place otherwise. Set `html, body {{ margin: 0 }}`.
- No animations, no transitions on load and no hover-only differences: the static render must match.
"""


def agents_md(proj, system=None):
    """Contenido de AGENTS.md para la carpeta de trabajo del proyecto."""
    out = [BASE_RULES.format(app=C.APP_NAME, studio=C.STUDIO)]
    ref = proj.get("reference")
    if proj.get("mode") == "recreate" and ref:
        tall = "" if ref.get("long") else " and %dpx tall" % ref["height"]
        out.append(RECREATE_RULES.format(
            studio=C.STUDIO, pw=ref["pxWidth"], ph=ref["pxHeight"], dpr=_num(ref["dpr"]),
            w=ref["width"], h=ref["height"], step=ref.get("step") or 100, tall=tall,
        ))
    else:
        out.append(CRAFT_RULES)
        tpl = C.TEMPLATES_BY_ID.get(proj.get("template") or "")
        vp = proj.get("viewport") or C.DEFAULT_VIEWPORT
        lines = ["\n## This project"]
        if tpl and tpl.get("brief"):
            lines.append("- Kind of work: " + tpl["brief"])
        lines.append("- The preview opens at %dx%d CSS px. Make that first view look finished." % (vp["width"], vp["height"]))
        out.append("\n".join(lines) + "\n")
    if system and (system.get("content") or "").strip():
        out.append(
            "\n## Design system\n"
            "This project follows the design system «%s», saved as `%s` in this folder. Read it before designing "
            "and apply its colors, typography, spacing, shapes and component styles strictly. Where it is silent, "
            "extend it in the same spirit.\n" % (system.get("name") or "", C.SYSTEM_FILE)
        )
    return "".join(out)


def _num(v):
    return ("%g" % v) if isinstance(v, float) else str(v)


def _quote(text):
    return '"""\n%s\n"""' % (text or "").strip().replace('"""', "'''")


def _notes(notes):
    if not notes:
        return ""
    return "Studio notes:\n" + "\n".join("- " + n for n in notes) + "\n\n"


def _attachments(files):
    if not files:
        return ""
    lines = ["The person attached these images. Open each one with your file viewer before working:"]
    for f in files:
        dims = " (%dx%d px)" % (f["width"], f["height"]) if f.get("width") else ""
        lines.append("- `%s`%s" % (f["path"], dims))
    lines.append("Use them as visual reference, and as page assets when the brief asks for it.")
    return "\n".join(lines) + "\n\n"


def _selection(sel):
    if not sel:
        return ""
    bits = ["The person is pointing at this element in the preview:"]
    if sel.get("selector"):
        bits.append("- selector: `%s`" % sel["selector"][:300])
    if sel.get("text"):
        bits.append("- text: %s" % sel["text"][:160])
    if sel.get("html"):
        bits.append("- markup: `%s`" % sel["html"][:400].replace("`", "'"))
    return "\n".join(bits) + "\n\n"


def design_first(text, files, notes):
    return (
        "[%s · new design]\n%s%sBrief from the person:\n%s\n\nCreate `index.html` now."
        % (C.APP_NAME, _notes(notes), _attachments(files), _quote(text))
    )


def design_followup(text, files, notes, selection=None):
    return (
        "[%s · change request]\n%s%s%sMessage from the person:\n%s"
        % (C.APP_NAME, _notes(notes), _attachments(files), _selection(selection), _quote(text))
    )


def _palette_lines(palette):
    lines = []
    for i, c in enumerate(palette or []):
        where = "dominant background" if i == 0 else "x %d-%d, y %d-%d" % (c["box"][0], c["box"][2], c["box"][1], c["box"][3])
        lines.append("- %s  %s%%  %s" % (c["hex"], _num(c["pct"]), where))
    return "\n".join(lines)


def recreate_first(ref, text, files, notes):
    s = C.STUDIO
    parts = [
        "[%s · recreate the reference]" % C.APP_NAME,
        "%sRecreate `%s/reference.png` as `index.html` so that the render cannot be told apart from it." % (_notes(notes), s),
        "",
        "Canvas: %dx%d CSS px (image %dx%d px at %sx). Grid: `%s/reference-grid.png`, one line every %dpx CSS."
        % (ref["width"], ref["height"], ref["pxWidth"], ref["pxHeight"], _num(ref["dpr"]), s, ref.get("step") or 100),
    ]
    if ref.get("tiles"):
        zoom = ref.get("tileZoom") or 1
        parts.append(
            "Enlarged pieces%s, with the grid in the same CSS px coordinates (one line every %dpx):"
            % (" (%sx zoom)" % _num(zoom) if zoom > 1 else "", ref.get("tileStep") or ref.get("step") or 100)
        )
        for t in ref["tiles"]:
            b = t["box"]
            parts.append("- `%s/%s`: x %d-%d, y %d-%d" % (s, t["name"], b[0], b[2], b[1], b[3]))
    if ref.get("palette"):
        parts.append("Colors sampled from the reference (hex, share of the image, where it appears in CSS px):")
        parts.append(_palette_lines(ref["palette"]))
    if (ref.get("edge") or 0) >= 2.2:
        parts.append(
            "The reference is a soft, compressed image. Reproduce the design it shows with crisp rendering: "
            "do not imitate its blur or compression noise, but keep every deliberate effect such as shadows, "
            "glows and gradients."
        )
    if files:
        parts.append("")
        parts.append(_attachments(files).strip())
    if (text or "").strip():
        parts.append("")
        parts.append("Notes from the person:\n" + _quote(text))
    parts += [
        "",
        "Work in this order:",
        "1. Open the reference, the grid version and every enlarged piece.",
        "2. Before writing, work out each region with its box in CSS px, and for every element its font family, "
        "size, weight, colors, radius, border and shadow.",
        "3. Write `index.html`, and `crops.json` only if the image contains photos or artwork that cannot be drawn.",
        "4. Answer in one or two sentences in the person's language.",
    ]
    return "\n".join(parts)


def refine(ref, cmp, index, total, extra_notes=None):
    s = C.STUDIO
    parts = [
        "[%s · visual check %d/%d]" % (C.APP_NAME, index, total),
        "%sI rendered your `index.html` at %dx%d CSS px (%sx) and compared it with the reference pixel by pixel."
        % (_notes(extra_notes), ref["width"], ref["height"], _num(ref["dpr"])),
        "Match so far: %s%% of all pixels, %s%% of the pixels that carry content. Target: at least %s%% on content."
        % (_num(cmp["global"]), _num(cmp["detail"]), _num(C.TARGET_DETAIL)),
    ]
    if cmp.get("sigma"):
        parts.append(
            "The reference is a soft, compressed image, so I softened your render by the same amount before measuring. "
            "Ignore differences in sharpness; what counts is position, size, shape, color and text."
        )
    rh = cmp.get("docHeight")
    if rh and not ref.get("long") and abs(rh - ref["height"]) > 1:
        parts.append(
            "Your page is %dpx tall but the reference is %dpx: something overflows or is missing height." % (rh, ref["height"])
        )
    if cmp.get("errors"):
        parts.append("The page logs these JavaScript errors: " + "; ".join(cmp["errors"][:3]))
    if cmp.get("broken"):
        parts.append("These images fail to load: " + ", ".join("`%s`" % b for b in cmp["broken"][:5]))
    parts += [
        "",
        "Open these files and fix every difference you can see:",
        "- `%s/reference-grid.png` (target) against `%s/render-grid.png` (your page now), same scale and grid." % (s, s),
        "- `%s/diff.png`: magenta marks the pixels that differ." % s,
    ]
    if cmp.get("zooms"):
        parts.append("- Enlarged pairs of the worst areas, reference on the left and your render on the right:")
        for z in cmp["zooms"]:
            b = z["box"]
            parts.append("  - `%s/%s`: x %d-%d, y %d-%d, %s%% different" % (s, z["name"], b[0], b[2], b[1], b[3], _num(z["pct"])))
    parts += [
        "",
        "Usual causes: an element a few px off or the wrong size, font size, weight, letter spacing or line height, "
        "the wrong font family, a color, border, radius or shadow, a missing element, the shape of an icon.",
        "Make targeted edits to `index.html` (and to `crops.json` if a crop box is off). Leave what already matches "
        "untouched. Then answer in one short sentence, in the person's language, what you corrected.",
    ]
    return "\n".join(parts)


def review(shots, errors, broken, notes=None):
    s = C.STUDIO
    parts = [
        "[%s · visual check]" % C.APP_NAME,
        "%sI rendered your page. Open the screenshots and fix real visual problems only: overlapping or clipped "
        "content, overflow, broken alignment, unreadable contrast, empty areas that look unintended, images or "
        "icons that failed to load." % _notes(notes),
    ]
    for shot in shots:
        parts.append("- `%s/%s`: %s" % (s, shot["name"], shot["label"]))
    if errors:
        parts.append("The page logs these JavaScript errors: " + "; ".join(errors[:3]))
    if broken:
        parts.append("These images fail to load: " + ", ".join("`%s`" % b for b in broken[:5]))
    parts.append(
        "If everything looks right, change nothing and say so. Answer in one or two sentences in the person's language."
    )
    return "\n".join(parts)


def extract_system(name):
    return (
        "[%s · design system]\n"
        "Write the design system of the current page into a new file `%s` in this folder (this file is allowed). "
        "Cover, with exact values taken from `index.html`: color tokens with their roles, typography (families, "
        "scale, weights, line heights), spacing scale, radii, borders, shadows, and the look of the main components "
        "(buttons, inputs, cards, navigation) with their states. Write it as a concise Markdown guide that another "
        "designer could apply to a different page. Title it «%s». Do not change `index.html`. "
        "Answer in one sentence in the person's language." % (C.APP_NAME, C.SYSTEM_FILE, name)
    )
