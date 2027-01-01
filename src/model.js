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
const siteByHost = new Map(
  Object.entries(sites).map(([id, [, address]]) => [address.split('/')[0].replace(/^www\./, ''), id])
);
export const engines = {
  google: ['Google', 'https://www.google.com/search?q='],
  yandex: ['Яндекс', 'https://ya.ru/search/?text='],
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q='],
};
export const groups = [];
export function page(id) {
  if (id === 'home') return { id, title: 'Новая вкладка', url: 'vela://start' };
  if (id === 'settings') return { id, title: 'Настройки', url: 'vela://settings' };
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
  queries: [],
  route: null,
  protectedWindow: false,
  closed: [],
  quick: [],
  settings: {
    engine: Object.hasOwn(engines, saved.engine) ? saved.engine : 'google',
    suggestions: saved.suggestions !== false,
    shortcuts: !!direct || saved.shortcuts !== false,
    minimal: !direct && saved.minimal === true,
    calm: !direct && saved.calm === true,
    smooth: saved.smooth !== false,
    darkSites: saved.darkSites === true,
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
  if (state.protectedWindow) return;
  const { engine, shortcuts, minimal, calm, smooth, suggestions } = state.settings;
  const { theme, layout, start, tint } = state;
  if (!isPreset()) state.personal = { id: [theme, layout, start, tint].join('-'), shortcuts, minimal, calm };
  try {
    localStorage.setItem(
      prefsKey,
      JSON.stringify({
        engine,
        suggestions,
        darkSites: state.settings.darkSites,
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
export const internal = (p) => p.id === 'home' || p.id === 'settings';
export const tab = (p = page('home'), priv = false, route = null) => ({
  uid: ++seq,
  stack: internal(p) ? [p] : [page('home'), p],
  idx: internal(p) ? 0 : 1,
  priv: !!priv || !!route,
  route,
});
const emptyTab = () => ({ ...tab(), empty: true });
export const space = () => state.spaces[state.space];
export const visibleTabs = (sp = space()) => sp.tabs.filter((t) => !t.empty);
export const active = () => space().tabs.find((t) => t.uid === space().active);
export const current = (t = active()) => t.stack[t.idx];
export const privateMode = () => active().priv;
export const isBookmarked = () => state.bookmarks.some((p) => p.url === current().url);
export function createSpace(name, items = ['home'], ico = 'Folder') {
  const tabs = items.length === 1 && items[0] === 'home' ? [emptyTab()] : items.map((id) => tab(page(id)));
  state.spaces.push({ name, ico, tabs, active: tabs[0].uid });
}
createSpace('Личное', ['home'], 'House');
createSpace('Работа', ['home'], 'BriefcaseBusiness');
createSpace('Отдых', ['home'], 'Moon');
export function newTab(p = page('home'), priv = privateMode(), route = priv ? active().route : null) {
  const t = tab(p, priv, route);
  if (active().empty) space().tabs.length = 0;
  space().tabs.push(t);
  space().active = t.uid;
}
export function drop(uid) {
  const s = space(),
    index = s.tabs.findIndex((t) => t.uid === uid);
  if (index < 0 || s.tabs[index].empty) return false;
  const [t] = s.tabs.splice(index, 1);
  if (!t.priv && !t.stack.some(transientPage)) {
    state.closed.unshift({ t, space: state.space, index });
    state.closed.length = Math.min(20, state.closed.length);
  }
  if (!s.tabs.length) s.tabs.push(emptyTab());
  if (s.active === uid) s.active = s.tabs[Math.min(index, s.tabs.length - 1)].uid;
  return !t.priv;
}
export function restore() {
  const obj = state.closed.shift();
  if (!obj) return false;
  state.space = obj.space;
  if (active().empty) space().tabs.length = 0;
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
export function rememberQuery(value, append = false) {
  if (typeof value !== 'string') return;
  const query = value.trim().replace(/\s+/g, ' ');
  if (!query || query.length > 280 || onionAddress(query)) return;
  const old = state.queries.findIndex((q) => q.toLowerCase() === query.toLowerCase());
  if (old >= 0) {
    if (append) return;
    state.queries.splice(old, 1);
  }
  if (append) state.queries.push(query);
  else state.queries.unshift(query);
  state.queries.length = Math.min(100, state.queries.length);
}
export function searchTerm(raw) {
  try {
    const u = new URL(raw),
      host = u.hostname.replace(/^www\./, '');
    if (['google.com', 'google.ru'].includes(host) && u.pathname === '/search')
      return u.searchParams.get('q');
    if (['ya.ru', 'yandex.ru', 'yandex.com'].includes(host) && /^\/search(?:\/touch)?\/?$/.test(u.pathname))
      return u.searchParams.get('text');
    if (['duckduckgo.com', 'html.duckduckgo.com'].includes(host) && /^\/(?:html\/?)?$/.test(u.pathname))
      return u.searchParams.get('q');
  } catch {}
  return null;
}
export function parseEntry(text) {
  const q = text.trim();
  if (!q || q === 'vela://start') return page('home');
  if (q === 'vela://settings') return page('settings');
  return inputPage(q);
}

// Normalize typed addresses with the browser's URL parser before Rust validates them.
// One-use sign-in links and translation payloads must not become suggestions,
// resumable tabs, or page content offered to the assistant.
export function transientPage(p) {
  if (!p || internal(p) || !p.url) return false;
  try {
    const u = new URL(p.url);
    const host = u.hostname.replace(/\.+$/, '');
    if (
      ['auth.openai.com', 'translate.google.com'].includes(host) ||
      /\/(?:oauth2?|auth)\/(?:callback|authorize)(?:\/|$)/i.test(u.pathname)
    )
      return true;
    if (u.searchParams.has('code') && u.searchParams.has('state')) return true;
    return /(?:[?#&])(?:access_token|id_token|refresh_token|code_verifier|client_secret)=/i.test(u.href);
  } catch {
    return true;
  }
}
export function realPage(raw, title = '', allowOnion = false) {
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
    if (
      /(^|\.)onion\.*$/i.test(u.hostname) &&
      !(allowOnion && /(?:^|\.)[a-z2-7]{56}\.onion$/.test(u.hostname))
    )
      return null;
    const root = u.hostname.replace(/^www\./, '');
    const id = siteByHost.get(root) || 'web';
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
export function onionPage(value) {
  const raw = value.trim();
  if (!onionAddress(raw)) return null;
  return realPage(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw.replace(/^\/\//, ''), '', true);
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
