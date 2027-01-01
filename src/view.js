import { heads } from './smart.js';
import { settingsPage, filterSettings, syncSection } from './settings.js';
import { protectedPage } from './privacy.js';
import { pinnedActions } from './extensions.js';
import { $, $$, btn, icon, mark, esc, fav, avatar, mod, dateText, clock } from './kit.js';
import {
  state as s,
  sites,
  space,
  active,
  current,
  engines,
  privateMode,
  isBookmarked,
  visibleTabs,
  internal,
} from './model.js';

function tabImage(t, p) {
  if (t.route && !t.loading) return icon('ShieldCheck', 17);
  if (!internal(p)) {
    if (t.asleep) return icon('Moon', 16);
    if (t.loading) return '<span class="load-ring" aria-hidden="true"></span>';
    if (t.error) return icon('TriangleAlert', 16);
    if (t.icon && !t.priv)
      return `<img width="17" height="17" class="siteicon" alt="" src="data:image/png;base64,${t.icon}">`;
  }
  return fav(t.priv ? 'private' : p.id, 18);
}
function tabTitle(t, p) {
  return (t.route ? (s.route?.tor ? 'Tor · ' : 'Прокси · ') : t.priv ? 'Приватно · ' : '') + p.title;
}
export function updateTab(el, t, image = true) {
  const p = current(t),
    label = tabTitle(t, p);
  const button = $('.tabselect', el);
  if (button.title !== label) {
    button.title = label;
    button.setAttribute('aria-label', label);
    button.lastElementChild.textContent = label;
    const close = $('.tabclose', el);
    close.title = 'Закрыть вкладку «' + label + '»';
    close.setAttribute('aria-label', close.title);
  }
  if (image) button.firstElementChild.outerHTML = tabImage(t, p);
}
function tabHTML(t, on, count = 1, host = '') {
  const p = current(t);
  const title = tabTitle(t, p);
  return `<div class="tab ${count > 1 ? 'gathered' : ''} ${on ? 'selected' : ''} ${t.priv ? 'secret' : ''}" data-id="${t.uid}">
    <button class="tabselect" data-do="tab:${t.uid}" aria-pressed="${on}" aria-label="${esc(title)}" title="${esc(title)}">
    ${tabImage(t, p)}<span dir="auto">${esc(title)}</span></button>
    ${count > 1 ? '<button class="group-count" title="Показать группу ' + esc(host) + '" data-do="openGroup:' + t.uid + '">' + count + '</button>' : ''}
    ${btn('close:' + t.uid, 'X', 'Закрыть вкладку «' + title + '»', 'tabclose', 14)}
  </div>`;
}
function tabRows() {
  const selected = active();
  return heads()
    .map(({ item, count, host }) => tabHTML(item, item === selected, count, host))
    .join('');
}
export function refreshTabGroups() {
  const list = $('.tablist');
  if (!list) return;
  list.innerHTML = tabRows();
  $('.tab.selected', list)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}
function tabList() {
  return `<div class="tablist" aria-label="Открытые вкладки">${tabRows()}</div>`;
}
const logo = () => `<span class="word" data-drag title="Vela">${mark(27)}</span>`;
const windowControls = () =>
  !s.frame
    ? ''
    : `<div class="caption-room" data-drag></div>${
        s.mac
          ? ''
          : `<div class="window-controls">
  ${btn('frame:minimize', 'Minus', 'Свернуть', '', 15)}
  ${btn('frame:maximize', s.maximized ? 'Copy' : 'Square', s.maximized ? 'Восстановить' : 'Развернуть', '', 12)}
  ${btn('frame:close', 'X', 'Закрыть окно', 'window-close', 17)}
  </div>`
      }`;
function side() {
  return `<aside id="side" aria-label="Вкладки">
  <div class="dockhead"><button class="dock-title" data-do="tabs">Вкладки <span>${visibleTabs().length}</span></button>
   ${btn('collapse', 'PanelLeftClose', 'Оставить только значки', 'collapse-side', 16)}
   ${btn('mobile', 'X', 'Скрыть вкладки', 'leave-mobile', 16)}
  </div>
  ${tabList()}
  <div class="dockend"><button data-do="new" class="new" aria-label="Новая вкладка" title="Новая вкладка · ${mod} T">${icon('Plus', 18)}<span>Новая вкладка</span></button>
  ${btn('collapse', 'PanelLeftOpen', 'Показать названия вкладок', 'expand-side', 16)}</div>
 </aside><button aria-label="Скрыть вкладки" data-do="mobile" class="shade"></button>`;
}
const allTabsButton = () => btn('tabs', 'ChevronDown', 'Все вкладки', 'alltabs', 17);
export function appendTab(list) {
  list.insertAdjacentHTML('beforeend', tabHTML(active(), false));
  const count = space().tabs.length;
  if (s.layout !== 'top') $('.dock-title span').textContent = count;
  else if (count === 2) $('.grow', list.parentElement).insertAdjacentHTML('afterend', allTabsButton());
  return list.lastElementChild;
}
export function removeTab(list, uid, simple) {
  const closed = simple && $('.tab[data-id="' + uid + '"]', list);
  if (closed) closed.remove();
  else list.innerHTML = tabRows();
  const count = simple ? list.childElementCount : visibleTabs().length;
  if (s.layout !== 'top') $('.dock-title span').textContent = count;
  else if (count < 2) $('.alltabs', list.parentElement)?.remove();
}
function top() {
  return `<nav class="horizontal" aria-label="Вкладки">${logo()}
 ${tabList()}${btn('new', 'Plus', 'Добавить вкладку', '', 19)}
 <div class="grow" data-drag></div>${visibleTabs().length > 1 ? allTabsButton() : ''}${windowControls()}
 </nav>`;
}
// Navigation callbacks can arrive while the user is entering another address.
// Keep the address field and keyboard focus alive across progress/title events.
export function syncBookmark() {
  const star = $('.toolbar [data-do="bookmark"]');
  if (!star || internal(current())) return;
  const on = isBookmarked();
  star.classList.toggle('lit', on);
  star.title = on ? 'Убрать из закладок' : 'Добавить в закладки';
  star.setAttribute('aria-label', star.title);
}
export function syncNativeTools() {
  const t = active(),
    p = current(t),
    bar = $('.toolbar');
  if (!bar || internal(p)) return;
  const input = $('#urlbar', bar),
    editing = document.activeElement === input;
  if (input.defaultValue !== p.url) {
    const draft = editing ? input.value : null;
    if (editing) input.value = draft;
    input.defaultValue = p.url;
    if (!editing) input.value = p.url;
    const info = $('.urlinfo', bar);
    if (!t.priv) info.innerHTML = icon(p.url.startsWith('http:') ? 'TriangleAlert' : 'Info', 15);
    syncBookmark();
  }
  const forward = $('[data-do="forward"]', bar);
  if (forward) forward.disabled = !t.forward;
  const refresh = $('.refresh', bar),
    cmd = t.loading ? 'stop' : 'reload';
  if (refresh.dataset.do !== cmd) {
    refresh.dataset.do = cmd;
    refresh.title = t.loading ? 'Остановить' : 'Обновить';
    refresh.setAttribute('aria-label', refresh.title);
    refresh.innerHTML = t.loading ? icon('X', 18) : icon('RotateCw', 16);
  }
}
export function tools() {
  const t = active(),
    p = current(),
    home = internal(p),
    priv = privateMode(),
    topbar = s.layout === 'top',
    saved = !priv && !home && isBookmarked(p.url),
    refreshButton =
      t.loading && !home
        ? btn('stop', 'X', 'Остановить', 'refresh', 18)
        : btn('reload', 'RotateCw', 'Обновить', 'refresh', 16);
  return `<header class="toolbar" aria-label="Навигация">
 ${
   s.android
     ? ''
     : `${topbar ? '' : logo() + btn('mobile', 'PanelLeft', 'Показать вкладки', 'mobilebtn')}
 <div class="travel">
 ${btn('flip', topbar ? 'PanelLeft' : 'PanelTop', topbar ? 'Вкладки сбоку' : 'Вкладки сверху', 'flip', 17)}
 <span class="bar-sep"></span>
 ${btn('back', 'ArrowLeft', 'Назад', '', 18, t.idx === 0 && p.id !== 'settings' ? 'disabled' : '')}
 ${btn('forward', 'ArrowRight', 'Вперёд', 'next', 18, !(t.idx === 0 ? t.stack.length > 1 : t.forward) ? 'disabled' : '')}
 ${refreshButton}
 ${!home ? btn('home', 'House', 'На стартовую', 'go-home', 17) : ''}
 </div>`
 }
 <div class="address">
 ${btn('info', priv ? 'EyeOff' : home ? 'SlidersHorizontal' : p.url.startsWith('http:') ? 'TriangleAlert' : 'Info', 'Сведения о странице', 'urlinfo', 15)}
 <input autocomplete="off" autocapitalize="off" spellcheck="false" id="urlbar" value="${esc(home && priv ? (t.route ? 'vela://protected' : 'vela://private') : p.url)}" aria-label="Адресная строка" maxlength="16384">
 ${s.android && !home ? refreshButton : ''}
 ${priv ? `<button data-do="privacy" class="private-tag ${t.route ? 'secure-tag' : ''}">${t.route ? (s.route?.tor ? 'Tor' : 'Прокси') : 'Приватно'}</button>` : home ? btn('bookmarks', 'Star', 'Закладки', '', 16) : btn('bookmark', 'Star', saved ? 'Убрать из закладок' : 'Добавить в закладки', saved ? 'lit' : '', 16)}
 </div>
 ${!home && t.zoom && t.zoom !== 1 ? `<button class="zoom-tag" data-do="actual" title="Вернуть масштаб 100%">${Math.round(t.zoom * 100)}%</button>` : ''}
 <div class="extras">
 ${!priv && !s.android ? `<span class="pinned-actions">${pinnedActions()}</span>${btn('extensions', 'Puzzle', 'Расширения', 'extension-tool', 18)}` : ''}
 ${!priv ? btn('assistant', 'Sparkles', s.android ? 'Помощник Vela AI' : 'Помощник Vela AI · ' + mod + ' ⇧ A', 'ai-tool', 19, 'aria-controls="assistant" aria-expanded="false"') : ''}
 ${
   s.android
     ? ''
     : `${btn('privacy', priv ? 'EyeOff' : 'Shield', 'Приватность', 'shield', 20)}
 ${btn('downloads', 'ArrowDownToLine', 'Загрузки', 'top-download', 18)}
 <button class="who" aria-label="Профиль и пространства" title="${esc(space().name)} · Сменить пространство" data-do="spaces">${avatar()}</button>`
 }
 ${btn('menu', 'EllipsisVertical', 'Меню Vela', 'more', 20)}
 </div>${topbar ? '' : windowControls()}</header>`;
}
export function chromeHTML() {
  // The phone switcher owns the tab list and navigation controls.
  if (s.android) return tools();
  return (s.layout === 'top' ? top() : side()) + tools();
}
const hour = () => `<time class="hour">${clock()}</time>`;
const date = () => `<div class="date">${dateText()}</div>`;
const small = matchMedia('(max-width:380px)');
const searchHint = () =>
  small.matches
    ? 'Поиск или адрес сайта'
    : 'Поиск в ' +
      (s.settings.engine === 'yandex' ? 'Яндексе' : engines[s.settings.engine][0]) +
      ' или адрес сайта';
small.addEventListener('change', () => {
  if ($('#query')) $('#query').placeholder = searchHint();
});
function search() {
  return `<div class="home-search">
   <button title="Поисковая система" aria-label="Поисковая система" class="engine" data-do="engine" aria-haspopup="menu" aria-expanded="false">${fav(s.settings.engine, 23)}${icon('ChevronDown', 14)}</button>
   <input autocomplete="off" spellcheck="false" maxlength="1500" id="query" aria-label="Поиск или адрес" placeholder="${searchHint()}">
   <button data-do="submit" class="enter" aria-label="Искать"><kbd>${mod} K</kbd>${icon('ArrowRight', 19)}</button>
 </div>`;
}
function quick() {
  if (!s.settings.shortcuts || !s.quick.length) return '';
  return `<div class="quick" aria-label="Быстрый доступ" style="--items:${Math.min(s.quick.length + 1, 8)}">
 ${s.quick.map((p, i) => `<button data-do="fast:${i}" title="${esc(p.title)}"><span class="tile">${fav(p.id, 28)}</span><span class="qname">${esc(p.name || sites[p.id]?.[0] || p.title)}</span></button>`).join('')}
 ${s.quick.length < 8 ? `<button data-do="add" class="add" title="Добавить ярлык"><span class="tile">${icon('Plus', 24)}</span><span class="qname">Добавить</span></button>` : ''}
 </div>`;
}
function studio() {
  return `<div class="studio">
 <div class="sky">${s.settings.calm || s.theme !== 'orbit' ? '' : `<div class="planet" aria-hidden="true"></div>`}
 ${s.settings.minimal ? '' : `<div class="hello">${date()}<h1>Добро пожаловать</h1></div>`}</div>
 ${search()}
 ${s.settings.shortcuts && s.quick.length ? `<section><div class="sectionname"><h2>Быстрый доступ</h2>${btn('shortcuts', 'Pencil', 'Изменить ярлыки', '', 15)}</div>${quick()}</section>` : ''}
 </div>`;
}
function homePage() {
  if (s.start === 'sets')
    return `<div class="orbithead">${hour()}</div><div class="homebody">${studio()}</div>`;
  const heading =
    s.start === 'clock'
      ? `<div class="timebox">${hour()}${date()}</div>`
      : `<div class="largebrand">${mark(69)}<h1>Vela</h1></div>`;
  const orbit =
    s.theme === 'orbit' && !s.settings.calm ? '<div class="cosmos" aria-hidden="true"></div>' : '';
  return `${s.start === 'brand' ? `<div class="dawntime">${hour()}${date()}</div>` : ''}
 <div class="homebody"><div class="start">
 ${orbit}${s.settings.minimal ? '' : heading}
 ${search()}${quick()}
 </div></div>`;
}
function privatePage() {
  if (active().route) return protectedPage(search);
  return `<div class="homebody"><div class="start private-start">
 <div class="secret-symbol">${icon('EyeOff', 34)}</div>
 <h1>Приватная вкладка</h1>
 <p>Vela не запишет посещения этой вкладки в историю и не восстановит её при запуске. Сайты видят ваш IP-адрес.</p>
 ${search()}<button class="text-link" data-do="privacy">Параметры приватности ${icon('ChevronRight', 16)}</button>
 </div></div>`;
}
export function webPlaceholder() {
  const t = active(),
    p = current();
  return `<div class="web-cover"><div class="state-icon">${t.error ? icon('WifiOff', 30) : fav(p.id, 29)}</div>
 <h1>${t.error ? 'Страница недоступна' : esc(new URL(p.url).hostname)}</h1>
 ${t.error ? `<p>${esc(t.error)}</p><div class="actions"><button class="primary" data-do="reload">${icon('RotateCw', 16)}Обновить</button><button class="second" data-do="home">На главную</button></div>` : ''}</div>`;
}
export function renderPage() {
  const web = $('#web'),
    home = current().id === 'home',
    priv = privateMode();
  web.className = [
    home ? 'homepage' : 'destination',
    priv ? 'private' : '',
    s.settings.calm ? 'plain' : '',
  ].join(' ');
  const preview = !home && document.body.classList.contains('customizing');
  if (current().id === 'settings' && !preview) {
    web.className = 'settings-page';
    web.innerHTML = settingsPage();
    const tab = active();
    if (tab.filter) {
      $('#prefs-filter').value = tab.filter;
      filterSettings(tab.filter);
    }
    web.scrollTop = tab.scroll || 0;
    syncSection();
    return;
  }
  if (preview) web.className = 'homepage' + (s.settings.calm ? ' plain' : '');
  web.innerHTML = preview ? homePage() : home ? (priv ? privatePage() : homePage()) : webPlaceholder();
}
export function updateTime() {
  if (current().id !== 'home' && !document.body.classList.contains('customizing')) return;
  const now = new Date();
  for (const el of $$('.hour,.date')) {
    const value = el.classList.contains('hour') ? clock(now) : dateText(now);
    if (el.textContent !== value) el.textContent = value;
  }
}
