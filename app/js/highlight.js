// Resaltado de sintaxis ligero para HTML con CSS y JavaScript incrustados.
// Devuelve HTML ya escapado: todo carácter especial del código pasa por esc().

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (cls, s) => '<span class="tk-' + cls + '">' + esc(s) + '</span>';

const JS_WORDS = 'const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|' +
  'import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|null|undefined|true|false|this';
const JS_RE = new RegExp(
  '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))' +
  '|("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)' +
  '|\\b(' + JS_WORDS + ')\\b' +
  '|\\b(\\d+\\.?\\d*)\\b' +
  '|([&<>])', 'g');
const CSS_RE = /(\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(@[\w-]+)|(#[0-9a-fA-F]{3,8}\b|-?\b\d*\.?\d+(?:[a-z%]+)?\b)|([\w-]+)(?=\s*:)|([&<>])/g;

function js(src) {
  return src.replace(JS_RE, (m, com, str, key, num, ch) =>
    com ? span('com', com) : str ? span('str', str) : key ? span('key', key) : num ? span('num', num) : esc(ch));
}

function css(src) {
  return src.replace(CSS_RE, (m, com, str, at, num, prop, ch) =>
    com ? span('com', com) : str ? span('str', str) : at ? span('key', at) : num ? span('num', num) : prop ? span('attr', prop) : esc(ch));
}

function tag(t) {
  const m = /^(<\/?)([^\s>\/]+)([\s\S]*?)(\/?>)$/.exec(t);
  if (!m) return span('tag', t);
  const attrs = m[3].replace(/([^\s=]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s"'>]+)?/g, (all, name, eq, val) =>
    span('attr', name) + (eq ? esc(eq) : '') + (val ? span('str', val) : ''));
  return span('tag', m[1] + m[2]) + attrs + span('tag', m[4]);
}

function html(src) {
  const re = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b([^>]*)>([\s\S]*?)(<\/\1\s*>|$)|<\/?[A-Za-z][^>]*>|<![^>]*>/gi;
  let out = '', i = 0, m;
  while ((m = re.exec(src))) {
    out += esc(src.slice(i, m.index));
    if (m[0].startsWith('<!--')) out += span('com', m[0]);
    else if (m[1]) {
      out += tag('<' + m[1] + m[2] + '>');
      out += m[1].toLowerCase() === 'style' ? css(m[3]) : js(m[3]);
      if (m[4]) out += tag(m[4]);
    } else out += tag(m[0]);
    i = re.lastIndex;
    if (m[0] === '') re.lastIndex++;
  }
  return out + esc(src.slice(i));
}

export function highlight(src, path) {
  const ext = String(path || '').toLowerCase().split('.').pop();
  if (ext === 'css') return css(src);
  if (ext === 'js' || ext === 'mjs' || ext === 'json') return js(src);
  if (ext === 'md' || ext === 'txt') return esc(src);
  return html(src);
}
