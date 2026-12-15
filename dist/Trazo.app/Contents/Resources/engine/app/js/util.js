// Utilidades de interfaz: creación de nodos, iconos, formatos, menús, diálogos y avisos.

const SVG_NS = 'http://www.w3.org/2000/svg';

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null) continue;
      // Propiedades del elemento: se asignan también cuando valen false (p. ej. spellcheck).
      if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'readOnly' || k === 'spellcheck') { el[k] = v; continue; }
      if (v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(el, children);
  return el;
}

export function add(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) add(el, c);
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function mount(el, ...children) {
  el.replaceChildren();
  return add(el, children);
}

// ------------------------------------------------------------------------------ iconos
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  clip: '<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.8 1.8 0 0 1-2.6-2.6l7.7-7.7"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4.5 4"/>',
  frame: '<path d="M7 3v18M17 3v18M3 7h18M3 17h18"/>',
  desktop: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>',
  tablet: '<rect x="6" y="3" width="12" height="18" rx="2.2"/><path d="M11 18h2"/>',
  phone: '<rect x="7.5" y="3" width="9" height="18" rx="2.2"/><path d="M11 18h2"/>',
  expand: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>',
  code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  compare: '<rect x="3.5" y="5" width="7" height="14" rx="1.5"/><rect x="13.5" y="5" width="7" height="14" rx="1.5"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  external: '<path d="M14 5h5v5M19 5l-8 8M11 6H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-4"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5"/>',
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3"/>',
  history: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/>',
  restore: '<path d="M5 9h9a5 5 0 0 1 0 10H9M5 9l4-4M5 9l4 4"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  spark: '<path d="M12 4l1.8 5.2L19 11l-5.2 1.8L12 18l-1.8-5.2L5 11l5.2-1.8L12 4z"/>',
  pointer: '<path d="M6 4l12 7-5.2 1.4L11 18 6 4z"/>',
  sun: '<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M5.6 18.4l1.6-1.6M16.8 7.2l1.6-1.6"/>',
  moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
  logout: '<path d="M10 5H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  refresh: '<path d="M19 12a7 7 0 1 1-2.2-5.1M19 5v4h-4"/>',
  layers: '<path d="M12 4l8 4.5-8 4.5-8-4.5L12 4zM4 13l8 4.5 8-4.5"/>',
  more: '<circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  warn: '<path d="M12 4.5l8.5 14.5h-17L12 4.5zM12 10v4.5M12 17v.5"/>',
  file: '<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5H7a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5v4h4"/>',
  wand: '<path d="M5 19L15 9M14 5l.8 2.2L17 8l-2.2.8L14 11l-.8-2.2L11 8l2.2-.8L14 5z"/>',
  sliders: '<path d="M5 7h9M18 7h1M5 17h1M10 17h9M16 5v4M8 15v4"/>',
  gauge: '<path d="M5 17a8 8 0 1 1 14 0M12 13l3.5-4"/>',
  user: '<circle cx="12" cy="9" r="3.5"/><path d="M5 20c1-3.5 3.8-5 7-5s6 1.5 7 5"/>',
  mark: '<path d="M4 18C8 4 16 20 20 6" stroke-width="2.3"/><rect x="2.4" y="16.4" width="3.2" height="3.2" rx=".7" fill="currentColor" stroke="none"/><rect x="18.4" y="4.4" width="3.2" height="3.2" rx=".7" fill="currentColor" stroke="none"/>',
};

// Iconos de plantilla, dibujados sobre una rejilla de 40 px.
const TILE_ICONS = {
  recreate: '<path d="M8 14v-4a2 2 0 0 1 2-2h4M26 8h4a2 2 0 0 1 2 2v4M32 26v4a2 2 0 0 1-2 2h-4M14 32h-4a2 2 0 0 1-2-2v-4"/><path d="M17 16l-4 4 4 4M23 16l4 4-4 4"/>',
  blank: '<path d="M12 7h11l6 6v19a1 1 0 0 1-1 1H12a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM23 7v6h6"/>',
  landing: '<rect x="6" y="9" width="28" height="22" rx="3"/><path d="M6 15h28M11 20h9M11 24h6"/><rect x="24" y="19.5" width="6" height="7" rx="1.2"/>',
  app: '<rect x="13" y="5" width="14" height="30" rx="3"/><path d="M18 9h4M17 16h6M17 20h6M17 24h4"/>',
  dashboard: '<rect x="6" y="8" width="28" height="24" rx="3"/><path d="M15 8v24M20 26v-5M24 26v-9M28 26v-7"/>',
  slides: '<rect x="5" y="9" width="30" height="18" rx="2.5"/><path d="M20 27v5M14 33h12M11 15h8M11 19h5"/>',
  doc: '<rect x="11" y="6" width="18" height="28" rx="2"/><path d="M15 13h10M15 18h10M15 23h10M15 28h6"/>',
  wireframe: '<rect x="7" y="8" width="26" height="24" rx="2" stroke-dasharray="3 2.5"/><path d="M11 12h18v9H11zM11 12l18 9M29 12l-18 9M11 26h10"/>',
  animation: '<rect x="6" y="8" width="28" height="18" rx="3"/><path d="M18 13l6 4-6 4z"/><path d="M8 32h12M30 32h2"/><circle cx="25" cy="32" r="2.2"/>',
  email: '<rect x="6" y="10" width="28" height="20" rx="3"/><path d="M7 12.5l13 9.5 13-9.5"/>',
  '3d': '<path d="M20 6l12 6.5v14L20 33 8 26.5v-14L20 6zM8 12.5L20 19l12-6.5M20 19v14"/>',
  palette: '<circle cx="14" cy="15" r="6"/><circle cx="26" cy="15" r="6"/><circle cx="20" cy="25" r="6"/>',
};

function svg(inner, size, box, stroke) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 ' + box + ' ' + box);
  el.setAttribute('width', size);
  el.setAttribute('height', size);
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', 'currentColor');
  el.setAttribute('stroke-width', stroke);
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = inner; // cadenas estáticas definidas arriba
  return el;
}

export function icon(name, size = 16) {
  return svg(ICONS[name] || '', size, 24, 1.7);
}

export function tileIcon(name) {
  return svg(TILE_ICONS[name] || TILE_ICONS.blank, 40, 40, 1.5);
}

export function brand(small) {
  const mark = icon('mark', small ? 20 : 26);
  mark.classList.add('mark');
  return h('a', { class: 'brand', href: '#/', title: 'Inicio' }, mark, small ? null : h('b', null, 'Trazo'));
}

// ----------------------------------------------------------------------------- formatos
export function pct(n, digits = 1) {
  if (n == null || isNaN(n)) return '—';
  const v = Math.floor(n * Math.pow(10, digits)) / Math.pow(10, digits); // sin redondear al alza: 99,97 no es 100
  return v.toFixed(digits).replace('.', ',').replace(/,0+$/, '') + ' %';
}

export function scoreClass(n) {
  return n >= 95 ? 'good' : n >= 80 ? 'mid' : 'low';
}

export function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 50) return 'ahora';
  if (s < 3600) return 'hace ' + Math.round(s / 60) + ' min';
  if (s < 86400) return 'hace ' + Math.round(s / 3600) + ' h';
  if (s < 2 * 86400) return 'ayer';
  if (s < 30 * 86400) return 'hace ' + Math.round(s / 86400) + ' días';
  return new Date(ts * 1000).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function duration(sec) {
  sec = Math.round(sec || 0);
  if (sec < 60) return sec + ' s';
  return Math.floor(sec / 60) + ' min ' + (sec % 60 ? (sec % 60) + ' s' : '');
}

export function tokens(n) {
  if (!n) return '';
  if (n < 1000) return n + ' tokens';
  return (n / 1000).toFixed(n < 10000 ? 1 : 0).replace('.', ',') + ' k tokens';
}

export function untilReset(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  let m = Math.max(0, Math.round((t - Date.now()) / 60000));
  if (m < 60) return 'se renueva en ' + m + ' min';
  const hrs = Math.floor(m / 60);
  if (hrs < 24) return 'se renueva en ' + hrs + ' h ' + (m % 60) + ' min';
  return 'se renueva en ' + Math.floor(hrs / 24) + ' d ' + (hrs % 24) + ' h';
}

export function debounce(fn, ms) {
  let t = 0;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

// -------------------------------------------------------------------- texto con formato
function inline(text) {
  // `código`, **negrita**, *cursiva* y enlaces; todo se crea como nodos, nunca como HTML.
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let i = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > i) out.push(text.slice(i, m.index));
    if (m[1] != null) out.push(h('code', null, m[1]));
    else if (m[2] != null) out.push(h('strong', null, m[2]));
    else if (m[3] != null) out.push(h('em', null, m[3]));
    else if (/^https?:\/\//i.test(m[5])) out.push(h('a', { href: m[5], target: '_blank', rel: 'noopener noreferrer' }, m[4]));
    else out.push(m[4]);
    i = re.lastIndex;
  }
  if (i < text.length) out.push(text.slice(i));
  return out;
}

export function richText(text) {
  const frag = document.createDocumentFragment();
  const blocks = String(text || '').trim().split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const bullets = lines.every((l) => /^\s*[-*•]\s+/.test(l));
    const numbered = lines.every((l) => /^\s*\d+[.)]\s+/.test(l));
    if (bullets || numbered) {
      const list = h(bullets ? 'ul' : 'ol');
      for (const l of lines) list.appendChild(h('li', null, inline(l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''))));
      frag.appendChild(list);
    } else {
      const p = h('p');
      lines.forEach((l, k) => {
        if (k) p.appendChild(h('br'));
        add(p, inline(l.replace(/^#{1,4}\s+/, '')));
      });
      frag.appendChild(p);
    }
  }
  return frag;
}

// -------------------------------------------------------------------------------- avisos
export function toast(text, kind) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast' + (kind ? ' ' + kind : '') }, text);
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, kind === 'bad' ? 6000 : 3200);
}

// --------------------------------------------------------------------------------- menús
let closeCurrentMenu = null;

export function openMenu(anchor, items, opts = {}) {
  if (closeCurrentMenu) closeCurrentMenu();
  const layer = document.getElementById('layer');
  const menu = h('div', { class: 'menu scroll', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { menu.appendChild(h('div', { class: 'menu-sep' })); continue; }
    if (it.heading) { menu.appendChild(h('div', { class: 'menu-label' }, it.heading)); continue; }
    if (it.node) { menu.appendChild(it.node); continue; }
    const btn = h('button', {
      class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', type: 'button', disabled: !!it.disabled,
      onclick: () => { close(); if (it.onClick) it.onClick(); },
    },
      it.icon ? icon(it.icon) : null,
      h('span', { class: 'grow' }, it.label, it.sub ? h('span', { class: 'sub' }, it.sub) : null),
      it.checked ? (() => { const c = icon('check'); c.classList.add('check'); return c; })() : null,
    );
    menu.appendChild(btn);
  }
  layer.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = opts.align === 'right' ? r.right - mw : r.left;
  left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
  let top = r.bottom + 6;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';

  function onDown(e) { if (!menu.contains(e.target)) close(); }
  function onKey(e) { if (e.key === 'Escape') { close(); anchor.focus && anchor.focus(); } }
  function close() {
    if (closeCurrentMenu !== close) return;
    closeCurrentMenu = null;
    menu.remove();
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
  }
  closeCurrentMenu = close;
  setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
  }, 0);
  return close;
}

export function closeMenus() {
  if (closeCurrentMenu) closeCurrentMenu();
}

/** Botón que muestra «etiqueta: valor» y abre un menú para cambiarlo. */
export function picker({ label, value, title, items, align }) {
  const btn = h('button', { class: 'pick', type: 'button', title: title || label },
    label ? h('span', { class: 'k' }, label) : null,
    h('span', { class: 'v' }, value),
    icon('chev', 14),
  );
  btn.addEventListener('click', () => openMenu(btn, typeof items === 'function' ? items() : items, { align }));
  return btn;
}

// ------------------------------------------------------------------------------ diálogos
export function openModal({ title, text, body, actions = [], wide, onClose }) {
  const layer = document.getElementById('layer');
  const foot = h('div', { class: 'modal-foot' });
  const modal = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', null, title), text ? h('p', null, text) : null),
    body ? h('div', { class: 'modal-body' }, body) : null,
    foot,
  );
  const back = h('div', { class: 'backdrop' }, modal);
  let closed = false;
  function close(result) {
    if (closed) return;
    closed = true;
    back.remove();
    document.removeEventListener('keydown', onKey, true);
    if (onClose) onClose(result);
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  }
  for (const a of actions) {
    const btn = h('button', { class: 'btn ' + (a.kind || ''), type: 'button' }, a.label);
    btn.addEventListener('click', async () => {
      if (!a.onClick) return close();
      btn.disabled = true;
      try {
        const keep = await a.onClick();
        if (keep !== false) close(true);
      } catch (e) {
        toast(e.message || String(e), 'bad');
      } finally {
        btn.disabled = false;
      }
    });
    foot.appendChild(btn);
  }
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey, true);
  layer.appendChild(back);
  const focusable = modal.querySelector('input, textarea') || foot.querySelector('.btn.primary') || foot.querySelector('.btn');
  if (focusable) setTimeout(() => focusable.focus(), 30);
  return { close, el: modal };
}

export function confirmDialog({ title, text, confirm = 'Aceptar', danger }) {
  return new Promise((resolve) => {
    let done = false;
    openModal({
      title, text,
      actions: [
        { label: 'Cancelar', kind: 'ghost' },
        { label: confirm, kind: 'primary' + (danger ? ' danger' : ''), onClick: () => { done = true; resolve(true); } },
      ],
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

export function promptDialog({ title, text, label, value = '', confirm = 'Guardar', placeholder }) {
  return new Promise((resolve) => {
    let done = false;
    const input = h('input', { class: 'input', value, placeholder: placeholder || '', maxlength: 80 });
    const m = openModal({
      title, text,
      body: h('label', { class: 'field' }, label ? h('span', null, label) : null, input),
      actions: [
        { label: 'Cancelar', kind: 'ghost' },
        { label: confirm, kind: 'primary', onClick: () => { done = true; resolve(input.value.trim()); } },
      ],
      onClose: () => { if (!done) resolve(null); },
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { done = true; resolve(input.value.trim()); m.close(); }
    });
    setTimeout(() => input.select(), 40);
  });
}

// ------------------------------------------------------------------------------ imágenes
export function readImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || '')) return reject(new Error('Solo puedo adjuntar imágenes'));
    if (file.size > 30 * 1024 * 1024) return reject(new Error('La imagen pesa más de 30 MB'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No pude leer la imagen'));
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const img = new Image();
      img.onload = () => resolve({
        name: file.name || 'captura.png', dataUrl, width: img.naturalWidth, height: img.naturalHeight,
        ppm: pngPixelsPerMeter(dataUrl),
      });
      img.onerror = () => reject(new Error('El navegador no puede abrir ese formato de imagen'));
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/** Densidad declarada en un PNG (bloque pHYs): distingue capturas Retina de las normales. */
function pngPixelsPerMeter(dataUrl) {
  try {
    if (!dataUrl.startsWith('data:image/png;base64,')) return null;
    const bin = atob(dataUrl.slice(22, 22 + 4096));
    let pos = 8;
    while (pos + 8 <= bin.length) {
      const len = (bin.charCodeAt(pos) << 24) | (bin.charCodeAt(pos + 1) << 16) | (bin.charCodeAt(pos + 2) << 8) | bin.charCodeAt(pos + 3);
      const type = bin.slice(pos + 4, pos + 8);
      if (type === 'pHYs' && pos + 17 <= bin.length) {
        const ppm = ((bin.charCodeAt(pos + 8) << 24) | (bin.charCodeAt(pos + 9) << 16) | (bin.charCodeAt(pos + 10) << 8) | bin.charCodeAt(pos + 11)) >>> 0;
        return bin.charCodeAt(pos + 16) === 1 ? ppm : null;
      }
      if (type === 'IDAT' || type === 'IEND') return null;
      pos += 12 + len;
    }
  } catch (e) { /* sin dato */ }
  return null;
}

/** Misma estimación de escala que hace el servidor, para mostrarla antes de enviar. */
export function guessDpr(img) {
  const { width: w, height: hh, ppm } = img;
  const portrait = hh > w * 1.25;
  if (ppm) {
    if (ppm >= 5400 && ppm <= 5900) return 2;
    if (ppm >= 8200 && ppm <= 8800) return 3;
    if (ppm >= 2700 && ppm <= 2950 && !portrait) return 1;
  }
  if (portrait) return w >= 1080 ? 3 : w >= 640 ? 2 : 1;
  return w > 1920 ? 2 : 1;
}

export function imagesFromEvent(e) {
  const list = (e.clipboardData || e.dataTransfer || {}).files || [];
  return Array.from(list).filter((f) => /^image\//.test(f.type));
}

/** Selector de imágenes fijo: se añade una vez al DOM y los botones llaman a `.click()`. */
export function fileInput(onFiles, { multiple = true, label = 'Adjuntar imágenes' } = {}) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple, hidden: true, 'aria-label': label, tabindex: -1 });
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) onFiles(files);
  });
  return input;
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    ta.remove();
    return ok;
  }
}
