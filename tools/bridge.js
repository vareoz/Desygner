/* Trazo · puente entre la vista previa y el estudio.
 * Solo se inyecta cuando el diseño se muestra dentro del estudio; el HTML exportado no lo lleva.
 * Avisa del tamaño del documento y de errores, recuerda el scroll y permite señalar un elemento.
 */
(function () {
  'use strict';
  if (window.__trazoBridge || window.parent === window) return;
  window.__trazoBridge = true;

  var target = (window.location.ancestorOrigins && window.location.ancestorOrigins[0]) || '*';
  function send(msg) {
    msg.__trazo = true;
    try { window.parent.postMessage(msg, target); } catch (e) {}
  }

  // ---- tamaño del documento
  var lastSize = '';
  function report() {
    var de = document.documentElement, b = document.body;
    var w = Math.max(de.scrollWidth, b ? b.scrollWidth : 0);
    var h = Math.max(de.scrollHeight, b ? b.scrollHeight : 0);
    var key = w + 'x' + h;
    if (key === lastSize) return;
    lastSize = key;
    send({ type: 'size', width: w, height: h });
  }
  window.addEventListener('load', function () { lastSize = ''; report(); });
  window.addEventListener('resize', report);
  if (window.ResizeObserver) {
    try { new ResizeObserver(report).observe(document.documentElement); } catch (e) {}
  }

  // ---- errores de JavaScript del diseño
  window.addEventListener('error', function (e) {
    if (!e || !e.message) return;
    send({ type: 'error', message: String(e.message).slice(0, 300), line: e.lineno || 0 });
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    send({ type: 'error', message: String((r && r.message) || r || 'Promesa rechazada').slice(0, 300), line: 0 });
  });

  // ---- recordar el scroll entre recargas
  var KEY = '__trazo_scroll:' + window.location.pathname;
  try {
    var saved = window.sessionStorage.getItem(KEY);
    if (saved) {
      var xy = saved.split(',');
      window.addEventListener('load', function () { window.scrollTo(+xy[0] || 0, +xy[1] || 0); });
    }
    window.addEventListener('scroll', function () {
      try { window.sessionStorage.setItem(KEY, window.scrollX + ',' + window.scrollY); } catch (e) {}
    }, { passive: true });
  } catch (e) {}

  // ---- señalar un elemento
  var picking = false, box = null, tag = null, style = null, current = null;

  function ui() {
    if (box) return;
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none;box-sizing:border-box;' +
      'border:2px solid #3B5BFD;background:rgba(59,91,253,.10);border-radius:3px';
    tag = document.createElement('div');
    tag.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none;white-space:nowrap;' +
      'background:#3B5BFD;color:#fff;font:600 11px/1.6 -apple-system,BlinkMacSystemFont,sans-serif;padding:0 6px;border-radius:4px';
    style = document.createElement('style');
    style.textContent = '*{cursor:crosshair !important}';
    document.documentElement.appendChild(box);
    document.documentElement.appendChild(tag);
  }

  function describe(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) s += '.' + Array.prototype.slice.call(el.classList, 0, 2).join('.');
    return s;
  }

  function esc(v) { return window.CSS && CSS.escape ? CSS.escape(v) : v; }

  function selector(el) {
    var parts = [], node = el, depth = 0;
    while (node && node.nodeType === 1 && node !== document.documentElement && depth < 5) {
      if (node.id) { parts.unshift('#' + esc(node.id)); break; }
      var part = node.tagName.toLowerCase();
      var cls = Array.prototype.filter.call(node.classList || [], function (c) { return /^[A-Za-z_-][\w-]*$/.test(c); }).slice(0, 2);
      if (cls.length) part += '.' + cls.join('.');
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; });
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
      depth++;
    }
    return parts.join(' > ');
  }

  function place(el) {
    var r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
    tag.style.display = 'block';
    tag.textContent = describe(el);
    tag.style.left = Math.max(0, r.left) + 'px';
    tag.style.top = (r.top >= 20 ? r.top - 20 : r.top + 2) + 'px';
  }

  function onMove(e) {
    var el = e.target;
    if (!el || el.nodeType !== 1 || el === box || el === tag) return;
    current = el;
    place(el);
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function onClick(e) {
    swallow(e);
    var el = current || e.target;
    if (!el || el.nodeType !== 1) return;
    var html = el.outerHTML || '';
    var open = html.slice(0, html.indexOf('>') + 1);
    var r = el.getBoundingClientRect();
    send({
      type: 'picked',
      selector: selector(el),
      label: describe(el),
      text: String(el.innerText || el.getAttribute('alt') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      html: (html.length > 400 ? open : html).slice(0, 400),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]
    });
    setPick(false);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      swallow(e);
      setPick(false);
      send({ type: 'pick-cancel' });
    }
  }

  function setPick(on) {
    if (on === picking) return;
    picking = on;
    ui();
    var m = on ? 'addEventListener' : 'removeEventListener';
    document[m]('mousemove', onMove, true);
    document[m]('click', onClick, true);
    document[m]('mousedown', swallow, true);
    document[m]('mouseup', swallow, true);
    document[m]('keydown', onKey, true);
    if (on) document.documentElement.appendChild(style);
    else {
      if (style.parentNode) style.parentNode.removeChild(style);
      box.style.display = 'none';
      tag.style.display = 'none';
      current = null;
    }
  }

  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m.__trazo !== true) return;
    if (m.type === 'pick') setPick(!!m.on);
    else if (m.type === 'measure') { lastSize = ''; report(); }
  });

  send({ type: 'ready', title: document.title || '' });
  report();
})();
