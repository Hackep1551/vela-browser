import { $, esc, icon } from './kit.js';
import { state as s, active, current, privateMode, realPage } from './model.js';
import { readPageFile, uploadCSV, planImport, applyImport } from './transfer.js';

const profileKey = 'vela-browser.v1';
const bundleLimit = 24 * 1024 * 1024;
const bundleIterations = 120000;

const button = (cmd, label, sym = '', cls = '', attrs = '') =>
  `<button type="button" class="w-btn ${cls}" data-wallet="${cmd}" ${attrs}>${sym ? icon(sym, 16) : ''}${esc(label)}</button>`;
const small = (cmd, label, sym) =>
  button(cmd, '', sym, 'w-icon', `aria-label="${esc(label)}" title="${esc(label)}"`);
const submit = (label) => `<button type="submit" class="w-btn w-primary">${esc(label)}</button>`;
const actions = (...items) => `<div class="w-actions">${items.join('')}</div>`;
const note = (text) => `<p class="w-note">${esc(text)}</p>`;
const field = (name, label, attrs, type = 'text') =>
  `<label class="w-field">${esc(label)}<input name="${name}" type="${type}" autocomplete="off" spellcheck="false" autocapitalize="off" ${attrs}></label>`;
const check = (name, label, attrs = '') =>
  `<label class="w-check"><input type="checkbox" name="${name}" ${attrs}><span>${esc(label)}</span></label>`;
const banner = (title, copy, symbol) =>
  `<div class="w-banner">${icon(symbol, 20)}<div><strong>${esc(title)}</strong>${note(copy)}</div></div>`;
const menu = (cmd, title, copy, symbol) =>
  `<button type="button" data-wallet="${cmd}" class="w-choice">${icon(symbol, 19)}<span>${esc(title)}<small>${esc(copy)}</small></span>${icon('ChevronRight', 16)}</button>`;
const stat = (title, value) => `<div class="w-stat">${esc(title)}<strong>${esc(value)}</strong></div>`;
const masterInput = (create = false) =>
  field(
    'master',
    create ? 'Придумайте мастер-пароль' : 'Мастер-пароль',
    'autofocus required maxlength="512" ' +
      (create ? 'minlength="10" placeholder="Не меньше 10 символов"' : ''),
    'password'
  );
const domain = (origin) => origin.replace(/^https:\/\//, '');
const cancelled = Symbol();

export function createWallet({ send, schedule, api, saveProfile }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'wallet';
  dialog.setAttribute('aria-labelledby', 'wallet-title');
  document.body.append(dialog);
  const strip = document.createElement('section');
  strip.id = 'form-offer';
  strip.hidden = true;
  strip.setAttribute('aria-label', 'Автозаполнение Vela');
  $('#frame').append(strip);
  let serial = 0,
    epoch = 0,
    busy = false,
    ready = false,
    testing = false,
    manager = null,
    offer = null,
    state = {},
    revealedTimer,
    csvPending = false,
    committing = false,
    onAction,
    onSubmit,
    onFile,
    onBundleFile;
  const waiting = new Map();
  const requestForm = (op, props) => send('form', { request: { op, ...props } });
  const call = (op, props = {}) =>
    new Promise((resolve, reject) => {
      const call = ++serial;
      const timer = setTimeout(() => {
        waiting.delete(call);
        reject(new Error('Хранилище не ответило. Попробуйте ещё раз.'));
      }, 45000);
      waiting.set(call, (msg) => {
        clearTimeout(timer);
        if (msg.error) return reject(new Error(msg.error));
        resolve(msg.data);
      });
      send('wallet', { call, request: { op, ...props } });
    });
  function updateStatus() {
    if (privateMode()) return;
    call('status')
      .then((value) => {
        if (!privateMode()) {
          state = value;
          sync();
        }
      })
      .catch(() => {});
  }
  async function rpc(op, props) {
    const before = epoch;
    if (!dialog.open || privateMode()) throw cancelled;
    const data = await call(op, props);
    if (before !== epoch || !dialog.open || privateMode()) throw cancelled;
    if (data && 'unlocked' in data) state = data;
    return data;
  }
  function handle(msg) {
    if (msg.kind === 'wallet') {
      const done = waiting.get(msg.call);
      waiting.delete(msg.call);
      done?.(msg);
      return true;
    }
    if (msg.kind === 'walletLocked') {
      state = { ...state, unlocked: false };
      if (dialog.open) {
        close();
        api.toast('Хранилище заблокировано');
      }
      return true;
    }
    if (msg.kind === 'formOffer') {
      if (!privateMode() && msg.id === active().uid) offer = msg;
      sync();
      return true;
    }
    if (msg.kind === 'formHide') {
      offer = null;
      if (manager?.offer && !committing) close();
      if (msg.error && !privateMode()) api.toast(msg.error);
      sync();
      return true;
    }
    return false;
  }
  function preferences() {
    send('settings', { passwords: s.settings.savePasswords, cards: s.settings.saveCards });
    offer = null;
    sync();
  }
  function init(msg) {
    preferences();
    if (ready) return;
    ready = true;
    testing = !!msg.testing;
    updateStatus();
    setInterval(() => {
      if (!available() || (!s.settings.saveCards && !s.settings.savePasswords)) return;
      const url = current().url;
      if (url?.startsWith('https://') || (testing && url?.startsWith('http://127.0.0.1:')))
        requestForm('inspect', { id: active().uid });
    }, 700);
  }
  function available() {
    return (
      ready &&
      !privateMode() &&
      !dialog.open &&
      !committing &&
      !s.mobile &&
      current().id !== 'home' &&
      active().live &&
      !active().loading &&
      !active().error &&
      (!document.hidden || testing) &&
      !$('#drawer[open],#modal[open],#suggestions,#snack.show') &&
      !document.body.matches('.ai-open,.customizing')
    );
  }
  function samePage(target) {
    return (
      target &&
      active().uid === target.id &&
      !privateMode() &&
      !active().loading &&
      current().id !== 'home' &&
      new URL(current().url).origin === target.origin
    );
  }
  function sync() {
    if (
      dialog.open &&
      (manager?.id !== active().uid || privateMode() || (manager.offer && !samePage(manager.offer)))
    )
      close();
    if (offer && !samePage(offer)) offer = null;
    const show = !!(
      offer &&
      available() &&
      (offer.save || state.exists) &&
      (offer.field === 'card' ? s.settings.saveCards : s.settings.savePasswords)
    );
    if (strip.hidden === show) {
      strip.hidden = !show;
      document.body.classList.toggle('form-visible', show);
      schedule();
    }
    if (!show) {
      if (strip.firstChild) strip.replaceChildren();
      return;
    }
    if (strip.firstChild && strip.dataset.ticket === String(offer.ticket)) return;
    const card = offer.field === 'card',
      site = domain(offer.origin);
    const title = offer.save
      ? card
        ? 'Сохранить карту?'
        : 'Сохранить пароль?'
      : card
        ? 'Подставить карту?'
        : 'Подставить пароль?';
    // While typing, only the revision changes. Keep focus and any in-progress click.
    const key = [offer.id, offer.save, offer.field, offer.origin].join('|');
    strip.dataset.ticket = offer.ticket;
    if (strip.firstChild && strip.dataset.key === key) return;
    strip.dataset.key = key;
    strip.innerHTML = `${icon(card ? 'CreditCard' : 'KeyRound', 19)}
      <div><strong>${title}</strong><span title="${esc(offer.origin)}">${esc(site)}${card && offer.save ? ' · Без CVC и PIN' : ''}</span></div>
      ${button('dismiss', 'Не сейчас')}${button('proceed', offer.save ? 'Сохранить' : 'Выбрать', '', 'w-primary')}`;
  }
  function clearSecret() {
    clearTimeout(revealedTimer);
    const output = $('#wallet-secret', dialog);
    if (output) output.textContent = '';
    for (const el of dialog.querySelectorAll('input:not([type=checkbox])')) el.value = '';
  }
  function cancelCSV() {
    if (!csvPending) return;
    csvPending = false;
    call('cancelImport').catch(() => {});
  }
  function close() {
    ++epoch;
    cancelCSV();
    clearSecret();
    dialog.close();
    dialog.replaceChildren();
    dialog.removeAttribute('aria-busy');
    manager = onSubmit = onAction = onFile = onBundleFile = null;
    busy = false;
    schedule();
  }
  function draw(title, body, { action, submit: submitHandler, file, bundleFile, back, icon: ico = 'LockKeyhole' } = {}) {
    if (!dialog.open) return;
    clearSecret();
    onSubmit = submitHandler;
    onFile = file;
    onBundleFile = bundleFile;
    onAction = (cmd, el) => (cmd === 'back' && back ? back() : action?.(cmd, el));
    dialog.innerHTML = `<header>${back ? small('back', 'Назад', 'ArrowLeft') : icon(ico, 20)}
      <h2 id="wallet-title">${esc(title)}</h2>${small('close', 'Закрыть', 'X')}</header>
      <form autocomplete="off">${body}<p role="alert" class="w-error"></p></form>`;
    const el = $('[autofocus]', dialog);
    if (el) el.focus();
    else $('button', dialog)?.focus({ preventScroll: true });
    $('form', dialog).scrollTop = 0;
  }
  function report(error) {
    const box = $('[role="alert"]', dialog);
    if (!box) return;
    box.textContent =
      error instanceof Error && !(error instanceof DOMException)
        ? error.message
        : 'Операция не выполнена. Повторите попытку.';
    box.scrollIntoView({ block: 'nearest' });
  }
  async function run(action) {
    if (busy || !dialog.open) return;
    const before = epoch;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    try {
      await action();
    } catch (error) {
      if (before === epoch && error !== cancelled) report(error);
    } finally {
      if (before === epoch) {
        busy = false;
        dialog.removeAttribute('aria-busy');
      }
    }
  }
  function begin(fn, target = null) {
    if (privateMode() || dialog.open) return;
    ++epoch;
    manager = { id: active().uid, offer: target };
    api.dismissAll();
    send('focus');
    dialog.showModal();
    draw('Vela', note('Открываем…'));
    sync();
    schedule();
    run(fn);
  }
  dialog.addEventListener('keydown', (e) => e.stopPropagation());
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener('click', (e) => {
    e.stopPropagation();
    const el = e.target.closest('[data-wallet]');
    if (!el || el.disabled) return;
    if (el.dataset.wallet === 'close') return close();
    run(() => onAction?.(el.dataset.wallet, el));
  });
  dialog.addEventListener('submit', (e) => {
    e.preventDefault();
    e.stopPropagation();
    run(() => onSubmit?.(e.target.elements));
  });
  dialog.addEventListener('change', (e) => {
    e.stopPropagation();
    if (e.target.type !== 'file') return;
    const file = e.target.files[0];
    const bundle = e.target.dataset.bundle === '1';
    e.target.dataset.bundle = '';
    e.target.accept = '.html,.htm,.json';
    e.target.value = '';
    if (file) run(() => (bundle ? onBundleFile?.(file) : onFile?.(file)));
  });
  function conceal() {
    if ($('#wallet-secret', dialog)) close();
  }
  window.addEventListener('blur', conceal);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) conceal();
  });
  window.addEventListener('pagehide', () => {
    if (dialog.open) close();
  });
  function commit(target, uid) {
    if (offer?.ticket !== target.ticket || !samePage(target))
      throw new Error('Форма изменилась. Вернитесь на сайт.');
    committing = true;
    close();
    // Give the native child view its focus back before revalidating the field.
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (samePage(target) && !dialog.open && offer?.ticket === target.ticket) {
          requestForm(target.save ? 'save' : 'fill', { ticket: target.ticket, ...(uid ? { uid } : {}) });
          offer = null;
        }
        committing = false;
        sync();
        setTimeout(updateStatus, 500);
      }, 70)
    );
  }
  strip.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wallet]');
    const target = offer;
    if (!btn || !target || !samePage(target) || !available()) return;
    if (btn.dataset.wallet === 'dismiss') {
      requestForm('dismiss', { ticket: target.ticket });
      offer = null;
      sync();
      return;
    }
    begin(() => access(() => (target.save ? commit(target) : list(target.field, '', 0, target))), target);
  });
  async function access(then, back) {
    const status = await rpc('status');
    if (status.unlocked) return then();
    const create = !status.exists;
    const target = manager.offer;
    const consent = target
      ? banner(
          domain(target.origin),
          target.save
            ? target.field === 'card'
              ? 'Сохранить номер и срок действия карты'
              : 'Сохранить логин и пароль'
            : 'Выберите запись для заполнения формы',
          target.field === 'card' ? 'CreditCard' : 'KeyRound'
        )
      : '';
    draw(
      create ? 'Создать хранилище' : 'Открыть хранилище',
      consent +
        note(
          create
            ? 'Пароли и карты будут зашифрованы на этом устройстве. Запомните мастер-пароль. Если его потерять, восстановить данные не получится.'
            : 'После пяти минут бездействия хранилище заблокируется.'
        ) +
        masterInput(create) +
        (create ? field('repeat', 'Повторите мастер-пароль', 'required maxlength="512"', 'password') : '') +
        (!status.quick
          ? check('remember', 'Разрешить быстрый доступ через учётную запись системы') +
            note(
              'Любой, кто пользуется этой учётной записью, сможет подставлять данные. Для просмотра пароля всё равно нужен мастер-пароль.'
            )
          : '') +
        actions(
          status.quick ? button('quick', 'Быстрый доступ', 'KeyRound') : '',
          submit(target?.save ? 'Сохранить' : create ? 'Создать' : 'Открыть')
        ),
      {
        back,
        action: async (cmd) => {
          if (cmd === 'quick') {
            await rpc('quick');
            return then();
          }
        },
        submit: async (fields) => {
          const master = fields.master.value;
          if (create && master !== fields.repeat.value) throw new Error('Мастер-пароли не совпадают.');
          const remember = !!fields.remember?.checked;
          clearSecret();
          const result = await rpc('unlock', { master, create, remember });
          if (result.warning) api.toast(result.warning);
          return then();
        },
      }
    );
  }

  async function list(kind, query = '', offset = 0, target = null) {
    const card = kind === 'card';
    const { rows, count } = await rpc('list', { kind, query, offset, origin: target?.origin });
    const again = () => list(kind, query, offset, target);
    const summary = (row) => (card ? '••••  ' + row.last4 : domain(row.origin));
    const detail = (row) =>
      card ? (row.expiry ? 'До ' + row.expiry : 'Срок не указан') : row.username || 'Без логина';
    const rowHTML = (row, i) => `<div class="w-row">${icon(card ? 'CreditCard' : 'KeyRound', 17)}
      <div><strong title="${esc(summary(row))}">${esc(summary(row))}</strong>
      <small>${esc(detail(row))}</small></div>
      ${
        target
          ? button('use-' + i, 'Подставить', '', 'w-primary')
          : (card ? '' : small('reveal-' + i, 'Показать пароль', 'Eye')) +
            small('delete-' + i, 'Удалить', 'Trash2')
      }
    </div>`;
    const nav = target
      ? banner(
          domain(target.origin),
          card
            ? 'Сайт получит номер карты и сохранённый срок действия.'
            : 'Сайт получит выбранный логин и пароль.',
          card ? 'CreditCard' : 'KeyRound'
        )
      : `<div class="w-tabs">${button('logins', 'Пароли', 'KeyRound', '', `aria-pressed="${!card}"`)}
       ${button('cards', 'Карты', 'CreditCard', '', `aria-pressed="${card}"`)}</div>`;
    const search = kind === 'login' ? 'Сайт или логин' : 'Последние четыре цифры';
    const searchHTML = `<div class="w-search"><input type="search" name="filter" autocomplete="off" aria-label="${search}" placeholder="${search}" value="${esc(query)}">
        ${query ? small('clear', 'Сбросить поиск', 'X') : ''}<button type="submit" class="w-btn w-icon" aria-label="Найти">${icon('Search', 16)}</button></div>`;
    const empty = query
      ? 'Совпадений нет'
      : target && !card
        ? 'Для этого сайта паролей пока нет'
        : card
          ? 'Здесь появятся сохранённые карты'
          : 'Здесь появятся сохранённые пароли';
    const bottom = target
      ? actions(button('close', 'Отмена'))
      : actions(
          button('add', 'Добавить', 'Plus', 'w-primary'),
          !card ? button('csv', 'Импорт CSV', 'Upload') : '',
          state.quick ? button('forget', 'Отключить быстрый доступ') : '',
          button('lock', 'Заблокировать', 'LockKeyhole')
        );
    draw(
      target ? (card ? 'Выберите карту' : 'Выберите аккаунт') : 'Пароли и карты',
      nav +
        (count > 4 || query ? searchHTML : '') +
        (rows.length
          ? `<div class="w-rows">${rows.map(rowHTML).join('')}</div>`
          : `<div class="w-empty">${icon(card ? 'CreditCard' : 'KeyRound', 26)}${empty}</div>`) +
        (count > 40
          ? actions(
              offset ? button('prev', 'Назад', 'ChevronLeft') : '',
              note(`${offset + 1}–${offset + rows.length} из ${count}`),
              offset + 40 < count ? button('next', 'Дальше', 'ChevronRight') : ''
            )
          : '') +
        bottom,
      {
        submit: (fields) => list(kind, fields.filter.value.trim().slice(0, 512), 0, target),
        action: async (cmd) => {
          if (cmd === 'prev' || cmd === 'next')
            return list(kind, query, offset + (cmd === 'next' ? 40 : -40), target);
          if (cmd === 'clear') return list(kind, '', 0, target);
          const [op, pos] = cmd.split('-'),
            row = rows[Number(pos)];
          if (target) {
            if (op === 'use' && row) commit(target, row.uid);
            return;
          }
          if (cmd === 'logins' || cmd === 'cards') return list(cmd === 'logins' ? 'login' : 'card');
          if (cmd === 'add') return add(kind, again);
          if (cmd === 'csv') return csv(again);
          if (cmd === 'lock') {
            await rpc('lock');
            close();
            api.toast('Хранилище заблокировано');
            return;
          }
          if (cmd === 'forget') {
            await rpc('forgetDevice');
            return again();
          }
          if (!row) return;
          const context = banner(summary(row), detail(row), card ? 'CreditCard' : 'KeyRound');
          if (op === 'reveal' && !card) return reveal(context, row.uid, again);
          if (op === 'delete') {
            draw(
              card ? 'Удалить карту?' : 'Удалить пароль?',
              context +
                note('Запись будет удалена с этого устройства. Отменить это действие нельзя.') +
                actions(button('back', 'Отмена'), button('remove', 'Удалить', 'Trash2', 'w-danger')),
              {
                back: again,
                action: async (name) => {
                  if (name !== 'remove') return;
                  await rpc('remove', { uid: row.uid });
                  return list(kind, query, offset && rows.length === 1 ? offset - 40 : offset);
                },
              }
            );
          }
        },
      }
    );
  }
  function add(kind, back) {
    const card = kind === 'card';
    draw(
      card ? 'Добавить карту' : 'Добавить пароль',
      card
        ? field(
            'number',
            'Номер карты',
            'autofocus required inputmode="numeric" maxlength="32" placeholder="0000 0000 0000 0000"',
            'password'
          ) +
            field('expiry', 'Срок действия, если известен', 'maxlength="5" placeholder="ММ/ГГ"') +
            note('Vela сохраняет номер и срок действия. CVC и PIN не нужны.')
        : field('site', 'Сайт', 'autofocus required maxlength="320" placeholder="https://example.com"') +
            field('username', 'Логин', 'maxlength="512"') +
            field('password', 'Пароль', 'required maxlength="4096"', 'password') +
            note('Та же пара сайта и логина обновит существующий пароль.'),
      {
        back,
        submit: async (f) => {
          let item;
          if (card) item = { kind, number: f.number.value, expiry: f.expiry.value.trim() };
          else {
            const raw = f.site.value.trim(),
              p = realPage(raw.includes('://') ? raw : 'https://' + raw);
            if (!p) throw new Error('Проверьте адрес сайта.');
            item = {
              kind,
              origin: new URL(p.url).origin,
              username: f.username.value,
              password: f.password.value,
            };
          }
          const result = await rpc('save', { item });
          clearSecret();
          await list(kind);
          const feedback = document.createElement('p');
          feedback.className = 'w-note';
          feedback.setAttribute('role', 'status');
          feedback.textContent = result.updated ? 'Запись обновлена.' : 'Запись сохранена.';
          $('.w-tabs', dialog).after(feedback);
        },
      }
    );
    $('form', dialog).insertAdjacentHTML('beforeend', actions(button('back', 'Отмена'), submit('Сохранить')));
  }
  function reveal(context, uid, back) {
    draw(
      'Просмотр пароля',
      context +
        masterInput() +
        note('Подтвердите доступ. Пароль скроется через 15 секунд или при переходе в другое окно.') +
        actions(button('back', 'Отмена'), submit('Показать пароль')),
      {
        back,
        submit: async (fields) => {
          const master = fields.master.value;
          clearSecret();
          const result = await rpc('reveal', { uid, master });
          if ((!document.hasFocus() || document.hidden) && !testing) {
            close();
            return;
          }
          draw(
            'Просмотр пароля',
            context +
              '<output id="wallet-secret" aria-label="Пароль"></output>' +
              note('Пароль скроется через 15 секунд.') +
              actions(button('back', 'Скрыть', 'EyeOff', 'w-primary')),
            { back }
          );
          $('#wallet-secret', dialog).textContent = result.password;
          result.password = '';
          revealedTimer = setTimeout(() => {
            clearSecret();
            run(back);
          }, 15000);
        },
      }
    );
  }

  function transfer() {
    cancelCSV();
    draw(
      'Перенос данных',
      note(
        s.android
          ? 'Полный пакет Vela переносится одним зашифрованным файлом. Android изолирует профили других приложений.'
          : 'Полный пакет Vela переносится одним зашифрованным файлом. Профили Chrome, Edge, Яндекса и Firefox доступны для закладок и истории.'
      ) +
        `<div class="w-rows">
        ${s.android ? '' : menu('profiles', 'Из другого браузера', 'Закладки и история Chrome, Edge, Яндекса, Firefox и других', 'Globe')}
        ${menu('file', 'Из файла HTML или JSON', 'Закладки браузера или история Google Chrome', 'FileText')}
        ${menu('bundleExport', 'Создать полный пакет Vela', 'Настройки, история, закладки, пароли и карты в одном файле', 'Archive')}
        ${menu('bundleImport', 'Импортировать полный пакет', 'Восстановить всё на этом устройстве после подтверждения', 'FileArchive')}
        ${menu('csv', 'Пароли из CSV', 'Совместимость со старыми экспортами браузеров', 'KeyRound')}
      </div>` +
        note('Полный пакет шифруется выбранным паролем. Пароли и карты внутри остаются в зашифрованном хранилище Vela.') +
        '<input id="vela-import-file" type="file" accept=".html,.htm,.json" hidden>',
      {
        icon: 'Upload',
        action: (cmd) => {
          if (cmd === 'profiles') return profiles();
          if (cmd === 'csv') return access(() => csv(transfer), transfer);
          if (cmd === 'file') {
            const input = $('#vela-import-file', dialog);
            input.dataset.bundle = '';
            input.accept = '.html,.htm,.json';
            return input.click();
          }
          if (cmd === 'bundleExport') return access(() => bundleExport(transfer), transfer);
          if (cmd === 'bundleImport') {
            const input = $('#vela-import-file', dialog);
            input.dataset.bundle = '1';
            input.accept = '.vela,.json,application/json';
            return input.click();
          }
        },
        file: async (file) => {
          const gen = epoch;
          const data = await readPageFile(file);
          if (epoch === gen) previewPages(data, transfer);
        },
        bundleFile: async (file) => {
          const gen = epoch;
          const outer = await readBundleFile(file);
          if (epoch === gen) bundlePassword(outer, transfer);
        },
      }
    );
  }
  function bytes64(bytes) {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 8192)
      raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(raw);
  }
  function from64(value) {
    if (typeof value !== 'string' || value.length > bundleLimit * 2)
      throw new Error('Пакет Vela повреждён.');
    const raw = atob(value), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  async function bundleKey(password, salt, usage) {
    if (typeof password !== 'string' || password.length < 10 || password.length > 512)
      throw new Error('Пароль пакета должен содержать не меньше 10 символов.');
    const base = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: bundleIterations, hash: 'SHA-256' },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      usage
    );
  }
  async function encryptBundle(payload, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await bundleKey(password, salt, ['encrypt']);
    const bytes = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(JSON.stringify(payload))
    );
    return {
      schema: 1,
      app: 'vela-browser',
      kdf: 'PBKDF2-SHA-256',
      iterations: bundleIterations,
      salt: bytes64(salt),
      iv: bytes64(iv),
      data: bytes64(new Uint8Array(bytes)),
    };
  }
  async function decryptBundle(outer, password) {
    if (
      !outer || outer.schema !== 1 || outer.app !== 'vela-browser' || outer.kdf !== 'PBKDF2-SHA-256' ||
      outer.iterations !== bundleIterations
    ) throw new Error('Это не пакет Vela текущего формата.');
    const salt = from64(outer.salt), iv = from64(outer.iv), data = from64(outer.data);
    if (salt.length !== 16 || iv.length !== 12 || data.length < 17) throw new Error('Пакет Vela повреждён.');
    try {
      const key = await bundleKey(password, salt, ['decrypt']);
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      if (!payload || typeof payload !== 'object' || payload.schema !== 1 || typeof payload.vault !== 'string' || !payload.profile)
        throw new Error();
      return payload;
    } catch {
      throw new Error('Не удалось открыть пакет. Проверьте пароль пакета.');
    }
  }
  async function readBundleFile(file) {
    if (!file.size || file.size > bundleLimit)
      throw new Error('Пакет Vela должен быть размером до 24 МБ.');
    let outer;
    try {
      outer = JSON.parse(await file.text());
    } catch {
      throw new Error('Не удалось прочитать пакет Vela.');
    }
    return outer;
  }
  function downloadBundle(outer) {
    const blob = new Blob([JSON.stringify(outer)], { type: 'application/vnd.vela.bundle+json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url;
    link.download = 'vela-transfer.vela';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function bundleExport(back) {
    draw(
      'Создать полный пакет',
      banner('Один зашифрованный файл', 'В пакет попадут настройки Vela, закладки, история, поисковые запросы, пароли и карты.', 'Archive') +
        note('Этот пароль нужен только для открытия файла на другом устройстве. Не отправляйте пакет в облако без необходимости.') +
        field('bundlePassword', 'Пароль пакета', 'autofocus required minlength="10" maxlength="512" placeholder="Не меньше 10 символов"', 'password') +
        actions(button('back', 'Назад'), submit('Создать файл')),
      {
        back,
        submit: async (f) => {
          const password = f.bundlePassword.value;
          const vault = await rpc('exportVault');
          let profile = {};
          try { profile = JSON.parse(localStorage.getItem(profileKey) || '{}'); } catch {}
          const outer = await encryptBundle({ schema: 1, profile, vault: vault.vault }, password);
          downloadBundle(outer);
          draw(
            'Пакет создан',
            banner('Готово', 'Перенесите файл vela-transfer.vela на другое устройство Vela.', 'CircleCheck') +
              actions(button('close', 'Готово', '', 'w-primary')),
            { icon: 'Archive' }
          );
        },
      }
    );
  }
  function bundlePassword(outer, back) {
    draw(
      'Открыть полный пакет',
      banner('Пакет Vela', 'После проверки можно перенести настройки, историю, закладки, пароли и карты.', 'FileArchive') +
        field('bundlePassword', 'Пароль пакета', 'autofocus required minlength="10" maxlength="512"', 'password') +
        actions(button('back', 'Назад'), submit('Проверить')),
      {
        back,
        submit: async (f) => {
          const payload = await decryptBundle(outer, f.bundlePassword.value);
          pendingBundle = payload;
          const profile = payload.profile || {};
          const bookmarks = Array.isArray(profile.bookmarks) ? profile.bookmarks.length : 0;
          const history = Array.isArray(profile.history) ? profile.history.length : 0;
          draw(
            'Проверка полного пакета',
            `<div class="w-rows">${stat('Закладок', bookmarks)}${stat('Истории', history)}${stat('Паролей и карт', 'Зашифрованы')}</div>` +
              note('После подтверждения текущий профиль Vela на этом устройстве будет заменён данными из пакета. Пароль хранилища Vela потребуется отдельно.') +
              actions(button('back', 'Назад'), button('applyBundle', 'Перенести всё', 'Upload', 'w-primary')),
            { back: () => bundlePassword(outer, back), action: (cmd) => cmd === 'applyBundle' && bundleMaster(back) }
          );
        },
      }
    );
  }
  let pendingBundle = null;
  function bundleMaster(outer, back) {
    if (!pendingBundle) return bundlePassword(outer, back);
    draw(
      'Подтвердить перенос',
      note('Введите мастер-пароль хранилища Vela, которым были защищены пароли и карты в пакете.') +
        masterInput(false) + actions(button('back', 'Назад'), submit('Импортировать всё')),
      {
        back: () => bundlePassword(outer, back),
        submit: async (f) => {
          const payload = pendingBundle;
          const serialized = JSON.stringify(payload.profile);
          if (serialized.length > 8 * 1024 * 1024)
            throw new Error('Профиль Vela слишком большой для переноса.');
          const previous = localStorage.getItem(profileKey);
          try {
            localStorage.setItem(profileKey, serialized);
            await rpc('importVault', { data: payload.vault, master: f.master.value });
          } catch (error) {
            try {
              if (previous === null) localStorage.removeItem(profileKey);
              else localStorage.setItem(profileKey, previous);
            } catch {}
            throw error;
          }
          pendingBundle = null;
          location.reload();
        },
      }
    );
  }
  async function profiles() {
    const { rows } = await rpc('profiles');
    const show = () =>
      draw(
        'Выберите профиль',
        (rows.length
          ? note('Сохраните работу и закройте исходный браузер, чтобы история была доступна.') +
            `<div class="w-rows">${rows.map((row, i) => menu(i, row.label, [row.bookmarks ? 'Закладки' : '', row.history ? 'История' : ''].filter(Boolean).join(' и '), 'Globe')).join('')}</div>`
          : banner(
              'Профилей не найдено',
              'Можно перенести закладки из файла HTML или JSON, а пароли из CSV.',
              'Folder'
            )) + actions(button('back', 'К источникам', 'ArrowLeft')),
        {
          back: transfer,
          action: (cmd) => {
            const index = Number(cmd),
              row = rows[index];
            if (!row) return;
            const choose = () =>
              draw(
                'Что перенести?',
                banner(row.label, 'Проверим выбранные данные перед переносом.', 'Globe') +
                  (row.bookmarks ? check('bookmarks', 'Закладки', 'checked') : '') +
                  (row.history
                    ? check('history', 'История посещений, до 2 000 страниц', row.bookmarks ? '' : 'checked')
                    : '') +
                  note('Кнопка «Перенести всё» сразу добавит закладки и историю. Пароли из другого браузера переносятся через полный зашифрованный пакет Vela.') +
                  actions(button('back', 'Назад'), submit('Проверить'), button('all', 'Перенести всё', 'Upload', 'w-primary')),
                {
                  back: show,
                  action: async (cmd) => {
                    if (cmd !== 'all') return;
                    const data = await rpc('profile', {
                      index,
                      bookmarks: !!row.bookmarks,
                      history: !!row.history,
                    });
                    previewPages(data, choose);
                  },
                  submit: async (f) => {
                    const bookmarks = !!f.bookmarks?.checked,
                      history = !!f.history?.checked;
                    if (!bookmarks && !history) throw new Error('Выберите хотя бы один вид данных.');
                    const data = await rpc('profile', { index, bookmarks, history });
                    previewPages(data, choose);
                  },
                }
              );
            choose();
          },
        }
      );
    show();
  }
  function previewPages(data, back) {
    const plan = planImport(data, s),
      count = plan.bookmarks.length + plan.history.length;
    draw(
      'Проверка данных',
      `<div class="w-rows">${stat('Новых закладок', plan.bookmarks.length)}${stat('Страниц в истории', plan.history.length)}
      ${stat('Дублей и неподходящих ссылок', plan.skipped)}
      ${plan.overflow ? stat('Сверх лимита профиля', plan.overflow) : ''}</div>` +
        note(
          count
            ? 'Новые страницы добавятся к существующим. Имена папок не переносятся.'
            : 'Новых страниц для переноса нет.'
        ) +
        actions(button('back', 'Назад'), count ? button('apply', 'Перенести', 'Upload', 'w-primary') : ''),
      {
        back,
        action: (cmd) => {
          if (cmd !== 'apply' || !count) return;
          applyImport(plan, s, saveProfile);
          api.render('chrome');
          draw(
            'Данные перенесены',
            banner(
              'Добавлено страниц — ' + count,
              'Откройте закладки и историю через меню Vela.',
              'CircleCheck'
            ) + actions(button('back', 'Перенести ещё'), button('close', 'Готово', '', 'w-primary')),
            { action: transfer, back: transfer, icon: 'Upload' }
          );
        },
      }
    );
  }
  function csv(back) {
    cancelCSV();
    draw(
      'Пароли из CSV',
      banner(
        'Сначала экспортируйте пароли',
        'В менеджере паролей исходного браузера выберите экспорт в CSV.',
        'KeyRound'
      ) +
        note('Подойдут файлы с адресом сайта, логином и паролем. Vela пропустит существующие аккаунты.') +
        note('CSV содержит открытые пароли. После проверки импорта удалите файл и очистите корзину.') +
        '<input type="file" accept=".csv" hidden>' +
        actions(button('back', 'Назад'), button('choose', 'Выбрать CSV', 'FolderOpen', 'w-primary')),
      {
        back,
        action: (cmd) => {
          if (cmd === 'choose') $('input[type=file]', dialog).click();
        },
        file: async (file) => {
          const gen = epoch;
          csvPending = true;
          let preview;
          try {
            preview = await uploadCSV(file, (op, props) => {
              if (gen !== epoch) throw cancelled;
              return rpc(op, props);
            });
          } catch (error) {
            if (gen === epoch) cancelCSV();
            throw error;
          }
          if (gen !== epoch) return;
          const { count, duplicates, rejected } = preview;
          draw(
            'Проверка паролей',
            `<div class="w-rows">${stat('Новых паролей', count)}
          ${stat('Повторных записей', duplicates)}${stat('Неподходящих строк', rejected)}</div>` +
              note(
                count
                  ? 'Vela зашифрует новые пароли. Подтвердите перенос в течение двух минут.'
                  : 'Новых паролей для переноса нет.'
              ) +
              actions(
                button('back', 'Выбрать другой файл'),
                count ? button('import', 'Перенести', 'Upload', 'w-primary') : ''
              ),
            {
              back: () => csv(back),
              action: async (cmd) => {
                if (cmd !== 'import' || !count) return;
                const result = await rpc('csvImport');
                csvPending = false;
                draw(
                  'Пароли перенесены',
                  banner(
                    'Добавлено паролей — ' + result.added,
                    'Проверьте их в хранилище и удалите исходный CSV.',
                    'CircleCheck'
                  ) +
                    actions(
                      button('close', 'Готово'),
                      button('list', 'Открыть пароли', 'KeyRound', 'w-primary')
                    ),
                  { icon: 'Upload', action: () => list('login') }
                );
              },
            }
          );
        },
      }
    );
  }
  function command(name) {
    if (!['walletLogins', 'walletCards', 'importData'].includes(name)) return false;
    begin(
      name === 'importData' ? transfer : () => access(() => list(name === 'walletCards' ? 'card' : 'login'))
    );
    return true;
  }
  return { init, preferences, handle, sync, command, covers: () => dialog.open, dismiss: close };
}
