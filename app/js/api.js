// Cliente de la API local de Trazo.

async function req(method, path, body) {
  const headers = { 'X-Trazo': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
    const err = new Error('No pude conectar con Trazo. ¿Sigue abierto el servidor?');
    err.offline = true;
    throw err;
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    const err = new Error((data && data.error) || 'Error ' + res.status);
    err.status = res.status;
    throw err;
  }
  return data;
}

const p = (id) => '/api/projects/' + encodeURIComponent(id);

export const api = {
  state: () => req('GET', '/api/state'),
  usage: (force) => req('GET', '/api/usage' + (force ? '?force=1' : '')),
  loginStart: () => req('POST', '/api/auth/login', {}),
  loginState: () => req('GET', '/api/auth/login'),
  logout: () => req('POST', '/api/auth/logout', {}),
  saveSettings: (patch) => req('PATCH', '/api/settings', patch),

  projects: () => req('GET', '/api/projects'),
  createProject: (body) => req('POST', '/api/projects', body),
  project: (id) => req('GET', p(id)),
  patchProject: (id, patch) => req('PATCH', p(id), patch),
  deleteProject: (id) => req('DELETE', p(id)),
  duplicateProject: (id) => req('POST', p(id) + '/duplicate', {}),

  message: (id, body) => req('POST', p(id) + '/messages', body),
  stop: (id) => req('POST', p(id) + '/stop', {}),
  refine: (id, passes) => req('POST', p(id) + '/refine', { passes }),
  review: (id) => req('POST', p(id) + '/review', {}),
  extractSystem: (id, name) => req('POST', p(id) + '/system', { name }),
  restore: (id, n) => req('POST', p(id) + '/versions/' + n + '/restore', {}),
  file: (id, path) => req('GET', p(id) + '/file?path=' + encodeURIComponent(path)),
  saveFile: (id, path, content) => req('PUT', p(id) + '/file?path=' + encodeURIComponent(path), { content }),
  thumbUrl: (id, stamp) => p(id) + '/thumb?t=' + encodeURIComponent(stamp || ''),

  async exportBlob(id, format) {
    const res = await fetch(p(id) + '/export?format=' + format, { headers: { 'X-Trazo': '1' } });
    if (!res.ok) {
      let msg = 'No pude exportar';
      try { msg = (await res.json()).error || msg; } catch (e) { /* sin detalle */ }
      throw new Error(msg);
    }
    return res.blob();
  },

  systems: () => req('GET', '/api/systems'),
  createSystem: (body) => req('POST', '/api/systems', body),
  saveSystem: (id, body) => req('PUT', '/api/systems/' + id, body),
  deleteSystem: (id) => req('DELETE', '/api/systems/' + id),
};

/**
 * Sigue los eventos de una ejecución. Si la conexión se corta, reanuda desde el último evento.
 * Devuelve una función para dejar de escuchar.
 */
export function followRun(pid, runId, onEvent) {
  let seq = 0, stopped = false, controller = null, retries = 0;

  async function loop() {
    while (!stopped) {
      controller = new AbortController();
      let finished = false;
      try {
        const res = await fetch(p(pid) + '/events?run=' + encodeURIComponent(runId) + '&from=' + seq, { signal: controller.signal });
        if (!res.ok || !res.body) throw new Error('sin flujo');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buf.indexOf('\n\n')) !== -1) {
            const block = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            for (const line of block.split('\n')) {
              if (!line.startsWith('data: ')) continue;
              let evt = null;
              try { evt = JSON.parse(line.slice(6)); } catch (e) { evt = null; }
              if (!evt) continue;
              seq++;
              retries = 0;
              if (evt.t === 'done') finished = true;
              if (!stopped) onEvent(evt);
            }
          }
        }
      } catch (e) {
        if (stopped) return;
      }
      if (finished || stopped) return;
      if (++retries > 8) {
        onEvent({ t: 'done', status: 'lost' });
        return;
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  loop();
  return () => {
    stopped = true;
    if (controller) controller.abort();
  };
}
