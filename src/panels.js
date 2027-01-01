import { shieldPanel, shieldState } from './shield.js';
import { devicesPanel } from './devices.js';
import { toolsPanel } from './page-tools.js';
import { recallPanel } from './recall.js';
import { smartPanel, groupedList } from './smart.js';
import { paneEligible, splitCandidates } from './panes.js';
import { extensionsPanel } from './extensions.js';
import { updatesPanel } from './updates.js';
import {
  esc,
  icon,
  fav,
  btn,
  mark,
  themes,
  layouts,
  starts,
  tints,
  avatar,
  mod,
  mac,
  countTabs,
} from './kit.js';
import {
  state as s,
  sites,
  engines,
  groups,
  active,
  space,
  current,
  privateMode,
  visibleTabs,
  isBookmarked,
  page,
  isPreset,
  parseStyle,
} from './model.js';

import { privacyOptions } from './privacy.js';
const titles = {
  menu: 'Меню Vela',
  spaces: 'Пространства',
  privacy: 'Приватность',
  shield: 'Реклама и трекеры',
  passwords: 'Пароли и карты',
  cache: 'Данные и кэш',
  downloads: 'Загрузки',
  history: 'История',
  bookmarks: 'Закладки',
  appearance: 'Оформление',
  collections: 'Наборы вкладок',
  shortcuts: 'Быстрый доступ',
  tabs: 'Открытые вкладки',
  resume: 'Продолжить работу',
  smart: 'Умные вкладки',
  devices: 'Связанные устройства',
  pageTools: 'Инструменты страницы',
  split: 'Две страницы',
  info: 'Сведения о странице',
  help: 'О браузере',
  extensions: 'Расширения',
  forgetLogins: 'Удалить пароли WebView2?',
};
export const note = (t) => `<p class="notice">${t}</p>`;
const tag = (t) => `<span class="tag">${t}</span>`;
const hr = '<hr>';
export function link(cmd, ico, name, sub = '', right = '') {
  return `<button class="option" data-do="${cmd}">${icon(ico, 18)}<span>${name}${sub ? `<small>${sub}</small>` : ''}</span>${right || icon('ChevronRight', 15)}</button>`;
}
export function toggle(key, label, desc = '') {
  return `<label class="option toggle"><span>${label}${desc ? `<small>${desc}</small>` : ''}</span><input type="checkbox" role="switch" data-pref="${key}" ${s.settings[key] ? 'checked' : ''}></label>`;
}
export const darkSitesToggle = () =>
  s.windows ? toggle('darkSites', 'Тёмная тема сайтов', 'Для поиска Google и других страниц') : '';
const primary = (cmd, txt, sym = '') =>
  `<button class="primary" data-do="${cmd}">${sym ? icon(sym, 17) : ''}${txt}</button>`;
const secondary = (cmd, txt) => `<button class="second" data-do="${cmd}">${txt}</button>`;
const empty = (ico, text) => `<div class="empty">${icon(ico, 28)}<p>${text}</p></div>`;
function pageRow(p, i, cmd, remove) {
  return `<div class="listing"><button class="option" data-do="${cmd}:${i}">${fav(p.id, 19)}
 <span>${esc(cmd === 'fast' ? p.name || sites[p.id]?.[0] || p.title : p.title)}<small>${esc(p.url.replace(/^https?:\/\//, ''))}</small></span>${p.time ? `<time>${esc(p.time)}</time>` : ''}</button>${!privateMode() && ['saved', 'visit'].includes(cmd) ? btn((cmd === 'saved' ? 'peekSaved:' : 'peekHistory:') + i, 'Eye', 'Быстрый просмотр', '', 16) : ''}${btn(remove + ':' + i, 'X', 'Удалить «' + p.title + '»', '', 15)}</div>`;
}
function pageList(list, cmd, remove) {
  return list.map((p, i) => pageRow(p, i, cmd, remove)).join('');
}

const pageSize = 80;
export function libraryResults(kind, filter = '', page = 0) {
  const text = filter.trim().toLowerCase();
  const saved = kind === 'bookmarks',
    items = saved ? s.bookmarks : s.history;
  const indices = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!text || item.title.toLowerCase().includes(text) || item.url.toLowerCase().includes(text))
      indices.push(i);
  }
  if (!indices.length) return empty('Search', 'Ничего не найдено');
  const offset = Math.min(page, Math.floor((indices.length - 1) / pageSize)) * pageSize;
  const batch = indices.slice(offset, offset + pageSize);
  const html = batch
    .map((i) => pageRow(items[i], i, saved ? 'saved' : 'visit', saved ? 'delsaved' : 'delhistory'))
    .join('');
  if (indices.length <= pageSize) return html;
  const prev = Math.max(0, offset / pageSize - 1),
    next = offset / pageSize + 1;
  return (
    `<div class="library-nav">${btn('pageList:' + prev, 'ChevronLeft', 'Назад', '', 17, offset ? '' : 'disabled')}
    <span>${offset + 1}–${offset + batch.length} из ${indices.length}</span>
    ${btn('pageList:' + next, 'ChevronRight', 'Дальше', '', 17, offset + batch.length < indices.length ? '' : 'disabled')}</div>` +
    html
  );
}
function library(kind) {
  const placeholder = kind === 'bookmarks' ? 'Поиск по закладкам' : 'Поиск в истории';
  return (
    (s[kind].length >= 10
      ? `<div class="library-search">${icon('Search', 16)}<input id="library-filter" type="search" autocomplete="off" maxlength="300" placeholder="${placeholder}" aria-label="${placeholder}"></div>`
      : '') + `<div id="library-results" data-kind="${kind}">${libraryResults(kind)}</div>`
  );
}
const matchesTheme = (id) => id === s.theme && isPreset();
function personalButton() {
  if (!s.personal || !isPreset()) return '';
  const { theme, layout, start, tint } = parseStyle(s.personal.id);
  const summary = [themes[theme].title];
  if (!s.android)
    summary.push(layout === 'mini' ? 'Только значки' : 'Вкладки ' + layouts[layout][0].toLowerCase());
  summary.push(starts[start][0]);
  if (tint !== 'auto') summary.push(tints[tint]);
  return `<button class="personal" data-do="personal"><span class="wallimage ${theme}"></span>
 <span>Мой стиль<small>${summary.join(' · ')}</small></span>${icon('ArrowRight', 17)}</button>`;
}
function styleOptions(kind, items, current, label) {
  return `<section class="design-section"><h3>${label}</h3><div class="design-row" role="group" aria-label="${label}">${Object.entries(
    items
  )
    .map(
      ([
        id,
        [text, sym],
      ]) => `<button data-do="${kind}:${id}" aria-pressed="${id === current}" class="design-choice">
 ${id === 'brand' ? mark(21) : icon(sym, 20)}<span>${text}</span></button>`
    )
    .join('')}</div></section>`;
}
function customizer() {
  const tiles = Object.entries(themes)
    .map(
      ([
        id,
        t,
      ]) => `<button data-do="scene:${id}" aria-pressed="${s.theme === id && !s.settings.calm}" class="wall">
 <span class="wallimage ${id}">${icon('Check', 14)}</span><span>${t.title}</span></button>`
    )
    .join('');
  const colors = Object.entries(tints)
    .map(
      ([id, label]) =>
        `<button class="swatch ${id}" data-do="tint:${id}" aria-label="${label}" title="${label}" aria-pressed="${id === s.tint}">${id === 'auto' ? 'Авто' : ''}</button>`
    )
    .join('');
  return (
    `<div class="design-box">
 <section class="design-section"><h3>Обои</h3><div class="design-row" role="group" aria-label="Обои">${tiles}</div></section>
 <div class="tints" role="group" aria-label="Цвет окна"><h3>Цвет окна</h3>${colors}</div>
 ${s.android ? '' : styleOptions('layout', layouts, s.layout, 'Вкладки')}
 ${styleOptions('start', starts, s.start, 'Новая вкладка')}
 </div>` +
    hr +
    darkSitesToggle() +
    link('themes', 'GalleryHorizontalEnd', 'Готовые стили') +
    toggle('shortcuts', 'Показывать мои ярлыки') +
    link('shortcuts', 'Pencil', 'Изменить ярлыки') +
    toggle(
      'minimal',
      s.start === 'sets' ? 'Скрыть приветствие' : s.start === 'brand' ? 'Скрыть логотип' : 'Скрыть часы'
    ) +
    toggle('calm', 'Однотонный фон') +
    toggle('smooth', 'Плавные переходы')
  );
}
export function panel(type, back) {
  return `<div class="drawhead">${back ? btn('prevpanel', 'ChevronLeft', 'К предыдущему разделу') : ''}<h2 id="drawTitle">${titles[type]}</h2>${btn('dismiss', 'X', 'Закрыть панель')}</div><div class="drawbody">${browserPanel(type)}</div>${type === 'appearance' ? `<div class="design-foot">${secondary('resetLook', 'Сбросить')}${primary('dismiss', 'Готово')}</div>` : ''}`;
}
function form(type, fields, caption) {
  return `<form id="edit-form" data-form="${type}" autocomplete="off">${fields}<div role="alert" id="error"></div><div class="actions">${secondary('dismiss', 'Отмена').replace('<button', '<button type="button"')}<button class="primary" type="submit">${caption}</button></div></form>`;
}
const input = (label, name, ph, max = 24) =>
  `<label class="field">${label}<input required name="${name}" maxlength="${max}" placeholder="${ph}" autocomplete="off" spellcheck="false"></label>`;
export function modal(type, param) {
  let title, body;
  switch (type) {
    case 'themes':
      title = 'Готовые стили';
      body =
        `<div class="choices">${Object.entries(themes)
          .map(
            ([id, t]) => `<button data-do="theme:${id}" class="choice" aria-pressed="${matchesTheme(id)}">
 <img alt="" src="${LIB.thumbs[id]}">
 <div><b>${t.title}${matchesTheme(id) ? icon('CircleCheck', 18) : ''}</b><p>${s.android ? t.phoneCopy : t.copy}</p></div>
 </button>`
          )
          .join('')}</div>` +
        personalButton() +
        `<button class="blend" data-do="customize">${icon('SlidersHorizontal', 16)}Собрать свой стиль <kbd>F2</kbd></button>`;
      break;
    case 'add':
      title = 'Новый ярлык';
      body = form(
        'add',
        input('Название', 'name', 'Мой сайт', 20) + input('Адрес сайта', 'address', 'example.com', 600),
        'Добавить'
      );
      break;
    case 'addspace':
      title = 'Новое пространство';
      body = form('addspace', input('Название', 'name', 'Например, Путешествия'), 'Создать');
      break;
    case 'savegroup':
      title = 'Сохранить набор';
      body = form(
        'savegroup',
        input('Название', 'name', 'Например, Проект') +
          note(
            'В набор войдут адреса открытых сайтов текущего пространства. Приватные вкладки будут пропущены.'
          ),
        'Сохранить'
      );
      break;
    case 'group': {
      const g = groups[param];
      title = esc(g.name);
      body =
        g.items
          .map(
            (id, i) =>
              `<button class="option" data-do="${'item:' + param + '.' + i}">${fav(page(id).id, 19)}<span>${esc(page(id).title)}<small>${esc(page(id).url.replace(/^https?:\/\//, ''))}</small></span>${icon('ArrowUpRight', 16)}</button>`
          )
          .join('') +
        hr +
        primary('openSet:' + param, 'Открыть все · ' + countTabs(g.items.length), 'Layers');
      break;
    }
    case 'wipe':
      title = 'Очистить историю?';
      body =
        note(
          'Будут удалены история Vela и список закрытых вкладок. Открытые страницы и закладки останутся.'
        ) + `<div class="actions">${secondary('dismiss', 'Отмена')}${primary('wipeNow', 'Очистить')}</div>`;
      break;
  }
  return `<div class="drawhead"><h2 id="modalTitle">${title}</h2>${btn('dismiss', 'X', 'Закрыть окно')}</div><div class="modalbody">${body}</div>`;
}
export const panels = Object.keys(titles);

function browserPanel(type) {
  const p = current(),
    t = active(),
    home = p.id === 'home' || p.id === 'settings',
    secret = privateMode();
  const key = (text) => (s.android ? '' : '<kbd>' + text + '</kbd>');
  const history = () =>
    s.history.length || s.queries.length
      ? `<div class="list-head"><h3>Недавние страницы</h3><button class="text-link" data-do="wipe">Очистить</button></div>` +
        (s.queries.length
          ? `<details class="past-searches"><summary>История поиска · ${s.queries.length}</summary>${s.queries.map((q, i) => `<div class="listing"><button class="option" data-do="repeatQuery:${i}">${icon('History', 16)}<span>${esc(q)}</span></button>${btn('delQuery:' + i, 'X', 'Удалить запрос', '', 15)}</div>`).join('')}</details>`
          : '') +
        (s.history.length ? library('history') : '')
      : empty('History', 'Пока нет посещений');
  switch (type) {
    case 'resume':
      return recallPanel();
    case 'smart':
      return smartPanel();
    case 'shield':
      return shieldPanel();
    case 'devices':
      return devicesPanel();
    case 'pageTools':
      return toolsPanel();
    case 'split':
      return (
        (s.split?.includes(t.uid)
          ? link('expandPane:' + t.uid, 'Maximize2', 'Развернуть текущую') + hr
          : '') +
        note('Выберите открытую страницу. Размеры можно менять, потянув за разделитель.') +
        splitCandidates()
          .map((other) =>
            link(
              'pairTab:' + other.uid,
              'Columns2',
              esc(current(other).title),
              esc(new URL(current(other).url).host)
            )
          )
          .join('') +
        (s.android
          ? ''
          : note(
              'Ещё можно перетащить вкладку к краю окна или нажать на неё с Alt. Для быстрого просмотра нажмите на ссылку с Alt.'
            ))
      );
    case 'tabs':
      return (
        (paneEligible(t) && splitCandidates().length
          ? link('split', 'Columns2', 'Две страницы рядом') + hr
          : '') +
        (!secret
          ? link('smart', 'Combine', 'Умные вкладки', '', tag(s.settings.smartTabs ? 'Вкл' : 'Выкл')) + hr
          : '') +
        groupedList() +
        hr +
        link('new', 'Plus', 'Новая вкладка') +
        (s.android && !s.protectedWindow
          ? link('private', 'EyeOff', 'Приватная вкладка') +
            link('protected', 'ShieldCheck', 'Суперприватная вкладка')
          : '') +
        (s.closed.length ? link('restore', 'Undo2', 'Вернуть закрытую вкладку') : '')
      );
    case 'spaces':
      return (
        `<div class="profile">${avatar()}<span>Мой профиль<small>Локальный профиль</small></span></div>` +
        hr +
        s.spaces
          .map((sp, i) =>
            link(
              'space:' + i,
              sp.ico,
              esc(sp.name),
              countTabs(visibleTabs(sp).length),
              s.space === i ? icon('Check') : icon('ChevronRight', 15)
            )
          )
          .join('') +
        hr +
        link('addspace', 'FolderPlus', 'Новое пространство') +
        note('В каждом пространстве свой список вкладок. Закладки и настройки общие.')
      );
    case 'appearance':
      return customizer();
    case 'shortcuts':
      return (
        (s.quick.length ? pageList(s.quick, 'fast', 'delfast') : empty('LayoutGrid', 'Ярлыков пока нет.')) +
        hr +
        (s.quick.length < 8
          ? link('add', 'Plus', 'Добавить ярлык')
          : note('Можно разместить до восьми ярлыков.'))
      );
    case 'extensions':
      return extensionsPanel();
    case 'menu':
      if (s.protectedWindow)
        return [
          link('new', 'Plus', 'Новая суперприватная вкладка'),
          link('tabs', 'Layers', 'Все вкладки', '', tag(visibleTabs().length)),
          link('privacy', 'ShieldCheck', 'О соединении'),
          link('endRoute', 'X', 'Завершить сеанс'),
        ].join('');
      return [
        link('new', 'Plus', 'Новая вкладка', '', key(mod + ' T')),
        link('private', 'EyeOff', 'Приватная вкладка', '', key(mod + ' ⇧ N')),
        link(
          'protected',
          'ShieldCheck',
          'Суперприватная вкладка',
          s.route ? (s.route.tor ? 'Через Tor' : 'Через свой прокси') : ''
        ),
        s.closed.length ? link('restore', 'Undo2', 'Вернуть закрытую вкладку', '', key(mod + ' ⇧ T')) : '',
        hr,
        s.android
          ? link('settings', 'Settings', 'Настройки')
          : link('tabs', 'Layers', 'Все вкладки', '', tag(visibleTabs().length)),
        s.android
          ? link('appearance', 'Palette', 'Оформление')
          : link('spaces', 'UserRound', 'Пространства', esc(space().name)),
        secret || s.android ? '' : link('assistant', 'Sparkles', 'Помощник Vela AI', '', key(mod + ' ⇧ A')),
        hr,
        !secret ? link('pageTools', 'Languages', 'Перевод, ИИ и медиа') : '',
        paneEligible(t) && splitCandidates().length ? link('split', 'Columns2', 'Две страницы рядом') : '',
        link('bookmarks', 'Bookmark', 'Закладки'),
        link('history', 'History', 'История', '', key(mac ? '⌘ Y' : 'Ctrl H')),
        secret ? '' : link('devices', 'MonitorSmartphone', 'Связанные устройства'),
        secret ? '' : link('extensions', 'Puzzle', 'Расширения'),
        link('downloads', 'ArrowDownToLine', 'Загрузки', '', key(mac ? '⌘ ⇧ J' : 'Ctrl J')),
        home
          ? ''
          : `<div class="zoom-controls"><span>Масштаб</span>${btn('smaller', 'Minus', 'Уменьшить')}<button data-do="actual">${Math.round((t.zoom || 1) * 100)}%</button>${btn('larger', 'Plus', 'Увеличить')}</div>`,
        hr,
        s.android ? '' : link('appearance', 'Palette', 'Оформление', '', key('F2')),
        s.android ? '' : link('settings', 'Settings', 'Настройки'),
        link('help', 'Info', 'О браузере'),
      ].join('');
    case 'privacy':
      if (t.route) return privacyOptions();
      return (
        `<div class="privacy-summary">${icon(secret ? 'EyeOff' : 'Shield', 27)}<div><strong>${secret ? 'Приватная вкладка' : 'Обычная вкладка'}</strong><small>${secret ? 'Без записи в историю Vela' : 'Локальный профиль Vela'}</small></div></div>` +
        note(
          'Приватные вкладки используют отдельный сеанс движка. Vela исключает их из истории и восстановления. Загруженные файлы остаются на диске.'
        ) +
        (secret
          ? secondary('close:' + t.uid, 'Закрыть приватную вкладку')
          : primary('private', 'Открыть приватную вкладку', 'EyeOff')) +
        hr +
        privacyOptions() +
        hr +
        (secret ? '' : link('shield', 'Shield', 'Реклама и трекеры', '', tag(shieldState()))) +
        (secret ? '' : link('passwords', 'KeyRound', 'Пароли и карты')) +
        (s.windows || s.android ? link('cache', 'Database', 'Данные и кэш') : '') +
        link('history', 'History', 'История Vela')
      );
    case 'passwords':
      if (secret) return note('В приватной вкладке хранилище отключено.');
      return (
        link('walletLogins', 'KeyRound', 'Сохранённые пароли', 'Просмотр, добавление и удаление') +
        link('walletCards', 'CreditCard', 'Банковские карты', 'Номер и срок действия без CVC и PIN') +
        link('importData', 'Upload', 'Перенос данных') +
        hr +
        toggle('savePasswords', 'Предлагать сохранять пароли', 'И подставлять их по вашему выбору') +
        toggle('saveCards', 'Предлагать сохранять карты', 'И подставлять их по вашему выбору') +
        note(
          'Подсказки появляются при вводе на HTTPS‑сайтах. Каждую запись нужно подтвердить. Отключение подсказок сохраняет ваши данные.'
        ) +
        note(
          'Vela шифрует пароли и карты на этом устройстве. Для просмотра пароля понадобится мастер-пароль.'
        ) +
        (s.windows
          ? hr +
            link(
              'forgetLogins',
              'Trash2',
              'Удалить старые пароли WebView2…',
              'Отдельное хранилище прежних версий Vela'
            )
          : '')
      );
    case 'forgetLogins':
      return (
        note(
          'WebView2 удалит старые логины и пароли профиля Vela. Отменить это действие нельзя. Новое хранилище Vela, карты и ключ Vela AI останутся.'
        ) +
        primary('prevpanel', 'Отмена') +
        '<button class="second forget-logins" data-do="eraseLogins" ' +
        (s.erasing ? 'disabled' : '') +
        '>' +
        (s.erasing ? 'Удаление…' : 'Удалить пароли WebView2') +
        '</button>'
      );
    case 'cache':
      return (
        note('Кэш сайтов хранится в профиле Vela и используется при повторном открытии страниц.') +
        primary('flush', s.clearing ? 'Очистка…' : 'Очистить кэш сайтов', 'Trash2') +
        note('Удаляется дисковый кэш обычных вкладок. Файлы cookie, пароли и закладки останутся.') +
        hr +
        link('history', 'History', 'История Vela', 'Записей — ' + s.history.length)
      );
    case 'history':
      return (
        (!secret ? link('resume', 'Clock3', 'Продолжить работу', 'Найти по теме на устройстве') + hr : '') +
        history()
      );
    case 'bookmarks':
      return (
        (!secret && !home
          ? link(
              'bookmark',
              isBookmarked() ? 'StarOff' : 'Star',
              isBookmarked() ? 'Убрать страницу из закладок' : 'Добавить эту страницу'
            ) + hr
          : '') +
        (s.bookmarks.length
          ? library('bookmarks')
          : empty('Bookmark', 'Нажмите на звезду в адресной строке сайта, чтобы сохранить закладку.'))
      );
    case 'downloads':
      if (s.android)
        return (
          note('Загрузками управляет Android. Перед скачиванием Vela запрашивает подтверждение.') +
          primary('engineDownloads', 'Открыть загрузки', 'ArrowDownToLine')
        );
      return (
        (s.downloads.length
          ? s.downloads
              .map(
                (d) =>
                  `<div class="download-record">${icon(d.ok ? 'CircleCheck' : 'CircleX', 18)}<span>${esc(d.name)}<small>${d.ok ? 'Загружено' : 'Прервано'} · ${d.time}</small></span></div>`
              )
              .join('')
          : empty('ArrowDownToLine', 'В этом сеансе нет завершённых загрузок.')) +
        (s.windows && !home ? secondary('engineDownloads', 'Показать загрузки WebView2') : '') +
        note(
          'Файлы сохраняются средствами системного движка. Приватные загрузки в списке Vela не отображаются.'
        )
      );
    case 'info':
      return (
        `<div class="profile">${fav(p.id, 28)}<span>${esc(home ? (p.id === 'settings' ? 'Настройки Vela' : 'Стартовая страница Vela') : new URL(p.url).hostname)}<small dir="ltr">${esc(p.url)}</small></span></div>` +
        note(
          home
            ? 'Локальная страница браузера.'
            : t.error
              ? 'Страница не загрузилась.'
              : p.url.startsWith('https:')
                ? 'Схема адреса HTTPS. Проверку сертификата выполняет системный движок.'
                : 'Соединение по HTTP. Избегайте ввода паролей и личных данных.'
        ) +
        (secret ? '' : link('shield', 'ShieldCheck', 'Реклама и трекеры', '', tag(shieldState()))) +
        link('privacy', 'Shield', 'Приватность') +
        link('settings', 'Settings', 'Настройки')
      );
    case 'help':
      return (
        `<div class="profile">${mark(34)}<span>Vela ${esc(s.version || '')}<small>Rust · ${s.android ? 'Android System WebView' : s.windows ? 'WebView2' : 'WebKit'}</small></span></div>` +
        note('По умолчанию данные остаются на этом устройстве. Для обмена откройте «Связанные устройства».') +
        updatesPanel() +
        hr +
        (s.android
          ? note(
              'Кнопка с числом внизу открывает список вкладок. Системная кнопка «Назад» закрывает панель или возвращает на предыдущую страницу.'
            )
          : `<h3>Клавиатура</h3>` +
            [
              ['Поиск', mod + ' K'],
              ['Настройки', mod + ' ,'],
              ['Адрес', mod + ' L'],
              ['Новая вкладка', mod + ' T'],
              ['Закрыть вкладку', mod + ' W'],
              ['Соседняя вкладка', 'Ctrl Tab'],
              ['Восстановить', mod + ' ⇧ T'],
              ['Обновить', mod + ' R'],
              ['Закладка', mod + ' D'],
              ['Помощник Vela AI', mod + ' ⇧ A'],
              ['Оформление', 'F2'],
            ]
              .map(([text, k]) => `<div class="keyline">${text}${key(k)}</div>`)
              .join(''))
      );
    case 'collections':
      return (
        groups
          .map(
            (g, i) =>
              `<div class="listing">${link('group:' + i, g.icon, esc(g.name), countTabs(g.items.length))}${g.custom ? btn('delgroup:' + i, 'X', 'Убрать набор') : ''}</div>`
          )
          .join('') +
        hr +
        link('savegroup', 'Plus', 'Сохранить текущие вкладки')
      );
  }
}
