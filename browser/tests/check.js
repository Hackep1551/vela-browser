async function check(
  { online, tor, proxy, extensions, base, restarting, linux, windows, search, localModel, localSite },
  assistantCheck,
  walletCheck,
  extensionCheck
) {
  const $ = (q) => document.querySelector(q);
  const buttons = (name) => [...document.querySelectorAll('[data-do="' + name + '"]')];
  const btn = (name) =>
    buttons(name).find((b) => b.getClientRects().length && !b.closest('dialog:not([open])'));
  const click = (name) => {
    const el = btn(name);
    if (!el || el.disabled)
      throw Error(
        'missing ' +
          name +
          ' / ' +
          label() +
          ' / ' +
          ($('#drawer').open ? $('#drawer').dataset.page : 'closed')
      );
    el.click();
  };
  const send = (step) => window.ipc.postMessage(JSON.stringify({ cmd: 'check', step }));
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const assert = (ok, label) => {
    if (!ok) throw Error(label);
  };
  const count = () => document.querySelectorAll('.tab').length;
  const addr = () => $('#urlbar')?.value || '';
  const selected = () => $('.tab.selected')?.dataset.id;
  const label = () => $('.tab.selected .tabselect')?.title || '';
  const settled = () =>
    !$('.tab.selected .load-ring') && !$('.load-line.running') && !$('.web-cover .actions');
  const wait = async (fn, name, limit = 6000) => {
    const deadline = Date.now() + limit * (linux ? 4 : 1);
    do {
      if (fn()) return;
      await pause(55);
    } while (Date.now() < deadline);
    throw Error(
      name +
        ' | ' +
        label().slice(0, 65) +
        ' | ' +
        ($('.web-cover p')?.innerText || '') +
        ' | ' +
        addr().slice(0, 110)
    );
  };
  const checked = async (step, waitForResult = 0) => {
    const until = Date.now() + waitForResult;
    await Promise.resolve(); // send after the shell's queued geometry update
    do {
      const ok = new Promise((resolve) =>
        window.addEventListener('vela-check', (event) => resolve(event.detail), { once: true })
      );
      send(step);
      if (await Promise.race([ok, pause(linux ? 14000 : 3500).then(() => false)])) return;
      if (Date.now() >= until) throw Error('failed ' + step);
      await pause(100);
    } while (true);
  };
  const enter = (url, sel = '#urlbar') => {
    const input = $(sel);
    input.focus();
    input.value = url;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
    );
  };
  const dismiss = async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => !$('dialog[open]'), 'close panel');
  };
  const complete = async (title) => {
    await pause(40);
    await wait(() => label().includes(title) && settled(), 'navigation ' + title, online ? 30000 : 7000);
    send('loaded ' + title);
    await pause(70);
  };
  window.addEventListener('error', (e) => send('fail ' + e.message));
  window.addEventListener('unhandledrejection', (e) => send('fail ' + String(e.reason)));
  try {
    if (restarting) {
      await complete('Vela Second');
      assert(document.body.dataset.theme === 'dawn' && $('#side'), 'appearance survived');
      assert(count() === 2 && addr() === base + '/second', 'only normal tabs restored');
      await checked('one-active');
      const data = JSON.parse(localStorage.getItem('vela-browser.v1'));
      assert(
        data.bookmarks.some((it) => it.url === base + '/first'),
        'restored bookmark'
      );
      assert(!JSON.stringify(data).includes(base + '/private'), 'no private address on disk in shell');
      click('tab:' + document.querySelector('.tab:not(.selected)').dataset.id);
      await complete('Vela Second');
      send('session, appearance and lazy reload ok');
      send('pass');
      return;
    }
    await wait(() => $('#query') && $('.horizontal'), 'new tab');
    if (!online && !tor && !proxy && !search && !extensions) {
      await document.fonts.ready;
      const fonts = await document.fonts.load('500 15px inter', 'Vela Браузер');
      assert(fonts.length > 0, 'local interface fonts');
      const art = new Image();
      const wall = document.body.style.getPropertyValue('--north').trim();
      assert(wall.startsWith('url("') && wall.endsWith('")'), 'local background URL');
      art.src = wall.slice(5, -2);
      assert(
        windows ? art.src.startsWith('data:image/webp;base64,') : art.src.endsWith('/theme/north.webp'),
        'local background source'
      );
      await art.decode();
      assert(art.naturalWidth > 1000, 'local background');
      send('local theme and fonts ok');
    }
    assert(count() === 0 && !$('.foot,.sets,.quick'), 'empty start');
    click('new');
    assert(count() === 1 && !!selected(), 'visible tab on plus');
    click('close:' + selected());
    assert(count() === 0 && $('#query'), 'last close leaves start without a tab');
    $('#snack')?.classList.remove('show');
    click('new');
    assert(count() === 1, 'initial tabs');
    const first = selected();
    if (proxy) {
      click('privacy');
      const input = $('#proxy-address');
      input.closest('details').open = true;
      input.value = base;
      input.form.requestSubmit();
      await wait(() => $('.route-status.ready'), 'proxy ready');
      const destination = 'http://retry.vela.example/';
      enter(destination, '#query');
      await wait(() => $('.web-cover .actions'), 'failed protected navigation', 10500);
      assert(addr() === destination && !$('.protected-start'), 'keep protected URL on failure');
      send('proxy refused, retry available');
      await checked('proxy-retry');
      click('reload');
      await complete('Proxy fixture loaded');
      assert(addr() === destination, 'retry opened intended protected address');
      assert(!JSON.stringify(localStorage).includes('retry.vela.example'), 'persisted protected URL');
      click('privacy');
      click('endRoute');
      assert(count() === 1 && selected() === first, 'closed proxy session');
      send('pass');
      return;
    }
    if (tor) {
      click('menu');
      click('protected');
      await wait(() => $('.route-status.ready,.route-status.error'), 'connect', 125000);
      assert($('.route-status.ready'), 'Tor bootstrap');
      send('Tor network ready');
      click('checkRoute');
      await wait(
        () =>
          !$('.load-line.running') &&
          !$('.tab.selected .load-ring') &&
          (label().includes('Tor') || $('.web-cover .actions')),
        'page loaded',
        65000
      );
      if ($('.web-cover .actions')) throw Error('Route check ' + $('.web-cover p').textContent);
      await wait(() => /Congratulations|Поздравляем/i.test(label()), 'Tor Project result', 24000);
      await checked('tor-exit', 12000);
      send('Tor Project confirmed protected WebView');
      assert(!JSON.stringify(localStorage).includes('check.torproject.org'), 'private url persisted');
      click('new');
      assert(!!$('.protected-start'), 'mode inherited');
      click('privacy');
      click('endRoute');
      assert(count() === 1 && selected() === first && !$('.private-tag'), 'closed protected session');
      send('pass');
      return;
    }
    if (!online && !search && !localModel) {
      click('menu');
      click('help');
      click('releaseCheck');
      await wait(() => $('.release-card[data-state="current"]'), 'release status');
      assert(!btn('releaseOpen') && count() === 1, 'no download or navigation after check');
      await dismiss();
      send('manual release check ok');
    }
    if (extensions) {
      await extensionCheck({
        base,
        windows,
        $,
        assert,
        click,
        btn,
        checked,
        enter,
        wait,
        pause,
        send,
        complete,
        dismiss,
        selected,
      });
      send('pass');
      return;
    }
    if (search || localModel) {
      await assistantCheck({
        base,
        windows,
        $,
        assert,
        click,
        checked,
        enter,
        wait,
        pause,
        send,
        search,
        localModel,
        localSite,
      });
      send('pass');
      return;
    }
    if (online) {
      enter('https://example.com/', '#query');
      await complete('Example Domain');
      assert(addr().startsWith('https://example.com/'), 'example.com address');
      click('new');
      enter('https://www.rust-lang.org/');
      await wait(
        () =>
          /Rust/i.test(label()) &&
          settled() &&
          !/^www\.rust-lang\.org$/i.test(label()) &&
          !/^rust-lang\.org$/i.test(label()),
        'Rust page',
        32000
      );
      send('loaded Rust website · ' + label());
      assert(count() === 2 && addr().startsWith('https://'), 'real HTTPS pages');
      click('tab:' + first);
      await wait(() => label() === 'Example Domain', 'return example');
      send('pass');
      return;
    }
    enter(base + '/first', '#query');
    await complete('Vela First');
    if (windows) await checked('prompts-on');
    await checked('prepare');
    await assistantCheck({ base, windows, $, assert, click, checked, enter, wait, pause, send });
    await walletCheck({ $, wait, checked, pause, assert, send, click, windows });
    assert($('#prefs-filter') && count() === 2, 'dedicated settings tab');
    click('close:' + selected());
    await wait(() => selected() === first, 'return to site from settings');
    await checked('prepare');
    click('bookmark');
    assert($('.lit'), 'bookmark star');
    click('new');
    assert(count() === 2 && $('#query'), 'second tab');
    const second = selected();
    enter(base + '/second');
    await complete('Vela Second');
    click('tab:' + first);
    await pause(100);
    await checked('probe');
    send('form and scroll survived');
    click('menu');
    click('split');
    click('pairTab:' + second);
    await wait(() => !$('#drawer[open]') && !$('#pair').hidden, 'split panes');
    await checked('pair-active', 3300);
    if (windows) {
      await checked('memory-low', 1800);
      await checked('memory-normal', 1800);
    }
    click('swapPanes');
    await checked('pair-active', 1800);
    click('expandPane:' + first);
    await wait(() => $('#pair').hidden, 'normal window');
    await checked('probe');
    click('menu');
    click('history');
    click('peekHistory:0');
    await wait(() => !$('#peek').hidden && !$('#drawer[open]'), 'peek');
    await checked('peek-active', 3300);
    click('peekClose');
    await checked('probe', 1200);
    send('split, swap, preview and return to preserved page ok');
    const start = performance.now();
    for (let i = 0; i < 32; i++) {
      const even = i % 2 === 0;
      click('tab:' + (even ? second : first));
      await checked(even ? 'second-active' : 'first-active');
    }
    send('32 confirmed tab switches in ' + Math.round(performance.now() - start) + ' ms');
    await checked('probe');
    send('link');
    await complete('Vela Second');
    await wait(() => addr().endsWith('/second'), 'redirect');
    click('back');
    await complete('Vela First');
    click('forward');
    await complete('Vela Second');
    click('reload');
    await pause(350);
    await complete('Vela Second');
    click('home');
    assert($('#query'), 'home');
    click('forward');
    await complete('Vela Second');
    click('flip');
    assert($('#side'), 'side layout');
    click('collapse');
    assert(document.body.classList.contains('compact'), 'mini layout');
    click('flip');
    assert($('.horizontal'), 'top layout');
    click('menu');
    await pause(410);
    click('appearance');
    await wait(() => $('.timebox'), 'appearance opened');
    await pause(340);
    assert($('.timebox'), 'appearance preview for site');
    send('preview start');
    click('scene:dawn');
    click('layout:side');
    click('start:sets');
    await pause(230);
    $('.design-foot .primary').click();
    await wait(() => !$('#drawer[open]'), 'close editor');
    await wait(
      () =>
        !$('.studio') &&
        $('#side') &&
        document.body.dataset.theme === 'dawn' &&
        !document.body.classList.contains('customizing'),
      'return from preview'
    );
    send('style preview ok');
    send('resized');
    await wait(() => innerWidth < 1150, 'resize');
    click('close:' + second);
    assert(count() === 1, 'close second');
    await checked('counts');
    click('restore');
    await wait(() => $('.load-line.running') || settled(), 'restore tab');
    await complete('Vela Second');
    assert(count() === 2 && selected() === second, 'restore');
    click('privacy');
    await wait(() => btn('private'), 'open privacy controls');
    click('private');
    assert($('.private-start'), 'private start');
    assert(!btn('assistant') && $('#assistant').hidden, 'private chat disabled');
    const secret = selected();
    enter(base + '/private');
    await complete('Private empty');
    if (windows) await checked('prompts-off');
    click('close:' + secret);
    if (windows) await checked('prompts-on');
    click('menu');
    await pause(400);
    click('history');
    assert($('#drawer').innerText.includes('Vela First'), 'real history');
    assert(!$('#drawer').innerText.includes('Private'), 'private history');
    await dismiss();
    send('privacy, bookmarks and native history ok');
    if (windows) {
      click('menu');
      click('settings');
      click('passwords');
      const toggle = $('#drawer [data-pref="savePasswords"]');
      assert(toggle?.checked, 'password consent enabled by default');
      toggle.click();
      await checked('prompts-off');
      toggle.click();
      await checked('prompts-on');
      click('forgetLogins');
      assert(!!btn('eraseLogins'), 'credential deletion confirmation');
      click('prevpanel');
      assert(!btn('eraseLogins'), 'cancel credential deletion');
      send('password prompts verified in regular and private profiles');
      await dismiss();
      click('menu');
      click('settings');
      click('cache');
      click('flush');
      await wait(
        () => $('#snack.show')?.textContent.includes('Кэш сайтов очищен'),
        'clear WebView2 test cache'
      );
      await dismiss();
      send('engine cache cleared');
    }
    click('new');
    enter('sample.onion');
    await wait(() => $('#drawer[open]')?.dataset.page === 'privacy', 'onion address routed to privacy');
    assert($('#query') && btn('protected'), 'no onion search request');
    await dismiss();
    send('invalid onion never sent to search');
    enter('file:///forbidden-test');
    assert($('#query') && $('#snack.show'), 'invalid navigation blocked');
    click('close:' + selected());
    click('tab:' + first);
    await pause(90);
    assert(addr().endsWith('/second'), 'return active');
    click('menu');
    await pause(390);
    click('settings');
    const restore = $('[data-pref="restoreSession"]');
    assert(restore && !restore.checked, 'session opt in');
    restore.click();
    assert($('#prefs-filter') && !$('#drawer[open]') && count() === 3, 'settings tab reused');
    click('close:' + selected());
    click('privacy');
    await wait(() => btn('private'), 'reopen privacy controls');
    click('private');
    enter(base + '/private');
    await complete('Private empty');
    await wait(() => JSON.parse(localStorage.getItem('vela-browser.v1'))?.restoreSession, 'save profile');
    await pause(300);
    send('restart');
  } catch (e) {
    send('fail ' + e.message);
  }
}
