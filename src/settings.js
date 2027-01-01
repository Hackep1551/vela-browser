import { $, $$, esc, fav, icon, themes, layouts, starts } from './kit.js';
import { engines, groups, space, state as s } from './model.js';
import { darkSitesToggle, link, toggle } from './panels.js';
import { calm } from './motion.js';

const providers = () =>
  `<div class="provider-options" role="group" aria-label="Поисковая система">${Object.entries(engines)
    .map(
      ([id, [name]]) =>
        `<button data-do="engineSet:${id}" aria-pressed="${s.settings.engine === id}">${fav(id, 19)}${name}${icon('Check', 15)}</button>`
    )
    .join('')}</div>`;

export function settingsPage() {
  const sections = [
    [
      'general',
      'Основные',
      'SlidersHorizontal',
      [
        link('spaces', 'UserRound', 'Пространства', esc(space().name)),
        link(
          'devices',
          'MonitorSmartphone',
          'Связанные устройства',
          'Синхронизация с телефоном без аккаунта'
        ),
        link('smart', 'Combine', 'Умные вкладки', 'Группировка сайтов, повторы и экономия памяти'),
        toggle(
          'restoreSession',
          'Продолжить с прежних вкладок',
          'Восстанавливать обычные вкладки при запуске'
        ),
        link(
          'importData',
          'Upload',
          'Перенос данных',
          s.android ? 'Из экспортированного файла' : 'Из другого браузера или файла'
        ),
        groups.length ? link('collections', 'Folder', 'Сохранённые наборы', String(groups.length)) : '',
      ],
    ],
    [
      'look',
      'Оформление',
      'Palette',
      [
        `<button data-do="appearance" class="option settings-look"><span class="wallimage ${s.theme}"></span><span>${themes[s.theme].title}<small>${s.android ? starts[s.start][0] : 'Вкладки ' + layouts[s.layout][0].toLowerCase() + ' · ' + starts[s.start][0]}</small></span>${icon('ChevronRight', 16)}</button>`,
        darkSitesToggle(),
        toggle('smooth', 'Плавные переходы', 'С учётом настроек движения системы'),
        link(
          'shortcuts',
          'LayoutGrid',
          'Ярлыки на стартовой',
          s.quick.length ? 'Добавить или удалить ярлыки' : 'Добавить любимые сайты'
        ),
      ],
    ],
    [
      'search',
      'Поиск',
      'Search',
      [
        providers(),
        toggle(
          'suggestions',
          'Подсказки при вводе',
          'Отправлять набираемый запрос в ' +
            engines[s.settings.engine][0] +
            '. Отключено в приватных вкладках.'
        ),
        link('history', 'History', 'История поиска и посещений', 'Просмотреть и очистить'),
        link('resume', 'Clock3', 'Продолжить работу', 'По темам и дням, без обращения к ИИ'),
      ],
    ],
    [
      'privacy',
      'Приватность',
      'Shield',
      [
        link('shield', 'Shield', 'Реклама и трекеры', 'Блокировка известных сетей и исключения для сайтов'),
        link('privacy', 'ShieldCheck', 'Суперприватный режим', 'Встроенный Tor или свой SOCKS5-прокси'),
        link('private', 'EyeOff', 'Открыть приватную вкладку', 'Без записи истории, с обычным соединением'),
        s.windows || s.android
          ? link('cache', 'Database', 'Данные и кэш', 'Управление данными на этом устройстве')
          : '',
      ],
    ],
    [
      'wallet',
      'Пароли и карты',
      'KeyRound',
      [
        link('passwords', 'KeyRound', 'Пароли и карты', 'Просмотр и управление хранилищем'),
        toggle('savePasswords', 'Предлагать сохранять пароли', 'С подтверждением для каждого сайта'),
        toggle('saveCards', 'Предлагать сохранять карты', 'Без CVC и ПИН-кода'),
      ],
    ],
    [
      'tools',
      'Инструменты',
      'Puzzle',
      [
        link('extensions', 'Puzzle', 'Расширения', 'Установка и управление'),
        link('aiSettings', 'Sparkles', 'Vela AI', 'Провайдер, модель и ключ API'),
        link('downloads', 'ArrowDownToLine', 'Загрузки'),
      ],
    ],
    [
      'about',
      'О браузере',
      'Info',
      [link('help', 'Info', 'Vela ' + esc(s.version || ''), 'Проверить обновления и посмотреть справку')],
    ],
  ];
  return `<div class="preferences"><aside class="prefs-side">
    <h1>Настройки</h1>
    <label class="prefs-search">${icon('Search', 17)}<input id="prefs-filter" type="search" aria-label="Найти в настройках" placeholder="Найти в настройках" autocomplete="off" spellcheck="false"></label>
    <nav aria-label="Разделы настроек">${sections.map(([id, label, symbol], i) => `<button data-do="section:${id}" aria-current="${i === 0}">${icon(symbol, 17)}${label}</button>`).join('')}</nav>
  </aside>
  <div class="prefs-list" tabindex="-1">${sections
    .map(
      ([id, label, , rows]) =>
        `<section id="prefs-${id}" data-section="${id}"><h2>${label}</h2><div class="prefs-group">${rows.join('')}</div></section>`
    )
    .join('')}<p id="prefs-empty" hidden>Ничего не нашли. Попробуйте другое слово.</p></div>
  </div>`;
}
function highlight(id) {
  for (const b of $$('.prefs-side nav button'))
    b.setAttribute('aria-current', String(b.dataset.do === 'section:' + id));
}
export function filterSettings(value) {
  const q = value.trim().toLocaleLowerCase('ru');
  for (const section of $$('.prefs-list section')) {
    const match = $('h2', section).textContent.toLowerCase().includes(q);
    for (const row of $$('.prefs-group > *', section))
      row.hidden = !match && !row.textContent.toLowerCase().includes(q);
    section.hidden = !$('.prefs-group > :not([hidden])', section);
  }
  const first = $('.prefs-list section:not([hidden])');
  $('#prefs-empty').hidden = !!first;
  $('#web').scrollTop = 0;
  highlight(first?.dataset.section);
}
export function jumpTo(id) {
  const input = $('#prefs-filter');
  if (!input) return;
  if (input.value) {
    input.value = '';
    filterSettings('');
  }
  const el = $('#prefs-' + id);
  if (!el) return;
  highlight(id);
  const web = $('#web');
  web.scrollTo({
    top: web.scrollTop + el.getBoundingClientRect().top - web.getBoundingClientRect().top - 24,
    behavior: calm() ? 'instant' : 'smooth',
  });
}
export function syncSection() {
  const web = $('#web');
  const sections = $$('.prefs-list section:not([hidden])');
  if (!sections.length) return;
  const offset = web.getBoundingClientRect().top + 86;
  const section =
    web.scrollTop + web.clientHeight >= web.scrollHeight - 2
      ? sections.at(-1)
      : sections.filter((el) => el.getBoundingClientRect().top <= offset).at(-1) || sections[0];
  highlight(section.dataset.section);
}
