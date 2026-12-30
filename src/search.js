import { $, $$, esc, icon, fav } from './kit.js';
import { current, engines, privateMode, state as s } from './model.js';
import { recallPrefix, isRecall } from './recall.js';
import { appear } from './motion.js';

function online(q) {
  return (
    s.settings.suggestions &&
    !recallPrefix(q) &&
    !privateMode() &&
    q.length >= 2 &&
    q.length <= 120 &&
    /^[\p{L}\p{N} '’-]+$/u.test(q) &&
    /\p{L}/u.test(q) &&
    !/^(localhost|https?|onion)$/i.test(q) &&
    !q.split(/\s/).some((w) => w.length >= 32 || (w.match(/\d/g) || []).length >= 6)
  );
}
function position(el, anchor, menu = false) {
  const r = anchor.getBoundingClientRect();
  const width = Math.min(menu ? 220 : Math.max(310, r.width), innerWidth - 24);
  const left = Math.max(12, Math.min(innerWidth - 12 - width, r.left));
  const below = innerHeight - r.bottom;
  const above = below < (menu ? 185 : 162) && r.top > below;
  Object.assign(el.style, {
    left: left + 'px',
    width: width + 'px',
    top: above ? 'auto' : r.bottom + 7 + 'px',
    bottom: above ? innerHeight - r.top + 7 + 'px' : 'auto',
    maxHeight: Math.max(80, (above ? r.top : below) - 18) + 'px',
  });
  return above ? -1 : 1;
}

export function createSearch({ send, schedule, submit, save, choose }) {
  let field,
    list,
    menu,
    highlight = -1,
    values = [],
    request = 0,
    timer,
    blur,
    pending = false;
  const term = () =>
    field?.id === 'urlbar' && [current().url, 'vela://private', 'vela://protected'].includes(field.value)
      ? ''
      : field?.value.trim() || '';
  function cancel() {
    clearTimeout(timer);
    request++;
    if (pending) send('cancelSuggestions');
    pending = false;
  }
  function closeList() {
    clearTimeout(blur);
    cancel();
    list?.remove();
    if (field)
      for (const name of ['aria-expanded', 'aria-controls', 'aria-activedescendant'])
        field.removeAttribute(name);
    list = field = null;
    values = [];
    highlight = -1;
  }
  function closeMenu(focus = false) {
    if (!menu) return;
    menu.remove();
    menu = null;
    const trigger = $('.engine');
    trigger?.setAttribute('aria-expanded', 'false');
    if (focus) trigger?.focus({ preventScroll: true });
  }
  function close() {
    closeList();
    closeMenu();
  }
  function enginesMenu() {
    if (menu) {
      closeMenu(true);
      return;
    }
    const trigger = $('.engine');
    if (!trigger) return;
    closeList();
    menu = document.createElement('div');
    menu.className = 'engine-menu';
    menu.id = 'engine-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Поисковая система');
    trigger.setAttribute('aria-expanded', 'true');
    menu.innerHTML = Object.entries(engines)
      .map(
        ([id, [label]]) =>
          `<button type="button" role="menuitemradio" aria-checked="${id === s.settings.engine}" data-do="engineSet:${id}">${fav(id, 19)}<span>${label}</span>${id === s.settings.engine ? icon('Check', 16) : ''}</button>`
      )
      .join('');
    document.body.append(menu);
    appear(menu, position(menu, trigger, true));
    if (!s.android || document.activeElement !== $('#query'))
      $('[aria-checked="true"]', menu).focus({ preventScroll: true });
  }
  function selectEngine(id) {
    if (!Object.hasOwn(engines, id)) return;
    const draft = $('#query')?.value;
    const wasOpen = !!menu;
    close();
    choose(id);
    const input = $('#query');
    if (input && draft !== undefined) {
      input.value = draft;
      if (wasOpen && draft) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(draft.length, draft.length);
      } else if (wasOpen) $('.engine')?.focus({ preventScroll: true });
    }
  }
  function paint(items = []) {
    if (!field?.isConnected) return closeList();
    const q = term(),
      lower = q.toLowerCase();
    const local = privateMode()
      ? []
      : s.queries
          .filter((x) => x.toLowerCase().includes(lower) && x.toLowerCase() !== lower)
          .slice(0, q ? 3 : 7);
    const seen = new Set([lower, ...local.map((v) => v.toLowerCase())]);
    const remote = items
      .filter((v) => {
        if (typeof v !== 'string' || !v.trim() || seen.has(v.toLowerCase())) return false;
        seen.add(v.toLowerCase());
        return true;
      })
      .slice(0, 6 - local.length);
    const init = !list;
    if (!list) {
      list = document.createElement('div');
      list.id = 'suggestions';
      list.className = 'suggest';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', 'Подсказки поиска');
      list.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch') e.preventDefault();
      });
      document.body.append(list);
    }
    values = [];
    const row = (value, kind) => {
      const i = values.push(value) - 1,
        history = kind === 'past';
      const symbol = history ? 'History' : kind === 'now' ? 'ArrowRight' : 'Search';
      return `<div class="query-row ${kind}" role="presentation"><button role="option" aria-selected="false" data-do="query:${i}" id="option${i}">${icon(symbol, 17)}<span dir="auto">${esc(value)}</span>${kind === 'now' ? (isRecall(q) ? '<small>Найти в Vela</small>' : '<small>Перейти</small>') : ''}</button>${history ? `<button class="forget-query" aria-label="Удалить запрос «${esc(value)}»" title="Удалить запрос" data-do="forgetQuery:${i}" tabindex="-1">${icon('X', 15)}</button>` : ''}</div>`;
    };
    const label = (x) => `<div class="suggest-label">${esc(x)}</div>`;
    list.innerHTML =
      (q ? row(q, 'now') : '') +
        (local.length ? label('История поиска') + local.map((x) => row(x, 'past')).join('') : '') +
        (remote.length
          ? label(engines[s.settings.engine][0]) + remote.map((x) => row(x, 'online')).join('')
          : '') ||
      `<div class="suggest-empty">${icon(privateMode() ? 'EyeOff' : 'History', 18)}${privateMode() ? 'История и подсказки отключены' : 'Здесь появится история поиска'}</div>`;
    field.setAttribute('aria-expanded', 'true');
    field.setAttribute('aria-controls', list.id);
    field.removeAttribute('aria-activedescendant');
    highlight = -1;
    const direction = position(list, field.parentElement);
    if (init) appear(list, direction);
    schedule();
  }
  function suggest(input) {
    clearTimeout(blur);
    closeMenu();
    if (field !== input) closeList();
    cancel();
    field = input;
    const text = term(),
      engine = s.settings.engine,
      call = request;
    paint();
    if (!online(text)) return;
    timer = setTimeout(() => {
      if (call !== request || !field?.isConnected || text !== term() || !online(text)) return;
      pending = true;
      send('suggest', { text, engine, call });
    }, 210);
  }
  function receive(msg) {
    if (msg.call !== request || !pending || !field || !list || !online(term())) return;
    pending = false;
    if (highlight < 0 && msg.items?.length) paint(msg.items);
  }
  function pick(i, forget = false) {
    if (!field || !values[i]) return;
    if (forget) {
      s.queries = s.queries.filter((q) => q !== values[i]);
      save();
      field.focus({ preventScroll: true });
      suggest(field);
    } else {
      field.value = values[i];
      submit(field);
    }
  }
  function keyboard(e) {
    if (menu && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const choices = $$('button', menu),
        n = choices.length;
      const i = choices.indexOf(document.activeElement);
      choices[
        e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
      ].focus();
      e.preventDefault();
      return true;
    }
    if (!list || e.target !== field || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return false;
    const options = $$('[role=option]', list);
    e.preventDefault();
    if (e.key === 'Enter') {
      if (highlight >= 0) pick(highlight);
      else submit(field);
    } else if (options.length) {
      highlight =
        highlight < 0
          ? e.key === 'ArrowDown'
            ? 0
            : options.length - 1
          : (highlight + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options.forEach((el, i) => el.setAttribute('aria-selected', String(i === highlight)));
      options[highlight].scrollIntoView({ block: 'nearest' });
      field.setAttribute('aria-activedescendant', options[highlight].id);
    }
    return true;
  }
  document.addEventListener('focusin', (e) => {
    if (e.target.matches('#query,#urlbar')) {
      if (e.target.id === 'urlbar') e.target.select();
      suggest(e.target);
    } else if (list && !list.contains(e.target)) closeList();
    if (menu && !e.target.closest('.engine,#engine-menu')) closeMenu();
  });
  document.addEventListener('focusout', (e) => {
    if (!e.target.matches('#query,#urlbar,.suggest button')) return;
    clearTimeout(blur);
    blur = setTimeout(() => {
      if (!list?.contains(document.activeElement) && !document.activeElement?.matches('#urlbar,#query')) {
        closeList();
        if ($('#urlbar')) $('#urlbar').value = $('#urlbar').defaultValue;
      }
    }, 170);
  });
  document.addEventListener('pointerdown', (e) => {
    if (menu && !e.target.closest('.engine,#engine-menu')) closeMenu();
    if (list && !e.target.closest('.suggest,.home-search,.address')) closeList();
    // Let a tap finish before Android resizes the view to hide its keyboard.
    // Keep focus in the draft while choosing an engine with touch.
    if (
      s.android &&
      e.pointerType === 'touch' &&
      document.activeElement === $('#query') &&
      e.target.closest('.engine,#engine-menu')
    )
      e.preventDefault();
    if (e.target.closest('.enter')) e.preventDefault();
  });
  document.addEventListener('input', (e) => {
    if (e.target.matches('#query,#urlbar') && !e.isComposing) suggest(e.target);
  });
  document.addEventListener('compositionend', (e) => {
    if (e.target.matches('#query,#urlbar')) suggest(e.target);
  });
  const reposition = () => {
    if (field?.isConnected && list) position(list, field.parentElement);
    if (menu && $('.engine')) position(menu, $('.engine'), true);
    schedule();
  };
  window.addEventListener('resize', reposition);
  $('#web').addEventListener('scroll', reposition, true);
  return {
    close,
    open: () => !!(list || menu),
    field: () => field,
    suggest,
    receive,
    pick,
    keyboard,
    enginesMenu,
    selectEngine,
    dismiss() {
      if (menu) closeMenu(true);
      else {
        field?.blur();
        closeList();
      }
    },
  };
}
