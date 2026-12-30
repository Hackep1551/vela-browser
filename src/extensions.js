import { $, esc, icon, btn } from './kit.js';
import { privateMode, state as s } from './model.js';
import { createStore, storefront } from './store.js';
import example from './reading/manifest.json';
import css from './reading/article.css';

const key = 'vela-pinned.v1';
const safeId = (s) => typeof s === 'string' && /^[a-p]{32}$/.test(s);
const state = {
  entries: [],
  loaded: false,
  pins: [],
  busy: false,
  error: '',
  preview: null,
  demo: false,
  remove: '',
  isolated: true,
  status: '',
  checkingStore: false,
};
const descriptions = {
  activeTab: 'Доступ к открытой вкладке по действию пользователя',
  tabs: 'Адреса и заголовки вкладок',
  history: 'История посещений',
  bookmarks: 'Закладки',
  storage: 'Локальное хранилище расширения',
  cookies: 'Чтение и изменение cookie',
  scripting: 'Выполнение сценариев на разрешённых сайтах',
  alarms: 'Запуск действий по расписанию',
  fontSettings: 'Настройки шрифтов',
  webRequest: 'Наблюдение за сетевыми запросами',
  downloads: 'Управление загрузками',
  declarativeNetRequest: 'Фильтрация сетевых запросов',
  clipboardRead: 'Чтение буфера обмена',
  clipboardWrite: 'Запись в буфер обмена',
  notifications: 'Уведомления',
  contextMenus: 'Контекстное меню',
};

function logo(info, size = 22) {
  return info.icon?.startsWith('data:image/png;base64,')
    ? `<img src="${esc(info.icon)}" width="${size}" height="${size}" alt="">`
    : icon('Puzzle', size);
}

export function pinnedActions() {
  if (privateMode() || !s.windows || s.android) return '';
  return state.pins
    .map((id) => {
      const item = state.entries.find((r) => r.id === id && r.enabled && r.info.popup);
      return item
        ? `<button data-do="extOpen:${id}" class="tool" aria-label="${esc(item.info.name)}" title="${esc(item.info.name)}">${logo(item.info, 17)}</button>`
        : '';
    })
    .join('');
}

function heading(info) {
  return `<div class="extension-head"><div class="extension-logo">${logo(info)}</div><div>
    <bdi>${esc(info.name)}</bdi><small>${info.version ? 'Версия ' + esc(info.version) : 'WebView2'}${info.webStore ? ' · Chrome Web Store' : info.authorship ? ' · Подписан CRX3' : ''}</small>
    </div></div>`;
}

function rights(info) {
  const full =
    info.sites.some((host) => host === '<all_urls>' || host === '*://*/*') ||
    (info.sites.includes('https://*/*') && info.sites.includes('http://*/*'));
  const lines = (items) =>
    items
      .map(
        (item) =>
          `<li>${esc(Object.hasOwn(descriptions, item) ? descriptions[item] + ' (' + item + ')' : item)}</li>`
      )
      .join('');
  const group = (title, list) => (list.length ? `<h4>${title}</h4><ul>${lines(list)}</ul>` : '');
  return `<div class="extension-rights">
    ${info.summary ? `<p>${esc(info.summary)}</p>` : ''}
    ${full ? '<b>Доступ к содержимому всех обычных сайтов</b>' : ''}
    ${group('Доступ к сайтам', info.sites)}
    ${group('Разрешения', info.permissions)}
    ${group('Дополнительные запросы', info.optional)}
    ${s.android && info.javascript && info.permissions.includes('storage') ? '<p>Настройки расширения общие для его скриптов на разрешённых сайтах и его окон.</p>' : ''}
    ${info.networkRules ? `<p>Правил фильтрации · ${info.networkRules}. Расширение может блокировать запросы обычных вкладок.</p>` : ''}
    ${info.background ? '<p>Содержит фоновый процесс.</p>' : ''}
    ${info.javascript ? '<p>Может читать и менять данные на указанных страницах, включая содержимое форм.</p>' : ''}
    ${!info.javascript && info.sites.length && !s.windows ? '<p>Меняет оформление страниц с помощью CSS.</p>' : ''}
    ${!info.sites.length && !info.permissions.length && !info.optional.length ? '<p>Нет заявленных прав на сайты или API.</p>' : ''}
    ${!state.isolated && info.javascript ? '<p class="extension-warning">На этом устройстве скрипт работает в общей среде с кодом сайта. Устанавливайте только проверенные расширения.</p>' : ''}
  </div>`;
}

function preview(info) {
  return `<section class="extension-preview">
    <h3>Добавить расширение?</h3>${heading(info)}
    ${rights(info)}
    ${s.android && (info.popup || info.options) ? '<p>Окна расширений открываются без сети и доступа к вкладкам. Доступны только файлы пакета.</p>' : ''}
    <p class="extension-caution">${icon(state.demo ? 'BookOpenText' : info.authorship ? 'ShieldCheck' : 'TriangleAlert', 17)}
    <span>${state.demo ? 'Пример встроен в Vela.' : info.webStore ? 'Подписи Chrome Web Store и разработчика проверены. Убедитесь, что доверяете автору.' : info.authorship ? 'Подпись пакета верна. Убедитесь, что доверяете автору.' : 'У пакета нет проверенной подписи. Устанавливайте только из доверенного источника.'} В приватных вкладках доступ закрыт.</span></p>
    <div class="extension-choices"><button class="second" data-do="extCancel">Отмена</button><button class="primary" data-do="extConfirm:${info.id}">Добавить</button></div>
  </section>`;
}

function entry({ id, info, enabled, missing }) {
  const pinned = state.pins.includes(id);
  const controls =
    state.remove === id
      ? `<div class="extension-choices">
      <button class="second" data-do="extKeep">Оставить</button>
      <button class="primary" data-do="extDelete:${id}">Удалить</button>
    </div>`
      : `<div class="extension-commands">
      ${
        info.popup && enabled
          ? `<button class="second" data-do="extOpen:${id}">Открыть</button>
      ${s.windows ? btn('extPin:' + id, pinned ? 'PinOff' : 'Pin', pinned ? 'Открепить' : 'Закрепить на панели', '', 16) : ''}`
          : ''
      }
      ${info.options && enabled ? btn('extOptions:' + id, 'Settings', 'Параметры', '', 16) : ''}
      ${btn('extRemove:' + id, 'Trash2', 'Удалить расширение', 'extension-trash', 16)}
    </div>`;
  return `<section class="extension-entry" data-extension="${id}">
    <div class="extension-row">${heading(info)}
    ${missing ? '' : `<button class="extension-switch" data-do="extToggle:${id}" role="switch" aria-label="${esc(info.name)}" aria-checked="${enabled}"></button>`}
    </div>
    ${missing ? '<p class="extension-warning">WebView2 больше не загружает этот пакет. Удалите его и установите снова.</p>' : ''}
    <details><summary>Подробнее о доступе</summary>${rights(info)}</details>
    ${state.remove === id ? '<p>Удалить расширение с этого устройства?</p>' : ''}
    ${controls}
  </section>`;
}

export function extensionsPanel() {
  if (privateMode()) return '<p class="notice">Расширения отключены в приватных вкладках.</p>';
  const alert = state.error ? `<p class="extension-warning" role="alert">${esc(state.error)}</p>` : '';
  if (state.busy)
    return `<div class="extensions-box"><p role="status">${esc(state.status || 'Загрузка…')}</p><progress aria-label="Обработка"></progress>${state.checkingStore ? '<button class="second" data-do="extStoreStop">Отмена</button>' : ''}</div>`;
  if (state.preview) return `<div class="extensions-box">${alert}${preview(state.preview)}</div>`;
  return `<div class="extensions-box">
    ${alert}
    ${storefront()}
    <div class="extension-install">
      <button class="second" data-do="extFile">${icon('FileArchive', 16)} Выбрать ZIP или CRX3</button>
      ${s.android ? '' : `<button class="second" data-do="extFolder">${icon('FolderOpen', 16)} Выбрать папку</button>`}
      <input hidden type="file" id="ext-package" accept=".zip,.crx,application/zip,application/x-chrome-extension">
      <input hidden type="file" id="ext-folder" webkitdirectory multiple>
    </div>
    <div class="extension-title"><h3>Установленные · ${state.entries.length}</h3>${btn('extRefresh', 'RotateCw', 'Обновить список', '', 15)}</div>
    ${
      state.entries.length
        ? state.entries.map(entry).join('')
        : `<button class="extension-sample" data-do="extSample">
      ${icon('BookOpenText', 21)} <span>Попробовать «Чтение»<small>Пример расширения для статей</small></span>${icon('ChevronRight', 15)}
    </button>`
    }
    <p class="extension-note">${s.windows ? 'Поддержка функций расширений Manifest V3 зависит от версии WebView2.' : s.android ? 'На Android работают стили, скрипты страниц, окна без доступа к сети и простые фильтры. Фоновые процессы Chrome пока недоступны.' : 'На этой платформе работают стили и скрипты страниц без фоновых процессов, окон и дополнительных разрешений Chrome.'}</p>
    <p class="extension-note">В приватных вкладках расширения выключены. После изменений перезагрузите открытые сайты.</p>
  </div>`;
}

export function createExtensions({ api, send, open, schedule }) {
  let serial = 0;
  const waiting = new Map();
  function rpc(op, fields = {}) {
    return new Promise((resolve, reject) => {
      const call = ++serial;
      const timer = setTimeout(
        () => {
          waiting.delete(call);
          reject(new Error('Нет ответа от менеджера расширений. Попробуйте ещё раз.'));
        },
        op === 'store' ? 55000 : 30000
      );
      waiting.set(call, { op, resolve, reject, timer });
      send('extensions', { call, request: { op, ...fields } });
    });
  }
  function discard() {
    for (const [call, item] of waiting) {
      if (!['store', 'inspect'].includes(item.op)) continue;
      clearTimeout(item.timer);
      waiting.delete(call);
      item.reject(new DOMException('Действие отменено.', 'AbortError'));
    }
    rpc('cancel').catch(() => {});
  }
  function validate(info) {
    if (!safeId(info?.id)) throw new Error('Не удалось проверить расширение.');
    if (s.android && !state.isolated && info.javascript && info.permissions.includes('storage'))
      throw new Error(
        'Для общих настроек окна и скриптов нужен Android System WebView с изолированными средами. Обновите WebView и повторите попытку.'
      );
  }
  function install(id) {
    if (!state.preview || state.preview.id !== id || state.busy || privateMode()) return;
    if (state.preview.webStore && !store.valid()) {
      store.cancel();
      return;
    }
    state.preview = null;
    task('Добавляем расширение…', async () => {
      await load(await rpc('install', { id }));
      api.toast('Расширение добавлено. Перезагрузите открытые сайты.');
    });
  }
  const store = createStore({
    api,
    open,
    state,
    schedule,
    load,
    task,
    rpc,
    discard,
    validate,
    install,
    descriptions,
  });
  function handle(msg) {
    if (msg.kind === 'aiSuspended' && (store.checking() || state.preview?.webStore)) store.cancel();
    if (msg.kind !== 'extensions') return false;
    const item = waiting.get(msg.call);
    if (item) {
      waiting.delete(msg.call);
      clearTimeout(item.timer);
      if (msg.error) item.reject(Object.assign(new Error(msg.error), { retryable: msg.retryable === true }));
      else item.resolve(msg.data);
    }
    return true;
  }
  const active = () => !!$('#drawer[open][data-page="extensions"]') && !privateMode();
  function render() {
    if (active()) api.refreshPanel();
    const bar = $('.pinned-actions');
    if (bar) bar.innerHTML = pinnedActions();
    schedule();
  }
  async function load(data) {
    const rows = Array.isArray(data) ? data : await rpc('list');
    state.loaded = true;
    state.entries = rows.filter((item) => safeId(item.id) && item.info);
    state.pins = state.pins.filter((id) => state.entries.some((row) => row.id === id));
  }
  async function task(status, fn) {
    if (state.busy || privateMode()) return;
    state.busy = true;
    state.status = status;
    state.error = '';
    state.remove = '';
    render();
    try {
      await fn();
    } catch (e) {
      if (e.name === 'AbortError') return;
      state.error = e.message || 'Не удалось выполнить действие.';
      if (!active() && !privateMode()) api.toast(state.error);
    } finally {
      state.busy = false;
      render();
    }
  }
  async function installFiles(format, files, demo = false) {
    await task('Проверяем расширение…', async () => {
      if (!files.length) return;
      if (
        files.length > 2500 ||
        files.reduce((s, f) => s + f.size, 0) > (format === 'folder' ? 48 : 24) * 1024 * 1024
      )
        throw new Error('Выберите пакет до 24 МБ или папку до 48 МБ и 2500 файлов.');
      state.demo = demo;
      await rpc('begin', { format });
      try {
        const chunk = 128 * 1024;
        for (const file of files) {
          const path = format === 'archive' ? 'package' : file.webkitRelativePath || file.name;
          if (
            !path ||
            path.split('/').some((part) => part.startsWith('.') || part === 'node_modules') ||
            /\.(pem|p12|key|pfx|jks|keystore)$/i.test(path)
          )
            throw new Error('Выберите только папку расширения без скрытых файлов, зависимостей и ключей.');
          for (let offset = 0; offset < file.size || offset === 0; offset += chunk) {
            if (!active()) throw new Error('Выбор расширения отменён.');
            const part = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
            let raw = '';
            for (let i = 0; i < part.length; i += 8192)
              raw += String.fromCharCode(...part.subarray(i, i + 8192));
            await rpc('part', { path, offset, data: btoa(raw) });
          }
        }
        const preview = await rpc('inspect');
        if (!active() || !safeId(preview?.id)) {
          await rpc('cancel');
          return;
        }
        validate(preview);
        state.preview = preview;
      } catch (err) {
        if (err.name !== 'AbortError') discard();
        throw err;
      }
    });
  }
  document.addEventListener('change', (e) => {
    if (!active() || !['ext-package', 'ext-folder'].includes(e.target.id)) return;
    const files = Array.from(e.target.files);
    e.target.value = '';
    installFiles(e.target.id === 'ext-folder' ? 'folder' : 'archive', files);
  });

  function command(name, raw) {
    if (name === 'extensions') {
      if (privateMode()) {
        api.toast('Расширения выключены в приватных вкладках');
        return true;
      }
      if (state.preview?.webStore || store.checking()) store.showDetails();
      api.showPanel('extensions');
      if (!state.preview) task('Загружаем расширения…', () => load());
      return true;
    }
    if (!/^ext[A-Z]/.test(name)) return false;
    const id = raw?.split(':')[1] || '';
    if (name.startsWith('extStore')) {
      store.command(name, id);
      return true;
    }
    if (privateMode() || state.busy) return true;
    const item = state.entries.find((row) => row.id === id);
    if (!active() && name !== 'extOpen') return true;
    if (name === 'extFile' || name === 'extFolder') {
      $(name === 'extFolder' ? '#ext-folder' : '#ext-package')?.click();
    } else if (name === 'extSample') {
      installFiles(
        'folder',
        [new File([JSON.stringify(example)], 'manifest.json'), new File([css], 'article.css')],
        true
      );
    } else if (name === 'extCancel') {
      if (state.preview?.webStore) store.cancel();
      else {
        state.preview = null;
        discard();
      }
      render();
    } else if (name === 'extConfirm' && id === state.preview?.id) {
      install(id);
    } else if (name === 'extRefresh') {
      task('Обновляем список…', () => load());
    } else if (name === 'extKeep') {
      state.remove = '';
      render();
    } else if (item) {
      if (name === 'extRemove') {
        state.remove = id;
        render();
      } else if (name === 'extDelete' && state.remove === id) {
        task('Удаляем расширение…', async () => {
          await load(await rpc('remove', { id }));
          api.toast('Расширение удалено');
        });
      } else if (name === 'extToggle' && !item.missing) {
        task('Применяем изменения…', async () => {
          await load(await rpc('set', { id, enabled: !item.enabled }));
          api.toast('Перезагрузите открытые страницы, чтобы применить изменения');
        });
      } else if (name === 'extPin' && item.enabled && item.info.popup) {
        state.pins = state.pins.includes(id)
          ? state.pins.filter((p) => p !== id)
          : [id, ...state.pins].slice(0, 3);
        try {
          localStorage.setItem(key, JSON.stringify(state.pins));
        } catch {
          api.toast('Не удалось запомнить закреплённые расширения');
        }
        render();
      } else if ((name === 'extOpen' || name === 'extOptions') && item.enabled) {
        task('Открываем…', async () => {
          await rpc('open', { id, options: name === 'extOptions' });
        });
      }
    }
    return true;
  }
  function init(msg) {
    state.isolated = msg.isolatedScripts !== false;
    try {
      state.pins = JSON.parse(localStorage.getItem(key) || '[]')
        .filter(safeId)
        .slice(0, 3);
    } catch {}
    if (state.pins.length && s.windows && !privateMode()) task('Загружаем расширения…', () => load());
  }
  function sync() {
    if (!active() && store.inDrawer() && (state.preview?.webStore || store.checking())) store.cancel();
    store.sync();
  }
  $('#drawer').addEventListener('close', () => {
    state.remove = '';
    if (active()) return;
    if (store.inDrawer()) store.cancel();
    if (state.preview && !state.preview.webStore && !state.busy) {
      state.preview = null;
      discard();
    }
  });
  return { handle, command, init, sync };
}
