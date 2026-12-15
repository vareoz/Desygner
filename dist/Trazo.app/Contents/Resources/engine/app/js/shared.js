// Estado y piezas compartidas entre el inicio y el espacio de trabajo.
import { api } from './api.js';
import { h, mount, toast, openMenu, confirmDialog, pct, untilReset } from './util.js';

/** Dentro de la app de Mac (ventana propia) y no en un navegador. */
export const inMacApp = /TrazoApp\//.test(navigator.userAgent);

export const app = {
  state: null,
  previewOrigin: '',
  view: null,
  reboot: null,         // lo fija main.js: recarga el estado y vuelve a pintar
  listeners: new Set(), // se avisa cuando cambia la cuota
};

export function modelLabel(id) {
  const m = (app.state.models || []).find((x) => x.id === id);
  return m ? m.label : id || 'Modelo';
}

export function modelItems(current, onPick) {
  const models = app.state.models || [];
  if (!models.length) return [{ label: 'No hay modelos disponibles', disabled: true }];
  return [{ heading: 'Modelo' }].concat(models.map((m) => ({
    label: m.label, checked: m.id === current, onClick: () => onPick(m.id),
  })));
}

// ---------------------------------------------------------------------------------- cuota
function bucketLabel(b) {
  if (b.window === '5h') return '5 h';
  if (b.window === 'weekly') return 'Semana';
  return (b.name || '').replace(/ Limit Remaining/i, '') || 'Cuota';
}

export async function refreshUsage(force) {
  try {
    const { usage } = await api.usage(force);
    if (usage) {
      app.state.usage = usage;
      app.listeners.forEach((fn) => fn());
    }
  } catch (e) { /* la cuota es informativa */ }
}

export function quotaButton() {
  const btn = h('button', { class: 'quota', type: 'button', title: 'Cuota de tu plan' });
  function paint() {
    const buckets = ((app.state.usage || {}).buckets || []).filter((b) => b.remaining != null).slice(0, 2);
    btn.hidden = !buckets.length;
    mount(btn, buckets.map((b) => {
      const v = Math.max(0, Math.min(1, b.remaining));
      return h('span', { class: 'q' },
        h('span', null, bucketLabel(b), h('b', null, Math.round(v * 100) + '%')),
        h('span', { class: 'bar' }, h('i', { class: v < 0.15 ? 'low' : v < 0.4 ? 'mid' : '', style: { width: v * 100 + '%' } })),
      );
    }));
  }
  btn.addEventListener('click', () => {
    const buckets = (app.state.usage || {}).buckets || [];
    openMenu(btn, [
      { heading: 'Cuota restante de tu plan' },
      ...buckets.map((b) => ({
        label: bucketLabel(b) + ' · queda ' + pct((b.remaining || 0) * 100, 0),
        sub: untilReset(b.reset), disabled: true,
      })),
      { sep: true },
      { label: 'Actualizar', icon: 'refresh', onClick: () => refreshUsage(true) },
    ], { align: 'right' });
  });
  app.listeners.add(paint);
  paint();
  btn.dispose = () => app.listeners.delete(paint);
  return btn;
}

// --------------------------------------------------------------------------------- cuenta
const THEMES = [['auto', 'Automático'], ['light', 'Claro'], ['dark', 'Oscuro']];

export function accountButton() {
  const account = app.state.auth.account || 'Tu cuenta';
  const btn = h('button', { class: 'avatar', type: 'button', title: account }, (account[0] || '?').toUpperCase());
  btn.addEventListener('click', () => {
    const theme = window.__trazoTheme.get();
    const s = app.state.settings;
    openMenu(btn, [
      { heading: 'Sesión de Google (Antigravity)' },
      { label: account, icon: 'user', disabled: true },
      { sep: true },
      { heading: 'Tema' },
      ...THEMES.map(([id, label]) => ({
        label, checked: theme === id,
        onClick: () => {
          window.__trazoTheme.set(id);
          app.state.settings.theme = id;
          api.saveSettings({ theme: id }).catch(() => {});
        },
      })),
      { sep: true },
      {
        label: 'Revisión visual automática',
        sub: 'Tras crear un diseño, el agente mira una captura y corrige fallos. Gasta algo más de cuota.',
        checked: !!s.autoReview,
        onClick: async () => {
          try {
            app.state.settings = (await api.saveSettings({ autoReview: !s.autoReview })).settings;
          } catch (e) { toast(e.message, 'bad'); }
        },
      },
      { sep: true },
      { label: 'Cerrar sesión…', icon: 'logout', danger: true, onClick: signOut },
    ], { align: 'right' });
  });
  return btn;
}

async function signOut() {
  if (app.state.agy.fake) return toast('El agente simulado no tiene sesión que cerrar');
  const ok = await confirmDialog({
    title: '¿Cerrar la sesión de Google?',
    text: 'Se cierra la sesión del CLI de Antigravity en todo el equipo, también en la terminal. Tus proyectos se quedan donde están.',
    confirm: 'Cerrar sesión', danger: true,
  });
  if (!ok) return;
  try {
    await api.logout();
    if (app.reboot) await app.reboot();
  } catch (e) { toast(e.message, 'bad'); }
}
