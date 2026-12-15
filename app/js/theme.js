/* Aplica el tema antes de pintar para que no haya parpadeo. */
(function () {
  var mq = window.matchMedia('(prefers-color-scheme: dark)');
  function apply(mode) {
    var dark = mode === 'dark' || (mode !== 'light' && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  var saved = 'auto';
  try { saved = window.localStorage.getItem('trazo-theme') || 'auto'; } catch (e) {}
  apply(saved);
  window.__trazoTheme = {
    get: function () { return saved; },
    set: function (mode) {
      saved = mode;
      try { window.localStorage.setItem('trazo-theme', mode); } catch (e) {}
      apply(mode);
    }
  };
  var onChange = function () { apply(saved); };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange);
})();
