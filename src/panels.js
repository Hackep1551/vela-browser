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
  isBookmarked,
  page,
  isPreset,
  parseStyle,
} from './model.js';

const titles = {
  menu: 'Меню Vela',
  settings: 'Настройки',
  spaces: 'Пространства',
  privacy: 'Приватность',
  passwords: 'Пароли',
  cache: 'Данные и кэш',
  downloads: 'Загрузки',
  history: 'История',
  bookmarks: 'Закладки',
  appearance: 'Оформление',
  collections: 'Наборы вкладок',
  engine: 'Поисковая система',
  shortcuts: 'Быстрый доступ',
  tabs: 'Открытые вкладки',
  info: 'Сведения о странице',
  help: 'О браузере',
  forgetLogins: 'Удалить пароли?',
};
export const note = (t) => `<p class="notice">${t}</p>`;
const tag = (t) => `<span class="tag">${t}</span>`;
const hr = '<hr>';
function link(cmd, ico, name, sub = '', right = '') {
  return `<button class="option" data-do="${cmd}">${icon(ico, 18)}<span>${name}${sub ? `<small>${sub}</small>` : ''}</span>${right || icon('ChevronRight', 15)}</button>`;
}
function toggle(key, label, desc = '') {
  return `<label class="option toggle"><span>${label}${desc ? `<small>${desc}</small>` : ''}</span><input type="checkbox" role="switch" data-pref="${key}" ${s.settings[key] ? 'checked' : ''}></label>`;
}
const primary = (cmd, txt, sym = '') =>
  `<button class="primary" data-do="${cmd}">${sym ? icon(sym, 17) : ''}${txt}</button>`;
const secondary = (cmd, txt) => `<button class="second" data-do="${cmd}">${txt}</button>`;
const empty = (ico, text) => `<div class="empty">${icon(ico, 28)}<p>${text}</p></div>`;
function pageList(list, cmd, remove) {
  return list
    .map(
      (p, i) => `<div class="listing"><button class="option" data-do="${cmd}:${i}">${fav(p.id, 19)}
 <span>${esc(cmd === 'fast' ? p.name || sites[p.id]?.[0] || p.title : p.title)}<small>${esc(p.url.replace(/^https?:\/\//, ''))}</small></span>${p.time ? `<time>${esc(p.time)}</time>` : ''}</button>${btn(remove + ':' + i, 'X', 'Удалить «' + p.title + '»', '', 15)}</div>`
    )
    .join('');
}
const matchesTheme = (id) => id === s.theme && isPreset();
function personalButton() {
  if (!s.personal || !isPreset()) return '';
  const { theme, layout, start, tint } = parseStyle(s.personal.id);
  const summary = [
    themes[theme].title,
    layout === 'mini' ? 'Только значки' : 'Вкладки ' + layouts[layout][0].toLowerCase(),
    starts[start][0],
  ];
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
 ${styleOptions('layout', layouts, s.layout, 'Вкладки')}
 ${styleOptions('start', starts, s.start, 'Новая вкладка')}
 </div>` +
    hr +
    toggle('shortcuts', 'Быстрый доступ') +
    link('shortcuts', 'Pencil', 'Изменить ярлыки') +
    toggle(
      'minimal',
      s.start === 'sets' ? 'Скрыть наборы' : s.start === 'brand' ? 'Скрыть логотип' : 'Скрыть часы'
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
 <img alt="${t.title}" src="${LIB.thumbs[id]}">
 <div><b>${t.title}${matchesTheme(id) ? icon('CircleCheck', 18) : ''}</b><p>${t.copy}</p></div>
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
    home = p.id === 'home',
    secret = privateMode();
  const key = (text) => '<kbd>' + text + '</kbd>';
  const history = () =>
    s.history.length
      ? `<div class="list-head"><h3>Недавние страницы</h3><button class="text-link" data-do="wipe">Очистить</button></div>` +
        pageList(s.history, 'visit', 'delhistory')
      : empty('History', 'Пока нет посещений');
  switch (type) {
    case 'tabs':
      return (
        space()
          .tabs.map(
            (t) => `<div class="listing">
  <button class="option" data-do="tab:${t.uid}">${fav(t.priv ? 'private' : current(t).id)}<span>${esc(current(t).title)}</span>${t.uid === active().uid ? icon('Check', 16) : ''}</button>
  ${btn('close:' + t.uid, 'X', 'Закрыть вкладку', '', 15)}</div>`
          )
          .join('') +
        hr +
        link('new', 'Plus', 'Новая вкладка') +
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
              countTabs(sp.tabs.length),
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
    case 'menu':
      return [
        link('new', 'Plus', 'Новая вкладка', '', key(mod + ' T')),
        link('private', 'EyeOff', 'Приватная вкладка', '', key(mod + ' ⇧ N')),
        s.closed.length ? link('restore', 'Undo2', 'Вернуть закрытую вкладку', '', key(mod + ' ⇧ T')) : '',
        hr,
        link('tabs', 'Layers', 'Все вкладки', '', tag(space().tabs.length)),
        link('collections', 'FolderOpen', 'Наборы вкладок'),
        link('spaces', 'UserRound', 'Пространства', esc(space().name)),
        secret ? '' : link('assistant', 'Sparkles', 'Помощник Vela AI', '', key(mod + ' ⇧ A')),
        hr,
        link('bookmarks', 'Bookmark', 'Закладки'),
        link('history', 'History', 'История', '', key(mac ? '⌘ Y' : 'Ctrl H')),
        link('downloads', 'ArrowDownToLine', 'Загрузки', '', key(mac ? '⌘ ⇧ J' : 'Ctrl J')),
        home
          ? ''
          : `<div class="zoom-controls"><span>Масштаб</span>${btn('smaller', 'Minus', 'Уменьшить')}<button data-do="actual">${Math.round((t.zoom || 1) * 100)}%</button>${btn('larger', 'Plus', 'Увеличить')}</div>`,
        hr,
        link('appearance', 'Palette', 'Оформление', '', key('F2')),
        link('themes', 'GalleryHorizontalEnd', 'Готовые стили'),
        link('settings', 'Settings', 'Настройки'),
        link('help', 'Info', 'О браузере'),
      ].join('');
    case 'settings':
      return (
        link('spaces', 'UserRound', 'Мой профиль', esc(space().name)) +
        hr +
        link(
          'appearance',
          'SlidersHorizontal',
          'Оформление',
          themes[s.theme].title + ' · ' + layouts[s.layout][0]
        ) +
        link('engine', 'Search', 'Поисковая система', engines[s.settings.engine][0]) +
        (secret ? '' : link('aiSettings', 'Sparkles', 'Vela AI', 'Провайдер, модель и ключ')) +
        link('privacy', 'Shield', 'Приватность') +
        (s.windows
          ? link('passwords', 'KeyRound', 'Пароли и автозаполнение') +
            link('cache', 'Database', 'Данные и кэш')
          : '') +
        hr +
        toggle(
          'restoreSession',
          'Продолжить с прежних вкладок',
          'Сохранять адреса обычных вкладок при выходе'
        ) +
        toggle('smooth', 'Плавные переходы', 'С учётом настроек движения системы') +
        link('help', 'Info', 'О браузере')
      );
    case 'privacy':
      return (
        `<div class="privacy-summary">${icon(secret ? 'EyeOff' : 'Shield', 27)}<div><strong>${secret ? 'Приватная вкладка' : 'Обычная вкладка'}</strong><small>${secret ? 'Без записи в историю Vela' : 'Локальный профиль Vela'}</small></div></div>` +
        note(
          'Приватные вкладки используют отдельный сеанс движка. Vela исключает их из истории, восстановления и наборов. Загруженные файлы остаются на диске.'
        ) +
        (secret
          ? secondary('close:' + t.uid, 'Закрыть приватную вкладку')
          : primary('private', 'Открыть приватную вкладку', 'EyeOff')) +
        hr +
        '<div class="tor-entry"><h3>Tor Browser</h3>' +
        note(
          'Вкладки Vela не скрывают IP. Для доступа через сеть Tor используйте отдельное окно Tor Browser. Адрес страницы, данные входа и чат туда не передаются.'
        ) +
        (s.tor
          ? primary('launchTor', 'Открыть Tor Browser', 'ExternalLink')
          : secondary('getTor', 'Сайт Tor Project · обычное соединение')) +
        '</div>' +
        hr +
        (s.windows ? link('passwords', 'KeyRound', 'Пароли и автозаполнение') : '') +
        (s.windows ? link('cache', 'Database', 'Данные и кэш') : '') +
        link('history', 'History', 'История Vela')
      );
    case 'passwords':
      return (
        toggle('savePasswords', 'Предлагать сохранять пароли', 'Спрашивать после входа или смены пароля') +
        note(
          'При следующем входе на знакомый сайт WebView2 подставит логин и пароль или предложит выбрать аккаунт. Данные хранятся в профиле Vela на этом компьютере.'
        ) +
        hr +
        note(
          'Отключение предложений не удаляет пароли. Ранее сохранённые данные могут по-прежнему подставляться. В приватных вкладках сохранение отключено.'
        ) +
        note(
          'Доступность зависит от версии WebView2 и политик Windows. Помощник Vela не получает пароли из менеджера.'
        ) +
        hr +
        link(
          'forgetLogins',
          'Trash2',
          'Удалить сохранённые пароли…',
          'Только профиль Vela на этом компьютере'
        )
      );
    case 'forgetLogins':
      return (
        note(
          'WebView2 удалит все сохранённые логины и пароли обычных вкладок Vela. Отменить это действие нельзя. Данные сайтов и ключ Vela AI останутся.'
        ) +
        primary('prevpanel', 'Отмена') +
        '<button class="second forget-logins" data-do="eraseLogins" ' +
        (s.erasing ? 'disabled' : '') +
        '>' +
        (s.erasing ? 'Удаление…' : 'Удалить все пароли Vela') +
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
      return history();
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
          ? pageList(s.bookmarks, 'saved', 'delsaved')
          : empty('Bookmark', 'Нажмите на звезду в адресной строке сайта, чтобы сохранить закладку.'))
      );
    case 'downloads':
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
    case 'engine':
      return (
        Object.entries(engines)
          .map(
            ([id, [label]]) =>
              `<button data-do="engineSet:${id}" class="option">${fav(id, 20)}<span>${label}</span>${s.settings.engine === id ? icon('Check') : ''}</button>`
          )
          .join('') +
        hr +
        note('Подсказки подбираются на устройстве. Поисковая система получает запрос после нажатия Enter.')
      );
    case 'info':
      return (
        `<div class="profile">${fav(p.id, 28)}<span>${esc(home ? 'Стартовая страница Vela' : new URL(p.url).hostname)}<small dir="ltr">${esc(p.url)}</small></span></div>` +
        note(
          home
            ? 'Локальная страница браузера.'
            : t.error
              ? 'Страница не загрузилась.'
              : p.url.startsWith('https:')
                ? 'Схема адреса HTTPS. Проверку сертификата выполняет системный движок.'
                : 'Соединение по HTTP. Избегайте ввода паролей и личных данных.'
        ) +
        link('privacy', 'Shield', 'Приватность') +
        link('settings', 'Settings', 'Настройки')
      );
    case 'help':
      return (
        `<div class="profile">${mark(34)}<span>Vela ${esc(s.version || '')}<small>Rust · ${s.windows ? 'WebView2' : 'WebKit'}</small></span></div>` +
        note(
          'Вкладки, личные наборы и оформление хранятся на этом устройстве. Синхронизация не подключена.'
        ) +
        updatesPanel() +
        hr +
        link('themes', 'GalleryHorizontalEnd', 'Готовые стили') +
        `<h3>Клавиатура</h3>` +
        [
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
          .join('')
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
