import { createSearch } from './search.js';
import { filterSettings, jumpTo, syncSection } from './settings.js';
import { createBrowser } from './desktop.js';
import { limits } from './transfer.js';
import { $, $$, esc, icon, fav, themes, layouts, starts, tints } from './kit.js';
import {
  state as s,
  space,
  page,
  active,
  current,
  newTab,
  drop,
  restore,
  parseEntry,
  onionAddress,
  parseStyle,
  remember,
  engines,
  privateMode,
  createSpace,
  isBookmarked,
  onionPage,
  searchTerm,
  internal,
  transientPage,
  openSet,
  groups,
} from './model.js';
import { appendTab, chromeHTML, removeTab, renderPage, updateTab, updateTime, tools } from './view.js';
import { panel, modal, panels, libraryHeader, libraryResults } from './panels.js';
import {
  openDrawer,
  closeDrawer,
  drawerClosing,
  calm,
  appear,
  animate,
  measureTabs,
  moveTabs,
  trackSelection,
  measureLayout,
  animateLayout,
  fadeScene,
} from './motion.js';

const body = document.body,
  drawer = $('#drawer'),
  dialog = $('#modal'),
  snack = $('#snack'),
  shell = $('#shell'),
  web = $('#web');
let desktop,
  stack = [],
  snackTimer,
  search,
  dragging;
const narrow = matchMedia('(max-width: 760px)');
for (const [id, url] of Object.entries(LIB.assets)) body.style.setProperty('--' + id, 'url("' + url + '")');
for (const [id, url] of Object.entries(LIB.thumbs))
  body.style.setProperty('--thumb-' + id, 'url("' + url + '")');
const topPanel = () => stack[stack.length - 1];
function toast(msg, undo, action = 'Вернуть', ms = 2900) {
  clearTimeout(snackTimer);
  snack.innerHTML = esc(msg) + (undo ? `<button data-do="${undo}">${esc(action)}</button>` : '');
  snack.classList.add('show');
  snackTimer = setTimeout(() => snack.classList.remove('show'), ms);
}
function sync() {
  body.dataset.theme = s.theme;
  body.dataset.skin = s.tint === 'auto' ? s.theme : s.tint;
  body.dataset.layout = s.layout;
  body.dataset.start = s.start;
  body.classList.toggle('compact', s.layout === 'mini' && !narrow.matches);
  body.classList.toggle('on-home', current().id === 'home');
  body.classList.toggle('show-sidebar', s.mobile && narrow.matches);
  body.classList.toggle('quiet', !s.settings.smooth);
  body.classList.toggle('incognito', privateMode());
  body.classList.toggle('on-settings', current().id === 'settings');
  body.classList.toggle('on-protected', !!active().route);
  body.classList.toggle('route-error', s.route?.phase === 'error');
  body.classList.toggle('route-connecting', s.route?.phase === 'connecting');
  document.title = `Vela · ${themes[s.theme].title} — ${privateMode() ? 'Приватная вкладка' : current().title}`;
}
function render(kind = 'page', removed) {
  dismissSuggest();
  const old = shell.querySelector('.tablist'),
    x = old?.scrollLeft,
    y = old?.scrollTop;
  // Once the strip overflows, all the tabs travel together. Scroll the strip
  // instead of starting a separate transform on every tab.
  const scrolling =
    (kind === 'append' || removed != null) &&
    old &&
    (old.scrollWidth > old.clientWidth || old.scrollHeight > old.clientHeight);
  const boxes =
    ((kind === 'tabs' || kind === 'append') && !scrolling) || kind === 'reorder' ? measureTabs() : null;
  sync();
  // A grouped strip may change its order, count and representative on navigation.
  // Keep unrelated tabs, favicons and any draft in the address bar intact.
  const simple = old && !s.settings.smartTabs && !space().together;
  const backgroundClose = removed != null && kind === 'chrome';
  let target;
  if (removed != null && old) {
    removeTab(old, removed, simple);
    if (!backgroundClose) target = $('.tab[data-id="' + active().uid + '"]', old);
  } else if (kind === 'append' && simple) {
    target = appendTab(old);
  } else if (simple && (kind === 'select' || kind === 'navigate')) {
    target = $('.tab[data-id="' + active().uid + '"]', shell);
  }
  if (target) {
    const prev = $('.tab.selected', shell);
    const ghost = $('.tab-surface', shell);
    if (ghost) {
      for (const a of ghost.getAnimations()) a.cancel();
      ghost.remove();
    }
    prev?.classList.remove('tracking');
    if (prev !== target) {
      prev?.classList.remove('selected');
      if (prev) $('.tabselect', prev)?.setAttribute('aria-pressed', 'false');
      target.classList.add('selected');
      $('.tabselect', target).setAttribute('aria-pressed', 'true');
    }
    if (kind === 'navigate') updateTab(target, active());
    $('.toolbar', shell).outerHTML = tools();
  } else if (!backgroundClose) shell.innerHTML = chromeHTML();
  const list = $('.tablist'),
    selected = $('.tab.selected');
  if (list && list !== old && kind !== 'theme') {
    list.scrollLeft = x || 0;
    list.scrollTop = y || 0;
  }
  if (
    !backgroundClose &&
    (kind !== 'navigate' || !target) &&
    (!narrow.matches || s.layout === 'top' || s.mobile)
  )
    selected?.scrollIntoView({
      inline: 'nearest',
      block: 'nearest',
      behavior: scrolling && !calm() ? 'smooth' : 'auto',
    });
  if (boxes) moveTabs(boxes);
  desktop.update();
  if (s.frame && !s.mac && !$('.frame-edges')) {
    const edges = document.createElement('div');
    edges.className = 'frame-edges';
    edges.setAttribute('aria-hidden', 'true');
    edges.innerHTML = ['north', 'northWest', 'northEast', 'south', 'southEast', 'southWest', 'west', 'east']
      .map((edge) => `<div data-edge="${edge}"></div>`)
      .join('');
    document.body.append(edges);
  }
  if (kind === 'chrome' || kind === 'reorder') return;
  renderPage();
  if (kind !== 'instant' && kind !== 'theme') appear($('.start,.studio,.preferences'));
}
function changeLook(changes, preferences = {}, editing = false) {
  const query = $('#query')?.value;
  const apply = () => {
    s.mobile = false;
    Object.assign(s, changes);
    Object.assign(s.settings, preferences);
    remember();
    render('theme');
    if (query && $('#query')) $('#query').value = query;
    if (editing && drawer.open) {
      const focused = document.activeElement?.dataset.do;
      refreshPanel();
      if (focused)
        $$('button', drawer)
          .find((b) => b.dataset.do === focused)
          ?.focus({ preventScroll: true });
    }
  };
  if (calm()) {
    apply();
    return;
  }
  const kind = Object.keys(changes).length === 1 ? Object.keys(changes)[0] : 'preset';
  if (kind === 'layout') {
    const before = measureLayout();
    apply();
    animateLayout(before);
  } else if (kind === 'theme') {
    const previous = s.theme,
      flat = s.settings.calm;
    apply();
    if (!flat && previous !== s.theme && current().id === 'home' && !privateMode()) fadeScene(previous);
  } else if (kind === 'start') {
    apply();
    appear($('.start,.studio'));
  } else if (kind === 'tint') {
    apply();
    for (const el of $$('.toolbar,.horizontal,#side')) animate(el, [{ opacity: 0.7 }, { opacity: 1 }], 180);
  } else if (!editing && document.startViewTransition) document.startViewTransition(apply);
  else {
    apply();
    appear($('.start,.studio'));
  }
}
function resetLook(id, editing = false) {
  const preset = parseStyle(id);
  if (!preset) return;
  if (!editing) dismissAll();
  changeLook(preset, { calm: false, minimal: false, shortcuts: true }, editing);
}
function stage() {
  const preview = drawer.dataset.page === 'appearance' && drawer.open;
  body.classList.toggle('customizing', preview);
  const scale = Math.min(1, (innerWidth - 405) / innerWidth);
  body.style.setProperty('--stage-scale', String(Math.max(0.5, scale)));
}
drawer.addEventListener('close', stage);
window.addEventListener('resize', stage);
function showPanel(type, fromChild = false) {
  if (type === 'settings') return openSettings();
  if (type === 'engine') return search.enginesMenu();
  dismissSuggest();
  desktop.send('focus');
  const entering = !drawer.open || drawerClosing();
  if (entering) stack = [];
  if (stack.length && stack.at(-2) === type) stack.pop();
  else if (topPanel() !== type) stack.push(type);
  if (stack.length > 10) stack.splice(0, stack.length - 10);
  drawer.dataset.page = type;
  drawer.innerHTML = panel(type, stack.length > 1);
  if (entering) openDrawer();
  else {
    appear($('.drawbody'), fromChild ? -1 : 1);
    $('button', drawer)?.focus({ preventScroll: true });
  }
  stage();
}
function updateLibrary(page = 0, scrollTop = 0) {
  const box = $('#library-results', drawer);
  if (!box || !drawer.open) return;
  const query = $('#library-filter', drawer)?.value || '';
  box.dataset.page = String(page);
  box.innerHTML = libraryResults(box.dataset.kind, query, page);
  $('.drawbody', drawer).scrollTop = scrollTop;
}
function refreshPanel() {
  if (!drawer.open || !topPanel()) return;
  const area = $('.drawbody'),
    pos = area.scrollTop;
  const list = $('#library-results', drawer);
  const kind = list?.dataset.kind;
  if (kind && topPanel() === kind && s[kind].length && $('#library-filter', drawer)) {
    // Keep the real search field attached while a peer is adding pages. Replacing it
    // interrupts keyboard input, selection and composition, even with the same value.
    const header = $('#library-header', drawer);
    const expanded = $('.past-searches', header)?.open;
    header.innerHTML = libraryHeader(kind);
    const recent = $('.past-searches', header);
    if (recent && expanded) recent.open = true;
    updateLibrary(Number(list.dataset.page) || 0, pos);
    return;
  }
  drawer.innerHTML = panel(topPanel(), stack.length > 1);
  $('.drawbody').scrollTop = pos;
}
let modalClosing = false;
function showModal(type, param) {
  dismissSuggest();
  modalClosing = false;
  dialog.getAnimations().forEach((a) => a.cancel());
  dialog.className = type;
  dialog.innerHTML = modal(type, param);
  if (!dialog.open) dialog.showModal();
  animate(
    dialog,
    [
      { opacity: 0, transform: 'scale(.965) translateY(6px)' },
      { opacity: 1, transform: 'scale(1) translateY(0)' },
    ],
    210
  );
  const field = $('input', dialog);
  if (field) field.focus();
}
function hideModal(immediate = false) {
  if (!dialog.open) return;
  modalClosing = true;
  const done = () => {
    if (modalClosing) {
      dialog.close();
      modalClosing = false;
    }
  };
  const a =
    !immediate &&
    animate(
      dialog,
      [
        { opacity: 1, transform: 'scale(1)' },
        { opacity: 0, transform: 'scale(.98) translateY(5px)' },
      ],
      125
    );
  if (a) a.onfinish = done;
  else done();
}
function dismissAll() {
  hideModal(true);
  closeDrawer(true);
  dismissSuggest();
  s.mobile = false;
  sync();
}
function dismiss() {
  if (dialog.open && modalClosing) hideModal(true);
  if (dialog.open) hideModal();
  else if (drawer.open) closeDrawer();
  else if (search.open()) search.dismiss();
  else if (s.mobile) {
    s.mobile = false;
    sync();
  }
}
for (const el of [drawer, dialog]) {
  el.addEventListener('cancel', (e) => {
    e.preventDefault();
    dismiss();
  });
  el.addEventListener('pointerdown', (e) => {
    if (e.target !== el) return;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      e.preventDefault();
      dismiss();
    }
  });
}
function focusSearch(url = false) {
  dismissAll();
  const field = url ? $('#urlbar') : $('#query') || $('#urlbar');
  field.focus({ preventScroll: true });
  field.select();
  if (!search.open()) search.suggest(field);
}
function dismissSuggest() {
  search?.close();
}
function go(p) {
  desktop.navigate(p);
}
function submit(field = search.field() || $('#query') || $('#urlbar')) {
  if (!field.value.trim()) {
    focusSearch();
    return;
  }
  if (
    field.id === 'urlbar' &&
    (current().url === field.value || ['vela://private', 'vela://protected'].includes(field.value))
  ) {
    field.blur();
    dismissSuggest();
    return;
  }
  if (desktop.recall.ask(field.value)) {
    field.blur();
    field.value = '';
    dismissSuggest();
    return;
  }
  if (onionAddress(field.value.trim())) {
    field.blur();
    dismissSuggest();
    const target = onionPage(field.value);
    if (target && active().route && s.route?.tor) go(target);
    else if (target && !active().route) desktop.routes.start(null, target);
    else {
      showPanel('privacy');
      toast(target ? 'Для адресов .onion выберите Tor' : 'Проверьте адрес .onion');
    }
    return;
  }
  go(parseEntry(field.value));
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'library-filter') updateLibrary();
  if (e.target.id === 'prefs-filter') {
    active().filter = e.target.value;
    filterSettings(e.target.value);
  }
});
web.addEventListener('scroll', () => {
  if (current().id === 'settings' && $('#prefs-filter')) {
    active().scroll = web.scrollTop;
    syncSection();
  }
});
narrow.addEventListener('change', () => {
  s.mobile = false;
  sync();
});
function addTab(priv) {
  if (!desktop.canAdd()) {
    toast('Закройте несколько вкладок');
    return;
  }
  dismissAll();
  newTab(page('home'), priv);
  render('append');
  desktop.send('focus');
}
function openSettings() {
  if (s.protectedWindow) return;
  const existing = space().tabs.find((t) => current(t).id === 'settings');
  if (existing) return activate(existing.uid);
  if (!desktop.canAdd()) return toast('Закройте несколько вкладок');
  dismissAll();
  newTab(page('settings'), false);
  render('tabs');
}
function endRoute() {
  const currentSpace = s.space;
  dismissAll();
  for (const [index, sp] of s.spaces.entries()) {
    s.space = index;
    for (const t of sp.tabs.filter((t) => t.route)) {
      desktop.close(t);
      drop(t.uid);
    }
  }
  s.space = currentSpace;
  render('tabs');
}
function closeTab(uid) {
  if (!space().tabs.some((t) => t.uid === uid && !t.empty)) return;
  desktop.close(space().tabs.find((t) => t.uid === uid));
  const on = active().uid === uid,
    undo = drop(uid);
  if (['tabs', 'smart'].includes(topPanel()) && drawer.open) refreshPanel();
  else dismissAll();
  render(on ? 'tabs' : 'chrome', uid);
  if (undo) toast('Вкладка закрыта', 'restore');
  else if (!s.protectedWindow) toast('Приватная вкладка закрыта');
}
function activate(uid) {
  if (!space().tabs.some((t) => t.uid === uid)) return;
  dismissAll();
  if (active().uid === uid) return;
  const from = ($('.tab-surface') || $('.tab.selected'))?.getBoundingClientRect();
  space().active = uid;
  render('select');
  trackSelection(from);
}
function bookmark() {
  if (privateMode()) return;
  const here = current();
  if (internal(here)) {
    showPanel('bookmarks');
    return;
  }
  const saved = isBookmarked(here.url);
  if (transientPage(here) && !saved) return toast('Временную страницу нельзя добавить в закладки');
  if (saved) {
    s.bookmarks = s.bookmarks.filter((p) => p.url !== here.url);
    toast('Закладка удалена');
  } else {
    if (s.bookmarks.length >= limits.bookmarks) return toast('Для новой закладки освободите место в списке');
    s.bookmarks.unshift({ ...here });
    toast('Страница добавлена в закладки');
  }
  render('chrome');
  refreshPanel();
  animate(
    $('.lit svg'),
    [{ transform: 'scale(.75)' }, { transform: 'scale(1.18)', offset: 0.48 }, { transform: 'scale(1)' }],
    260
  );
}
function action(raw) {
  const [cmd, key] = raw.split(':'),
    i = Number(key);
  if (desktop.command(cmd, i, raw)) return;
  if (panels.includes(cmd)) {
    if (cmd === 'resume') s.recall = '';
    showPanel(cmd);
    return;
  }
  if (['themes', 'wipe', 'add', 'addspace', 'group', 'savegroup'].includes(cmd)) {
    showModal(cmd, key);
    return;
  }
  switch (cmd) {
    case 'frame':
      desktop.send('window', { action: key });
      break;
    case 'section':
      jumpTo(key);
      break;
    case 'settings':
      openSettings();
      break;
    case 'engine':
      search.enginesMenu();
      break;
    case 'query':
    case 'forgetQuery':
      search.pick(i, cmd === 'forgetQuery');
      break;
    case 'repeatQuery':
      if (s.queries[i]) go(parseEntry(s.queries[i]));
      break;
    case 'delQuery':
      s.queries.splice(i, 1);
      refreshPanel();
      break;
    case 'dismiss':
      dismiss();
      break;
    case 'prevpanel':
      stack.pop();
      showPanel(topPanel(), true);
      break;
    case 'theme':
      resetLook(key);
      break;
    case 'customize':
      hideModal(true);
      showPanel('appearance');
      break;
    case 'personal': {
      if (!s.personal) break;
      const { id, shortcuts, minimal, calm } = s.personal;
      dismissAll();
      changeLook(parseStyle(id), { shortcuts, minimal, calm });
      break;
    }
    case 'resetLook':
      resetLook(body.dataset.entry === 'main' ? 'north' : body.dataset.entry, true);
      break;
    case 'scene':
      if (Object.hasOwn(themes, key)) changeLook({ theme: key }, { calm: false }, true);
      break;
    case 'tint':
      if (Object.hasOwn(tints, key)) changeLook({ tint: key }, {}, true);
      break;
    case 'layout':
      if (Object.hasOwn(layouts, key)) changeLook({ layout: key }, {}, true);
      break;
    case 'start':
      if (Object.hasOwn(starts, key)) changeLook({ start: key }, { minimal: false }, true);
      break;
    case 'flip':
      changeLook({ layout: s.layout === 'top' ? 'side' : 'top' });
      break;
    case 'engineSet':
      search.selectEngine(key);
      break;
    case 'collapse':
      changeLook({ layout: s.layout === 'mini' ? 'side' : 'mini' });
      break;
    case 'mobile':
      s.mobile = !s.mobile;
      sync();
      if (s.mobile) appear($('#side'));
      break;
    case 'new':
      addTab(privateMode());
      break;
    case 'private':
      if (active().route && !s.protectedWindow) {
        dismissAll();
        newTab(page('home'), true, null);
        render('tabs');
        break;
      }
      addTab(true);
      break;
    case 'restore':
      if (!desktop.canAdd()) return toast('Закройте несколько вкладок');
      if (restore()) {
        dismissAll();
        render('tabs');
        snack.classList.remove('show');
      } else toast('Нет закрытых вкладок');
      break;
    case 'tab':
      activate(i);
      break;
    case 'close':
      closeTab(i);
      break;
    case 'home':
      go(page('home'));
      break;
    case 'fast':
      go(s.quick[i]);
      break;
    case 'pageList':
      updateLibrary(i);
      break;
    case 'saved':
      go(s.bookmarks[i]);
      break;
    case 'visit':
      go(s.history[i]);
      break;
    case 'submit':
      submit();
      break;
    case 'space':
      s.space = i;
      dismissAll();
      render();
      break;
    case 'openSet':
      if (!desktop.canAdd(groups[i].items.length)) return toast('Для набора нужно освободить вкладки');
      openSet(groups[i]);
      dismissAll();
      render('tabs');
      toast('Открыт набор «' + groups[i].name + '»');
      break;
    case 'bookmark':
      bookmark();
      break;
    case 'delsaved':
      s.bookmarks.splice(i, 1);
      render('chrome');
      refreshPanel();
      break;
    case 'delhistory': {
      const query = searchTerm(s.history[i]?.url);
      if (query) s.queries = s.queries.filter((q) => q.toLowerCase() !== query.toLowerCase());
      s.history.splice(i, 1);
      refreshPanel();
      break;
    }
    case 'delfast':
      s.quick.splice(i, 1);
      render('instant');
      refreshPanel();
      break;
    case 'wipeNow':
      s.history = [];
      s.recall = '';
      for (const sp of s.spaces) for (const t of sp.tabs) delete t.lastVisit;
      s.queries = [];
      s.closed = [];
      hideModal();
      refreshPanel();
      break;
  }
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-do]');
  if (el && !el.disabled) action(el.dataset.do);
  else if (e.target.matches('#query,#urlbar') && !search.open()) search.suggest(e.target);
});
document.addEventListener('change', (e) => {
  const key = e.target.dataset.pref;
  if (!key) return;
  s.settings[key] = e.target.checked;
  for (const mirror of $$('[data-pref]')) if (mirror.dataset.pref === key) mirror.checked = e.target.checked;
  remember();
  sync();
  if (['shortcuts', 'minimal', 'calm'].includes(key)) {
    if (key === 'calm')
      $$('.wall').forEach((b) =>
        b.setAttribute('aria-pressed', String(!s.settings.calm && b.dataset.do === 'scene:' + s.theme))
      );
    if (current().id === 'home') {
      const q = $('#query')?.value;
      renderPage();
      if (q && $('#query')) $('#query').value = q;
      appear($('.quick,.start,.studio'));
    }
  }
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === 'proxy') {
    const value = $('#proxy-address', form).value.trim();
    if (
      !/^(?:socks5:\/\/)?(?:\[[a-f\d:]+\]|[a-z0-9.-]+):\d{1,5}$/i.test(value) ||
      !Number(value.split(':').at(-1)) ||
      Number(value.split(':').at(-1)) > 65535
    ) {
      $('.proxy-error', form).textContent = 'Укажите адрес и порт от 1 до 65535.';
      return;
    }
    form.reset();
    desktop.routes.start(value);
    return;
  }
  const values = new FormData(form),
    name = values.get('name')?.trim();
  const fail = (t) => ($('#error').textContent = t);
  if (!name) return fail('Введите название.');
  switch (form.dataset.form) {
    case 'add': {
      const p = parseEntry(values.get('address'));
      if (!p || ['search', 'home', 'settings'].includes(p.id))
        return fail('Введите адрес сайта, например example.com.');
      if (s.quick.find((it) => it.url === p.url)) return fail('Такой ярлык уже есть.');
      s.quick.push({ ...p, name });
      s.settings.shortcuts = true;
      remember();
      break;
    }
    case 'addspace':
      if (s.spaces.length >= 30 || !desktop.canAdd()) return fail('Достигнут лимит вкладок или пространств.');
      createSpace(name);
      s.space = s.spaces.length - 1;
      dismissAll();
      render();
      return;
    case 'savegroup': {
      const problem = desktop.saveGroup(name);
      if (problem) return fail(problem);
      break;
    }
  }
  hideModal();
  render('instant');
  refreshPanel();
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const edit = e.target.matches('input,textarea,select') || e.target.isContentEditable,
    control = e.metaKey || e.ctrlKey;
  const doIt = (fn) => {
    e.preventDefault();
    fn();
  };
  if (e.key === 'Escape') {
    return doIt(() => {
      if (dialog.open || drawer.open || s.mobile || search.open()) dismiss();
      else if (desktop.panes.isPreview()) desktop.panes.clearPeek();
      else if (edit) e.target.blur();
    });
  }
  if (e.key === 'F2' && !dialog.open)
    return doIt(() => (drawer.open && topPanel() === 'appearance' ? dismiss() : showPanel('appearance')));
  if (dialog.open || drawer.open) return;
  if (desktop.keyboard(e)) return;
  if (search.keyboard(e)) return;
  if (e.key === 'Enter' && e.target.matches('#query,#urlbar')) return doIt(submit);

  if (
    !edit &&
    !control &&
    !e.altKey &&
    !s.mobile &&
    !search.open() &&
    current().id === 'home' &&
    $('#query') &&
    !e.target.closest('#assistant,dialog,#wallet-dialog,.prefs-side') &&
    e.key.length === 1 &&
    (e.key !== ' ' || !e.target.closest('button'))
  ) {
    return doIt(() => {
      const field = $('#query');
      field.focus({ preventScroll: true });
      field.setRangeText(e.key, field.selectionStart, field.selectionEnd, 'end');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  if ((e.code === 'Slash' && !edit && !e.altKey) || (control && e.code === 'KeyL'))
    return doIt(() => focusSearch(true));
  if (control && e.code === 'KeyK') return doIt(() => focusSearch());
  if (e.altKey || control) {
    if (e.code === 'KeyT') return doIt(() => (e.shiftKey ? action('restore') : addTab(privateMode())));
    if (e.code === 'KeyW') return doIt(() => closeTab(active().uid));
    if (e.altKey && e.code === 'KeyZ') return doIt(() => action('restore'));
    if (e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key))
      return doIt(() => action(e.key === 'ArrowLeft' ? 'back' : 'forward'));
    if (control && e.code === 'KeyD') return doIt(bookmark);
    if (e.altKey && /^Digit[1-9]$/.test(e.code) && space().tabs[+e.key - 1])
      return doIt(() => activate(space().tabs[+e.key - 1].uid));
  }
});

function caption() {
  const b = $('[data-do="frame:maximize"]');
  if (!b) return;
  b.title = s.maximized ? 'Восстановить' : 'Развернуть';
  b.setAttribute('aria-label', b.title);
  b.innerHTML = icon(s.maximized ? 'Copy' : 'Square', 12);
}
document.addEventListener('mousedown', (e) => {
  if (!s.frame || e.button !== 0 || dialog.open || drawer.open) return;
  const edge = e.target.dataset.edge;
  if (!edge && !e.target.matches('[data-drag],.horizontal,.tablist,.toolbar')) return;
  if (!edge && e.target.matches('.tablist') && s.layout !== 'top') return;
  e.preventDefault();
  dismissSuggest();
  desktop.send('window', { action: edge || (e.detail === 2 ? 'maximize' : 'drag') });
});
// Pointer tracking keeps the selected tab attached to the cursor, including a quick reversal.
let suppress = false;
shell.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.tab');
  if (!el) return;
  if (e.button === 1) {
    e.preventDefault();
    closeTab(+el.dataset.id);
    return;
  }
  if (e.button !== 0 || e.target.closest('.tabclose') || shell.querySelector('.tab.gathered')) return;
  dragging = { el, x: e.clientX, y: e.clientY, h: s.layout === 'top', start: false, pid: e.pointerId };
});
shell.addEventListener('pointermove', (e) => {
  const d = dragging;
  if (!d || d.pid !== e.pointerId) return;
  const delta = d.h ? e.clientX - d.x : e.clientY - d.y;
  if (!d.start && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
  desktop.panes.dragging(e, +d.el.dataset.id);
  if (!d.start) {
    shell.setPointerCapture(e.pointerId);
    d.start = true;
    d.list = $$('.tab');
    d.idx = d.list.indexOf(d.el);
    d.boxes = d.list.map((el) => el.getBoundingClientRect());
    d.el.classList.add('moving');
  }
  const rect = d.boxes[d.idx],
    len = d.h ? rect.width : rect.height;
  const closest = Math.max(0, Math.min(d.list.length - 1, d.idx + Math.round(delta / (len + 3))));
  d.target = closest;
  d.list.forEach((el, i) => {
    const offset =
      i === d.idx ? delta : i < d.idx && i >= closest ? len + 3 : i > d.idx && i <= closest ? -len - 3 : 0;
    el.style.transform = `translate${d.h ? 'X' : 'Y'}(${offset}px)`;
  });
});
function dragFinish(e) {
  const d = dragging;
  dragging = null;
  if (!d?.start) return;
  suppress = true;
  setTimeout(() => (suppress = false), 0);
  const paired = desktop.panes.dragging(e, +d.el.dataset.id, true);
  if (!paired && e.type === 'pointerup' && d.target !== d.idx) {
    const list = space().tabs;
    list.splice(d.target, 0, list.splice(d.idx, 1)[0]);
  }
  render('reorder');
}
shell.addEventListener(
  'click',
  (e) => {
    if (suppress) e.stopPropagation();
    else if (e.altKey && e.target.closest('.tabselect')) {
      e.stopPropagation();
      action('pairTab:' + e.target.closest('.tab').dataset.id);
    }
  },
  true
);
for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'])
  document.addEventListener(evt, dragFinish);
shell.addEventListener(
  'wheel',
  (e) => {
    const list = e.target.closest('.horizontal .tablist');
    if (!list || list.scrollWidth <= list.clientWidth || !e.deltaY) return;
    list.scrollLeft += e.deltaY;
    e.preventDefault();
  },
  { passive: false }
);
window.addEventListener('hashchange', () => resetLook(location.hash.slice(1)));
search = createSearch({
  send: (...args) => desktop.send(...args),
  schedule: () => desktop?.schedule(),
  submit,
  save: () => desktop.save(),
  choose(id) {
    s.settings.engine = id;
    remember();
    render('instant');
  },
});
desktop = createBrowser({
  suggestions: search.receive,
  openSettings,
  endRoute,
  caption,
  render,
  toast,
  dismissAll,
  refreshPanel,
  focusSearch,
  action,
  closeTab,
  activate,
  showPanel,
  dragging: () => !!dragging,
});
render('instant');
setInterval(updateTime, 10000);
