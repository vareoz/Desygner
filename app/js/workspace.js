// Espacio de trabajo de un proyecto: chat, vista previa, código, comparación, versiones y exportación.
import { api, followRun } from './api.js';
import { app, inMacApp, modelLabel, modelItems, refreshUsage } from './shared.js';
import {
  h, mount, icon, brand, toast, openMenu, picker, confirmDialog, promptDialog, readImage,
  imagesFromEvent, fileInput, timeAgo, pct, scoreClass, duration, tokens, richText, debounce, download, copyText,
} from './util.js';
import { highlight } from './highlight.js';

const DEVICES = [
  { id: 'canvas', icon: 'frame', label: 'Lienzo del proyecto' },
  { id: 'desktop', icon: 'desktop', label: 'Escritorio · 1440 × 900', w: 1440, h: 900 },
  { id: 'tablet', icon: 'tablet', label: 'Tablet · 820 × 1180', w: 820, h: 1180 },
  { id: 'phone', icon: 'phone', label: 'Móvil · 390 × 844', w: 390, h: 844 },
  { id: 'free', icon: 'expand', label: 'Ocupar todo el espacio' },
];

const TOOL_LABELS = {
  read_file: 'Leyendo', view_file: 'Leyendo', write_file: 'Escribiendo', write_to_file: 'Escribiendo',
  edit_file: 'Editando', replace_file_content: 'Editando', multi_replace_file_content: 'Editando', sed_file: 'Editando',
  list_dir: 'Explorando la carpeta', find_by_name: 'Buscando archivos', grep_search: 'Buscando en el código',
  run_command: 'Comando bloqueado', generate_image: 'Generando una imagen', search_web: 'Buscando en la web',
  read_url_content: 'Leyendo una página', read_url: 'Leyendo una página',
};
const KIND_LABELS = { design: 'Trazo', refine: 'Ajuste visual', review: 'Revisión visual', system: 'Sistema de diseño' };
const TEXT_FILE = /\.(html?|css|js|mjs|json|svg|md|txt)$/i;

function stepText(s) {
  const base = s.path ? s.path.split('/').pop() : '';
  let label = TOOL_LABELS[s.name] || s.name.replace(/_/g, ' ');
  if ((s.name === 'read_file' || s.name === 'view_file') && /\.(png|jpe?g|webp|gif|avif)$/i.test(base)) label = 'Mirando';
  return { label, base };
}

function stepsList(steps, limit) {
  const list = limit ? steps.slice(-limit) : steps;
  return h('div', { class: 'steps' }, list.map((s) => {
    const { label, base } = stepText(s);
    const state = s.state === 'DONE' ? (() => { const i = icon('check'); i.classList.add('ok'); return i; })()
      : s.state === 'ERROR' ? (() => { const i = icon('warn'); i.classList.add('err'); return i; })()
        : h('span', { class: 'spinner', style: { width: '11px', height: '11px', margin: '0 1.5px' } });
    return h('div', { class: 'step', title: s.error || s.command || '' }, state, label, base ? h('code', null, base) : null);
  }));
}

function createEditor({ onChange, onSave }) {
  const pre = h('pre', { 'aria-hidden': 'true' });
  const ta = h('textarea', { spellcheck: false, wrap: 'off', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Código del diseño' });
  const gutter = h('div', { class: 'gutter', 'aria-hidden': 'true' });
  const el = h('div', { class: 'editor scroll' }, h('div', { class: 'inner' }, gutter, h('div', { class: 'area' }, pre, ta)));
  let path = 'index.html', raf = 0, lines = 0;

  function render() {
    raf = 0;
    const v = ta.value;
    pre.innerHTML = highlight(v, path) + '\n'; // highlight() devuelve HTML ya escapado
    const n = v.split('\n').length;
    if (n !== lines) {
      lines = n;
      let s = '';
      for (let i = 1; i <= n; i++) s += i + '\n';
      gutter.textContent = s;
    }
  }
  ta.addEventListener('input', () => {
    if (!raf) raf = requestAnimationFrame(render);
    onChange(ta.value);
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !ta.readOnly) {
      e.preventDefault();
      if (!document.execCommand('insertText', false, '  ')) {
        ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave();
    }
  });
  return {
    el,
    get value() { return ta.value; },
    set(value, newPath) {
      path = newPath || path;
      ta.value = value;
      lines = 0;
      render();
    },
    readOnly(flag) { ta.readOnly = flag; },
  };
}

export function openWorkspace(root, pid) {
  let project = null, disposed = false, stopFollow = null;
  let running = false, quietRun = false, live = null, localNotes = [];
  let pageErrors = [];
  const ui = { view: 'preview', device: 'canvas', fit: true, scale: 1, cmp: 'side', file: 'index.html', stamp: Date.now(), cmpStamp: Date.now(), openSteps: new Set() };
  const draft = { attachments: [], selection: null, picking: false, sending: false };
  const code = { path: null, original: '', dirty: false, loading: false, editor: null };
  const els = {};
  const P = () => app.previewOrigin + '/p/' + pid + '/';

  mount(root, h('div', { class: 'boot' }, h('div', null, h('span', { class: 'spinner' }), ' Abriendo el proyecto…')));

  // ------------------------------------------------------------------------------ carga
  async function load() {
    try {
      project = (await api.project(pid)).project;
    } catch (e) {
      if (disposed) return;
      mount(root, h('div', { class: 'gate' }, h('div', { class: 'gate-card' },
        brand(),
        h('h1', null, e.status === 404 ? 'Este proyecto ya no existe' : 'No pude abrir el proyecto'),
        h('p', null, e.status === 404 ? 'Puede que lo hayas eliminado.' : e.message),
        h('a', { class: 'btn primary', href: '#/' }, 'Volver al inicio'),
      )));
      return;
    }
    if (disposed) return;
    document.title = project.name + ' · ' + app.state.app.name;
    build();
    if (project.run.active) attach(project.run.id, project.run.kind === 'touch' || project.run.kind === 'compare');
  }

  async function sync() {
    try {
      const fresh = (await api.project(pid)).project;
      if (disposed) return;
      project = fresh;
      document.title = project.name + ' · ' + app.state.app.name;
      paintTop();
      paintThread(false);
      paintCanvasBar();
      if (ui.view === 'compare') paintCompare();
      if (ui.view === 'code' && !code.dirty) loadCode(true);
    } catch (e) { /* se reintenta en la próxima acción */ }
  }

  // --------------------------------------------------------------------------- ejecución
  function attach(runId, quiet) {
    if (stopFollow) stopFollow();
    running = true;
    quietRun = !!quiet;
    localNotes = [];
    live = quiet ? null : { label: 'Trazo', kind: 'design', text: '', steps: [], phase: 'Preparando…', lastStep: null };
    stopFollow = followRun(pid, runId, onEvent);
    paintTop();
    paintThread(true);
    paintComposer();
    if (code.editor) code.editor.readOnly(true);
  }

  function upsert(list, item, key) {
    const i = list.findIndex((x) => x[key] === item[key]);
    if (i === -1) list.push(item);
    else list[i] = item;
  }

  const reloadPreview = debounce(() => {
    if (disposed || !els.iframe) return;
    ui.stamp = Date.now();
    pageErrors = [];
    els.iframe.src = previewUrl();
    paintCanvasBar();
  }, 220);

  function onEvent(e) {
    if (disposed) return;
    switch (e.t) {
      case 'phase':
        if (live) { live.phase = e.label; paintLive(); }
        paintTop();
        break;
      case 'turn':
        if (!live) live = { text: '', steps: [] };
        Object.assign(live, { kind: e.kind, label: e.label || KIND_LABELS[e.kind] || 'Trazo', text: '', steps: [], lastStep: null });
        paintLive();
        break;
      case 'delta':
        if (!live) break;
        if (live.lastStep != null && e.step !== live.lastStep && live.text && !live.text.endsWith('\n')) live.text += '\n\n';
        live.lastStep = e.step;
        live.text += e.text;
        paintLive();
        break;
      case 'tool':
        if (!live) break;
        upsert(live.steps, e, 'i');
        paintLive();
        break;
      case 'file':
        reloadPreview();
        break;
      case 'message':
        upsert(project.messages, e.message, 'id');
        if (e.message.role === 'assistant' && live) { live.text = ''; live.steps = []; live.lastStep = null; }
        paintThread(true);
        break;
      case 'version':
        upsert(project.versions, e.version, 'n');
        project.currentVersion = e.version.n;
        paintTop();
        reloadPreview();
        break;
      case 'score': {
        project.score = e.score;
        const v = project.versions.find((x) => x.n === e.version);
        if (v) v.score = e.score;
        ui.cmpStamp = Date.now();
        paintTop();
        if (ui.view === 'compare') paintCompare();
        break;
      }
      case 'reference':
        project.reference = e.reference;
        project.mode = 'recreate';
        project.viewport = { width: e.reference.width, height: e.reference.viewportHeight || e.reference.height };
        ui.cmpStamp = Date.now();
        paintTop();
        layoutFrame();
        paintCanvasBar();
        break;
      case 'project':
        if (e.name) { project.name = e.name; document.title = project.name + ' · ' + app.state.app.name; paintTop(); }
        break;
      case 'restored':
        project.currentVersion = e.version;
        toast('Me quedo con la versión ' + e.version + ': coincidía mejor con la captura');
        paintTop();
        reloadPreview();
        break;
      case 'system':
        toast('Sistema de diseño «' + e.system.name + '» guardado');
        break;
      case 'warn':
        toast(e.message);
        break;
      case 'error':
        localNotes.push({ kind: 'bad', text: e.message });
        paintThread(true);
        break;
      case 'done':
        running = false;
        live = null;
        stopFollow = null;
        if (e.status === 'lost') localNotes.push({ kind: 'warn', text: 'Perdí la conexión con el servidor local. Recarga la página cuando vuelva a estar en marcha.' });
        paintTop();
        paintThread(true);
        paintComposer();
        if (code.editor) code.editor.readOnly(false);
        reloadPreview();
        sync();
        if (!quietRun) refreshUsage(true);
        break;
      default:
        break;
    }
  }

  async function startRun(fn, quiet) {
    if (running) return toast('Espera a que termine la tarea en curso');
    try {
      const { runId } = await fn();
      attach(runId, quiet);
    } catch (e) {
      toast(e.status === 409 ? 'Hay una tarea en marcha en este proyecto. Prueba en unos segundos.' : e.message, 'bad');
    }
  }

  // ----------------------------------------------------------------------- barra superior
  function scoreChip() {
    if (!project.score) return null;
    const d = project.score.detail, cls = scoreClass(d);
    return h('span', {
      class: 'chip ' + (cls === 'good' ? 'good' : cls === 'mid' ? 'warn' : 'bad'),
      title: 'Coincidencia con la captura en las zonas con contenido. En toda la imagen: ' + pct(project.score.global),
    }, pct(d));
  }

  function renameInline() {
    const input = h('input', { class: 'ws-name', value: project.name, maxlength: 80, 'aria-label': 'Nombre del proyecto' });
    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim();
      if (save && name && name !== project.name) {
        try {
          project.name = (await api.patchProject(pid, { name })).project.name;
          document.title = project.name + ' · ' + app.state.app.name;
        } catch (e) { toast(e.message, 'bad'); }
      }
      paintTop();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    els.name.replaceWith(input);
    input.focus();
    input.select();
  }

  function versionItems() {
    const list = project.versions.slice().reverse();
    if (!list.length) return [{ label: 'Todavía no hay versiones', disabled: true }];
    return [{ heading: 'Versiones' }].concat(list.map((v) => ({
      label: 'v' + v.n + ' · ' + (v.label || 'Sin descripción'),
      sub: timeAgo(v.createdAt) + (v.score ? ' · coincide ' + pct(v.score.detail) : '') + (v.n === project.currentVersion ? ' · actual' : ' · pulsa para restaurar'),
      checked: v.n === project.currentVersion,
      onClick: () => { if (v.n !== project.currentVersion) restore(v.n); },
    })));
  }

  async function restore(n) {
    if (running) return toast('Espera a que termine la tarea en curso');
    if (code.dirty && !(await confirmDialog({ title: 'Hay cambios sin guardar en el código', text: 'Si restauras esta versión se pierden.', confirm: 'Restaurar igualmente', danger: true }))) return;
    try {
      project = (await api.restore(pid, n)).project;
      code.dirty = false;
      toast('Versión ' + n + ' restaurada');
      paintTop();
      paintThread(false);
      reloadPreview();
      if (ui.view === 'code') loadCode(true);
      if (project.run.active) attach(project.run.id, true);
    } catch (e) { toast(e.message, 'bad'); }
  }

  async function exportAs(format, label) {
    toast('Preparando ' + label + '…');
    try {
      const blob = await api.exportBlob(pid, format);
      const slug = (project.name || 'diseno').replace(/[\\/:*?"<>|]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'diseno';
      download(blob, slug + '.' + format);
    } catch (e) { toast(e.message, 'bad'); }
  }

  function exportItems() {
    const has = project.files.some((f) => f.path === 'index.html');
    const chrome = app.state.chrome.available;
    return [
      { heading: 'Exportar' },
      { label: 'HTML autónomo', sub: 'Un solo archivo .html con las imágenes incrustadas', icon: 'download', disabled: !has, onClick: () => exportAs('html', 'el HTML') },
      { label: 'Carpeta del proyecto', sub: 'Archivo .zip con el HTML y sus recursos', icon: 'download', disabled: !has, onClick: () => exportAs('zip', 'el ZIP') },
      { label: 'Imagen PNG', sub: 'Captura de la página completa a 2×', icon: 'image', disabled: !has || !chrome, onClick: () => exportAs('png', 'la imagen') },
      { label: 'PDF', icon: 'file', disabled: !has || !chrome, onClick: () => exportAs('pdf', 'el PDF') },
      { sep: true },
      {
        label: 'Copiar el código', icon: 'copy', disabled: !has, onClick: async () => {
          try {
            const { content } = await api.file(pid, 'index.html');
            toast((await copyText(content)) ? 'Código copiado' : 'No pude copiar', undefined);
          } catch (e) { toast(e.message, 'bad'); }
        },
      },
      { label: inMacApp ? 'Abrir en el navegador' : 'Abrir en una pestaña', icon: 'external', disabled: !has, onClick: () => window.open(P() + encodeURI(ui.file), '_blank', 'noopener') },
      { sep: true },
      { heading: 'Agente' },
      {
        label: 'Revisar visualmente', sub: 'El agente mira una captura de su página y corrige fallos', icon: 'eye',
        disabled: !has || !chrome || running, onClick: () => startRun(() => api.review(pid)),
      },
      {
        label: 'Guardar estilo como sistema…', sub: 'Extrae colores, tipografía y componentes para reutilizarlos', icon: 'layers',
        disabled: !has || running, onClick: async () => {
          const name = await promptDialog({ title: 'Guardar estilo como sistema de diseño', label: 'Nombre del sistema', value: project.name, confirm: 'Extraer' });
          if (name) startRun(() => api.extractSystem(pid, name));
        },
      },
    ];
  }

  function setView(view) {
    if (view === 'compare' && !project.reference) return;
    ui.view = view;
    els.previewView.hidden = view !== 'preview';
    els.compareView.hidden = view !== 'compare';
    els.codeView.hidden = view !== 'code';
    paintTop();
    if (view === 'preview') layoutFrame();
    if (view === 'compare') paintCompare();
    if (view === 'code') loadCode(false);
  }

  function paintTop() {
    if (!els.top) return;
    els.name = h('button', { class: 'ws-name', type: 'button', title: 'Renombrar', onclick: renameInline }, project.name);
    const status = running && !quietRun
      ? h('span', { class: 'chip accent' }, h('span', { class: 'spinner', style: { width: '11px', height: '11px' } }), (live && live.phase) || 'Trabajando…')
      : null;
    const viewBtn = (id, ic, label, disabled, title) => h('button', {
      type: 'button', 'aria-pressed': String(ui.view === id), disabled, title: title || label, onclick: () => setView(id),
    }, icon(ic), label);
    const cur = project.versions.find((v) => v.n === project.currentVersion);
    mount(els.top,
      h('a', { class: 'btn icon ghost', href: '#/', title: 'Volver al inicio', 'aria-label': 'Volver al inicio' }, icon('left', 18)),
      els.name,
      status,
      project.reference ? scoreChip() : null,
      h('span', { class: 'spacer' }),
      h('div', { class: 'seg' },
        viewBtn('preview', 'eye', 'Vista previa'),
        viewBtn('code', 'code', 'Código'),
        viewBtn('compare', 'compare', 'Comparar', !project.reference, project.reference ? 'Comparar con la captura' : 'Disponible en proyectos creados desde una captura'),
      ),
      h('span', { class: 'spacer' }),
      // Siempre presente para que la barra no salte al cambiar de vista; solo actúa en la vista previa.
      h('div', { class: 'seg icons', style: { visibility: ui.view === 'preview' ? 'visible' : 'hidden' } }, DEVICES.map((d) => h('button', {
        type: 'button', title: d.label, 'aria-label': d.label, 'aria-pressed': String(ui.device === d.id),
        disabled: ui.view !== 'preview',
        onclick: () => { ui.device = d.id; paintTop(); layoutFrame(); paintCanvasBar(); },
      }, icon(d.icon)))),
      picker({ value: cur ? 'v' + cur.n : 'Versiones', title: 'Historial de versiones', items: versionItems, align: 'right' }),
      (() => {
        const b = h('button', { class: 'btn primary', type: 'button' }, 'Exportar', icon('chev', 14));
        b.addEventListener('click', () => openMenu(b, exportItems(), { align: 'right' }));
        return b;
      })(),
    );
  }

  // --------------------------------------------------------------------------------- chat
  function errorNote(m) {
    let text = m.error || 'Algo falló en este turno.';
    let action = null;
    if (m.errorKind === 'auth') {
      text = 'La sesión de Google ha caducado.';
      action = h('button', { class: 'btn sm', type: 'button', onclick: () => app.reboot() }, 'Iniciar sesión');
    } else if (m.errorKind === 'quota') {
      text = 'Se ha agotado la cuota de tu plan por ahora. Vuelve a intentarlo cuando se renueve.';
    } else if (m.errorKind === 'model') {
      text = 'Ese modelo ya no está disponible. Elige otro en el selector del mensaje.';
    }
    return h('div', { class: 'note bad' }, text, action);
  }

  function who(label) {
    const mark = icon('mark', 16);
    mark.classList.add('mark');
    return h('div', { class: 'who' }, mark, label);
  }

  function messageNode(m) {
    if (m.role === 'user') {
      const shots = [];
      if (m.reference) {
        shots.push(h('span', { class: 'ref' },
          h('img', { src: P() + '_studio/reference.png?t=' + ((project.reference || {}).at || ''), alt: 'Captura de referencia' }),
          h('span', null, 'Referencia')));
      }
      for (const a of m.attachments || []) shots.push(h('img', { src: P() + a.path, alt: a.name, title: a.name }));
      return h('div', { class: 'msg user' },
        shots.length ? h('div', { class: 'shots' }, shots) : null,
        m.selection ? h('span', { class: 'chip accent', title: m.selection.selector || '' }, icon('pointer', 12), m.selection.label || 'elemento') : null,
        m.text ? h('div', { class: 'bubble' }, m.text) : null,
      );
    }
    let label = KIND_LABELS[m.kind] || 'Trazo';
    if (m.kind === 'refine' && m.index) label += ' ' + m.index + ' de ' + m.total;
    const steps = m.steps || [];
    const open = ui.openSteps.has(m.id);
    const foot = [];
    if (m.version) foot.push(h('span', { class: 'chip' }, 'v' + m.version));
    if (m.scoreBefore != null && m.scoreAfter != null) {
      foot.push(h('span', { class: 'chip ' + (m.scoreAfter >= m.scoreBefore ? 'good' : 'warn'), title: 'Coincidencia con la captura antes y después' }, pct(m.scoreBefore) + ' → ' + pct(m.scoreAfter)));
    } else if (m.scoreAfter != null) {
      foot.push(h('span', { class: 'chip', title: 'Coincidencia con la captura' }, 'Coincide ' + pct(m.scoreAfter)));
    }
    if (m.unchanged) foot.push(h('span', null, 'Sin cambios'));
    if (m.duration) foot.push(h('span', null, duration(m.duration)));
    if (m.usage && m.usage.total_tokens) foot.push(h('span', null, '· ' + tokens(m.usage.total_tokens)));
    return h('div', { class: 'msg ai' },
      who(label),
      steps.length ? h('button', {
        class: 'steps-toggle', type: 'button', 'aria-expanded': String(open),
        onclick: () => { if (open) ui.openSteps.delete(m.id); else ui.openSteps.add(m.id); paintThread(false); },
      }, steps.length + (steps.length === 1 ? ' paso' : ' pasos'), icon('chev', 12)) : null,
      open ? stepsList(steps) : null,
      m.text ? h('div', { class: 'body' }, richText(m.text)) : null,
      m.status === 'error' ? errorNote(m) : null,
      m.status === 'stopped' ? h('div', { class: 'note info' }, 'Detenido antes de terminar.') : null,
      foot.length ? h('div', { class: 'foot' }, foot) : null,
    );
  }

  function paintLive() {
    if (!els.live) return;
    if (!live) { els.live.hidden = true; return; }
    els.live.hidden = false;
    const stick = nearBottom();
    mount(els.live,
      who(live.label || 'Trazo'),
      live.steps.length ? stepsList(live.steps, 6) : null,
      live.text ? h('div', { class: 'body' }, richText(live.text)) : null,
      h('div', { class: 'status' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), live.phase || 'Trabajando…'),
    );
    if (stick) els.thread.scrollTop = els.thread.scrollHeight;
  }

  function nearBottom() {
    const t = els.thread;
    return t.scrollHeight - t.scrollTop - t.clientHeight < 120;
  }

  function paintThread(stickToEnd) {
    if (!els.thread) return;
    const stick = stickToEnd || nearBottom();
    els.live = h('div', { class: 'msg ai', hidden: true });
    const nodes = project.messages.map(messageNode);
    if (!nodes.length && !running) {
      nodes.push(h('div', { class: 'thread-empty' }, 'Escribe qué quieres diseñar o qué cambiar. Puedes adjuntar imágenes o señalar un elemento de la vista previa.'));
    }
    mount(els.thread, nodes, localNotes.map((n) => h('div', { class: 'note ' + n.kind }, n.text)), els.live);
    paintLive();
    if (stick) els.thread.scrollTop = els.thread.scrollHeight;
  }

  function autosize() {
    els.textarea.style.height = 'auto';
    els.textarea.style.height = Math.min(200, els.textarea.scrollHeight) + 'px';
  }

  async function addImages(files) {
    for (const f of files) {
      try {
        if (draft.attachments.length >= 6) { toast('Como mucho 6 imágenes por mensaje'); break; }
        draft.attachments.push(await readImage(f));
      } catch (e) { toast(e.message, 'bad'); }
    }
    paintComposer();
  }

  function setPicking(on) {
    draft.picking = on;
    if (on && ui.view !== 'preview') setView('preview');
    try { els.iframe.contentWindow.postMessage({ __trazo: true, type: 'pick', on }, app.previewOrigin); } catch (e) { /* aún cargando */ }
    els.pickHint.hidden = !on;
    paintComposer();
  }

  function paintComposer() {
    if (!els.composerTop) return;
    const top = [];
    if (draft.selection) {
      top.push(h('div', { class: 'target' }, icon('pointer', 13), h('code', { title: draft.selection.selector }, draft.selection.label + (draft.selection.text ? ' · ' + draft.selection.text.slice(0, 40) : '')),
        h('button', { type: 'button', title: 'Quitar', 'aria-label': 'Quitar el elemento señalado', onclick: () => { draft.selection = null; paintComposer(); } }, icon('x', 12))));
    }
    if (draft.attachments.length) {
      top.push(h('div', { class: 'attach-strip' }, draft.attachments.map((a, i) => h('div', { class: 'attach' },
        h('img', { src: a.dataUrl, alt: a.name }),
        h('button', { class: 'rm', type: 'button', title: 'Quitar', 'aria-label': 'Quitar ' + a.name, onclick: () => { draft.attachments.splice(i, 1); paintComposer(); } }, icon('x', 12))))));
    }
    mount(els.composerTop, top);
    const busy = running && !quietRun;
    mount(els.composerBar,
      h('button', { class: 'btn icon sm ghost', type: 'button', title: 'Adjuntar imágenes', 'aria-label': 'Adjuntar imágenes', onclick: () => els.chooser.click() }, icon('plus', 17)),
      h('button', {
        class: 'btn icon sm ghost', type: 'button', 'aria-pressed': String(draft.picking),
        title: 'Señalar un elemento de la vista previa', 'aria-label': 'Señalar un elemento de la vista previa',
        onclick: () => setPicking(!draft.picking),
      }, icon('pointer', 16)),
      h('span', { class: 'spacer' }),
      picker({
        value: modelLabel(project.model).replace(/^Gemini\s+/i, ''), title: 'Modelo: ' + modelLabel(project.model), align: 'right',
        items: () => modelItems(project.model, async (id) => {
          project.model = id;
          paintComposer();
          try { await api.patchProject(pid, { model: id }); } catch (e) { toast(e.message, 'bad'); }
        }),
      }),
      busy
        ? h('button', { class: 'send stop', type: 'button', title: 'Detener', 'aria-label': 'Detener', onclick: () => api.stop(pid).catch((e) => toast(e.message, 'bad')) }, icon('stop', 18))
        : h('button', { class: 'send', type: 'button', title: 'Enviar (Intro)', 'aria-label': 'Enviar', disabled: draft.sending, onclick: send },
          draft.sending ? h('span', { class: 'spinner' }) : icon('up', 18)),
    );
    els.textarea.placeholder = project.versions.length ? 'Pide un cambio…' : 'Describe lo que quieres diseñar…';
  }

  async function send() {
    if (draft.sending) return;
    if (running) return toast('Espera a que termine la tarea en curso');
    const text = els.textarea.value.trim();
    if (!text && !draft.attachments.length) return els.textarea.focus();
    if (draft.picking) setPicking(false);
    draft.sending = true;
    paintComposer();
    try {
      const { runId } = await api.message(pid, {
        text,
        attachments: draft.attachments.map((a) => ({ name: a.name, dataUrl: a.dataUrl, width: a.width, height: a.height })),
        selection: draft.selection,
        model: project.model,
      });
      els.textarea.value = '';
      autosize();
      draft.attachments = [];
      draft.selection = null;
      draft.sending = false;
      attach(runId);
    } catch (e) {
      draft.sending = false;
      paintComposer();
      toast(e.status === 409 ? 'Hay una tarea en marcha en este proyecto. Prueba en unos segundos.' : e.message, 'bad');
    }
  }

  // -------------------------------------------------------------------------- vista previa
  function previewUrl() {
    return P() + encodeURI(ui.file) + '?__studio=1&t=' + ui.stamp;
  }

  function deviceSize() {
    if (ui.device === 'free') return null;
    if (ui.device === 'canvas') return { w: project.viewport.width, h: project.viewport.height };
    const d = DEVICES.find((x) => x.id === ui.device);
    return { w: d.w, h: d.h };
  }

  function layoutFrame() {
    if (!els.stage || ui.view !== 'preview') return;
    const size = deviceSize();
    const stage = els.stage, holder = els.holder, frame = els.iframe;
    stage.classList.toggle('free', !size);
    stage.classList.toggle('fit', !!size && ui.fit);
    if (!size) {
      holder.removeAttribute('style');
      frame.removeAttribute('style');
      ui.scale = 1;
      return;
    }
    const pad = 26;
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const scale = ui.fit ? Math.max(0.05, Math.min(1, (sw - pad * 2) / size.w, (sh - pad * 2) / size.h)) : 1;
    frame.style.width = size.w + 'px';
    frame.style.height = size.h + 'px';
    holder.style.width = size.w + 'px';
    holder.style.height = size.h + 'px';
    holder.style.transform = 'scale(' + scale + ')';
    holder.style.left = Math.max(pad, (sw - size.w * scale) / 2) + 'px';
    holder.style.top = Math.max(pad, (sh - size.h * scale) / 2) + 'px';
    if (ui.scale !== scale) {
      ui.scale = scale;
      paintCanvasBar();
    }
  }

  function paintCanvasBar() {
    if (!els.canvasBar) return;
    const size = deviceSize();
    const pages = project.files.filter((f) => /\.html?$/i.test(f.path)).map((f) => f.path);
    if (pages.length && !pages.includes(ui.file)) ui.file = pages.includes('index.html') ? 'index.html' : pages[0];
    const label = size ? size.w + ' × ' + size.h + ' · ' + Math.round(ui.scale * 100) + ' %' : 'Ancho libre · 100 %';
    let pageSel = null;
    if (pages.length > 1) {
      pageSel = h('select', { 'aria-label': 'Página', onchange: (e) => { ui.file = e.target.value; reloadPreview(); } },
        pages.map((p) => { const o = h('option', { value: p }, p); o.selected = p === ui.file; return o; }));
    }
    let errBtn = null;
    if (pageErrors.length) {
      errBtn = h('button', { class: 'err', type: 'button' }, icon('warn', 13), pageErrors.length + (pageErrors.length === 1 ? ' error de JavaScript' : ' errores de JavaScript'));
      errBtn.addEventListener('click', () => openMenu(errBtn, [
        { heading: 'Errores del diseño' },
        ...pageErrors.slice(0, 6).map((x) => ({ label: x.message, sub: x.line ? 'línea ' + x.line : '', disabled: true })),
        { sep: true },
        {
          label: 'Pedir al agente que los corrija', icon: 'wand', onClick: () => {
            els.textarea.value = 'Corrige estos errores de JavaScript de la página:\n' + pageErrors.slice(0, 6).map((x) => '- ' + x.message + (x.line ? ' (línea ' + x.line + ')' : '')).join('\n');
            autosize();
            els.textarea.focus();
          },
        },
      ], { align: 'right' }));
    }
    mount(els.canvasBar,
      size ? h('button', {
        class: 'btn sm ghost', type: 'button', title: ui.fit ? 'Ver a tamaño real' : 'Ajustar al espacio',
        onclick: () => { ui.fit = !ui.fit; layoutFrame(); paintCanvasBar(); },
      }, label) : h('span', null, label),
      pageSel,
      h('span', { class: 'spacer' }),
      errBtn,
      h('button', { class: 'btn sm icon ghost', type: 'button', title: 'Recargar la vista previa', 'aria-label': 'Recargar la vista previa', onclick: () => reloadPreview() }, icon('refresh', 14)),
    );
  }

  function onMessage(e) {
    if (e.origin !== app.previewOrigin || !els.iframe || e.source !== els.iframe.contentWindow) return;
    const m = e.data;
    if (!m || m.__trazo !== true) return;
    if (m.type === 'picked') {
      draft.selection = { selector: m.selector, label: m.label, text: m.text, html: m.html };
      draft.picking = false;
      els.pickHint.hidden = true;
      paintComposer();
      els.textarea.focus();
    } else if (m.type === 'pick-cancel') {
      draft.picking = false;
      els.pickHint.hidden = true;
      paintComposer();
    } else if (m.type === 'error') {
      if (pageErrors.length < 20 && !pageErrors.some((x) => x.message === m.message)) {
        pageErrors.push({ message: String(m.message || ''), line: m.line || 0 });
        paintCanvasBar();
      }
    } else if (m.type === 'ready' && draft.picking) {
      setPicking(true); // la página se recargó mientras se señalaba
    }
  }

  // ------------------------------------------------------------------------------ comparar
  function paintCompare() {
    if (!els.compareView || !project.reference) return;
    const t = '?t=' + ui.cmpStamp;
    const refSrc = P() + '_studio/reference.png' + t;
    const renSrc = P() + '_studio/render.png' + t;
    const sc = project.score;
    const modes = [['side', 'Lado a lado'], ['wipe', 'Deslizador'], ['diff', 'Diferencias']];
    let view;
    if (!sc) {
      view = h('div', { class: 'cmp-one' }, h('div', { class: 'cmp-pane' }, h('h3', null, 'Captura original'), h('img', { src: refSrc, alt: 'Captura original' })));
    } else if (ui.cmp === 'side') {
      view = h('div', { class: 'cmp-side' },
        h('div', { class: 'cmp-pane' }, h('h3', null, 'Captura original'), h('img', { src: refSrc, alt: 'Captura original' })),
        h('div', { class: 'cmp-pane' }, h('h3', null, 'Tu diseño en código'), h('img', { src: renSrc, alt: 'Render del diseño' })),
      );
    } else if (ui.cmp === 'diff') {
      view = h('div', { class: 'cmp-one' }, h('div', { class: 'cmp-pane' },
        h('h3', null, 'En magenta, los píxeles que no coinciden'),
        h('img', { src: P() + '_studio/diff.png' + t, alt: 'Mapa de diferencias' })));
    } else {
      const topImg = h('img', { src: refSrc, alt: 'Captura original' });
      const top = h('div', { class: 'top' }, topImg);
      const handle = h('div', { class: 'handle', role: 'slider', tabindex: 0, 'aria-label': 'Posición del deslizador', 'aria-valuemin': 0, 'aria-valuemax': 100 });
      const wipe = h('div', { class: 'wipe' }, h('img', { src: renSrc, alt: 'Render del diseño' }), top, handle,
        h('span', { class: 'lab l' }, 'Original'), h('span', { class: 'lab r' }, 'Código'));
      let pos = 0.5;
      const place = () => {
        const w = wipe.clientWidth;
        top.style.width = pos * 100 + '%';
        topImg.style.width = w + 'px';
        handle.style.left = 'calc(' + pos * 100 + '% - 1px)';
        handle.setAttribute('aria-valuenow', Math.round(pos * 100));
      };
      const move = (e) => {
        const r = wipe.getBoundingClientRect();
        pos = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        place();
      };
      wipe.addEventListener('pointerdown', (e) => { wipe.setPointerCapture(e.pointerId); move(e); });
      wipe.addEventListener('pointermove', (e) => { if (e.buttons & 1) move(e); });
      handle.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft') pos = Math.max(0, pos - 0.02);
        else if (e.key === 'ArrowRight') pos = Math.min(1, pos + 0.02);
        else return;
        place();
      });
      new ResizeObserver(place).observe(wipe);
      view = wipe;
    }
    const scoreBox = sc ? h('span', { class: 'score ' + scoreClass(sc.detail), title: 'Porcentaje de píxeles que coinciden, con 1 px de margen para el suavizado' },
      'Coincidencia', h('b', null, pct(sc.detail)), 'en el contenido ·', h('b', null, pct(sc.global)), 'en total') : h('span', { class: 'score' }, 'Todavía sin comparar');
    mount(els.compareView,
      h('div', { class: 'cmp-bar' },
        h('div', { class: 'seg' }, modes.map(([id, label]) => h('button', {
          type: 'button', 'aria-pressed': String(ui.cmp === id), disabled: !sc, onclick: () => { ui.cmp = id; paintCompare(); },
        }, label))),
        scoreBox,
        h('span', { class: 'spacer' }),
        h('button', {
          class: 'btn sm', type: 'button', disabled: running || !sc, title: 'El agente mira las diferencias y corrige una vez más',
          onclick: () => startRun(() => api.refine(pid, 1)),
        }, icon('wand', 14), 'Ajustar otra vez'),
        h('button', { class: 'btn sm ghost', type: 'button', disabled: running, onclick: () => els.refChooser.click() }, icon('image', 14), 'Cambiar captura'),
      ),
      h('div', { class: 'cmp-view scroll' }, view),
    );
  }

  async function changeReference(file) {
    if (!file) return;
    let img;
    try { img = await readImage(file); } catch (e) { return toast(e.message, 'bad'); }
    const ok = await confirmDialog({
      title: '¿Recrear con esta otra captura?',
      text: 'El agente rehará el diseño para que coincida con la nueva imagen. Las versiones anteriores se conservan.',
      confirm: 'Recrear',
    });
    if (!ok) return;
    startRun(() => api.message(pid, {
      text: '', reference: { name: img.name, dataUrl: img.dataUrl, dpr: null }, passes: project.fidelity, model: project.model,
    }));
  }

  // -------------------------------------------------------------------------------- código
  function textFiles() {
    return project.files.filter((f) => TEXT_FILE.test(f.path)).map((f) => f.path);
  }

  function paintCodeBar() {
    const files = textFiles();
    const sel = files.length > 1 ? h('select', {
      class: 'input', style: { width: 'auto', height: '30px' }, 'aria-label': 'Archivo',
      onchange: async (e) => {
        if (code.dirty && !(await confirmDialog({ title: 'Hay cambios sin guardar', text: 'Si cambias de archivo se pierden.', confirm: 'Cambiar igualmente', danger: true }))) {
          e.target.value = code.path;
          return;
        }
        code.path = e.target.value;
        code.dirty = false;
        loadCode(true);
      },
    }, files.map((p) => { const o = h('option', { value: p }, p); o.selected = p === code.path; return o; }))
      : h('span', { class: 'chip' }, icon('file', 12), code.path || 'index.html');
    mount(els.codeBar,
      sel,
      code.dirty ? h('span', { class: 'dirty' }, 'Cambios sin guardar') : null,
      running ? h('span', { class: 'chip' }, 'Solo lectura mientras trabaja el agente') : null,
      h('span', { class: 'spacer' }),
      h('button', {
        class: 'btn sm ghost', type: 'button',
        onclick: async () => toast((await copyText(code.editor.value)) ? 'Código copiado' : 'No pude copiar'),
      }, icon('copy', 14), 'Copiar'),
      h('button', { class: 'btn sm primary', type: 'button', disabled: !code.dirty || running, onclick: saveCode }, 'Guardar'),
    );
  }

  async function loadCode(force) {
    if (!els.codeView) return;
    const files = textFiles();
    if (!code.editor) {
      code.editor = createEditor({
        onChange: (v) => {
          const dirty = v !== code.original;
          if (dirty !== code.dirty) { code.dirty = dirty; paintCodeBar(); }
        },
        onSave: saveCode,
      });
      els.codeBar = h('div', { class: 'code-bar' });
      mount(els.codeView, els.codeBar, code.editor.el);
    }
    if (!code.path || !files.includes(code.path)) code.path = files.includes('index.html') ? 'index.html' : files[0] || 'index.html';
    paintCodeBar();
    code.editor.readOnly(running);
    if (code.loading || (code.dirty && !force)) return;
    if (!files.length) { code.original = ''; code.editor.set('', code.path); return; }
    code.loading = true;
    try {
      const { content } = await api.file(pid, code.path);
      if (!code.dirty || force) {
        code.original = content;
        code.dirty = false;
        code.editor.set(content, code.path);
      }
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      code.loading = false;
      paintCodeBar();
    }
  }

  async function saveCode() {
    if (!code.dirty || running) return;
    try {
      const value = code.editor.value;
      const res = await api.saveFile(pid, code.path, value);
      project = res.project;
      code.original = value;
      code.dirty = false;
      toast(res.version ? 'Guardado como versión ' + res.version.n : 'Guardado');
      paintTop();
      paintCodeBar();
      reloadPreview();
      if (project.run.active) attach(project.run.id, true);
    } catch (e) {
      toast(e.status === 409 ? 'El agente está trabajando: guarda cuando termine.' : e.message, 'bad');
    }
  }

  // ------------------------------------------------------------------------------ montaje
  function build() {
    els.top = h('header', { class: 'ws-top' });
    els.thread = h('div', { class: 'thread scroll' });
    els.textarea = h('textarea', { rows: 1, 'aria-label': 'Mensaje para el agente', spellcheck: true });
    els.composerTop = h('div');
    els.composerBar = h('div', { class: 'composer-bar' });
    els.chooser = fileInput((files) => addImages(files));
    els.refChooser = fileInput((files) => changeReference(files[0]), { multiple: false, label: 'Elegir otra captura de referencia' });
    const composer = h('div', { class: 'composer' }, els.composerTop, els.textarea, els.composerBar, els.chooser, els.refChooser);

    els.iframe = h('iframe', {
      class: 'frame', title: 'Vista previa del diseño', src: previewUrl(), referrerpolicy: 'no-referrer',
      sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock allow-downloads',
    });
    els.holder = h('div', { class: 'frame-holder' }, els.iframe);
    els.pickHint = h('span', { class: 'chip accent picking-hint', hidden: true }, icon('pointer', 12), 'Haz clic en un elemento · Esc para cancelar');
    els.stage = h('div', { class: 'stage fit scroll' }, els.holder);
    els.canvasBar = h('div', { class: 'canvas-bar' });
    els.previewView = h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1', minHeight: '0', position: 'relative' } }, els.pickHint, els.stage, els.canvasBar);
    els.compareView = h('div', { class: 'cmp', hidden: true });
    els.codeView = h('div', { class: 'code', hidden: true });

    els.textarea.addEventListener('input', autosize);
    els.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send();
      }
    });
    els.textarea.addEventListener('paste', (e) => {
      const files = imagesFromEvent(e);
      if (files.length) { e.preventDefault(); addImages(files); }
    });
    let depth = 0;
    composer.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; composer.classList.add('drag'); });
    composer.addEventListener('dragover', (e) => e.preventDefault());
    composer.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; composer.classList.remove('drag'); } });
    composer.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; composer.classList.remove('drag'); addImages(imagesFromEvent(e)); });

    mount(root, h('div', { class: 'ws' },
      els.top,
      h('aside', { class: 'ws-chat' }, els.thread, h('div', { class: 'chat-compose' }, composer)),
      h('section', { class: 'ws-canvas' }, els.previewView, els.compareView, els.codeView),
    ));
    els.resize = new ResizeObserver(() => layoutFrame());
    els.resize.observe(els.stage);
    window.addEventListener('message', onMessage);
    paintTop();
    paintThread(true);
    paintComposer();
    layoutFrame();
    paintCanvasBar();
    setTimeout(() => els.textarea.focus(), 60);
  }

  load();

  return {
    destroy() {
      disposed = true;
      if (stopFollow) stopFollow();
      if (els.resize) els.resize.disconnect();
      window.removeEventListener('message', onMessage);
      document.title = app.state.app.name;
    },
  };
}
