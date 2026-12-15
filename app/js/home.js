// Pantalla de inicio: compositor, plantillas, proyectos y sistemas de diseño.
import { api } from './api.js';
import { app, quotaButton, accountButton, modelLabel, modelItems } from './shared.js';
import {
  h, mount, icon, tileIcon, brand, toast, openMenu, picker, openModal, confirmDialog, promptDialog,
  readImage, guessDpr, imagesFromEvent, fileInput, timeAgo, pct, scoreClass,
} from './util.js';

const SYSTEM_EXAMPLE = `# Nombre del sistema

## Color
- Fondo: #F7F5F0
- Texto: #1B1B1F
- Acento: #D9480F (botones y enlaces)

## Tipografía
- Títulos: "Fraunces", 600, interlineado 1.1
- Texto: "Inter", 16px, interlineado 1.55

## Forma
- Radio de 10px en tarjetas y 999px en botones
- Sombras suaves, bordes de 1px #E6E2D8`;

export function renderHome(root) {
  const s = app.state;
  const draft = {
    template: 'blank',
    attachments: [],
    reference: null,
    dpr: 'auto',
    systemId: null,
    model: s.defaultModel,
    passes: s.settings.fidelity == null ? 2 : s.settings.fidelity,
    sending: false,
  };
  let tab = 'projects', projects = null, systems = [], query = '', disposed = false, timer = 0;
  const templates = s.templates;
  const tplOf = (id) => templates.find((t) => t.id === id) || templates[1];

  // ------------------------------------------------------------------------ compositor
  const textarea = h('textarea', { rows: 2, 'aria-label': 'Describe el diseño', spellcheck: true });
  const top = h('div');
  const bar = h('div', { class: 'composer-bar' });
  const chooser = fileInput((files) => addImages(files));
  const composer = h('div', { class: 'composer' }, top, textarea, bar, chooser);
  const tiles = h('div', { class: 'tiles' });

  function autosize() {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(260, textarea.scrollHeight) + 'px';
  }

  async function addImages(files) {
    for (const file of files) {
      try {
        const img = await readImage(file);
        if (draft.template === 'recreate' && !draft.reference) draft.reference = img;
        else if (draft.attachments.length < 6) draft.attachments.push(img);
        else toast('Como mucho 6 imágenes por mensaje');
      } catch (e) {
        toast(e.message, 'bad');
      }
    }
    paint();
  }

  function effectiveDpr() {
    return draft.dpr === 'auto' ? guessDpr(draft.reference) : draft.dpr;
  }

  function thumb(img, opts) {
    return h('div', { class: 'attach' },
      h('img', { src: img.dataUrl, alt: img.name }),
      opts.tag ? h('span', { class: 'tag' }, opts.tag) : null,
      h('button', { class: 'rm', type: 'button', title: 'Quitar', 'aria-label': 'Quitar ' + img.name, onclick: opts.onRemove }, icon('x', 12)),
    );
  }

  function paintTop() {
    const recreate = draft.template === 'recreate';
    if (recreate && !draft.reference) {
      const choose = h('button', { type: 'button', onclick: () => chooser.click() }, 'elige un archivo');
      mount(top, h('div', { class: 'drop' },
        icon('image', 30),
        h('b', null, 'Suelta aquí la captura que quieres recrear'),
        h('span', null, 'o pégala con ⌘V, o ', choose),
      ));
      return;
    }
    if (!draft.reference && !draft.attachments.length) return mount(top);
    const strip = h('div', { class: 'attach-strip' });
    if (draft.reference) {
      const r = draft.reference, d = effectiveDpr();
      strip.append(
        thumb(r, { tag: 'Referencia', onRemove: () => { draft.reference = null; paint(); } }),
        h('div', { class: 'attach-meta' },
          h('b', null, r.width + ' × ' + r.height + ' px'), h('br'),
          'Lienzo de ' + Math.ceil(r.width / d) + ' × ' + Math.ceil(r.height / d) + ' a escala ' + d + '×'),
      );
    }
    draft.attachments.forEach((a, i) => strip.append(thumb(a, { onRemove: () => { draft.attachments.splice(i, 1); paint(); } })));
    if (!recreate && !draft.reference && draft.attachments.length) {
      strip.append(h('div', { class: 'attach-meta' },
        '¿Quieres copiarla tal cual?', h('br'),
        h('a', {
          href: '#', onclick: (e) => {
            e.preventDefault();
            draft.reference = draft.attachments.shift();
            draft.template = 'recreate';
            paint();
          },
        }, 'Recrearla idéntica')));
    }
    mount(top, strip);
  }

  function paintBar() {
    const sys = systems.find((x) => x.id === draft.systemId);
    const level = s.fidelity.find((f) => f.passes === draft.passes) || { name: draft.passes === 1 ? '1 ajuste' : draft.passes + ' ajustes' };
    const ready = !draft.sending;
    mount(bar,
      h('button', {
        class: 'btn icon', type: 'button', title: 'Adjuntar imágenes', 'aria-label': 'Adjuntar imágenes',
        onclick: () => chooser.click(),
      }, icon('plus', 18)),
      picker({
        label: 'Sistema', value: sys ? sys.name : 'Ninguno', title: 'Sistema de diseño',
        items: () => [
          { heading: 'Sistema de diseño' },
          { label: 'Ninguno', checked: !draft.systemId, onClick: () => { draft.systemId = null; paintBar(); } },
          ...systems.map((x) => ({ label: x.name, checked: x.id === draft.systemId, onClick: () => { draft.systemId = x.id; paintBar(); } })),
          { sep: true },
          { label: 'Gestionar sistemas…', icon: 'layers', onClick: () => { tab = 'systems'; paintShelf(); shelf.scrollIntoView({ behavior: 'smooth' }); } },
        ],
      }),
      h('span', { class: 'spacer' }),
      draft.reference ? picker({
        label: 'Escala', value: draft.dpr === 'auto' ? 'Auto (' + effectiveDpr() + '×)' : draft.dpr + '×',
        title: 'A qué escala se hizo la captura', align: 'right',
        items: () => [
          { heading: 'Escala de la captura' },
          { label: 'Automática', sub: 'Las capturas de pantallas Retina suelen ser 2×', checked: draft.dpr === 'auto', onClick: () => { draft.dpr = 'auto'; paint(); } },
          ...[1, 2, 3].map((d) => ({
            label: d + '×', sub: 'Lienzo de ' + Math.ceil(draft.reference.width / d) + ' × ' + Math.ceil(draft.reference.height / d),
            checked: draft.dpr === d, onClick: () => { draft.dpr = d; paint(); },
          })),
        ],
      }) : null,
      draft.reference ? picker({
        label: 'Fidelidad', value: level.name, align: 'right', title: 'Cuántas veces compara y corrige',
        items: () => [{ heading: 'Fidelidad' }].concat(s.fidelity.map((f) => ({
          label: f.name, sub: f.hint, checked: f.passes === draft.passes, onClick: () => { draft.passes = f.passes; paintBar(); },
        }))),
      }) : null,
      picker({
        value: modelLabel(draft.model), title: 'Modelo', align: 'right',
        items: () => modelItems(draft.model, (id) => { draft.model = id; paintBar(); }),
      }),
      h('button', { class: 'send', type: 'button', title: 'Crear (Intro)', 'aria-label': 'Crear', disabled: !ready, onclick: submit },
        draft.sending ? h('span', { class: 'spinner' }) : icon('up', 20)),
    );
  }

  function paintTiles() {
    mount(tiles, templates.map((t) => h('button', {
      class: 'tile', type: 'button', 'aria-pressed': String(t.id === draft.template),
      onclick: () => {
        if (t.id !== 'recreate' && draft.reference) {
          draft.attachments.unshift(draft.reference);
          draft.reference = null;
        }
        if (t.id === 'recreate' && !draft.reference && draft.attachments.length) draft.reference = draft.attachments.shift();
        draft.template = t.id;
        paint();
        textarea.focus();
      },
    }, tileIcon(t.id), t.name)));
  }

  function paint() {
    textarea.placeholder = tplOf(draft.template).placeholder;
    paintTop();
    paintBar();
    paintTiles();
  }

  async function submit() {
    if (draft.sending) return;
    const text = textarea.value.trim();
    if (draft.template === 'recreate' && !draft.reference) return toast('Añade la captura que quieres recrear');
    if (!text && !draft.reference && !draft.attachments.length) {
      textarea.focus();
      return toast('Describe lo que quieres diseñar');
    }
    draft.sending = true;
    paintBar();
    try {
      const pack = (a) => ({ name: a.name, dataUrl: a.dataUrl, width: a.width, height: a.height });
      const { project } = await api.createProject({
        template: draft.template,
        text,
        attachments: draft.attachments.map(pack),
        reference: draft.reference ? Object.assign(pack(draft.reference), { dpr: draft.dpr === 'auto' ? null : draft.dpr }) : null,
        model: draft.model,
        passes: draft.passes,
        designSystemId: draft.systemId,
      });
      location.hash = '#/p/' + project.id;
    } catch (e) {
      toast(e.message, 'bad');
      draft.sending = false;
      paintBar();
    }
  }

  textarea.addEventListener('input', autosize);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  textarea.addEventListener('paste', (e) => {
    const files = imagesFromEvent(e);
    if (files.length) {
      e.preventDefault();
      addImages(files);
    }
  });
  let dragDepth = 0;
  composer.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; composer.classList.add('drag'); });
  composer.addEventListener('dragover', (e) => e.preventDefault());
  composer.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; composer.classList.remove('drag'); } });
  composer.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    composer.classList.remove('drag');
    addImages(imagesFromEvent(e));
  });

  // ---------------------------------------------------------------------------- estante
  const shelf = h('section', { class: 'shelf' });

  function projectMenu(btn, p) {
    openMenu(btn, [
      {
        label: 'Renombrar…', icon: 'pencil', onClick: async () => {
          const name = await promptDialog({ title: 'Renombrar proyecto', value: p.name, label: 'Nombre' });
          if (!name) return;
          try { await api.patchProject(p.id, { name }); await loadShelf(); } catch (e) { toast(e.message, 'bad'); }
        },
      },
      {
        label: 'Duplicar', icon: 'copy', onClick: async () => {
          try { await api.duplicateProject(p.id); await loadShelf(); toast('Proyecto duplicado'); } catch (e) { toast(e.message, 'bad'); }
        },
      },
      { sep: true },
      {
        label: 'Eliminar…', icon: 'trash', danger: true, onClick: async () => {
          const ok = await confirmDialog({
            title: '¿Eliminar «' + p.name + '»?',
            text: 'El proyecto sale de la lista y pasa a la carpeta data/trash, de donde puedes recuperarlo a mano.',
            confirm: 'Eliminar', danger: true,
          });
          if (!ok) return;
          try { await api.deleteProject(p.id); await loadShelf(); } catch (e) { toast(e.message, 'bad'); }
        },
      },
    ], { align: 'right' });
  }

  function projectCard(p) {
    const tpl = templates.find((t) => t.id === p.template);
    const more = h('button', { class: 'btn icon sm ghost more', type: 'button', title: 'Más acciones', 'aria-label': 'Más acciones de ' + p.name }, icon('more'));
    more.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); projectMenu(more, p); });
    const detail = p.score ? p.score.detail : null;
    return h('a', { class: 'card', href: '#/p/' + p.id },
      h('div', { class: 'thumb' }, p.hasThumb ? h('img', { src: api.thumbUrl(p.id, p.updatedAt), alt: '', loading: 'lazy' }) : icon('image', 28)),
      h('div', { class: 'info' },
        h('div', { class: 'row' }, h('div', { class: 'name' }, p.name), more),
        h('div', { class: 'meta' },
          h('span', { class: 'when' }, timeAgo(p.updatedAt) + (tpl ? ' · ' + tpl.name : '')),
          detail != null ? h('span', { class: 'chip ' + (scoreClass(detail) === 'good' ? 'good' : scoreClass(detail) === 'mid' ? 'warn' : 'bad'), title: 'Coincidencia con la captura' }, pct(detail)) : null),
      ),
      p.running ? h('span', { class: 'chip accent live' }, h('span', { class: 'spinner' }), 'Trabajando') : null,
    );
  }

  function editSystem(sys) {
    const name = h('input', { class: 'input', value: sys ? sys.name : '', placeholder: 'Marca Koru', maxlength: 80 });
    const content = h('textarea', { class: 'input', rows: 16, value: sys ? sys.content : '', placeholder: SYSTEM_EXAMPLE, style: { fontFamily: 'var(--font-mono)', fontSize: '12.5px' } });
    openModal({
      title: sys ? 'Editar sistema de diseño' : 'Nuevo sistema de diseño',
      text: 'Describe colores, tipografías, espaciado y componentes. El agente lo seguirá en los proyectos que lo usen.',
      wide: true,
      body: [h('label', { class: 'field' }, h('span', null, 'Nombre'), name), h('label', { class: 'field' }, h('span', null, 'Guía (Markdown)'), content)],
      actions: [
        { label: 'Cancelar', kind: 'ghost' },
        {
          label: 'Guardar', kind: 'primary', onClick: async () => {
            if (!content.value.trim()) { toast('Escribe la guía del sistema'); return false; }
            const body = { name: name.value.trim() || 'Sistema sin nombre', content: content.value };
            if (sys) await api.saveSystem(sys.id, body);
            else await api.createSystem(body);
            await loadShelf();
            return true;
          },
        },
      ],
    });
  }

  function paintShelf() {
    const head = h('div', { class: 'shelf-head' },
      h('div', { class: 'seg' },
        h('button', { type: 'button', 'aria-pressed': String(tab === 'projects'), onclick: () => { tab = 'projects'; paintShelf(); } }, 'Proyectos'),
        h('button', { type: 'button', 'aria-pressed': String(tab === 'systems'), onclick: () => { tab = 'systems'; paintShelf(); } }, 'Sistemas de diseño'),
      ),
      h('span', { class: 'spacer' }),
    );
    let body;
    if (tab === 'projects') {
      const input = h('input', { class: 'input', type: 'search', placeholder: 'Buscar proyectos', value: query, 'aria-label': 'Buscar proyectos' });
      input.addEventListener('input', () => { query = input.value; paintCards(); });
      head.append(h('div', { class: 'search' }, icon('search'), input));
      body = h('div');
      const paintCards = () => {
        if (projects === null) return mount(body, h('div', { class: 'empty' }, h('span', { class: 'spinner', style: { display: 'inline-block' } })));
        const q = query.trim().toLowerCase();
        const list = q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
        if (!list.length) {
          return mount(body, h('div', { class: 'empty' },
            h('b', null, q ? 'Ningún proyecto coincide' : 'Todavía no hay proyectos'),
            q ? 'Prueba con otra búsqueda.' : 'Describe un diseño arriba o suelta una captura para recrearla.'));
        }
        mount(body, h('div', { class: 'cards' }, list.map(projectCard)));
      };
      paintCards();
    } else {
      head.append(h('button', { class: 'btn', type: 'button', onclick: () => editSystem(null) }, icon('plus'), 'Nuevo sistema'));
      body = h('div');
      if (!systems.length) {
        mount(body, h('div', { class: 'empty' },
          h('b', null, 'Sin sistemas de diseño'),
          'Crea uno a mano, o abre un proyecto y usa «Guardar estilo como sistema» en su menú Exportar.'));
      } else {
        mount(body, systems.map((x) => h('div', { class: 'sys-row' },
          icon('layers', 20),
          h('div', { class: 'grow' },
            h('div', { class: 'name' }, x.name),
            h('div', { class: 'snippet' }, (x.content || '').replace(/[#*`>-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140))),
          h('span', { class: 'meta', style: { color: 'var(--muted)', fontSize: '12.5px' } }, timeAgo(x.updatedAt)),
          h('button', { class: 'btn sm', type: 'button', onclick: () => editSystem(x) }, 'Editar'),
          h('button', {
            class: 'btn sm icon ghost danger', type: 'button', title: 'Eliminar', 'aria-label': 'Eliminar ' + x.name,
            onclick: async () => {
              const ok = await confirmDialog({ title: '¿Eliminar «' + x.name + '»?', text: 'Los proyectos que lo usaban dejarán de seguirlo.', confirm: 'Eliminar', danger: true });
              if (!ok) return;
              try { await api.deleteSystem(x.id); await loadShelf(); } catch (e) { toast(e.message, 'bad'); }
            },
          }, icon('trash')),
        )));
      }
    }
    mount(shelf, head, body);
  }

  async function loadShelf(quiet) {
    try {
      const [a, b] = await Promise.all([api.projects(), api.systems()]);
      if (disposed) return;
      const before = JSON.stringify([projects, systems]);
      projects = a.projects;
      systems = b.systems;
      if (draft.systemId && !systems.some((x) => x.id === draft.systemId)) draft.systemId = null;
      if (quiet && before === JSON.stringify([projects, systems])) return;
      const active = document.activeElement;
      const typing = active && active.type === 'search';
      if (!(quiet && typing)) paintShelf();
      paintBar();
    } catch (e) {
      if (!quiet) toast(e.message, 'bad');
    }
  }

  // ----------------------------------------------------------------------------- montaje
  const quota = quotaButton();
  mount(root, h('div', { class: 'home' },
    h('header', { class: 'topbar' }, brand(), h('span', { class: 'spacer' }), quota, accountButton()),
    h('main', { class: 'home-body scroll' },
      h('section', { class: 'hero' },
        h('h1', null, '¿Qué diseñamos hoy?'),
        composer,
        h('div', { class: 'tray' }, h('h2', null, 'Empieza con una plantilla'), tiles),
      ),
      shelf,
    ),
  ));
  paint();
  paintShelf();
  loadShelf();
  timer = setInterval(() => { if (!document.hidden) loadShelf(true); }, 6000);
  setTimeout(() => textarea.focus(), 50);

  return {
    destroy() {
      disposed = true;
      clearInterval(timer);
      quota.dispose();
    },
  };
}
