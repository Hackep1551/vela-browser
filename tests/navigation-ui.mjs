// Browser shell contract. The guest content and network are simulated here.
// The Rust binary exercises the real renderers with --check and --check-tor.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { chromium, webkit } from 'playwright';

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const target = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const errors = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });
const $ = (selector) => page.locator(selector);
const action = (cmd) =>
  $(' [data-do="' + cmd + '"]:visible')
    .first()
    .click();
const key = (button) => page.keyboard.press(button);
const closeDrawer = async () => {
  await key('Escape');
  await $('#drawer').waitFor({ state: 'hidden' });
};
const calls = (cmd) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), cmd);
const last = async (cmd) => (await calls(cmd)).at(-1);
const incoming = (reply) => page.evaluate((reply) => window.__vela(reply), reply);
const entered = async () => {
  await $('#query').waitFor();
  await page.waitForTimeout(240);
};
const drawer = async () => {
  await action('menu');
  await $('#drawer[open]').waitFor();
  await page.waitForTimeout(300);
};
const count = () => $('.tab').count();
page.setDefaultTimeout(4000);
page.setDefaultNavigationTimeout(30000);
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.log(e.stack);
});
page.on('request', (r) => {
  if (/^https?:/.test(r.url())) errors.push('network from shell');
});
await page.addInitScript(() => {
  window.calls = [];
  window.ipc = {
    postMessage(raw) {
      const call = JSON.parse(raw);
      window.calls.push(call);
      if (call.cmd === 'ready')
        queueMicrotask(() =>
          window.__vela({
            kind: 'ready',
            version: '0.9.0',
            windows: true,
            frame: true,
            tor: true,
            testing: true,
          })
        );
      if (call.cmd === 'open')
        queueMicrotask(() =>
          window.__vela({
            kind: 'state',
            id: call.id,
            url: call.url,
            title: 'Test',
            finished: true,
            loading: false,
          })
        );
    },
  };
});
try {
  await page.goto(target);
  await entered();
  assert.deepEqual(await last('darkSites'), { cmd: 'darkSites', enabled: false });
  await key('F2');
  const darkSites = $('#drawer [data-pref="darkSites"]');
  await darkSites.check();
  assert.deepEqual(await last('darkSites'), { cmd: 'darkSites', enabled: true });
  assert.equal((await calls('open')).length, 0);
  await page.reload();
  await entered();
  assert.deepEqual(await last('darkSites'), { cmd: 'darkSites', enabled: true });
  await key('F2');
  assert.equal(await darkSites.isChecked(), true);
  await darkSites.uncheck();
  assert.equal((await last('darkSites')).enabled, false);
  await closeDrawer();
  assert.equal(await count(), 0);
  assert.equal(await $('.foot,.quick,.theme-pick,.collections,.sets').count(), 0);
  await key('Control+w');
  assert.equal(await count(), 0);
  await drawer();
  await page.mouse.click(50, 300);
  await $('#drawer').waitFor({ state: 'hidden' });
  await drawer();
  await closeDrawer();
  await action('new');
  assert.equal(await count(), 1);
  await page.keyboard.type('how to cook');
  assert.equal(await $('#query').inputValue(), 'how to cook');
  await page.waitForTimeout(300);
  const first = await last('suggest');
  assert.equal(first.text, 'how to cook');
  await $('#query').fill('как приготовить');
  await page.waitForTimeout(310);
  const second = await last('suggest');
  await incoming({ kind: 'suggestions', call: first.call, items: ['stale'] });
  assert.doesNotMatch(await $('#suggestions').innerText(), /stale/);
  await incoming({
    kind: 'suggestions',
    call: second.call,
    items: ['как приготовить борщ', 'как приготовить борщ', 'как приготовить плов'],
  });
  assert.equal(await $('.online').count(), 2);
  await action('engine');
  const box = await $('.engine').boundingBox(),
    menu = await $('#engine-menu').boundingBox();
  assert.ok(menu.x >= box.x - 8 && menu.y >= box.y + box.height && menu.y < box.y + box.height + 30);
  assert.equal(await $('#drawer[open]').count(), 0);
  await action('engineSet:yandex');
  assert.equal(await $('#query').inputValue(), 'как приготовить');
  await page.waitForTimeout(300);
  assert.equal((await last('suggest')).engine, 'yandex');
  await incoming({
    kind: 'suggestions',
    call: (await last('suggest')).call,
    items: ['как приготовить борщ'],
  });
  await key('ArrowDown');
  await key('ArrowDown');
  await key('Enter');
  const link = new URL((await last('open')).url);
  assert.equal(link.hostname, 'ya.ru');
  assert.equal(link.searchParams.get('text'), 'как приготовить борщ');
  await drawer();
  assert.equal((await last('show')).layout.covered, true);
  await page.mouse.click(151, 409);
  await $('#drawer').waitFor({ state: 'hidden' });
  assert.equal((await last('show')).layout.covered, false);
  await drawer();
  await closeDrawer();
  await drawer();
  await action('settings');
  await $('#prefs-filter').waitFor();
  assert.equal(await count(), 2);
  assert.equal(await $('#urlbar').inputValue(), 'vela://settings');
  assert.equal((await last('show')).layout.id, null);
  assert.equal((await calls('open')).length, 1);
  await $('#prefs-filter').fill('пароли');
  assert.equal(await $('.prefs-list section:visible').count(), 1);
  await key('F2');
  await $('#drawer[open]').waitFor();
  await action('scene:dawn');
  await closeDrawer();
  await $('#prefs-filter').waitFor();
  assert.equal(await $('#prefs-filter').inputValue(), 'пароли');
  assert.equal(await $('.prefs-list section:visible').count(), 1);
  await key('Control+,');
  assert.equal(await count(), 2);
  await $('#prefs-filter').fill('');
  await $('[data-pref=suggestions]').click();
  await key('Control+t');
  await key('Control+k');
  assert.equal(await $('.query-row.past').count(), 1);
  assert.match(await $('#suggestions').innerText(), /как приготовить борщ/);
  assert.doesNotMatch(await $('#suggestions').innerText(), /YouTube|GitHub|Telegram/);
  const n = (await calls('suggest')).length;
  await $('#query').fill('cooking');
  await page.waitForTimeout(310);
  assert.equal((await calls('suggest')).length, n);
  await $('#query').fill('');
  await $('.forget-query').click();
  assert.equal(await $('.query-row.past').count(), 0);
  await key('Escape');
  await key('Control+,');
  await $('[data-pref=suggestions]').click();
  await key('Control+Shift+n');
  await entered();
  await $('#query').fill('private example');
  await page.waitForTimeout(300);
  assert.equal((await calls('suggest')).length, n);
  await key('Enter');
  assert.equal((await last('open')).private, true);
  await drawer();
  await action('protected');
  const route = await last('startRoute');
  assert.equal(route.proxy, null);
  await $('#query').fill('secret.example');
  await key('Enter');
  assert.equal((await calls('open')).length, 2);
  await incoming({ kind: 'route', state: 'ready', token: route.token, tor: true });
  const request = await last('open');
  assert.equal(request.url, 'https://secret.example/');
  assert.ok(request.private && request.route === route.token);
  await key('Control+t');
  await entered();
  await $('#query').fill('b'.repeat(56) + '.onion');
  await key('Enter');
  assert.equal((await last('open')).route, route.token);
  await key('Control+w');
  assert.equal((await calls('stopRoute')).length, 0);
  await key('Control+w');
  assert.equal((await last('stopRoute')).token, route.token);
  await key('Control+w');
  await key('Control+t');
  await action('privacy');
  await $('.route-config summary').click();
  await $('#proxy-address').fill('127.0.0.1:1090');
  await $('.route-config [type=submit]').click();
  const own = await last('startRoute');
  assert.equal(own.proxy, '127.0.0.1:1090');
  await incoming({ kind: 'route', token: own.token, state: 'error', message: 'Offline' });
  await $('#query').fill('must stay private');
  await key('Enter');
  assert.equal((await calls('open')).length, 4);
  await action('retryRoute');
  const retry = await last('startRoute');
  assert.notEqual(retry.token, own.token);
  await incoming({ kind: 'route', state: 'ready', token: own.token });
  assert.equal((await calls('open')).length, 4);
  await incoming({ kind: 'route', state: 'ready', token: retry.token, tor: false });
  assert.equal((await last('open')).route, retry.token);
  await action('privacy');
  await action('endRoute');
  await page.waitForTimeout(320);
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(localStorage)),
    /private.example|secret.example|\.onion|127\.0\.0\.1|private\+example|private%20example|must%20stay/
  );
  const c = await $('.caption-room').boundingBox();
  assert.ok(c.width >= 40);
  await page.mouse.click(c.x + 10, c.y + 6);
  assert.equal((await last('window')).action, 'drag');
  await action('frame:maximize');
  await incoming({ kind: 'maximized', value: true });
  assert.equal(await $('[data-do="frame:maximize"]').getAttribute('aria-label'), 'Восстановить');
  // A settings change before opening the library must preserve valid items
  // and still reject unsupported URLs and temporary sign-in pages.
  await incoming({ kind: 'closing' });
  await page.evaluate(() => {
    localStorage.setItem('vela-browser.v1', JSON.stringify({
      queries: [],
      bookmarks: [{ url: 'https://example.org/kept' }, { url: 'file:///local' }],
      history: [{ url: 'https://example.org/read' }, { url: 'https://auth.openai.com/authorize' }],
    }));
  });
  await page.reload();
  await entered();
  await key('Control+,');
  await $('#prefs-look [data-pref="darkSites"]').check();
  await incoming({ kind: 'closing' });
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vela-browser.v1')));
  assert.deepEqual(saved.bookmarks.map((p) => p.url), ['https://example.org/kept']);
  assert.deepEqual(saved.history.map((p) => p.url), ['https://example.org/read']);
  assert.deepEqual(errors, []);
  console.log(
    'Navigation · menus, empty strip, settings, search history, suggestions, Tor and proxy lifetimes OK'
  );
} finally {
  await browser.close();
}
