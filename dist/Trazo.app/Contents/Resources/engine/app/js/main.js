// Arranque, acceso y rutas.
import { api } from './api.js';
import { h, mount, brand, toast } from './util.js';
import { app } from './shared.js';
import { renderHome } from './home.js';
import { openWorkspace } from './workspace.js';

const root = document.getElementById('app');

// --------------------------------------------------------------------------------- acceso
function gate() {
  const s = app.state;
  let timer = 0;
  const log = h('div', { class: 'gate-log', hidden: true });
  const card = h('div', { class: 'gate-card' }, brand());

  if (!s.agy.installed) {
    card.append(
      h('h1', null, 'Falta el CLI de Antigravity'),
      h('p', null, 'Trazo diseña usando el CLI oficial de Google Antigravity (agy), y no lo encuentro en este equipo.'),
      h('p', { class: 'small' }, 'Instálalo desde ',
        h('a', { href: 'https://antigravity.google', target: '_blank', rel: 'noopener noreferrer' }, 'antigravity.google'),
        ' y vuelve a intentarlo.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => boot() }, 'Reintentar'),
    );
  } else {
    const btn = h('button', { class: 'btn primary', type: 'button' }, 'Iniciar sesión con Google');
    const poll = async () => {
      try {
        const { login, auth } = await api.loginState();
        if (auth.signedIn) {
          clearInterval(timer);
          return boot();
        }
        if (login.lines.length) {
          log.hidden = false;
          mount(log, login.lines.map((line) => {
            const m = line.match(/https:\/\/\S+/);
            return h('div', null, m
              ? [line.slice(0, m.index), h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, 'Abrir la página de inicio de sesión')]
              : line);
          }));
        }
        if (!login.running) {
          clearInterval(timer);
          btn.disabled = false;
          mount(btn, 'Iniciar sesión con Google');
        }
      } catch (e) { /* se reintenta en el siguiente ciclo */ }
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      mount(btn, h('span', { class: 'spinner' }), ' Esperando a Google…');
      try {
        await api.loginStart();
      } catch (e) {
        toast(e.message, 'bad');
      }
      clearInterval(timer);
      timer = setInterval(poll, 1500);
    });
    card.append(
      h('h1', null, 'Diseña con tu cuenta de Gemini'),
      h('p', null, 'Trazo trabaja con tu plan de Google AI a través del CLI oficial de Antigravity. Al pulsar el botón se abre la página de Google en tu navegador.'),
      btn,
      log,
      h('p', { class: 'small' }, 'El acceso lo gestiona Google: Trazo nunca ve tu contraseña ni guarda tus credenciales.'),
    );
  }
  mount(root, h('div', { class: 'gate' }, card));
  return { destroy: () => clearInterval(timer) };
}

// ---------------------------------------------------------------------------------- rutas
function route() {
  if (app.view && app.view.destroy) app.view.destroy();
  app.view = null;
  document.getElementById('layer').replaceChildren();
  const s = app.state;
  if (!s) return;
  if (!s.agy.installed || !s.auth.signedIn) {
    app.view = gate();
    return;
  }
  const m = location.hash.match(/^#\/p\/([a-z][a-z0-9]{6,20})/);
  app.view = m ? openWorkspace(root, m[1]) : renderHome(root);
}

async function boot() {
  try {
    app.state = await api.state();
  } catch (e) {
    mount(root, h('div', { class: 'gate' }, h('div', { class: 'gate-card' },
      brand(),
      h('h1', null, 'No puedo abrir el estudio'),
      h('p', null, e.message || 'El servidor local no responde.'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => boot() }, 'Reintentar'),
    )));
    return;
  }
  app.previewOrigin = location.protocol + '//' + location.hostname + ':' + app.state.previewPort;
  document.title = app.state.app.name;
  // El tema se guarda en el motor: así se conserva aunque cambie el puerto interno entre arranques.
  const theme = app.state.settings.theme;
  if (theme && theme !== window.__trazoTheme.get()) window.__trazoTheme.set(theme);
  route();
}

// Soltar un archivo fuera del cuadro de mensaje no debe hacer que la ventana navegue hasta él.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

app.reboot = boot;
window.addEventListener('hashchange', route);
boot();
