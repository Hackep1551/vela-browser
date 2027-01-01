// Used only by the native binary. No remote document shares this webview.
import { rememberVisit, createRecall } from './recall.js';
import { createPageTools } from './page-tools.js';
import { createShield } from './shield.js';
import { createDevices } from './devices.js';
import { createSmart, grouping } from './smart.js';
import { createPanes } from './panes.js';
import { createExtensions } from './extensions.js';
import { createUpdates } from './updates.js';
import { createAssistant } from './assistant.js';
import { createWallet } from './wallet.js';
import { createRoutes } from './privacy.js';
import { createPhoneUI } from './android.js';
import { limits, visitStamp } from './transfer.js';
import { $, clock } from './kit.js';
import {
  state as s,
  page,
  active,
  current,
  privateMode,
  space,
  groups,
  realPage,
  transientPage,
  internal,
  rememberQuery,
  searchTerm,
  visibleTabs,
  createSpace,
  tab,
  newTab,
} from './model.js';
import { refreshTabGroups, renderPage, updateTab, syncNativeTools, syncBookmark } from './view.js';

const send = (cmd, props = {}) => window.ipc.postMessage(JSON.stringify({ cmd, ...props }));
const all = () => s.spaces.flatMap((sp) => sp.tabs);
function lookup(id) {
  if (id == null) return;
  for (const sp of s.spaces) for (const t of sp.tabs) if (t.uid === id) return t;
}
const canAdd = (n = 1) => all().filter((t) => !t.empty).length + n <= 128;
const key = 'vela-browser.v1';
const list = (items, n) => (Array.isArray(items) ? items.slice(0, n) : []);
function safeItem(source) {
  const p = realPage(source?.url, source?.title);
  if (!p) return null;
  if (typeof source.name === 'string') p.name = source.name.slice(0, 32);
  if (visitStamp(source.visited)) p.visited = source.visited;
  if (typeof source.trail === 'string' && /^[a-z0-9-]{1,42}$/.test(source.trail)) p.trail = source.trail;
  if (typeof source.time === 'string') p.time = source.time.slice(0, 14);
  return p;
}
function readProfile() {
  Object.assign(s, { windows: false, downloads: [], version: '', clearing: false });
  Object.assign(s.settings, { savePasswords: true, saveCards: true, restoreSession: false });
  let data;
  try {
    data = JSON.parse(localStorage.getItem(key));
  } catch {}
  if (!data || typeof data !== 'object') return;
  s.settings.restoreSession = data.restoreSession === true;
  // v0.3 wrote false even before a choice. v0.4 asks for consent at each new login.
  s.settings.savePasswords = data.passwordChoice !== 1 || data.savePasswords !== false;
  s.settings.saveCards = data.saveCards !== false;
  s.history = list(data.history, limits.history)
    .map(safeItem)
    .filter((p) => p && !transientPage(p));
  if (Array.isArray(data.queries)) for (const query of list(data.queries, 100)) rememberQuery(query, true);
  else for (const entry of s.history) rememberQuery(searchTerm(entry.url), true);
  s.bookmarks = list(data.bookmarks, limits.bookmarks).map(safeItem).filter(Boolean);
  if (Array.isArray(data.quick))
    s.quick = list(data.quick, 8)
      .map(safeItem)
      .filter(
        (p) =>
          p && (p.name || !['youtube', 'telegram', 'github', 'figma', 'spotify', 'notion'].includes(p.id))
      );
  for (const group of list(data.groups, 60).reverse()) {
    const items = list(group?.items, 80).map(safeItem).filter(Boolean);
    if (items.length && typeof group.name === 'string')
      groups.unshift({ name: group.name.slice(0, 32), icon: 'Folder', items, custom: true });
  }
  const spaces = list(data.spaces, 30);
  let budget = 128 - Math.max(s.spaces.length, spaces.length);
  for (const [i, sp] of spaces.entries()) {
    if (!sp || typeof sp.name !== 'string') continue;
    if (!s.spaces[i]) createSpace(sp.name.slice(0, 30));
    if (!s.settings.restoreSession) continue;
    const restored = list(sp.tabs, budget + 1)
      .map((item) => (item === null ? page('home') : safeItem(item)))
      .filter((p) => p && !transientPage(p));
    if (!restored.length) continue;
    budget -= restored.length - 1;
    const tabs = restored.map((p) => tab(p));
    Object.assign(s.spaces[i], { tabs, active: (tabs[sp.index] || tabs[0]).uid });
  }
  if (s.settings.restoreSession && Number.isSafeInteger(data.space) && s.spaces[data.space])
    s.space = data.space;
}

function saveProfile() {
  if (s.protectedWindow) return;
  const { restoreSession, savePasswords, saveCards } = s.settings;
  const spaces = s.spaces.map((sp) => {
    if (!restoreSession) return { name: sp.name };
    const tabs = visibleTabs(sp).filter(
      (t) => !t.priv && current(t).id !== 'settings' && !transientPage(current(t))
    );
    return {
      name: sp.name,
      index: Math.max(
        0,
        tabs.findIndex((t) => t.uid === sp.active)
      ),
      tabs: tabs.map((t) => (current(t).id === 'home' ? null : current(t))),
    };
  });
  const data = {
    spaces,
    restoreSession,
    savePasswords,
    saveCards,
    passwordChoice: 1,
    space: restoreSession ? s.space : 0,
    bookmarks: s.bookmarks.slice(0, limits.bookmarks),
    quick: s.quick,
    groups: groups.filter((g) => g.custom),
    history: s.history.slice(0, limits.history),
    queries: s.queries,
  };
  localStorage.setItem(key, JSON.stringify(data));
}

function abbreviated(p) {
  return { url: p.url, title: p.title, id: p.id };
}

export function createBrowser(api) {
  readProfile();
  const web = $('#web'),
    drawer = $('#drawer'),
    modal = $('#modal'),
    bar = document.createElement('div');
  bar.className = 'load-line';
  const frame = $('#frame');
  frame.append(bar);
  // Show the stop button immediately. Avoid a flash and two composited
  // animations for pages that finish within a fraction of a second.
  let loadingTab = 0,
    progressTimer;
  function progress(id) {
    if (id === loadingTab) return;
    loadingTab = id;
    clearTimeout(progressTimer);
    bar.classList.toggle('running', !!id);
    frame.classList.remove('long-load');
    if (id) progressTimer = setTimeout(() => frame.classList.add('long-load'), 180);
  }
  let phone,
    sessionReady = false,
    lastFrame = '',
    lastLayout = '',
    waiting = false,
    saveTimer,
    dirty = false,
    storageWarned = false,
    activePreview = false,
    paint = 0,
    regroup = false,
    unloaded = false;
  const repaintIds = new Map();
  const persist = () => {
    if (!dirty) return;
    dirty = false;
    try {
      saveProfile();
      devices.changed();
    } catch {
      if (!storageWarned) {
        storageWarned = true;
        api.toast('Не удалось сохранить настройки на устройстве');
      }
    }
  };
  const save = () => {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 180);
  };
  const webActive = () => !internal(current());
  function rect(x, y, w, h) {
    const left = Math.max(0, Math.floor(x)),
      top = Math.max(0, Math.floor(y));
    return {
      x: left,
      y: top,
      w: Math.max(1, Math.ceil(x + w) - left),
      h: Math.max(1, Math.ceil(y + h) - top),
    };
  }
  function masks() {
    const areas = [];
    if (drawer.open) {
      // Clip the final destination, independent of the drawer spring's current transform.
      areas.push(
        rect(
          innerWidth - (s.android ? 8 : 12) - drawer.offsetWidth - 2,
          s.android ? 6 : 10,
          drawer.offsetWidth + 5,
          drawer.offsetHeight + 4
        )
      );
    }
    if (modal.open)
      areas.push(
        rect(
          (innerWidth - modal.offsetWidth) / 2 - 3,
          (innerHeight - modal.offsetHeight) / 2 - 3,
          modal.offsetWidth + 6,
          modal.offsetHeight + 6
        )
      );
    const sug = $('#suggestions');
    if (sug)
      areas.push(rect(sug.offsetLeft - 3, sug.offsetTop - 3, sug.offsetWidth + 6, sug.offsetHeight + 6));
    const snack = $('#snack.show');
    if (snack)
      areas.push(
        rect(
          (innerWidth - snack.offsetWidth) / 2 - 6,
          innerHeight - snack.offsetHeight - 40,
          snack.offsetWidth + 12,
          snack.offsetHeight + 43
        )
      );
    return areas;
  }
  function open(t, p) {
    if (!p || internal(p)) return;
    if (t.route && (s.route?.token !== t.route || s.route.phase !== 'ready')) {
      t.queued = p;
      t.idx = 0;
      return;
    }
    if (s.protectedWindow && !t.route) return;
    t.asleep = false;
    t.live = true;
    t.error = null;
    t.loading = true;
    t.icon = null;
    t.pending = p.url;
    send('open', { id: t.uid, private: t.priv, url: p.url, ...(t.route ? { route: t.route } : {}) });
  }
  function surface() {
    waiting = false;
    if (unloaded || !sessionReady) return;
    const t = active(),
      live = webActive();
    const skin = document.body.dataset.skin,
      horizontal = s.layout === 'top';
    if (lastFrame !== skin + horizontal) {
      lastFrame = skin + horizontal;
      send('frame', { skin, horizontal });
    }
    const preview = document.body.classList.contains('customizing') && current().id !== 'home';
    if (preview !== activePreview) {
      activePreview = preview;
      renderPage();
    }
    if (live && !t.live && !t.error) {
      open(t, current());
      queueTab(t);
    }
    progress(live && t.loading && !t.error && !preview ? t.uid : 0);
    ai.sync();
    updates.sync();
    wallet.sync();
    extensions.sync();
    phone?.sync();
    smart.sync();
    const shown = live && !preview && !s.mobile && !t.error && !ai.covers();
    const layout = shown
      ? {
          id: t.uid,
          area: rect(web.offsetLeft, web.offsetTop, web.offsetWidth, web.offsetHeight),
          masks: masks(),
        }
      : { id: null };
    if (layout.area && s.frame && !s.maximized && !s.mac) {
      layout.area.x += 4;
      layout.area.w = Math.max(1, layout.area.w - 8);
      layout.area.h = Math.max(1, layout.area.h - 4);
    }
    layout.private = t.priv;
    layout.covered = wallet.covers() || drawer.open || modal.open;
    panes.show(layout);
    const fingerprint = JSON.stringify(layout);
    if (fingerprint !== lastLayout) {
      lastLayout = fingerprint;
      send('show', { layout });
    }
  }
  function schedule() {
    if (!waiting) {
      waiting = true;
      queueMicrotask(surface);
    }
  }
  const observer = new MutationObserver(schedule);
  for (const el of [drawer, modal])
    observer.observe(el, { attributes: true, attributeFilter: ['open', 'data-page'] });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'], childList: true });
  observer.observe($('#snack'), { attributes: true, attributeFilter: ['class'] });
  const measure = new ResizeObserver(schedule);
  for (const el of [drawer, modal, web, $('#snack')]) measure.observe(el);
  window.addEventListener('resize', schedule);
  window.addEventListener('pagehide', () => {
    unloaded = true;
    persist();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persist();
  });
  // Windows creates a separate WebView2 environment for sites. Give it a
  // head start on first input, without sending the text or preloading a URL.
  function prepareOnIntent() {
    // Listen only until the first deliberate navigation gesture on a blank tab.
    const prewarm = new AbortController();
    const options = { signal: prewarm.signal, capture: true };
    const field = (el) => el?.id === 'query' || el?.id === 'urlbar';
    const prepare = () => {
      if (privateMode() || webActive() || s.protectedWindow || prewarm.signal.aborted) return;
      prewarm.abort();
      send('preparePage');
    };
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button === 0 && field(e.target)) prepare();
      },
      options
    );
    document.addEventListener(
      'keydown',
      (e) => {
        if ((e.ctrlKey || e.metaKey) && ['KeyL', 'KeyK'].includes(e.code) && !e.altKey) prepare();
      },
      options
    );
    document.addEventListener(
      'beforeinput',
      (e) => {
        if (field(e.target) && e.inputType?.startsWith('insert')) prepare();
      },
      options
    );
    document.addEventListener(
      'input',
      (e) => {
        if (field(e.target) && e.target.value) prepare();
      },
      options
    );
  }
  document.addEventListener('input', schedule);
  document.addEventListener('focusin', schedule);
  document.addEventListener('click', (e) => {
    schedule();
    const action = e.target.closest('[data-do]')?.dataset.do || '';
    if (
      /^(?:bookmark|delsaved|delhistory|delfast|delgroup|delQuery|wipeNow|savegroup|addspace|restore|fast|forgetQuery)(?:$|:)/.test(
        action
      )
    )
      save();
  });
  document.addEventListener('submit', save);
  document.addEventListener('change', (e) => {
    if (['savePasswords', 'saveCards'].includes(e.target.dataset.pref)) wallet.preferences();
    save();
  });
  function queueTab(t, image = true) {
    if (s.android && t !== active()) return;
    // A title event must not restart the spinner or decode the same icon.
    repaintIds.set(t.uid, image || repaintIds.get(t.uid) === true);
    if (!paint)
      paint = requestAnimationFrame(() => {
        paint = 0;
        if (api.dragging()) {
          setTimeout(() => queueTab(active()), 50);
          return;
        }
        if (regroup) {
          regroup = false;
          refreshTabGroups();
        } else if (!s.android) {
          for (const [id, image] of repaintIds) {
            const item = lookup(id);
            if (!item || internal(current(item))) continue;
            const el = $('.tab[data-id="' + id + '"]');
            if (el) updateTab(el, item, image);
          }
        }
        if (repaintIds.has(active().uid) && webActive()) syncNativeTools();
        repaintIds.clear();
      });
  }
  function state(msg, t) {
    const p = realPage(msg.url, msg.title, !!t.route && s.route?.tor);
    if (!p) return;
    const old = t.stack[1],
      previous = t.error,
      loading = t.loading,
      changed = old?.url !== p.url;
    let hostChanged = !old;
    if (old && changed) {
      const before = new URL(old.url),
        after = new URL(p.url);
      hostChanged = before.host !== after.host;
      if (before.origin !== after.origin) t.icon = null;
    }
    if (changed || old.title !== p.title) t.stack[1] = p;
    t.loading = !!msg.loading;
    t.error = msg.error || null;
    t.back = !!msg.back;
    t.forward = !!msg.forward;
    if (!t.loading) t.pending = null;
    if (t.temporary) {
      schedule();
      return;
    }
    // A background redirect may move a tab between groups. Redrawing the
    // entire window here would overwrite an address the user is still typing.
    if (hostChanged && !s.android && !t.priv && grouping() && space().tabs.includes(t)) regroup = true;
    if (msg.finished) smart.visit(t);
    if (!t.priv) {
      if (transientPage(p)) {
        t.lastVisit = null;
        if (s.settings.restoreSession && old?.url !== p.url) save();
      } else if (msg.finished && !msg.error) {
        const time = clock();
        rememberVisit(t, p, time);
        s.history.length = Math.min(limits.history, s.history.length);
        t.lastVisit = s.history[0];
        save();
      } else if (t.lastVisit?.url === p.url && msg.title && t.lastVisit.title !== p.title) {
        t.lastVisit.title = p.title;
        save();
      } else if (s.settings.restoreSession && old?.url !== p.url) save();
    }
    if (t === active() && t.idx === 1 && (previous !== t.error || hostChanged) && !activePreview)
      renderPage();
    queueTab(t, changed || loading !== t.loading || previous !== t.error);
    schedule();
  }
  function navigate(p) {
    panes.clearPeek();
    const t = active();
    if (!p) {
      api.toast('Проверьте адрес. Нужен сайт HTTP или HTTPS.');
      return;
    }
    api.dismissAll();
    if (p.id === 'settings') {
      api.openSettings();
      return;
    }
    if (p.id === 'home') {
      if (current(t).id === 'settings') t.stack = [p];
      t.idx = 0;
      api.render();
      return;
    }
    if (t.live && t.idx === 1 && current(t).url === p.url) {
      command('reload');
      return;
    }
    const next = realPage(p.url, p.title, !!t.route && s.route?.tor);
    if (!next) {
      api.toast('Проверьте адрес сайта');
      return;
    }
    if (current(t).id === 'settings') {
      if (!canAdd()) return api.toast('Закройте несколько вкладок');
      newTab(page('home'), false);
      navigate(p);
      return;
    }
    t.empty = false;
    if (!t.priv && p.id === 'search') rememberQuery(p.title);
    if (t.route && s.route?.phase !== 'ready') {
      t.queued = next;
      api.toast(s.route?.phase === 'error' ? 'Сначала восстановите соединение' : 'Откроем после подключения');
      return;
    }
    if (!t.live) {
      t.stack = [page('home'), next];
      t.back = false;
      t.forward = false;
    }
    t.idx = 1;
    t.stack[1] = next;
    open(t, next);
    api.render('navigate');
  }
  function navigation(action) {
    const t = active();
    if (action === 'back' && current().id === 'settings') {
      api.closeTab(t.uid);
      return;
    }
    if (action === 'back' && t.idx === 1 && !t.back) {
      t.idx = 0;
      api.render();
      return;
    }
    if (action === 'forward' && t.idx === 0 && t.stack[1]) {
      t.idx = 1;
      api.render();
      return;
    }
    if (t.idx === 0) {
      if (action === 'reload') api.render();
      return;
    }
    if (t.error && action === 'reload') {
      if (!t.live) open(t, current());
      else {
        t.error = null;
        t.loading = true;
        send('navigate', { id: t.uid, action });
      }
      api.render('instant');
      return;
    }
    if ((action === 'back' && !t.back) || (action === 'forward' && !t.forward)) return;
    send('navigate', { id: t.uid, action });
  }
  const routes = createRoutes({ api: { ...api, navigate }, send, canAdd, close });
  function command(name, i, raw) {
    if (
      panes.command(name, i) ||
      smart.command(name, i) ||
      pageTools.command(name, i) ||
      devices.command(name, i) ||
      shield.command(name, i)
    )
      return true;
    if (name === 'resumeSet') {
      recall.open(i);
      return true;
    }
    if (routes.command(name)) return true;
    if (
      s.protectedWindow &&
      ![
        'close',
        'new',
        'tab',
        'next',
        'previous',
        'info',
        'tabs',
        'menu',
        'privacy',
        'dismiss',
        'prevpanel',
        'back',
        'forward',
        'home',
        'reload',
        'stop',
        'engine',
        'engineSet',
        'smaller',
        'larger',
        'actual',
        'submit',
        'query',
        'protected',
        'retryRoute',
        'endRoute',
        'checkRoute',
      ].includes(name)
    )
      return true;
    if (wallet.command(name) || updates.command(name) || extensions.command(name, raw)) return true;
    const t = active(),
      next = space().tabs;
    switch (name) {
      case 'item': {
        const [g, n] = raw.split(':')[1].split('.').map(Number);
        navigate(page(groups[g].items[n]));
        break;
      }
      case 'delgroup':
        if (groups[i]?.custom) {
          groups.splice(i, 1);
          api.render('instant');
          api.refreshPanel();
          save();
        }
        break;
      case 'back':
      case 'forward':
      case 'reload':
      case 'stop':
        api.dismissAll();
        navigation(name);
        break;
      case 'bookmark':
        if (webActive()) return false;
        api.showPanel('bookmarks');
        break;
      case 'private':
        if (name === 'private' && s.android && s.privateSupported === false) {
          api.toast('Для приватных вкладок обновите Android System WebView');
          return true;
        }
        return false;
      case 'new':
      case 'restore':
      case 'tab':
      case 'close':
        return false;
      case 'previous':
      case 'next': {
        const idx = next.indexOf(t);
        api.activate(next[(idx + (name === 'next' ? 1 : -1) + next.length) % next.length].uid);
        break;
      }
      case 'actual':
      case 'larger':
      case 'smaller': {
        if (!webActive()) break;
        t.zoom =
          name === 'actual'
            ? 1
            : Math.min(
                3,
                Math.max(0.3, Math.round(((t.zoom || 1) + (name === 'larger' ? 0.1 : -0.1)) * 10) / 10)
              );
        send('zoom', { id: t.uid, scale: t.zoom });
        api.render('chrome');
        api.refreshPanel();
        break;
      }
      case 'assistant':
      case 'aiSettings':
        api.dismissAll();
        ai.toggle(name === 'aiSettings');
        break;
      case 'engineDownloads':
        api.dismissAll();
        send('downloads');
        break;
      case 'eraseLogins':
        if (!s.erasing && s.windows && drawer.open && drawer.dataset.page === 'forgetLogins') {
          s.erasing = true;
          api.refreshPanel();
          send('clearSavedLogins');
        }
        break;
      case 'flush':
        if (!s.clearing) {
          s.clearing = true;
          api.refreshPanel();
          send('clearCache');
        }
        break;
      default:
        return false;
    }
    return true;
  }
  function hotkey(name, shell = false) {
    if (modal.open || wallet.covers()) return;
    if (panes.isPreview()) {
      panes.clearPeek();
      if (['escape', 'close', 'back'].includes(name)) return;
    }
    if (name === 'escape') return;
    if (name === 'appearance' && drawer.open && drawer.dataset.page === 'appearance') {
      api.action('dismiss');
      return;
    }
    if (drawer.open) api.dismissAll();
    if (
      !shell &&
      [
        'address',
        'search',
        'assistant',
        'appearance',
        'settings',
        'help',
        'history',
        'bookmarks',
        'downloads',
        'new',
        'restore',
        'private',
        'close',
      ].includes(name)
    )
      send('focus');
    if (name === 'address' || name === 'search') {
      api.focusSearch(name === 'address' || webActive());
      return;
    }
    if (name === 'close') {
      api.closeTab(active().uid);
      return;
    }
    if (/^[1-9]$/.test(name)) {
      const t = name === '9' ? space().tabs.at(-1) : space().tabs[Number(name) - 1];
      if (t) api.activate(t.uid);
      return;
    }
    api.action(name);
  }
  function openTab(url) {
    const p = realPage(url);
    if (!p || !canAdd() || privateMode()) return null;
    api.dismissAll();
    newTab(page('home'), false);
    navigate(p);
    return active().uid;
  }
  const recall = createRecall({ api, canAdd, save });
  const smart = createSmart({ api, send, all, close, queueTab });
  const panes = createPanes({ api, open, send, schedule, canAdd, save });
  const ai = createAssistant({
    send,
    schedule,
    toast: api.toast,
    recall: recall.ask,
    back: () => navigation('back'),
    open: openTab,
  });
  const shield = createShield({ api, send });
  const devices = createDevices({ api, send, saveProfile, open: openTab, syncBookmark });
  const pageTools = createPageTools({ api, send, open: openTab, ai });
  const updates = createUpdates({
    send,
    save: persist,
    show: () => api.showPanel('help'),
    schedule,
    toast: api.toast,
    open: openTab,
    refresh: () => {
      if (drawer.open && drawer.dataset.page === 'help') api.refreshPanel();
    },
  });
  const extensions = createExtensions({ api, send, open: openTab, schedule });
  const wallet = createWallet({ send, schedule, api, saveProfile });
  window.__vela = (msg) => {
    if (devices.handle(msg) || extensions.handle(msg) || wallet.handle(msg) || ai.handle(msg)) return;
    const t = panes.temporary(msg.id) || lookup(msg.id);
    switch (msg.kind) {
      case 'pageTool':
        if (msg.action === 'idle') smart.idle(msg, t);
        else pageTools.handle(msg, t);
        break;
      case 'closing':
        persist();
        send('flushed');
        break;
      case 'installation':
        updates.installation(msg);
        break;
      case 'release':
        updates.receive(msg.result);
        break;
      case 'ready':
        sessionReady = true;
        s.version = msg.version;
        s.windows = msg.windows;
        if (s.windows && !msg.protected) prepareOnIntent();
        s.frame = !!msg.frame;
        s.mac = !!msg.mac;
        s.maximized = !!msg.maximized;
        document.body.classList.toggle('maximized', s.maximized);
        s.tor = msg.tor;
        document.body.classList.toggle('native-frame', s.frame);
        document.body.classList.toggle('mac-frame', s.mac);
        s.android = !!msg.android;
        document.body.classList.toggle('android', s.android);
        s.privateSupported = msg.privateSupported;
        if (s.android && !phone) {
          phone = createPhoneUI({ api, ai, wallet, navigation, schedule });
        }
        if (msg.protected) {
          queueMicrotask(() => routes.init(msg));
          schedule();
          break;
        }
        queueMicrotask(() => api.render('instant'));
        updates.init(msg);
        extensions.init(msg);
        wallet.init(msg);
        shield.init();
        devices.init();
        if (msg.url) {
          const p = realPage(msg.url);
          if (p) {
            if (webActive() && canAdd()) newTab();
            navigate(p);
          }
        }
        schedule();
        break;
      case 'maximized':
        s.maximized = !!msg.value;
        document.body.classList.toggle('maximized', s.maximized);
        api.caption();
        schedule();
        break;
      case 'route':
        routes.event(msg);
        break;
      case 'suggestions':
        api.suggestions(msg);
        break;
      case 'protectedHome':
        if (t?.route) {
          t.idx = 0;
          t.loading = false;
          if (active() === t) api.render();
        }
        break;
      case 'external':
        if (s.android && !wallet.covers()) {
          const p = realPage(msg.url);
          if (p && canAdd()) {
            api.dismissAll();
            newTab(page('home'), false);
            navigate(p);
          }
        }
        break;
      case 'state':
        if (t) state(msg, t);
        break;
      case 'icon':
        if (
          t &&
          t.icon !== msg.src &&
          typeof msg.src === 'string' &&
          /^[A-Za-z0-9+/]{1,87384}={0,2}$/.test(msg.src)
        ) {
          t.icon = msg.src;
          queueTab(t);
        }
        break;
      case 'peek':
        if (!wallet.covers() && !drawer.open && !modal.open && t && !t.priv) panes.showPeek(msg.url, msg.id);
        break;
      case 'focus':
        if (!drawer.open && !modal.open && !wallet.covers()) panes.focus(msg.id);
        if (!t || active() !== t || document.hasFocus()) break;
        if (document.activeElement?.matches('#urlbar,#query')) document.activeElement.blur();
        if (!drawer.open && !modal.open && $('#suggestions')) api.dismissAll();
        break;
      case 'popup': {
        if (!t || t !== active()) break;
        if (!canAdd()) {
          api.toast('Закройте несколько вкладок');
          break;
        }
        const p = realPage(msg.url, '', !!t.route && s.route?.tor);
        if (!p) break;
        newTab(p, t.priv, t.route);
        if (!t.priv) active().lastVisit = t.lastVisit;
        if (msg.background) {
          open(active(), p);
          space().active = t.uid;
        }
        api.dismissAll();
        api.render('tabs');
        break;
      }
      case 'download':
        s.downloads.unshift({ name: msg.name, time: clock(), ok: msg.ok });
        s.downloads.length = Math.min(50, s.downloads.length);
        api.toast(msg.ok ? 'Загружено · ' + msg.name : 'Загрузка прервана');
        if (drawer.open && drawer.dataset.page === 'downloads') api.refreshPanel();
        break;
      case 'loginsCleared':
        s.erasing = false;
        if (drawer.open && drawer.dataset.page === 'forgetLogins') api.action('prevpanel');
        api.toast(msg.ok ? 'Старые пароли WebView2 удалены' : 'Не удалось удалить сохранённые пароли');
        break;
      case 'cache':
        s.clearing = false;
        api.refreshPanel();
        api.toast(msg.ok ? 'Кэш сайтов очищен' : 'Не удалось очистить кэш');
        break;
      case 'error':
        if (t) {
          t.live = false;
          t.pending = null;
          t.loading = false;
          t.error = msg.message;
          queueTab(t);
          if (t === active() && webActive()) {
            renderPage();
            schedule();
          }
        }
        break;
      case 'toast':
        api.toast(msg.message);
        break;
      case 'key':
        hotkey(msg.name, msg.shell);
        break;
      case 'checked':
        window.dispatchEvent(new CustomEvent('vela-check', { detail: msg.ok }));
        break;
    }
  };
  function saveGroup(name) {
    const pages = new Map();
    for (const t of space().tabs)
      if (!t.priv && !internal(current(t)) && !transientPage(current(t)))
        pages.set(current(t).url, abbreviated(current(t)));
    if (!pages.size) return 'Сначала откройте хотя бы один сайт в обычной вкладке.';
    if (pages.size > 80) return 'В один набор можно сохранить до 80 адресов.';
    if (groups.filter((g) => g.custom).length >= 60) return 'Сначала удалите один из сохранённых наборов.';
    groups.unshift({ name, items: [...pages.values()], icon: 'Folder', custom: true });
    save();
  }
  function close(t, keepRoute = false) {
    if (!t) return;
    panes.remove(t.uid);
    if (t.live) send('close', { id: t.uid });
    if (!keepRoute) routes.finish(t);
    t.live = false;
    t.error = null;
    t.icon = null;
    t.loading = false;
    t.back = false;
    t.forward = false;
    t.zoom = 1;
  }
  function keyboard(e) {
    const control = e.ctrlKey || e.metaKey;
    if (e.altKey && e.ctrlKey) return false;
    const shortcuts = {
      Comma: 'settings',
      KeyA: e.shiftKey ? 'assistant' : null,
      KeyH: 'history',
      KeyJ: 'downloads',
      KeyR: 'reload',
      KeyE: 'address',
      KeyN: e.shiftKey ? 'private' : null,
      KeyB: e.shiftKey ? 'bookmarks' : null,
      PageUp: 'previous',
      PageDown: 'next',
      Tab: e.shiftKey ? 'previous' : 'next',
      Equal: 'larger',
      Minus: 'smaller',
      Digit0: 'actual',
    };
    const cmd = control
      ? shortcuts[e.code] || (/^Digit[1-9]$/.test(e.code) ? e.code.slice(-1) : null)
      : e.key === 'F5'
        ? 'reload'
        : e.key === 'F6'
          ? 'address'
          : e.altKey && e.key === 'Home'
            ? 'home'
            : null;
    if (!cmd) return false;
    e.preventDefault();
    hotkey(cmd, true);
    return true;
  }
  send('ready');
  return {
    command,
    panes,
    recall,
    navigate,
    routes,
    send,
    save,
    saveGroup,
    keyboard,
    close,
    update: () => {
      schedule();
      if (s.settings.restoreSession) save();
    },
    schedule,
    canAdd,
  };
}
