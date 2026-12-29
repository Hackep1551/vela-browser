import { themes, layouts, starts, tints } from './kit.js';

export const sites = {
  github: ['GitHub', 'github.com'],
  figma: ['Figma', 'www.figma.com'],
  youtube: ['YouTube', 'www.youtube.com'],
  telegram: ['Telegram', 'web.telegram.org'],
  spotify: ['Spotify', 'open.spotify.com', 'Daily Mix · Spotify'],
  gmail: ['Gmail', 'mail.google.com'],
  rust: ['Rust', 'doc.rust-lang.org/book/'],
  notion: ['Notion', 'www.notion.so', 'Заметки · Notion'],
  discord: ['Discord', 'discord.com/app'],
  dribbble: ['Dribbble', 'dribbble.com'],
  unsplash: ['Unsplash', 'unsplash.com'],
  linear: ['Linear', 'linear.app'],
  mdnwebdocs: ['MDN', 'developer.mozilla.org/ru/', 'Документация MDN'],
  pinterest: ['Pinterest', 'www.pinterest.com'],
  twitch: ['Twitch', 'www.twitch.tv'],
  vercel: ['Vercel', 'vercel.com'],
  reddit: ['Reddit', 'www.reddit.com'],
  wikipedia: ['Википедия', 'ru.wikipedia.org'],
};
export const engines = {
  google: ['Google', 'https://www.google.com/search?q='],
  yandex: ['Яндекс', 'https://ya.ru/search/?text='],
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
};
export const groups = [
  { name: 'Разработка', icon: 'CodeXml', items: ['github', 'rust', 'mdnwebdocs', 'vercel'] },
  { name: 'Вдохновение', icon: 'Aperture', items: ['figma', 'dribbble', 'pinterest'] },
  { name: 'Отдых', icon: 'AudioLines', items: ['youtube', 'spotify', 'twitch', 'reddit'] },
];
export function page(id) {
  if (id === 'home') return { id, title: 'Новая вкладка', url: 'vela://start' };
  if (typeof id === 'object') return id;
  const [title, url] = sites[id];
  return { id, title, url: 'https://' + url };
}
const preset = document.body.dataset.theme;
const prefsKey = 'vela-look-02-' + (document.body.dataset.entry || preset);
export const parseStyle = (hash) => {
  const [theme, layout, start, tint] = hash.replace(/^#/, '').split('-');
  if (!Object.hasOwn(themes, theme)) return;
  return {
    theme,
    tint: Object.hasOwn(tints, tint) ? tint : 'auto',
    layout: Object.hasOwn(layouts, layout) ? layout : themes[theme].layout,
    start: Object.hasOwn(starts, start) ? start : themes[theme].start,
  };
};
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(prefsKey)) || {};
  } catch {
    return {};
  }
})();
const direct = parseStyle(location.hash);
const readLook = (source) =>
  typeof source?.id === 'string' && parseStyle(source.id)
    ? {
        id: source.id,
        shortcuts: source.shortcuts !== false,
        minimal: source.minimal === true,
        calm: source.calm === true,
      }
    : null;
export const state = {
  ...(direct ||
    parseStyle([saved.theme, saved.layout, saved.start, saved.tint].join('-')) ||
    parseStyle(preset)),
  personal: readLook(saved.personal),
  space: 0,
  spaces: [],
  mobile: false,
  bookmarks: [],
  history: [],
  closed: [],
  quick: ['youtube', 'telegram', 'github', 'figma', 'spotify', 'notion'].map(page),
  settings: {
    engine: Object.hasOwn(engines, saved.engine) ? saved.engine : 'google',
    shortcuts: !!direct || saved.shortcuts !== false,
    minimal: !direct && saved.minimal === true,
    calm: !direct && saved.calm === true,
    smooth: saved.smooth !== false,
  },
};
export function isPreset() {
  const t = themes[state.theme],
    prefs = state.settings;
  return (
    state.layout === t.layout &&
    state.start === t.start &&
    state.tint === 'auto' &&
    prefs.shortcuts &&
    !prefs.minimal &&
    !prefs.calm
  );
}
export function remember() {
  // Only presentation preferences. No account data, URLs, search terms or tabs.
  const { engine, shortcuts, minimal, calm, smooth } = state.settings;
  const { theme, layout, start, tint } = state;
  if (!isPreset()) state.personal = { id: [theme, layout, start, tint].join('-'), shortcuts, minimal, calm };
  try {
    localStorage.setItem(
      prefsKey,
      JSON.stringify({
        engine,
        shortcuts,
        minimal,
        calm,
        smooth,
        theme,
        layout,
        start,
        tint,
        personal: state.personal,
      })
    );
  } catch {}
}
let seq = 0;
export const tab = (p = page('home'), priv = false) => ({
  uid: ++seq,
  stack: p.id !== 'home' ? [page('home'), p] : [p],
  idx: p.id !== 'home' ? 1 : 0,
  priv,
});
export const space = () => state.spaces[state.space];
export const active = () => space().tabs.find((t) => t.uid === space().active);
export const current = (t = active()) => t.stack[t.idx];
export const privateMode = () => active().priv;
export const isBookmarked = () => state.bookmarks.some((p) => p.url === current().url);
export function createSpace(name, items = ['home'], ico = 'Folder') {
  const tabs = items.map((id) => tab(page(id)));
  state.spaces.push({ name, ico, tabs, active: tabs[0].uid });
}
createSpace('Личное', ['home'], 'House');
createSpace('Работа', ['home'], 'BriefcaseBusiness');
createSpace('Отдых', ['home'], 'Moon');
export function newTab(p = page('home'), priv = privateMode()) {
  const t = tab(p, priv);
  space().tabs.push(t);
  space().active = t.uid;
}
export function drop(uid) {
  const s = space(),
    index = s.tabs.findIndex((t) => t.uid === uid);
  if (index < 0) return false;
  const [t] = s.tabs.splice(index, 1);
  if (!t.priv) {
    state.closed.unshift({ t, space: state.space, index });
    state.closed.length = Math.min(20, state.closed.length);
  }
  if (!s.tabs.length) s.tabs.push(tab());
  if (s.active === uid) s.active = s.tabs[Math.min(index, s.tabs.length - 1)].uid;
  return !t.priv;
}
export function restore() {
  const obj = state.closed.shift();
  if (!obj) return false;
  state.space = obj.space;
  space().tabs.splice(obj.index, 0, obj.t);
  space().active = obj.t.uid;
  return true;
}
export function openSet(group) {
  let first;
  for (const id of group.items) {
    const exist = space().tabs.find((t) => t.priv === active().priv && current(t).url === page(id).url);
    if (exist) space().active = exist.uid;
    else newTab(page(id));
    first ??= space().active;
  }
  space().active = first;
}
export function matches(query) {
  const q = query.toLocaleLowerCase().trim();
  const hit = (p) => [p.title, p.url].some((v) => v.toLocaleLowerCase().includes(q));
  const open = space().tabs.filter(
    (t) => t.priv === privateMode() && current(t).id !== 'home' && t.uid !== active().uid && hit(current(t))
  );
  const source = [...state.quick, ...Object.keys(sites).map(page)];
  const seen = new Set(open.map((t) => current(t).url));
  const out = open.map((t) => ({ cmd: 'tab:' + t.uid, p: current(t), type: 'Вкладка' }));
  for (const p of source)
    if (!seen.has(p.url) && hit(p)) {
      seen.add(p.url);
      out.push({ cmd: 'goto:' + source.indexOf(p), p, type: 'Сайт' });
    }
  return { source, out };
}
export function parseEntry(text) {
  const q = text.trim();
  if (!q || q === 'vela://start') return page('home');
  return inputPage(q);
}

// Normalize typed addresses with the browser's URL parser before Rust validates them.
export function realPage(raw, title = '') {
  try {
    if (typeof raw !== 'string' || raw.length > 16384 || /[\u0000-\u001f\u007f]/.test(raw)) return null;
    const u = new URL(raw);
    if (
      u.href.length > 16384 ||
      !['http:', 'https:'].includes(u.protocol) ||
      !u.hostname ||
      u.username ||
      u.password ||
      u.hostname.replace(/\.+$/, '') === 'vela.browser'
    )
      return null;
    if (/(^|\.)onion\.*$/i.test(u.hostname)) return null;
    const root = u.hostname.replace(/^www\./, '');
    const id =
      Object.keys(sites).find((key) => sites[key][1].split('/')[0].replace(/^www\./, '') === root) || 'web';
    return {
      id,
      url: u.href,
      title: (typeof title === 'string' && title.trim().slice(0, 210)) || u.hostname,
    };
  } catch {
    return null;
  }
}
export function onionAddress(q) {
  const value = String(q)
    .normalize('NFKC')
    .replace(/[\u3002\uff61]/gu, '.');
  return /(?:[^\s.]\.onion\.*|^(?:https?:)?\/\/onion\.*)(?=[:/?#\s]|$)/i.test(value);
}
function inputPage(q) {
  if (onionAddress(q)) return null;
  if (q.length > 16384 || /[\x00-\x1f\x7f]/.test(q)) return null;
  if (/^(?:javascript|data|vbscript|file|blob|ftp|mailto|about|chrome|edge):/i.test(q)) return null;
  if (q.startsWith('//')) return realPage('https:' + q);
  if (/^https?:\/\//i.test(q)) return realPage(q);
  if (q === 'vela://private') return page('home');
  const authority = q.split(/[/?#]/)[0];
  const local = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d{1,5})?$/i.test(authority);
  const literal = /^\[[0-9a-f:]+\](?::\d{1,5})?$/i.test(authority);
  const hostPort = /^[\w.-]+:\d{1,5}$/.test(authority);
  if (!local && !hostPort && /^[a-z][a-z\d+.-]*:/i.test(q)) return null;
  if (local || literal || hostPort || (/^[^\s@]+[.\u3002][^\s@.]+$/u.test(authority) && !q.startsWith('.'))) {
    return realPage((local || (hostPort && !authority.includes('.')) ? 'http://' : 'https://') + q);
  }
  const engine = state.settings.engine;
  const url = engines[engine][1] + encodeURIComponent(q);
  return url.length > 16384 ? null : { id: 'search', url, title: q.slice(0, 210), engine };
}
