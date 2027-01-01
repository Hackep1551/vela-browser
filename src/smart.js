import { $, esc, fav, icon, btn } from './kit.js';
import { current, active, space, privateMode, state as s, internal, visibleTabs } from './model.js';

const key = 'vela.tab-options.v1';
const prefs = ['smartTabs', 'tabOffers', 'tabSleep'];
let options = {};
try {
  options = JSON.parse(localStorage.getItem(key)) || {};
} catch {}
Object.assign(s.settings, {
  smartTabs: options.smartTabs === true,
  tabOffers: options.tabOffers !== false,
  tabSleep: options.tabSleep === true,
});
const domain = (t) => {
  if (t.priv || internal(current(t))) return '';
  try {
    return new URL(current(t).url).host;
  } catch {
    return '';
  }
};
const row = (t) =>
  '<div class="listing"><button class="option" data-do="tab:' +
  t.uid +
  '">' +
  (t.asleep ? icon('Moon', 16) : fav(t.priv ? 'private' : current(t).id)) +
  '<span>' +
  esc(current(t).title) +
  '</span>' +
  (t === active() ? icon('Check', 16) : '') +
  '</button>' +
  btn('close:' + t.uid, 'X', 'Закрыть вкладку', '', 15) +
  '</div>';
export function bunches(tabs, enabled = true) {
  const groups = new Map(),
    list = [];
  for (const t of tabs) {
    const host = enabled ? domain(t) : '';
    let g = host && groups.get(host);
    if (!g) {
      g = { host, tabs: [] };
      list.push(g);
      if (host) groups.set(host, g);
    }
    g.tabs.push(t);
  }
  return list;
}
export const grouping = () => !privateMode() && !!(s.settings.smartTabs || space().together);
export function heads() {
  const selected = active();
  return bunches(visibleTabs(), grouping()).map((g) => ({
    item: g.tabs.includes(selected) ? selected : g.tabs[0],
    count: g.tabs.length,
    host: g.host,
  }));
}
export function groupedList() {
  return bunches(visibleTabs(), grouping())
    .map((g) =>
      g.tabs.length < 2
        ? row(g.tabs[0])
        : '<details class="recall-set" ' +
          (g.tabs.includes(active()) || g.tabs.some((t) => t.uid === s.openGroup) ? 'open' : '') +
          '><summary><span>' +
          esc(g.host) +
          ' · ' +
          g.tabs.length +
          '</span></summary>' +
          g.tabs.map(row).join('') +
          '</details>'
    )
    .join('');
}
function collections() {
  const pages = visibleTabs().filter(domain);
  const repeats = new Map();
  for (const t of pages) {
    const u = current(t).url;
    const items = repeats.get(u) || [];
    items.push(t);
    repeats.set(u, items);
  }
  return {
    pages,
    repeats: [...repeats.values()].filter((x) => x.length >= 2),
    groups: bunches(pages).filter((g) => g.tabs.length >= 2),
  };
}
function switcher(pref, label, hint) {
  return (
    '<label class="option toggle"><span>' +
    label +
    '<small>' +
    hint +
    '</small></span><input type="checkbox" role="switch" data-smart="' +
    pref +
    '" ' +
    (s.settings[pref] ? 'checked' : '') +
    '></label>'
  );
}
export function smartPanel() {
  if (privateMode()) return '<p class="notice">Группировка доступна в обычных вкладках.</p>';
  const { pages, groups, repeats } = collections();
  return (
    '<div class="smart-counts">' +
    [
      [pages.length, 'Страниц'],
      [groups.length, 'Групп'],
      [pages.filter((t) => t.asleep).length, 'Спят'],
    ]
      .map(([n, text]) => '<span><b>' + n + '</b>' + text + '</span>')
      .join('') +
    '</div>' +
    switcher(
      'smartTabs',
      'Умные вкладки',
      'Объединять страницы одного сайта. Нажмите на число, чтобы увидеть группу.'
    ) +
    (!s.settings.smartTabs
      ? switcher('tabOffers', 'Предлагать группировку', 'Один раз за запуск, когда открыто от 10 страниц.')
      : '') +
    switcher(
      'tabSleep',
      'Экономить память',
      'Выгружать фоновые страницы после 15 минут простоя. При возврате страница загрузится заново.'
    ) +
    (groups.length && !s.settings.smartTabs
      ? '<button class="primary" data-do="organize">' +
        (space().together ? 'Развернуть группы' : 'Собрать в этом окне') +
        '</button>'
      : '') +
    (groups.length
      ? '<hr>' +
        groups
          .slice(0, 20)
          .map(
            (g) =>
              '<details class="recall-set"><summary><span>' +
              esc(g.host) +
              ' · ' +
              g.tabs.length +
              '</span></summary>' +
              g.tabs.map(row).join('') +
              '</details>'
          )
          .join('')
      : '<p class="notice">Откройте несколько страниц одного сайта, чтобы собрать их вместе.</p>') +
    (repeats.length
      ? '<h3>Одинаковые адреса</h3><p class="notice">Оставьте нужные страницы. В разных вкладках могут быть разные черновики.</p>' +
        repeats.map((ts) => ts.map(row).join('')).join('<hr>')
      : '') +
    '<hr><button class="option" data-do="sleepNow">' +
    icon('Moon', 18) +
    '<span>Выгрузить фоновые вкладки<small>Кроме приватных страниц, форм, редакторов и активного видео. Положение страницы может сброситься.</small></span></button>'
  );
}

export function createSmart({ api, send, all, close, queueTab }) {
  let asked = false,
    last = 0,
    cursor = 0,
    call = 0,
    timer;
  let pending = new WeakMap();
  const retryAt = new WeakMap();
  const reset = (t) => {
    pending.delete(t);
    retryAt.delete(t);
  };
  const canSleep = (t) =>
    t &&
    t !== active() &&
    !t.priv &&
    !t.temporary &&
    t.live &&
    !t.loading &&
    !t.error &&
    !internal(current(t)) &&
    !s.split?.includes(t.uid);
  function sleep(manual = false) {
    if (privateMode() || s.protectedWindow) return;
    const now = Date.now();
    const tabs = all();
    const start = manual ? 0 : cursor;
    let count = 0;
    // A protected form or an unresponsive renderer must not block the rest of the queue.
    for (let offset = 0; offset < tabs.length; offset++) {
      const index = (start + offset) % tabs.length;
      const t = tabs[index];
      if (!canSleep(t)) continue;
      if (!manual && (!t.lastUsed || now - t.lastUsed < 900000 || now < retryAt.get(t))) continue;
      const q = pending.get(t);
      if (q && now - q.time < 15000) continue;
      count++;
      pending.set(t, { time: now, at: current(t).url, manual, call: ++call });
      retryAt.set(t, now + 300000);
      send('pageTool', { id: t.uid, action: 'idle', call });
      if (!manual) {
        cursor = (index + 1) % tabs.length;
        if (count >= 3) break;
      }
    }
    if (manual) api.toast(count ? 'Проверяю фоновые страницы' : 'Нет подходящих фоновых страниц');
  }
  function plan() {
    clearInterval(timer);
    if (s.settings.tabSleep && !s.protectedWindow) timer = setInterval(() => sleep(), 60000);
  }
  plan();
  document.addEventListener('change', (e) => {
    const pref = e.target.dataset.smart;
    if (!prefs.includes(pref) || privateMode()) return;
    s.settings[pref] = e.target.checked;
    if (pref === 'smartTabs') for (const sp of s.spaces) delete sp.together;
    try {
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(prefs.map((k) => [k, s.settings[k]]))));
    } catch {}
    if (pref === 'tabSleep') {
      pending = new WeakMap();
      plan();
    }
    api.render('chrome');
    api.refreshPanel();
  });
  return {
    visit(t) {
      reset(t);
      t.lastUsed = Date.now();
      if (
        asked ||
        !s.settings.tabOffers ||
        grouping() ||
        privateMode() ||
        t.priv ||
        !space().tabs.includes(t) ||
        space().tabs.length < 10
      )
        return;
      const { pages, groups } = collections();
      if (pages.length >= 10 && groups.length && !$('#drawer[open],#modal[open],body.ai-open')) {
        asked = true;
        api.toast('Объединить вкладки одного сайта?', 'smart', 'Посмотреть', 9000);
      }
    },
    sync() {
      const id = active().uid;
      if (id === last) return;
      const prev = all().find((t) => t.uid === last);
      if (prev) prev.lastUsed = Date.now();
      last = id;
      active().lastUsed = Date.now();
      reset(active());
    },
    idle(msg, t) {
      const q = pending.get(t);
      if (!q || q.call !== msg.call) return;
      pending.delete(t);
      if (!msg.ok || !canSleep(t) || privateMode() || s.protectedWindow) return;
      if ((!q.manual && !s.settings.tabSleep) || q.at !== current(t).url || Date.now() - q.time > 15000)
        return;
      retryAt.delete(t);
      close(t);
      t.asleep = true;
      queueTab(t);
      if ($('#drawer[open][data-page="smart"]')) api.refreshPanel();
    },
    command(name, i) {
      if (name === 'openGroup') {
        s.openGroup = i;
        api.showPanel('tabs');
      } else if (name === 'organize' && !privateMode()) {
        space().together = !space().together;
        api.render('chrome');
        api.refreshPanel();
      } else if (name === 'sleepNow' && !privateMode()) {
        api.dismissAll();
        sleep(true);
      } else return false;
      return true;
    },
  };
}
