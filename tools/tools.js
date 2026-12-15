/* Trazo · procesado de imágenes con canvas.
 * El servidor carga esta página en Chrome sin ventana y llama a T.<función>(...).
 * Las coordenadas que salen de aquí van siempre en px CSS (px de imagen / dpr).
 */
const T = (() => {
  'use strict';

  const mk = (w, h) => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  };
  const png = (c) => c.toDataURL('image/png');
  const hex = (r, g, b) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

  async function load(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('No se pudo cargar ' + url + ' (' + res.status + ')');
    const blob = await res.blob();
    try {
      return await createImageBitmap(blob);
    } catch (e) {
      // SVG y otros formatos que createImageBitmap no decodifica desde un Blob.
      const u = URL.createObjectURL(blob);
      try {
        const img = new Image();
        await new Promise((ok, ko) => {
          img.onload = ok;
          img.onerror = () => ko(new Error('Formato de imagen no compatible'));
          img.src = u;
        });
        const w = img.naturalWidth || 1280, h = img.naturalHeight || 800;
        const c = mk(w, h);
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        return c;
      } finally {
        URL.revokeObjectURL(u);
      }
    }
  }

  /** Dibuja la imagen sobre blanco y devuelve canvas + datos RGBA. */
  function flatten(src, w, h, dw, dh) {
    const c = mk(w, h);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.drawImage(src, 0, 0, dw || src.width, dh || src.height);
    return { c, g, d: g.getImageData(0, 0, w, h).data };
  }

  async function info(url) {
    const b = await load(url);
    return { width: b.width, height: b.height };
  }

  /** Convierte cualquier imagen a PNG opaco en sRGB, limitando su lado mayor. */
  async function normalize(url, maxSide) {
    const b = await load(url);
    let w = b.width, h = b.height, scale = 1;
    if (maxSide && Math.max(w, h) > maxSide) {
      scale = maxSide / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    const c = mk(w, h);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(b, 0, 0, w, h);
    return { width: w, height: h, scale, png: png(c) };
  }

  /** Color más frecuente (exacto) de unos datos RGBA. */
  function dominant(d, n) {
    const count = new Uint32Array(32768);
    const stride = n > 4e6 ? 3 : 1;
    for (let p = 0; p < n; p += stride) {
      const i = p * 4;
      count[((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)]++;
    }
    let bk = 0;
    for (let k = 1; k < 32768; k++) if (count[k] > count[bk]) bk = k;
    const exact = new Uint32Array(512);
    for (let p = 0; p < n; p += stride) {
      const i = p * 4;
      if ((((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)) === bk) {
        exact[((d[i] & 7) << 6) | ((d[i + 1] & 7) << 3) | (d[i + 2] & 7)]++;
      }
    }
    let be = 0;
    for (let e = 1; e < 512; e++) if (exact[e] > exact[be]) be = e;
    return {
      r: (((bk >> 10) & 31) << 3) | ((be >> 6) & 7),
      g: (((bk >> 5) & 31) << 3) | ((be >> 3) & 7),
      b: ((bk & 31) << 3) | (be & 7),
    };
  }

  /** Paleta de colores exactos con su peso y dónde aparecen. */
  function paletteOf(d, w, h, dpr, max) {
    const N = 32768;
    const count = new Uint32Array(N);
    const sx = new Float64Array(N), sy = new Float64Array(N);
    const x0 = new Int32Array(N).fill(1e9), y0 = new Int32Array(N).fill(1e9);
    const x1 = new Int32Array(N).fill(-1), y1 = new Int32Array(N).fill(-1);
    const step = w * h > 8e6 ? 2 : 1;
    let total = 0;
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        const k = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
        count[k]++;
        sx[k] += x;
        sy[k] += y;
        if (x < x0[k]) x0[k] = x;
        if (y < y0[k]) y0[k] = y;
        if (x > x1[k]) x1[k] = x;
        if (y > y1[k]) y1[k] = y;
        total++;
      }
    }
    let keys = [];
    for (let k = 0; k < N; k++) if (count[k] / total >= 0.0003) keys.push(k);
    keys.sort((a, b) => count[b] - count[a]);
    keys = keys.slice(0, 80);
    const slot = new Int16Array(N).fill(-1);
    keys.forEach((k, j) => { slot[k] = j; });
    const exact = keys.map(() => new Uint32Array(512));
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        const i = (y * w + x) * 4;
        const j = slot[((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3)];
        if (j >= 0) exact[j][((d[i] & 7) << 6) | ((d[i + 1] & 7) << 3) | (d[i + 2] & 7)]++;
      }
    }
    const raw = keys.map((k, j) => {
      let be = 0;
      for (let e = 1; e < 512; e++) if (exact[j][e] > exact[j][be]) be = e;
      return {
        r: (((k >> 10) & 31) << 3) | ((be >> 6) & 7),
        g: (((k >> 5) & 31) << 3) | ((be >> 3) & 7),
        b: ((k & 31) << 3) | (be & 7),
        n: count[k], sx: sx[k], sy: sy[k], x0: x0[k], y0: y0[k], x1: x1[k], y1: y1[k],
      };
    });
    // Funde colores casi iguales (ruido de compresión o del suavizado).
    const merged = [];
    for (const p of raw) {
      const m = merged.find((q) => Math.max(Math.abs(q.r - p.r), Math.abs(q.g - p.g), Math.abs(q.b - p.b)) <= 6);
      if (m) {
        m.n += p.n; m.sx += p.sx; m.sy += p.sy;
        m.x0 = Math.min(m.x0, p.x0); m.y0 = Math.min(m.y0, p.y0);
        m.x1 = Math.max(m.x1, p.x1); m.y1 = Math.max(m.y1, p.y1);
      } else merged.push(p);
    }
    merged.sort((a, b) => b.n - a.n);
    return merged.slice(0, max || 24).map((p) => ({
      hex: hex(p.r, p.g, p.b),
      pct: Math.round((10000 * p.n) / total) / 100,
      cx: Math.round(p.sx / p.n / dpr),
      cy: Math.round(p.sy / p.n / dpr),
      box: [Math.round(p.x0 / dpr), Math.round(p.y0 / dpr), Math.round((p.x1 + 1) / dpr), Math.round((p.y1 + 1) / dpr)],
    }));
  }

  /**
   * Anchura típica (px) de los bordes con mucho contraste. En una captura nítida ronda 1-2;
   * en una imagen comprimida o reescalada sube a 3-5. Sirve para comparar igual con igual.
   */
  function edgeWidth(d, W, H) {
    const lum = (i) => d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    const widths = [];
    const stepY = Math.max(1, Math.floor(H / 240));
    for (let y = 0; y < H; y += stepY) {
      const row = y * W;
      let x = 1;
      while (x < W - 1) {
        const d0 = lum((row + x) * 4) - lum((row + x - 1) * 4);
        if (Math.abs(d0) < 5) { x++; continue; }
        const sign = Math.sign(d0), start = x - 1;
        let end = x;
        while (end < W - 1) {
          const dd = lum((row + end + 1) * 4) - lum((row + end) * 4);
          if (Math.sign(dd) !== sign || Math.abs(dd) < 5) break;
          end++;
        }
        if (Math.abs(lum((row + end) * 4) - lum((row + start) * 4)) >= 90) widths.push(end - start);
        x = end + 1;
      }
    }
    if (widths.length < 40) return 1.5;
    widths.sort((p, q) => p - q);
    const lo = Math.floor(widths.length * 0.25), hi = Math.ceil(widths.length * 0.75);
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += widths[k];
    return Math.round((sum / (hi - lo)) * 100) / 100;
  }

  function blurred(canvas, sigma) {
    const c = mk(canvas.width, canvas.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.filter = 'blur(' + sigma + 'px)';
    g.drawImage(canvas, 0, 0);
    g.filter = 'none';
    return { c, d: g.getImageData(0, 0, c.width, c.height).data };
  }

  /** Separación de rejilla (px CSS) para que haya como mucho ~26 líneas por eje. */
  function chooseStep(cssW, cssH) {
    const m = Math.max(cssW, cssH);
    for (const s of [20, 25, 50, 100, 200, 250, 500, 1000]) if (m / s <= 26) return s;
    return 2000;
  }

  /** Rejilla de coordenadas en px CSS. (ox, oy) = posición de este lienzo dentro de la imagen completa. */
  function drawGrid(g, w, h, dpr, step, ox, oy) {
    const sp = step * dpr;
    const k = Math.max(1, dpr);
    const fs = Math.round(10 * k);
    const pad = Math.round(2.5 * k);
    g.save();
    g.font = '600 ' + fs + 'px Menlo, ui-monospace, monospace';
    g.textBaseline = 'top';
    g.lineWidth = Math.max(1, Math.round(k / 2));
    g.strokeStyle = 'rgba(255, 0, 170, 0.42)';
    const xs = [], ys = [];
    for (let X = Math.ceil(ox / sp - 1e-6) * sp; X <= ox + w; X += sp) xs.push(X);
    for (let Y = Math.ceil(oy / sp - 1e-6) * sp; Y <= oy + h; Y += sp) ys.push(Y);
    for (const X of xs) {
      const x = Math.round(X - ox) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
    }
    for (const Y of ys) {
      const y = Math.round(Y - oy) + 0.5;
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
    }
    const tag = (text, x, y) => {
      const tw = Math.ceil(g.measureText(text).width) + pad * 2, th = fs + pad * 2;
      const tx = Math.min(Math.max(0, x), Math.max(0, w - tw)), ty = Math.min(Math.max(0, y), Math.max(0, h - th));
      g.fillStyle = 'rgba(18, 20, 28, 0.86)';
      g.fillRect(tx, ty, tw, th);
      g.fillStyle = '#fff';
      g.fillText(text, tx + pad, ty + pad);
    };
    for (const X of xs) if (Math.round(X) > 0) tag(String(Math.round(X / dpr)), Math.round(X - ox) + 2, 0);
    for (const Y of ys) if (Math.round(Y) > 0) tag(String(Math.round(Y / dpr)), 0, Math.round(Y - oy) + 2);
    g.restore();
  }

  function tilePlan(W, H, maxSide, limit) {
    if (Math.max(W, H) <= limit) return [];
    let cols = Math.ceil(W / maxSide), rows = Math.ceil(H / maxSide);
    while (cols * rows > 12) {
      if (cols >= rows && cols > 1) cols--;
      else if (rows > 1) rows--;
      else break;
    }
    const tw = Math.ceil(W / cols), th = Math.ceil(H / rows);
    const ovx = cols > 1 ? Math.round(tw * 0.06) : 0, ovy = rows > 1 ? Math.round(th * 0.06) : 0;
    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = Math.max(0, c * tw - ovx), y = Math.max(0, r * th - ovy);
        const xe = Math.min(W, (c + 1) * tw + ovx), ye = Math.min(H, (r + 1) * th + ovy);
        out.push({ x, y, w: xe - x, h: ye - y });
      }
    }
    return out;
  }

  /** Prepara una referencia: paleta, versión con rejilla y piezas ampliadas. */
  async function prepare(url, dpr, opts) {
    opts = opts || {};
    const b = await load(url);
    const W = b.width, H = b.height;
    const { c, d } = flatten(b, W, H);
    const step = opts.step || chooseStep(W / dpr, H / dpr);
    const pal = paletteOf(d, W, H, dpr, opts.colors || 24);

    const gc = mk(W, H), gg = gc.getContext('2d');
    gg.drawImage(c, 0, 0);
    drawGrid(gg, W, H, dpr, step, 0, 0);

    // Las capturas de baja densidad se amplían para que se lean iconos y texto pequeño;
    // las muy grandes se trocean para que no pierdan detalle al reducirse.
    const zoom = dpr < 2 ? Math.round((2 / dpr) * 100) / 100 : 1;
    const side = opts.tileSide || 1400;
    const plan = zoom > 1 ? tilePlan(W, H, Math.round(side / zoom), 0) : tilePlan(W, H, side, opts.tileLimit || 1700);
    const tileStep = zoom > 1 && step >= 50 ? step / 2 : step;
    const tiles = plan.map((t, i) => {
      const tw = Math.round(t.w * zoom), th = Math.round(t.h * zoom);
      const tc = mk(tw, th), tg = tc.getContext('2d');
      tg.imageSmoothingQuality = 'high';
      tg.drawImage(c, t.x, t.y, t.w, t.h, 0, 0, tw, th);
      drawGrid(tg, tw, th, dpr * zoom, tileStep, t.x * zoom, t.y * zoom);
      return {
        name: 'tile-' + (i + 1) + '.png',
        box: [Math.round(t.x / dpr), Math.round(t.y / dpr), Math.round((t.x + t.w) / dpr), Math.round((t.y + t.h) / dpr)],
        png: png(tc),
      };
    });
    return {
      width: W, height: H, step, tileStep, tileZoom: zoom, edge: edgeWidth(d, W, H),
      palette: pal, grid: png(gc), tiles,
    };
  }

  /** Recorte en px de imagen. */
  async function crop(url, x, y, w, h) {
    const b = await load(url);
    x = Math.max(0, Math.min(b.width - 1, Math.round(x)));
    y = Math.max(0, Math.min(b.height - 1, Math.round(y)));
    w = Math.max(1, Math.min(b.width - x, Math.round(w)));
    h = Math.max(1, Math.min(b.height - y, Math.round(h)));
    const c = mk(w, h);
    c.getContext('2d').drawImage(b, x, y, w, h, 0, 0, w, h);
    return { width: w, height: h, png: png(c) };
  }

  /** Varios recortes de la misma imagen en una sola llamada. `boxes`: [[x, y, w, h], ...] en px de imagen. */
  async function crops(url, boxes) {
    const b = await load(url);
    return boxes.map(([x, y, w, h]) => {
      x = Math.max(0, Math.min(b.width - 1, Math.round(x)));
      y = Math.max(0, Math.min(b.height - 1, Math.round(y)));
      w = Math.max(1, Math.min(b.width - x, Math.round(w)));
      h = Math.max(1, Math.min(b.height - y, Math.round(h)));
      const c = mk(w, h);
      c.getContext('2d').drawImage(b, x, y, w, h, 0, 0, w, h);
      return { width: w, height: h, png: png(c) };
    });
  }

  /** Superpone la rejilla a una imagen cualquiera. */
  async function grid(url, dpr, step) {
    const b = await load(url);
    const c = mk(b.width, b.height), g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(b, 0, 0);
    drawGrid(g, c.width, c.height, dpr, step || chooseStep(b.width / dpr, b.height / dpr), 0, 0);
    return { width: b.width, height: b.height, png: png(c) };
  }

  /**
   * Compara la referencia con el render actual.
   * Un píxel «coincide» si su color cabe entre los que la otra imagen tiene a 1 px CSS;
   * así el suavizado de bordes no cuenta como diferencia, pero un desplazamiento real sí.
   */
  async function compare(refUrl, renUrl, dpr, opts) {
    opts = opts || {};
    const tol = opts.tol || 18;
    const maxZooms = opts.zooms == null ? 4 : opts.zooms;
    const [ref, ren] = await Promise.all([load(refUrl), load(renUrl)]);
    const W = ref.width, H = ref.height;
    const a = flatten(ref, W, H);
    const scale = ren.width === W ? 1 : W / ren.width;
    const b = flatten(ren, W, H, Math.round(ren.width * scale), Math.round(ren.height * scale));
    const A = a.d;
    let B = b.d;
    // Si la referencia es una imagen suave (comprimida o reescalada), se suaviza el render en la
    // misma medida solo para medir: así la falta de nitidez no cuenta como diferencia.
    const refEdge = edgeWidth(A, W, H), renEdge = edgeWidth(B, W, H);
    let sigma = 0;
    if (refEdge - renEdge >= 0.45) {
      let best = refEdge - renEdge;
      for (const s of [0.4, 0.6, 0.8, 1.1, 1.5, 2, 2.6, 3.2]) {
        const t = blurred(b.c, s);
        const gap = Math.abs(edgeWidth(t.d, W, H) - refEdge);
        if (gap < best) { best = gap; sigma = s; B = t.d; }
      }
    }
    const bg = dominant(A, W * H);
    const near = (P, i, Q, j) =>
      Math.abs(P[i] - Q[j]) <= tol && Math.abs(P[i + 1] - Q[j + 1]) <= tol && Math.abs(P[i + 2] - Q[j + 2]) <= tol;
    const isBg = (P, i) => Math.abs(P[i] - bg.r) <= 6 && Math.abs(P[i + 1] - bg.g) <= 6 && Math.abs(P[i + 2] - bg.b) <= 6;

    // ¿El color de P en (x, y) cabe entre los colores que Q tiene a 1 px CSS de distancia?
    // Un píxel de borde suavizado es mezcla de sus dos lados, así que dos motores de render
    // que suavizan distinto siguen coincidiendo; un elemento desplazado 2 px o ausente, no.
    const reach = Math.max(1, Math.round(dpr)); // 1 px CSS de margen
    const within = (P, i, Q, x, y) => {
      let r0 = 255, g0 = 255, b0 = 255, r1 = 0, g1 = 0, b1 = 0;
      for (let dy = -reach; dy <= reach; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -reach; dx <= reach; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = (yy * W + xx) * 4;
          if (Q[j] < r0) r0 = Q[j];
          if (Q[j] > r1) r1 = Q[j];
          if (Q[j + 1] < g0) g0 = Q[j + 1];
          if (Q[j + 1] > g1) g1 = Q[j + 1];
          if (Q[j + 2] < b0) b0 = Q[j + 2];
          if (Q[j + 2] > b1) b1 = Q[j + 2];
        }
      }
      return P[i] >= r0 - tol && P[i] <= r1 + tol && P[i + 1] >= g0 - tol && P[i + 1] <= g1 + tol &&
        P[i + 2] >= b0 - tol && P[i + 2] <= b1 + tol;
    };

    const mis = new Uint8Array(W * H);
    let content = 0, bad = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = y * W + x, i = p * 4;
        if (!(isBg(A, i) && isBg(B, i))) content++;
        if (near(A, i, B, i)) continue;
        if (!(within(A, i, B, x, y) && within(B, i, A, x, y))) { mis[p] = 1; bad++; }
      }
    }
    const total = W * H;
    const global = 100 * (1 - bad / total);
    const detail = content ? 100 * (1 - Math.min(bad, content) / content) : 100;

    // Mapa de diferencias: referencia en gris claro y lo distinto en magenta (engrosado para que se vea).
    const dc = mk(W, H), dg = dc.getContext('2d');
    const img = dg.createImageData(W, H), D = img.data;
    const r = Math.max(1, Math.round(dpr));
    for (let p = 0; p < total; p++) {
      const i = p * 4;
      const l = A[i] * 0.299 + A[i + 1] * 0.587 + A[i + 2] * 0.114;
      const v = 255 - (255 - l) * 0.3;
      D[i] = D[i + 1] = D[i + 2] = v;
      D[i + 3] = 255;
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!mis[y * W + x]) continue;
        for (let dy = -r; dy <= r; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            const j = (yy * W + xx) * 4;
            D[j] = 255; D[j + 1] = 0; D[j + 2] = 170;
          }
        }
      }
    }
    dg.putImageData(img, 0, 0);

    // Zonas con más diferencias, usando bloques y una imagen integral.
    const bs = 8 * Math.max(1, Math.round(dpr));
    const bw = Math.ceil(W / bs), bh = Math.ceil(H / bs);
    const I = new Float64Array((bw + 1) * (bh + 1));
    const blocks = new Float32Array(bw * bh);
    for (let y = 0; y < H; y++) {
      const row = Math.floor(y / bs) * bw;
      for (let x = 0; x < W; x++) if (mis[y * W + x]) blocks[row + Math.floor(x / bs)]++;
    }
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        I[(y + 1) * (bw + 1) + x + 1] = blocks[y * bw + x] + I[y * (bw + 1) + x + 1] + I[(y + 1) * (bw + 1) + x] - I[y * (bw + 1) + x];
      }
    }
    const sum = (xa, ya, xb, yb) => I[yb * (bw + 1) + xb] - I[ya * (bw + 1) + xb] - I[yb * (bw + 1) + xa] + I[ya * (bw + 1) + xa];
    const winW = Math.min(bw, Math.max(4, Math.round(Math.min(W, 480 * dpr) / bs)));
    const winH = Math.min(bh, Math.max(4, Math.round(Math.min(H, 340 * dpr) / bs)));
    const stepX = Math.max(1, Math.floor(winW / 4)), stepY = Math.max(1, Math.floor(winH / 4));
    const starts = (len, win, st) => {
      const out = [];
      for (let v = 0; v < len - win; v += st) out.push(v);
      out.push(Math.max(0, len - win));
      return out;
    };
    const cands = [];
    for (const ya of starts(bh, winH, stepY)) {
      for (const xa of starts(bw, winW, stepX)) cands.push({ xa, ya, s: sum(xa, ya, xa + winW, ya + winH) });
    }
    cands.sort((p, q) => q.s - p.s);
    const winArea = winW * bs * winH * bs;
    const overlap = (p, q) => {
      const ox = Math.max(0, Math.min(p.xa, q.xa) + winW - Math.max(p.xa, q.xa));
      const oy = Math.max(0, Math.min(p.ya, q.ya) + winH - Math.max(p.ya, q.ya));
      return (ox * oy) / (winW * winH);
    };
    const picked = [];
    for (const c of cands) {
      if (picked.length >= maxZooms || c.s / winArea < 0.003) break;
      if (picked.some((p) => overlap(p, c) > 0.3)) continue;
      picked.push(c);
    }

    const zooms = picked.map((c, k) => {
      const x = c.xa * bs, y = c.ya * bs;
      const w = Math.min(W - x, winW * bs), h = Math.min(H - y, winH * bs);
      const up = dpr >= 2 ? 1 : 2;
      const pw = w * up, ph = h * up, gap = 28, pad = 20, head = 52;
      const zc = mk(pad * 2 + pw * 2 + gap, head + ph + pad), zg = zc.getContext('2d');
      zg.fillStyle = '#14161c';
      zg.fillRect(0, 0, zc.width, zc.height);
      zg.imageSmoothingEnabled = false;
      zg.drawImage(a.c, x, y, w, h, pad, head, pw, ph);
      zg.drawImage(b.c, x, y, w, h, pad + pw + gap, head, pw, ph);
      zg.font = '700 20px Helvetica, Arial, sans-serif';
      zg.textBaseline = 'middle';
      zg.fillStyle = '#7CF29A';
      zg.fillText('REFERENCE (target)', pad, head / 2);
      zg.fillStyle = '#FFB86B';
      zg.fillText('YOUR RENDER (now)', pad + pw + gap, head / 2);
      return {
        name: 'zoom-' + (k + 1) + '.png',
        box: [Math.round(x / dpr), Math.round(y / dpr), Math.round((x + w) / dpr), Math.round((y + h) / dpr)],
        pct: Math.round((1000 * c.s) / (w * h)) / 10,
        png: png(zc),
      };
    });

    const step = opts.step || chooseStep(W / dpr, H / dpr);
    const rc = mk(W, H), rg = rc.getContext('2d');
    rg.drawImage(b.c, 0, 0);
    drawGrid(rg, W, H, dpr, step, 0, 0);

    return {
      width: W, height: H,
      renderWidth: ren.width, renderHeight: ren.height,
      global: Math.round(global * 100) / 100,
      detail: Math.round(detail * 100) / 100,
      contentShare: Math.round((1000 * content) / total) / 10,
      refEdge, renEdge, sigma,
      diff: png(dc),
      renderGrid: png(rc),
      zooms,
    };
  }

  // ====================================================================== medición elemento a elemento
  // Cada elemento del render (una línea de texto, un icono, una caja) se busca dentro de la referencia
  // probando pequeños desplazamientos y escalas. El resultado es una corrección exacta para el agente.

  /** Mapa de bordes: cuánto cambia el color alrededor de cada píxel, algo suavizado. */
  function edgeMap(d, W, H) {
    const G = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = (y * W + x) * 4, l = i - 4, r = i + 4, u = i - W * 4, dn = i + W * 4;
        const gx = Math.max(Math.abs(d[r] - d[l]), Math.abs(d[r + 1] - d[l + 1]), Math.abs(d[r + 2] - d[l + 2]));
        const gy = Math.max(Math.abs(d[dn] - d[u]), Math.abs(d[dn + 1] - d[u + 1]), Math.abs(d[dn + 2] - d[u + 2]));
        G[y * W + x] = gx + gy;
      }
    }
    // Suavizado 3x3 separable: tolera diferencias de nitidez entre la captura y el render.
    const T1 = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) T1[row + x] = G[row + x - 1] + G[row + x] + G[row + x + 1];
    }
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) G[row + x] = (T1[row - W + x] + T1[row + x] + T1[row + W + x]) / 9;
    }
    return G;
  }

  function halve(a) {
    const w = a.w >> 1, h = a.h >> 1, m = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const p = y * 2 * a.w;
      for (let x = 0; x < w; x++) {
        const q = p + x * 2;
        m[y * w + x] = (a.m[q] + a.m[q + 1] + a.m[q + a.w] + a.m[q + a.w + 1]) * 0.25;
      }
    }
    return { m, w, h };
  }

  function pyramidOf(d, W, H) {
    const levels = [{ m: edgeMap(d, W, H), w: W, h: H }];
    for (let k = 0; k < 2; k++) {
      const a = levels[levels.length - 1];
      if (a.w < 48 || a.h < 48) break;
      levels.push(halve(a));
    }
    return levels;
  }

  /** Recorta una ventana (x, y, w, h) de un mapa; lo que cae fuera vale 0. */
  function patch(a, x, y, w, h) {
    const out = new Float32Array(w * h);
    for (let v = 0; v < h; v++) {
      const yy = y + v;
      if (yy < 0 || yy >= a.h) continue;
      for (let u = 0; u < w; u++) {
        const xx = x + u;
        if (xx >= 0 && xx < a.w) out[v * w + u] = a.m[yy * a.w + xx];
      }
    }
    return out;
  }

  /** Correlación normalizada entre la plantilla y la referencia centrada en (cx, cy) con escala s. */
  function ncc(T, tw, th, R, cx, cy, s) {
    const xs = new Int32Array(tw);
    for (let u = 0; u < tw; u++) xs[u] = Math.round(cx + (u - tw / 2 + 0.5) * s - 0.5);
    let sT = 0, sR = 0, sTT = 0, sRR = 0, sTR = 0, n = 0;
    for (let v = 0; v < th; v++) {
      const ry = Math.round(cy + (v - th / 2 + 0.5) * s - 0.5);
      if (ry < 0 || ry >= R.h) continue;
      const row = ry * R.w, tv = v * tw;
      for (let u = 0; u < tw; u++) {
        const rx = xs[u];
        if (rx < 0 || rx >= R.w) continue;
        const t = T[tv + u], r = R.m[row + rx];
        sT += t; sR += r; sTT += t * t; sRR += r * r; sTR += t * r; n++;
      }
    }
    if (n < 0.6 * tw * th) return -1;
    const vt = sTT - (sT * sT) / n, vr = sRR - (sR * sR) / n;
    if (vt <= 1e-3 || vr <= 1e-3) return -1;
    return (sTR - (sT * sR) / n) / Math.sqrt(vt * vr);
  }

  const SCALES = [0.76, 0.82, 0.88, 0.93, 0.97, 1, 1.03, 1.07, 1.12, 1.18, 1.25, 1.33];

  /** Busca un elemento (caja en px de imagen del render) dentro de la referencia. */
  function locate(ref, ren, bx, by, bw, bh, reach) {
    let k = Math.min(ref.length, ren.length) - 1;
    while (k > 0 && Math.min(bw, bh) / (1 << k) < 8) k--;
    let best = null;
    for (; k >= 0; k--) {
      const f = 1 << k, R = ref[k], S = ren[k];
      const x = Math.round(bx / f), y = Math.round(by / f);
      const tw = Math.max(3, Math.round(bw / f)), th = Math.max(3, Math.round(bh / f));
      const T = patch(S, x, y, tw, th);
      const cx = x + tw / 2, cy = y + th / 2;
      let cands = [];
      if (!best) {
        const r = Math.max(1, Math.round(reach / f));
        for (const s of SCALES) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) cands.push([dx, dy, s]);
      } else {
        const ds = k >= 1 ? 0.02 : 0.01;
        for (const s of [best.s - ds, best.s, best.s + ds]) {
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) cands.push([best.dx * 2 + dx, best.dy * 2 + dy, s]);
        }
      }
      let top = null;
      for (const [dx, dy, s] of cands) {
        const c = ncc(T, tw, th, R, cx + dx, cy + dy, s);
        if (!top || c > top.c) top = { dx, dy, s, c };
      }
      best = top;
      if (k === 0) best.c0 = ncc(T, tw, th, R, cx, cy, 1);
    }
    return best;
  }

  /** Desplazamiento de un borde recto (izquierdo, derecho, superior o inferior) de una caja. */
  function edgeShift(ref, ren, x, y, w, h, horizontal, reach) {
    const R = ref[0], S = ren[0];
    const T = patch(S, x, y, w, h);
    let top = null;
    for (let d = -reach; d <= reach; d++) {
      const c = ncc(T, w, h, R, x + w / 2 + (horizontal ? 0 : d), y + h / 2 + (horizontal ? d : 0), 1);
      if (!top || c > top.c) top = { d, c };
    }
    return top && top.c >= 0.4 ? top : null;
  }

  /**
   * Mide cada elemento. `items`: [{kind, x, y, w, h}] en px CSS del render.
   * Devuelve, por elemento, el desplazamiento y la escala con los que mejor encaja en la referencia.
   */
  function measure(ref, ren, dpr, items, W, H) {
    const reach = Math.round(30 * dpr);
    return items.map((it) => {
      const bx = Math.round(it.x * dpr), by = Math.round(it.y * dpr);
      const bw = Math.round(it.w * dpr), bh = Math.round(it.h * dpr);
      if (bw < 4 || bh < 4 || bx >= W || by >= H || bx + bw <= 0 || by + bh <= 0) return null;
      if (it.kind === 'box') {
        const b = Math.max(3, Math.round(3 * dpr));          // media anchura de la franja del borde
        const ix = Math.round(Math.min(bw / 4, 24 * dpr));   // se evitan las esquinas redondeadas
        const iy = Math.round(Math.min(bh / 4, 24 * dpr));
        const sides = {
          l: edgeShift(ref, ren, bx - b, by + iy, 2 * b + 1, bh - 2 * iy, false, reach),
          r: edgeShift(ref, ren, bx + bw - b - 1, by + iy, 2 * b + 1, bh - 2 * iy, false, reach),
          t: edgeShift(ref, ren, bx + ix, by - b, bw - 2 * ix, 2 * b + 1, true, reach),
          b: edgeShift(ref, ren, bx + ix, by + bh - b - 1, bw - 2 * ix, 2 * b + 1, true, reach),
        };
        const out = {};
        for (const key of Object.keys(sides)) out[key] = sides[key] ? Math.round((sides[key].d / dpr) * 10) / 10 : null;
        return out;
      }
      const m = 2;
      const hit = locate(ref, ren, bx - m, by - m, bw + 2 * m, bh + 2 * m, reach);
      if (!hit || hit.c < 0) return null;
      return {
        dx: Math.round((hit.dx / dpr) * 10) / 10,
        dy: Math.round((hit.dy / dpr) * 10) / 10,
        s: Math.round(hit.s * 1000) / 1000,
        c: Math.round(hit.c * 1000) / 1000,
        c0: Math.round(Math.max(-1, hit.c0) * 1000) / 1000,
      };
    });
  }

  /** Mide los elementos del render contra la referencia (llamada suelta). */
  async function align(refUrl, renUrl, dpr, items) {
    const [ref, ren] = await Promise.all([load(refUrl), load(renUrl)]);
    const W = ref.width, H = ref.height;
    const a = flatten(ref, W, H), b = flatten(ren, W, H);
    return measure(pyramidOf(a.d, W, H), pyramidOf(b.d, W, H), dpr, items, W, H);
  }

  // Referencia retenida entre llamadas, para probar muchas tipografías sin recargarla.
  let held = null;

  async function holdReference(url, dpr) {
    const ref = await load(url);
    const a = flatten(ref, ref.width, ref.height);
    held = { W: ref.width, H: ref.height, dpr, pyr: pyramidOf(a.d, ref.width, ref.height) };
    return { width: held.W, height: held.H };
  }

  /**
   * Qué tal encajan las líneas de texto de un render con la referencia retenida, dejando que cada
   * línea se desplace y cambie de tamaño. Con la familia correcta las letras coinciden de extremo
   * a extremo; con otra, se van desfasando a lo largo de la línea.
   */
  async function textMatch(renUrl, items) {
    if (!held) throw new Error('No hay referencia retenida');
    const ren = await load(renUrl);
    const b = flatten(ren, held.W, held.H);
    const res = measure(held.pyr, pyramidOf(b.d, held.W, held.H), held.dpr, items, held.W, held.H);
    let sum = 0, weight = 0, n = 0;
    res.forEach((r, i) => {
      if (!r || r.c == null) return;
      const w = Math.sqrt(items[i].w * items[i].h);
      sum += Math.max(0, r.c) * w;
      weight += w;
      n++;
    });
    return { score: weight ? Math.round((1000 * sum) / weight) / 1000 : 0, lines: n };
  }

  return { info, normalize, prepare, crop, crops, grid, compare, align, holdReference, textMatch };
})();
