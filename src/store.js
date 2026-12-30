// Only the trusted Vela shell owns this strip. The store page never sends
// commands, supplies a download URL or learns which extensions are installed.
import { $, esc, icon } from './kit.js';
import { active, current, privateMode, state as s } from './model.js';

const home = 'https://chromewebstore.google.com/';
const preference = 'vela-store-quick.v1';
let quick = true;
try {
  quick = localStorage.getItem(preference) !== 'off';
} catch {}

export function storefront() {
  return `<div class="extension-storefront">
    <div class="extension-caption">${icon('Puzzle', 18)} Chrome Web Store</div>
    <label class="extension-find">
      ${icon('Search', 16)}
      <input id="ext-search" type="search" autocomplete="off" autocapitalize="off" spellcheck="false"
        maxlength="4096" placeholder="Название или ссылка" aria-label="Название или ссылка на расширение" enterkeyhint="search">
    </label>
    <button class="primary" data-do="extStore"><span>Открыть Chrome Web Store</span> ${icon('ArrowUpRight', 16)}</button>
    <label class="extension-quick">
      <input type="checkbox" id="ext-quick" ${quick ? 'checked' : ''}>
      <span>Установка в один клик<small>При переходе из каталога Vela заранее загрузит пакет до 24 МБ и покажет запрошенные права.</small></span>
    </label>
  </div>`;
}

function storeListing(text) {
  if (!text || !/^https:\/\/chrome/i.test(text) || text.length > 4096 || /[\\\u0000-\u001f\u007f]/.test(text))
    return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const prefix =
    url.origin === 'https://chromewebstore.google.com'
      ? '/detail/'
      : url.origin === 'https://chrome.google.com'
        ? '/webstore/detail/'
        : null;
  if (!prefix || !url.pathname.startsWith(prefix)) return null;
  const match = /^(?:([^/]+)\/)?([a-p]{32})\/?$/.exec(url.pathname.slice(prefix.length));
  if (!match || /%2f/i.test(match[1] || '')) return null;
  return { id: match[2], url: url.origin + url.pathname };
}

function destination(query) {
  if (!query) return home;
  const item = storeListing(query);
  if (item) return item.url;
  if (query.length > 120 || /[\\/?#]|^[a-z][a-z\d+.-]*:|^\.+$/i.test(query)) return null;
  return home + 'search/' + encodeURIComponent(query);
}

function listing() {
  const tab = active();
  if (!tab?.live || !tab.idx || tab.priv || tab.error || tab.pending || tab.loading) return null;
  return storeListing(current(tab).url);
}

function access(info, descriptions) {
  const all = info.sites.some((site) => site === '<all_urls>' || site === '*://*/*');
  const names = (items) =>
    items.map((p) => (Object.hasOwn(descriptions, p) ? descriptions[p] : p)).join(', ');
  const groups = [];
  if (info.sites.length) {
    const sites = all ? 'все сайты' : info.sites.join(', ');
    const kind = info.javascript
      ? 'Чтение и изменение данных, включая формы'
      : s.windows
        ? 'Доступ к сайтам'
        : 'Изменение оформления';
    groups.push(kind + ' — ' + sites);
  }
  if (info.permissions.length) groups.push(names(info.permissions));
  if (info.optional.length) groups.push('Дополнительно — ' + names(info.optional));
  if (info.background) groups.push('Фоновый процесс');
  if (!groups.length) groups.push('Нет заявленных прав на сайты или API');
  return groups.map(esc).join(' · ');
}

export function createStore({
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
}) {
  const offer = document.createElement('section');
  offer.id = 'store-offer';
  offer.hidden = true;
  offer.setAttribute('aria-label', 'Chrome Web Store');
  $('#frame').append(offer);
  // Quick checks start only in store tabs opened from the manager or after
  // browsing the store catalog. External detail links use manual review.
  let sessions = new WeakSet();
  let page = null,
    timer,
    last = '';
  const installed = () => page && state.entries.find((r) => r.info.id === page.id || r.id === page.id);
  const matches = (p) => p && page === p && p.tab === active() && listing()?.url === p.url;
  const available = () =>
    !document.hidden &&
    !s.mobile &&
    !document.body.matches('.customizing,.form-visible,.android.ai-open') &&
    !$('#drawer[open],#modal[open],#wallet[open],#suggestions');

  function cancel() {
    clearTimeout(timer);
    if (!page) return;
    page.tried = true;
    page.queued = false;
    if (page.fetching || state.preview?.webStore) {
      page.fetching = false;
      state.preview = null;
      discard();
    }
    page.manual = false;
    if ($('#drawer[open][data-page="extensions"]')) api.refreshPanel();
    schedule();
  }

  function check(p, manual) {
    if (state.busy || state.preview || !matches(p) || installed()) return;
    clearTimeout(timer);
    p.tried = true;
    p.queued = false;
    p.manual = manual;
    p.fetching = true;
    state.checkingStore = true;
    p.error = '';
    p.armed = false;
    if (manual) api.showPanel('extensions');
    task('Проверяем пакет из Chrome Web Store…', async () => {
      const major = Number(/Chrome\/(\d{2,3})\./.exec(navigator.userAgent)?.[1] || 0);
      try {
        const info = await rpc('store', { id: p.id, major });
        if (!p.fetching || !matches(p) || (manual && !$('#drawer[open][data-page="extensions"]'))) {
          discard();
          return;
        }
        if (!info?.webStore || !info.authorship || info.id !== p.id) {
          throw new Error('Пакет не соответствует странице расширения.');
        }
        validate(info);
        state.demo = false;
        state.preview = info;
      } catch (e) {
        if (e.name === 'AbortError' || !p.fetching || page !== p) return;
        discard();
        p.error = e.message || 'Не удалось проверить пакет.';
        p.retryable = !!e.retryable;
        if (manual) throw e;
      } finally {
        state.checkingStore = false;
        p.fetching = false;
      }
    });
  }

  function paint(p, row) {
    const info = state.preview?.webStore && state.preview.id === p.id ? state.preview : null;
    const mode = row
      ? row.missing
        ? 'missing'
        : row.enabled
          ? 'installed'
          : 'disabled'
      : p.fetching || p.queued
        ? 'checking'
        : info
          ? 'preview'
          : p.error
            ? 'error'
            : 'idle';
    const key = [p.tab.uid, p.id, mode, p.error, state.busy, state.isolated].join('|');
    if (key !== last) {
      last = key;
      const button = (action, text, primary = true) =>
        `<button class="${primary ? 'primary' : 'second'}" data-do="${action}" ${state.busy && action !== 'extStoreStop' ? 'disabled' : ''}>${text}</button>`;
      let mark = icon('Puzzle', 18),
        title = 'Chrome Web Store',
        note = '',
        control = '';
      if (row) {
        title = row.missing ? 'Недоступно' : row.enabled ? 'Установлено' : 'Выключено';
        if (row.enabled) mark = icon('CircleCheck', 19);
        control = button('extensions', 'Управлять', false);
      } else if (p.fetching || p.queued) {
        mark = '<span class="load-ring"></span>';
        title = 'Проверяем пакет…';
        control = button('extStoreStop', 'Отмена', false);
      } else if (info) {
        title = esc(info.name);
        mark = icon('ShieldCheck', 20);
        note = `<div class="store-grants" tabindex="0">${access(info, descriptions)}</div>`;
        control = button('extStoreAdd:' + p.id, 'Установить в Vela');
      } else if (p.error) {
        title = 'Установка недоступна';
        mark = icon('Info', 18);
        note = `<div class="store-grants" role="alert">${esc(p.error)}</div>`;
        control = p.retryable
          ? button('extStoreReview:' + p.id, 'Повторить', false)
          : button('extStoreHide', 'Скрыть', false);
      } else {
        control = button('extStoreReview:' + p.id, 'Установить в Vela');
      }
      if (info && !state.isolated && info.javascript) {
        // On older Android WebViews the shared-world warning needs explicit review.
        control = button('extStoreMore', 'Проверить доступ');
      }
      offer.innerHTML = `<div class="store-strip">
        <div class="store-title" role="status">${mark}<bdi>${title}</bdi></div>
        ${control}
        ${note ? `<div class="store-line">${note}${info ? `<button data-do="extStoreMore" class="store-more">Подробнее</button>` : ''}</div>` : ''}
      </div>`;
    }
    // Do not turn an in-flight tap on Cancel into an install when the
    // verified permission summary replaces the progress strip.
    const add = $('[data-do^="extStoreAdd:"]', offer);
    if (add && !p.armed) {
      add.disabled = true;
      if (!p.arming && available()) {
        p.arming = true;
        setTimeout(() => {
          p.arming = false;
          if (!matches(p) || state.preview !== info || !available()) return;
          p.armed = true;
          const ready = $('[data-do^="extStoreAdd:"]', offer);
          if (ready) ready.disabled = state.busy;
        }, 420);
      }
    }
    const height = offer.offsetHeight + 'px';
    if (document.body.style.getPropertyValue('--store-height') !== height)
      document.body.style.setProperty('--store-height', height);
  }

  function sync() {
    const tab = active(),
      link = listing();
    if (
      quick &&
      !link &&
      !tab.priv &&
      tab.live &&
      tab.idx &&
      !tab.loading &&
      !tab.pending &&
      !tab.error &&
      available() &&
      /^https:\/\/chromewebstore\.google\.com\/(?:[?#]|$|(?:search|category|collection|discover)(?:[/?#]|$))/.test(
        current().url
      )
    ) {
      sessions.add(tab);
    }
    if (
      sessions.has(tab) &&
      !tab.loading &&
      !tab.pending &&
      !/^https:\/\/(?:chromewebstore\.google\.com\/|chrome\.google\.com\/webstore|consent\.google\.com\/)/.test(
        current().url
      )
    )
      sessions.delete(tab);
    if (page && (page.tab !== tab || link?.url !== page.url)) {
      cancel();
      page = null;
      last = '';
      offer.replaceChildren();
    }
    if (link && !page) page = { ...link, tab, tried: false, manual: false, fetching: false, error: '' };
    const visible =
      !!page &&
      !page.hidden &&
      !s.mobile &&
      !document.body.matches('.customizing,.form-visible,.android.ai-open');
    if (offer.hidden === visible) offer.hidden = !visible;
    document.body.classList.toggle('store-visible', visible);
    if (!visible) return;
    if (!state.loaded && !page.listed && !state.busy && !state.preview) {
      page.listed = true;
      task('Загружаем расширения…', () => load());
    }
    const row = installed();
    if (!row && !state.busy && !state.preview && sessions.has(tab) && !page.tried && available()) {
      const p = page;
      p.tried = true;
      p.queued = true;
      timer = setTimeout(() => {
        p.queued = false;
        if (!matches(p)) return;
        if (available() && !state.busy && !state.preview && !installed()) check(p, false);
        else {
          p.tried = false;
          schedule();
        }
      }, 620);
    }
    paint(page, row);
  }

  function command(name, id) {
    if (privateMode()) return;
    if (name === 'extStore' && $('#drawer[open][data-page="extensions"]') && !state.busy && !state.preview) {
      const field = $('#ext-search');
      const target = destination(field?.value.trim() || '');
      if (!target) {
        field.setCustomValidity('Введите название расширения или ссылку на его страницу в Chrome Web Store.');
        field.reportValidity();
        return;
      }
      const uid = open(target);
      if (!uid) api.toast('Не удалось открыть магазин. Закройте несколько вкладок.');
      else if (quick && active().uid === uid) sessions.add(active());
      return;
    }
    if (!matches(page) || offer.hidden || installed()) return;
    if (name === 'extStoreStop') return cancel();
    if (name === 'extStoreHide' && page.error) {
      page.hidden = true;
      schedule();
      return;
    }
    if (state.busy) return;
    if (name === 'extStoreReview' && id === page.id) check(page, true);
    if (name === 'extStoreMore' && state.preview?.webStore) {
      page.manual = true;
      api.showPanel('extensions');
    }
    if (
      name === 'extStoreAdd' &&
      page.armed &&
      id === page.id &&
      available() &&
      state.preview?.webStore &&
      state.preview.id === id &&
      (state.isolated || !state.preview.javascript)
    ) {
      install(id);
    }
  }

  document.addEventListener('input', (e) => {
    if (e.target.id !== 'ext-search') return;
    e.target.setCustomValidity('');
    const text = e.target.value.trim();
    const label = $('[data-do="extStore"] span');
    if (label)
      label.textContent = !text
        ? 'Открыть Chrome Web Store'
        : storeListing(text)
          ? 'Открыть расширение'
          : 'Найти в Chrome Web Store';
  });
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.target.id !== 'ext-search' || e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) command('extStore', '');
    },
    true
  );
  document.addEventListener('change', (e) => {
    if (e.target.id !== 'ext-quick' || privateMode()) return;
    quick = e.target.checked;
    if (!quick) {
      sessions = new WeakSet();
      if (page) page.queued = false;
      clearTimeout(timer);
    }
    try {
      localStorage.setItem(preference, quick ? 'on' : 'off');
    } catch {}
  });
  document.addEventListener('visibilitychange', schedule);
  new ResizeObserver(schedule).observe(offer);
  return {
    sync,
    command,
    cancel,
    valid: () => matches(page) && state.preview?.id === page.id,
    inDrawer: () => page?.manual,
    showDetails: () => {
      if (page) page.manual = true;
    },
    checking: () => page?.fetching === true,
  };
}
