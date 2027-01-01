import { $, btn, clock, esc, icon } from './kit.js';
import { createPicker } from './device-picker.js';
import {
  space,
  transientPage,
  privateMode,
  current,
  state as s,
  realPage,
  internal,
  rememberQuery,
  searchTerm,
} from './model.js';
import { limits, visitStamp } from './transfer.js';
import { recallResults } from './recall.js';

const slot = 'vela.inbox.v1';
const keys = {
  tabs: ['Вкладки', 'Добавлять ссылки в список на втором устройстве'],
  bookmarks: ['Закладки', 'Переносить новые и уже сохранённые'],
  history: ['История', 'Переносить адреса, заголовки и время посещений, включая поисковые запросы'],
  logins: ['Пароли', 'Когда оба хранилища разблокированы'],
  cards: ['Карты', 'Номер и срок действия, без CVC и PIN'],
  api: ['Ключ ИИ', 'Сохранённое подключение по HTTPS. Без переписки и подписки'],
};
const empty = () => Object.fromEntries(Object.keys(keys).map((k) => [k, false]));
let status = { stage: 'off' },
  box = { links: [], pending: [] },
  sub = '',
  picker,
  approve = '',
  draft = '';
const openPanel = () => !!$('#drawer[open][data-page="devices"]') && !privateMode();
const card = (sym, title, body) =>
  '<div class="device-hero">' +
  icon(sym, 23) +
  '<span><strong>' +
  esc(title) +
  '</strong><small>' +
  esc(body) +
  '</small></span></div>';
const button = (act, name, symbol = '', style = 'primary') =>
  '<button class="' +
  style +
  '" data-do="' +
  act +
  '">' +
  (symbol ? icon(symbol, 16) : '') +
  esc(name) +
  '</button>';
const row = (act, sym, title, help = '') =>
  '<button class="option" data-do="' +
  act +
  '">' +
  icon(sym, 18) +
  '<span>' +
  esc(title) +
  (help ? '<small>' + esc(help) + '</small>' : '') +
  '</span>' +
  icon('ChevronRight', 15) +
  '</button>';
const note = (t) => '<p class="notice">' + esc(t) + '</p>';
const shareablePage = (p) => {
  if (!p || internal(p) || transientPage(p) || !p.url || p.url.length > 4096) return false;
  try {
    const item = realPage(p.url, p.title);
    if (!item) return false;
    const u = new URL(item.url),
      host = u.hostname.replace(/\.+$/, '');
    if (
      !host.includes('.') ||
      /^[\d.]+$/.test(host) ||
      host.includes(':') ||
      /\.(?:local|internal|localhost|lan|arpa|home|invalid|onion)$/.test(host) ||
      ['translate.google.com', 'auth.openai.com'].includes(host) ||
      /\/(?:reset-password|oauth|authorize|callback|signin|password-reset|checkout)(?:\/|$)/i.test(u.pathname)
    )
      return false;
    for (const k of u.searchParams.keys())
      if (
        /pass|auth|key|token|secret|session|signature|ticket|credential|jwt|payment|^(?:code|state|sig|sid|invite)$/i.test(
          k
        )
      )
        return false;
    return item;
  } catch {
    return false;
  }
};
const allowed = (p) => !!shareablePage(p);
const eligible = (t) => t && !t.priv && !t.temporary && !t.error && !t.empty && allowed(current(t));
function page(p, category, stamp = 0) {
  const url = new URL(p.url);
  url.hash = '';
  return { category, url: url.href, title: String(p.title || url.host).slice(0, 210), stamp };
}
function qr() {
  const n = status.width;
  if (!Number.isInteger(n) || n < 21 || n > 120 || status.pixels?.length !== n * n) return '';
  let d = '';
  for (let i = 0; i < n * n; i++)
    if (status.pixels[i] === '1') d += 'M' + (i % n) + ' ' + Math.floor(i / n) + 'h1v1h-1Z';
  return (
    '<svg class="device-qr" role="img" aria-label="QR-код для второго устройства" viewBox="-4 -4 ' +
    (n + 8) +
    ' ' +
    (n + 8) +
    '" shape-rendering="crispEdges"><path d="' +
    d +
    '" fill="#10111a"/></svg>'
  );
}
function initial() {
  if (sub === 'join')
    return (
      card(
        'QrCode',
        'Код с другого устройства',
        s.android
          ? 'Сфотографируйте QR-код на компьютере или вставьте приглашение. Снимок обрабатывается на телефоне.'
          : 'Вставьте код из Vela на другом устройстве.'
      ) +
      (s.android
        ? button('deviceCamera', 'Снять QR-код', 'QrCode', 'second') +
          button('deviceImage', 'Выбрать фото с кодом', 'Upload', 'second')
        : '') +
      '<textarea class="device-code" id="device-ticket" autocorrect="off" autocapitalize="none" spellcheck="false" maxlength="110" aria-label="Код приглашения" placeholder="VELA1-…">' +
      esc(draft) +
      '</textarea>' +
      button('deviceJoin', 'Подключиться', 'Link2') +
      button('deviceBack', 'Назад', '', 'second')
    );
  return (
    card('MonitorSmartphone', 'Ваши устройства', 'Свяжите компьютер и телефон без аккаунта.') +
    note(
      'Откройте Vela на обоих устройствах. Создайте приглашение на одном, введите его на другом и сверьте цифры. Ничего не передаётся автоматически до выбора категорий.'
    ) +
    button('deviceInvite', 'Создать приглашение', 'QrCode') +
    button('deviceCode', 'У меня есть код', 'Link2', 'second') +
    '<hr>' +
    note(
      'Закрытая связь между устройствами. Службы iroh помогают найти второе устройство и могут передавать зашифрованные пакеты. Они видят сетевые адреса и публичные идентификаторы. При отключении пары идентификатор удаляется из Vela.'
    ) +
    note(
      'Обмен работает, когда оба браузера открыты в обычном режиме. На Android оставьте Vela на экране. Приватные вкладки, файлы cookie, мастер-пароли и сессии входа остаются на устройстве.'
    )
  );
}
function connected() {
  const online = status.stage === 'online',
    opts = status.options || empty();
  if (sub === 'forget')
    return (
      card(
        'Unlink',
        'Забыть устройство?',
        'Обмен прекратится. Уже сохранённые на устройствах записи останутся. Список полученных ссылок и очередь на этом устройстве будут очищены.'
      ) +
      button('deviceForget', 'Отключить связь') +
      button('deviceBack', 'Отмена', '', 'second')
    );
  if (sub === 'confirm')
    return (
      card('LockKeyhole', keys[approve][0], keys[approve][1]) +
      note(
        'Разрешить автоматический обмен с Vela · ' +
          status.name +
          '? Обе стороны получат в том числе ранее сохранённые данные. Убедитесь, что второе устройство принадлежит вам.'
      ) +
      (approve === 'api'
        ? note(
            'Ключ позволяет использовать платные модели за счёт владельца. Подключение с другим ключом не заменяется.'
          )
        : '') +
      note(
        'Вы сможете отключить обмен в любой момент. Для удаления уже переданных копий откройте второе устройство.'
      ) +
      button('deviceAllow', 'Разрешить обмен', 'Check') +
      button('deviceBack', 'Отмена', '', 'second')
    );
  if (sub === 'pick' && picker)
    return (
      card('ArrowUpRight', 'Отправить ссылки', 'На втором устройстве они откроются только по нажатию.') +
      picker.panel()
    );
  if (sub === 'inbox')
    return (
      card('Smartphone', 'С другого устройства', 'Вкладки открываются только по нажатию.') +
      box.links
        .map(
          (p, i) =>
            '<div class="listing">' +
            row('deviceLink:' + i, 'ArrowUpRight', p.title, new URL(p.url).host) +
            btn('deviceDrop:' + i, 'X', 'Убрать ссылку') +
            '</div>'
        )
        .join('') +
      (!box.links.length ? note('Здесь будут полученные ссылки.') : '') +
      button('deviceBack', 'Назад', '', 'second')
    );
  const info =
    (online ? (status.synced ? 'Обмен завершён' : 'Синхронизация…') : 'Ждём второе устройство') +
    (online ? ' · ' + (status.sent || 0) + ' ↑  ' + (status.added || 0) + ' ↓' : '');
  return (
    card(status.name === 'Android' ? 'Smartphone' : 'Laptop', 'Vela · ' + status.name, info) +
    (status.conflicts
      ? note(
          'Различающихся записей · ' +
            status.conflicts +
            '. Существующие значения сохранены на каждом устройстве.'
        )
      : '') +
    (status.failed
      ? note('Часть записей не перенесена. Проверьте свободное место и разблокировку на обоих устройствах.')
      : '') +
    row('deviceInbox', 'ArrowDownToLine', 'С другого устройства', 'Ссылок · ' + box.links.length) +
    row(
      'devicePick',
      'ArrowUpRight',
      'Отправить вкладки и закладки',
      box.pending.length ? 'В очереди · ' + box.pending.length : 'Выбрать вручную'
    ) +
    '<hr><h3>Автоматически</h3>' +
    note(
      'Включите нужные категории на обоих устройствах. При удалении записи на одном устройстве копия на другом останется.'
    ) +
    Object.entries(keys)
      .filter(([k]) => k !== 'api' || s.android || s.windows)
      .map(([k, [name, help]]) => {
        const on = opts[k];
        const hint =
          on && online && !status.common?.[k]
            ? status.locked && ['logins', 'cards'].includes(k)
              ? 'Разблокируйте хранилище'
              : 'Ожидает разрешения или разблокировки на другом устройстве'
            : help;
        return (
          '<label class="option toggle"><span>' +
          name +
          '<small>' +
          esc(hint) +
          '</small></span><input role="switch" type="checkbox" data-device-opt="' +
          k +
          '" ' +
          (on ? 'checked' : '') +
          '></label>'
        );
      })
      .join('') +
    (status.locked
      ? row('passwords', 'LockKeyhole', 'Пароли и карты', 'Разблокируйте хранилище через список записей')
      : '') +
    '<hr>' +
    button('deviceRefresh', 'Обновить сейчас', 'RefreshCw', 'second') +
    row('deviceUnlink', 'Unlink', 'Забыть устройство')
  );
}
export function devicesPanel() {
  if (privateMode()) return note('Обмен приостановлен в приватном режиме.');
  switch (status.stage) {
    case 'invite':
      return (
        card(
          'QrCode',
          'Сканируйте на телефоне',
          'Приглашение действует 3 минуты. Не пересылайте посторонним.'
        ) +
        qr() +
        '<textarea class="device-code" aria-label="Код приглашения" id="invite-code" readonly>' +
        esc(status.code) +
        '</textarea>' +
        button('deviceCopy', 'Скопировать код', 'Copy') +
        button('deviceCancel', 'Отменить', '', 'second')
      );
    case 'confirm':
    case 'confirming':
      return (
        card('ShieldCheck', 'Сверьте код', 'Vela · ' + status.name) +
        '<div class="device-digits">' +
        esc(status.code.slice(0, 3)) +
        ' ' +
        esc(status.code.slice(3)) +
        '</div>' +
        note('Подтвердите только если эти шесть цифр совпадают на обоих устройствах.') +
        (status.stage === 'confirm'
          ? button('deviceConfirm', 'Цифры совпадают', 'Check')
          : note('Ждём подтверждения на втором устройстве…')) +
        button('deviceCancel', 'Отменить', '', 'second')
      );
    case 'starting':
      return (
        card('RefreshCw', 'Подключение…', 'Держите Vela открытой на обоих устройствах.') +
        (!status.paired ? button('deviceCancel', 'Отменить', '', 'second') : '')
      );
    case 'online':
    case 'offline':
      return connected();
    case 'error':
      return (
        card('WifiOff', 'Обмен приостановлен', status.message) +
        (status.paired
          ? sub === 'forget'
            ? connected()
            : button('deviceRefresh', 'Повторить') + row('deviceUnlink', 'Unlink', 'Забыть устройство')
          : initial())
      );
    default:
      return initial();
  }
}

let previous = new WeakMap();
function snapshot(options, incremental, send) {
  if (!incremental) previous = new WeakMap();
  function update(p, category, stamp = 0) {
    if (!p) return;
    // Keep the original URL reference instead of copying every address on each edit.
    let sent = previous.get(p);
    if (!sent || sent.url !== p.url) {
      sent = { url: p.url };
      previous.set(p, sent);
    }
    if (sent[category] === stamp) return;
    sent[category] = stamp;
    if (allowed(p)) push(page(p, category, stamp));
  }
  let part = [],
    size = 0;
  function push(p) {
    const length = JSON.stringify(p).length * 3;
    if (length + size > 240000 || part.length >= 128) {
      send(part, false);
      part = [];
      size = 0;
    }
    size += length;
    part.push(p);
  }
  for (const p of box.pending) if (allowed(p)) push(p);
  if (options.tabs)
    for (const sp of s.spaces)
      for (const t of sp.tabs) if (!t.priv && !t.temporary && !t.empty && !t.error) update(current(t), 'tab');
  if (options.bookmarks)
    for (let i = 0; i < Math.min(s.bookmarks.length, limits.bookmarks); i++)
      update(s.bookmarks[i], 'bookmark');
  if (options.history)
    for (let i = 0; i < Math.min(s.history.length, limits.history); i++)
      update(s.history[i], 'visit', s.history[i].visited || 0);
  send(part, true);
}
function storeBox() {
  if (box.links.length || box.pending.length) localStorage.setItem(slot, JSON.stringify(box));
  else localStorage.removeItem(slot);
}
function loadBox() {
  try {
    const raw = JSON.parse(localStorage.getItem(slot));
    if (!raw) return;
    box.links = raw.links.filter(allowed).slice(0, 128);
    box.pending = raw.pending
      .filter((p) => allowed(p) && ['link', 'star'].includes(p.category) && Number.isSafeInteger(p.stamp))
      .slice(-128);
  } catch {}
}
function apply(pages, saveProfile) {
  const next = { bookmarks: s.bookmarks, history: s.history, links: box.links },
    queries = [];
  let added = 0;
  let bookmarks, visits, known;
  for (const p of pages) {
    const item = shareablePage(p);
    if (!item) throw Error();
    if (['star', 'bookmark'].includes(p.category)) {
      bookmarks ??= new Set(next.bookmarks.map((p) => p.url));
      if (bookmarks.has(item.url)) continue;
      bookmarks.add(item.url);
      if (next.bookmarks.length >= limits.bookmarks) throw Error();
      if (next.bookmarks === s.bookmarks) next.bookmarks = s.bookmarks.slice();
      next.bookmarks.push(item);
    } else if (p.category === 'visit') {
      const visited = visitStamp(p.stamp);
      visits ??= new Set(next.history.map((p) => (p.visited || 0) + '|' + p.url));
      const id = visited + '|' + item.url;
      if (!visited) known ??= new Set(next.history.map((p) => p.url));
      if (visits.has(id) || (!visited && known.has(item.url))) continue;
      visits.add(id);
      known?.add(item.url);
      if (visited) {
        item.visited = visited;
        item.time = clock(new Date(visited));
      }
      if (next.history === s.history) next.history = s.history.slice();
      next.history.push(item);
      if (s.queries.length < 100) queries.push(searchTerm(item.url));
    } else if (['link', 'tab'].includes(p.category)) {
      next.links = next.links.filter((a) => a.url !== item.url);
      next.links.unshift(item);
    } else throw Error();
    added++;
  }
  if (added) {
    const prev = { bookmarks: s.bookmarks, history: s.history, queries: s.queries.slice() },
      links = box.links;
    let wroteInbox = false;
    try {
      if (next.history !== prev.history) {
        s.history = next.history.sort((a, b) => (b.visited || 0) - (a.visited || 0)).slice(0, limits.history);
        for (const q of queries) rememberQuery(q, true);
      }
      s.bookmarks = next.bookmarks;
      if (next.links !== links) {
        box.links = next.links.slice(0, 128);
        storeBox();
        wroteInbox = true;
      }
      if (s.bookmarks !== prev.bookmarks || s.history !== prev.history) saveProfile();
    } catch (err) {
      Object.assign(s, prev);
      box.links = links;
      // A mixed batch may have saved the inbox before the profile hit its quota.
      // Put the previous inbox back so a restart and a retry see the same state.
      if (wroteInbox) storeBox();
      throw err;
    }
  }
  return added;
}
export function createDevices({ api, send, saveProfile, open, syncBookmark }) {
  const tell = (op, args = {}) => send('devices', { request: { op, ...args } });
  // Android reports validated network changes directly to the native worker.
  window.addEventListener('online', () => {
    if (!s.android && !privateMode() && !s.protectedWindow && status.paired && status.stage === 'offline')
      tell('networkReady');
  });
  const refresh = () => {
    if (openPanel()) api.refreshPanel();
  };
  const show = (next = '') => {
    sub = next;
    refresh();
  };
  const clear = () => {
    previous = new WeakMap();
    picker = null;
    box = { links: [], pending: [] };
    try {
      storeBox();
    } catch {}
  };
  const saveOptions = (k, on) => {
    status.options = { ...empty(), ...status.options, [k]: on };
    tell('settings', { options: status.options });
    show();
  };
  document.addEventListener('change', (e) => {
    if (e.target.dataset.deviceItem != null && sub === 'pick' && openPanel()) return picker?.mark(e.target);
    const key = e.target.dataset.deviceOpt;
    if (!openPanel() || !Object.hasOwn(keys, key)) return;
    if (e.target.checked && ['logins', 'cards', 'api', 'history'].includes(key)) {
      approve = key;
      show('confirm');
      return;
    }
    saveOptions(key, e.target.checked);
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'device-ticket') draft = e.target.value.trim();
    if (e.target.id === 'device-filter' && sub === 'pick' && openPanel()) picker?.update(0, e.target.value);
  });
  const pairing = () =>
    !status.paired && ['invite', 'confirm', 'confirming', 'starting'].includes(status.stage);
  new MutationObserver(() => {
    if (openPanel()) return;
    picker = null;
    draft = '';
    approve = '';
    sub = '';
    if (pairing()) tell('cancel');
  }).observe($('#drawer'), { attributes: true, attributeFilter: ['open', 'data-page'] });
  function command(name, i) {
    if (privateMode() || s.protectedWindow) return false;
    switch (name) {
      case 'devices':
        sub = '';
        api.showPanel('devices');
        tell('status');
        break;
      case 'deviceInvite':
        tell('invite');
        break;
      case 'deviceCode':
        show('join');
        if (!s.android) $('#device-ticket')?.focus();
        break;
      case 'deviceCamera':
      case 'deviceImage':
        if (s.android && sub === 'join') send('scanPair', { gallery: name === 'deviceImage' });
        break;
      case 'deviceJoin':
        if (!/^VELA1-[A-Za-z0-9_-]{64,72}$/.test(draft)) {
          api.toast('Проверьте код приглашения');
          break;
        }
        tell('join', { code: draft });
        sub = '';
        draft = '';
        break;
      case 'deviceCopy': {
        const el = $('#invite-code');
        if (!el) break;
        el.focus();
        el.select();
        try {
          if (document.execCommand('copy')) {
            api.toast('Код скопирован');
            break;
          }
        } catch {}
        if (navigator.clipboard?.writeText)
          navigator.clipboard.writeText(el.value).then(
            () => api.toast('Код скопирован'),
            () => api.toast('Скопируйте выделенный код')
          );
        else api.toast('Скопируйте выделенный код');
        break;
      }
      case 'deviceConfirm':
        if (status.stage === 'confirm') tell('confirm', { code: Number(status.code) });
        break;
      case 'deviceCancel':
        tell('cancel');
        break;
      case 'deviceRefresh':
        tell('refresh');
        break;
      case 'deviceUnlink':
        show('forget');
        break;
      case 'deviceForget':
        sub = '';
        tell('forget');
        break;
      case 'deviceAllow':
        if (approve) saveOptions(approve, true);
        approve = '';
        break;
      case 'deviceBack':
        approve = '';
        picker = null;
        show();
        break;
      case 'deviceInbox':
        show('inbox');
        break;
      case 'deviceLink':
        if (box.links[i]) open(box.links[i].url);
        break;
      case 'deviceDrop':
        if (box.links[i]) {
          box.links.splice(i, 1);
          try {
            storeBox();
          } catch {}
          refresh();
        }
        break;
      case 'devicePick':
        picker = createPicker([
          ...space()
            .tabs.filter(eligible)
            .map((t) => ({ category: 'link', p: { ...current(t) } })),
          ...s.bookmarks.filter(allowed).map((p) => ({ category: 'star', p })),
        ]);
        show('pick');
        $('.drawbody', $('#drawer')).scrollTop = 0;
        break;
      case 'deviceReview':
        if (sub === 'pick') picker?.review();
        break;
      case 'devicePage':
        if (sub === 'pick') picker?.update(i);
        break;
      case 'deviceSend': {
        if (sub !== 'pick' || !picker) break;
        const items = picker.items();
        if (!items.length) return api.toast('Отметьте ссылки для отправки'), true;
        if (box.pending.length + items.length > 128)
          return api.toast('В очереди помещается до 128 ссылок'), true;
        const n = box.pending.length,
          at = Date.now() * 1000;
        for (const { p, category } of items)
          if (allowed(p)) box.pending.push(page(p, category, at + box.pending.length));
        try {
          storeBox();
          tell('refresh');
          picker = null;
          show();
          api.toast('Ссылки добавлены в очередь');
        } catch {
          box.pending.length = n;
          api.toast('Не удалось сохранить очередь');
        }
        break;
      }
      default:
        return false;
    }
    return true;
  }
  function handle(msg) {
    if (!msg?.kind?.startsWith('device')) return false;
    if (privateMode() || s.protectedWindow) return true;
    switch (msg.kind) {
      case 'deviceScan':
        if (sub === 'join' && openPanel()) {
          if (msg.code) {
            draft = msg.code;
            refresh();
            api.toast('Код прочитан. Нажмите «Подключиться».');
          } else api.toast('Не удалось прочитать QR-код. Попробуйте другое фото или вставьте код.');
        }
        break;
      case 'devices': {
        const was = status;
        status = msg;
        if (msg.forgot) clear();
        if (msg.stage !== was.stage && (!msg.paired || !was.paired)) sub = '';
        if (msg.paired && !was.paired && msg.stage === 'online') api.toast('Устройства связаны');
        if (sub !== 'pick') refresh();
        break;
      }
      case 'deviceCollect':
        snapshot(msg.options, msg.incremental, (pages, last) =>
          tell('pages', { call: msg.call, pages, last })
        );
        break;
      case 'deviceApply': {
        let added = 0,
          ok = false;
        try {
          added = apply(msg.pages, saveProfile);
          ok = true;
        } catch {}
        tell('stored', { call: msg.call, added, ok });
        if (added) {
          const bookmarks = msg.pages.some((p) => p.category === 'bookmark' || p.category === 'star');
          const history = msg.pages.some((p) => p.category === 'visit');
          const results = $('#drawer[open] #recall-results');
          if (results && (bookmarks || history)) results.innerHTML = recallResults(s.recall || '');
          if (bookmarks) syncBookmark();
          if (msg.pages.some((p) => p.category === 'link'))
            api.toast('С другого устройства получены ссылки', 'devices', 'Показать');
          const panel = $('#drawer[open]')?.dataset.page;
          if (
            (panel === 'devices' && sub !== 'pick') ||
            (panel === 'history' && history) ||
            (panel === 'bookmarks' && bookmarks)
          )
            api.refreshPanel();
        }
        break;
      }
      case 'deviceDelivered':
        box.pending = box.pending.filter((p) => !msg.ids.includes(p.stamp));
        try {
          storeBox();
        } catch {}
        if (sub !== 'pick') refresh();
        break;
    }
    return true;
  }
  return {
    handle,
    command,
    init() {
      loadBox();
      tell('status');
    },
    changed() {
      const opt = status.common;
      if (!privateMode() && status.stage === 'online' && (opt?.tabs || opt?.history || opt?.bookmarks))
        tell('changed');
    },
  };
}
