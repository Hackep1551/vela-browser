import { $, esc, icon, themes } from './kit.js';
import { state as s, newTab, active, page, current, realPage, engines } from './model.js';

const tabs = () => s.spaces.flatMap((sp) => sp.tabs).filter((t) => t.route);
const routeName = () => (s.route?.tor ? 'Сеть Tor' : 'Свой прокси');
export function protectedPage(search) {
  const route = s.route;
  const waiting = route.phase === 'connecting',
    failed = route.phase === 'error';
  const status = failed ? 'Нет подключения' : waiting ? 'Подключение…' : 'Подключено';
  const help = failed
    ? route.error
    : waiting
      ? 'Пока соединение не установлено, адрес останется в Vela.'
      : route.tor
        ? 'Сайты видят IP выходного узла Tor. История и поисковые подсказки отключены.'
        : 'Сайты открываются через ваш SOCKS5. Оператор прокси может видеть адреса посещённых сайтов.';
  return `<div class="homebody"><div class="start private-start protected-start">
    <div role="status" class="route-status ${route.phase}"><i></i>${routeName()} · ${status}</div>
    <h1>Суперприватная вкладка</h1>
    <p>${esc(help)}</p>
    ${search()}
    <div class="route-actions">${
      failed
        ? `<button class="text-link" data-do="retryRoute">${icon('RotateCw', 16)}Повторить</button>`
        : route.tor && !waiting
          ? `<button class="text-link" data-do="checkRoute">Проверить Tor ${icon('ArrowUpRight', 15)}</button>`
          : ''
    }
    <button class="text-link" data-do="privacy">О соединении ${icon('ChevronRight', 16)}</button></div>
  </div></div>`;
}
export function privacyOptions() {
  const t = active(),
    route = s.route;
  const info = `<p class="notice">Вход в аккаунт и отпечаток устройства могут вас идентифицировать. В этом режиме отключены JavaScript, расширения, загрузки и автозаполнение. Некоторые сайты могут работать не полностью.</p>`;
  if (t.route) {
    return `<div class="privacy-summary">${icon('ShieldCheck', 25)}<div><strong>${routeName()}</strong><small>${route.phase === 'ready' ? 'Соединение установлено' : route.phase === 'error' ? 'Нет соединения' : 'Подключение…'}</small></div></div>
      <p class="notice">${route.tor ? 'Сайты открываются через встроенный клиент Tor. Доступны адреса .onion.' : 'Vela передаёт доменное имя вашему SOCKS5. Прокси видит ваш IP и запрошенные домены.'} Если соединение прервётся, Vela не перейдёт на прямой доступ.</p>
      ${info}
      ${route.phase === 'error' ? ' <button class="primary" data-do="retryRoute">Повторить</button>' : route.tor && route.phase === 'ready' ? '<button class="primary" data-do="checkRoute">Проверить Tor</button>' : ''}
      <button class="second" data-do="endRoute">Завершить защищённый сеанс</button>`;
  }
  if (s.tor === false)
    return `<p class="notice">${s.android ? 'Обновите Android System WebView для защищённого подключения.' : 'Для этого режима нужна macOS 14 или новее.'}</p>`;
  if (route)
    return `<button class="primary" data-do="protected">Новая вкладка · ${routeName()}</button>
    <p class="notice">Для смены подключения завершите текущий сеанс.</p>${info}`;
  return `<div class="tor-entry"><h3>Суперприватный режим</h3>
    <p class="notice">Встроенный Tor скрывает ваш IP от сайтов. Отдельная установка не нужна.</p>
    <button class="primary" data-do="protected">${icon('ShieldCheck', 17)}Открыть через Tor</button>
    <details class="route-config"><summary>Использовать свой прокси</summary>
      <form data-form="proxy" autocomplete="off">
        <label for="proxy-address">Адрес SOCKS5 и порт</label>
        <input id="proxy-address" name="proxy" placeholder="127.0.0.1:1080" spellcheck="false" autocapitalize="off" maxlength="264" required>
        <small>Без логина и пароля. Только на этот сеанс. Соединение через прокси заменяет Tor.</small>
        <div class="proxy-error" role="alert"></div><button type="submit" class="second">Подключить прокси</button>
      </form>
    </details>${info}</div>`;
}

export function createRoutes({ api, send, canAdd, close }) {
  let serial = 0;
  function start(proxy = null, target = null) {
    if (s.tor === false)
      return api.toast(
        s.android ? 'Обновите Android System WebView' : 'Для этого режима нужна macOS 14 или новее'
      );
    if (s.android && !s.protectedWindow) {
      api.dismissAll();
      send('launchProtected', { proxy, url: target?.url || null, skin: s.theme, engine: s.settings.engine });
      return;
    }
    if (!canAdd()) return api.toast('Закройте несколько вкладок');
    if (target && s.route && !s.route.tor)
      return api.toast('Для .onion завершите сеанс прокси и выберите Tor');
    api.dismissAll();
    const fresh = !s.route;
    if (fresh) s.route = { token: ++serial, tor: proxy === null, phase: 'connecting', proxy };
    newTab(page('home'), true, s.route.token);
    if (target) {
      if (s.route.phase === 'ready') {
        active().stack.push(target);
        active().idx = 1;
      } else active().queued = target;
    }
    api.render('tabs');
    if (fresh) send('startRoute', { token: s.route.token, proxy });
  }
  function init(msg) {
    if (!msg.protected) return;
    s.protectedWindow = true;
    s.closed = [];
    s.queries = [];
    s.history = [];
    s.bookmarks = [];
    s.quick = [];
    s.space = 0;
    const sp = s.spaces[0];
    s.spaces = [sp];
    sp.tabs = [{ uid: 0, empty: true, priv: true, stack: [page('home')], idx: 0 }];
    sp.active = 0;
    if (Object.hasOwn(themes, msg.routeSkin)) s.theme = msg.routeSkin;
    if (Object.hasOwn(engines, msg.routeEngine)) s.settings.engine = msg.routeEngine;
    s.layout = 'top';
    const proxy = msg.routeProxy ?? null;
    start(proxy, msg.routeTarget ? realPage(msg.routeTarget, '', !proxy) : null);
  }
  function event(msg) {
    const route = s.route;
    if (!route || route.token !== msg.token) return;
    route.phase = msg.state;
    route.error = msg.message;
    if (msg.state === 'error') send('stopRoute', { token: route.token });
    const field = active().route && $('#query'),
      draft = field?.value,
      focused = field && document.activeElement === field;
    for (const t of tabs()) {
      if (msg.state === 'error' && t.live) {
        close(t, true);
        t.queued = current(t);
        t.idx = 0;
      }
      if (msg.state === 'ready' && t.queued) {
        t.stack = [page('home'), t.queued];
        t.idx = 1;
        t.queued = null;
      }
    }
    if (active().route) {
      api.render('instant');
      if (draft && $('#query')) {
        $('#query').value = draft;
        if (focused) $('#query').focus({ preventScroll: true });
      }
      if (!focused) api.refreshPanel();
    }
  }
  function finish(t) {
    if (!t.route || tabs().some((x) => x !== t)) return;
    send('stopRoute', { token: t.route });
    s.route = null;
    if (s.protectedWindow) send('leaveProtected');
  }
  function command(cmd) {
    switch (cmd) {
      case 'protected':
        start();
        break;
      case 'retryRoute': {
        if (!s.route || s.route.phase !== 'error') break;
        const token = ++serial;
        for (const t of tabs()) t.route = token;
        s.route.phase = 'connecting';
        s.route.token = token;
        api.dismissAll();
        api.render('instant');
        send('startRoute', { token, proxy: s.route.proxy });
        break;
      }
      case 'checkRoute':
        if (active().route && s.route?.tor && s.route.phase === 'ready')
          api.navigate(realPage('https://check.torproject.org/'));
        break;
      case 'endRoute':
        if (s.protectedWindow) send('leaveProtected');
        else api.endRoute();
        break;
      default:
        return false;
    }
    return true;
  }
  return { start, init, event, command, finish };
}
