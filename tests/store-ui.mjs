// Exercise both ways into the store without opening any remote pages.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const shell = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const home = 'https://chromewebstore.google.com/';
const first = 'a'.repeat(32),
  other = 'b'.repeat(32);
const listing = home + 'detail/пример/' + first;
const failures = [];
async function run(android, theme, width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    locale: 'ru-RU',
    hasTouch: android,
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(5500);
  page.setDefaultNavigationTimeout(30000);
  page.on('pageerror', (err) => failures.push(err.message));
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) failures.push('Remote request from interface');
  });
  await page.addInitScript(
    ({ android }) => {
      window.calls = [];
      window.rows = [];
      window.behavior = '';
      window.show = (url, id = window.tab) => {
        window.__vela({ kind: 'state', id, title: 'Fixture', url, loading: false, finished: true });
      };
      window.ipc = {
        postMessage(raw) {
          const msg = JSON.parse(raw);
          window.calls.push(msg);
          const respond = (payload) => queueMicrotask(() => window.__vela(payload));
          if (msg.cmd === 'ready')
            respond({
              kind: 'ready',
              testing: true,
              android,
              windows: !android,
              isolatedScripts: true,
              version: '0.8.0',
              privateSupported: true,
            });
          if (msg.cmd === 'open') {
            window.tab = msg.id;
            queueMicrotask(() => window.show(msg.url, msg.id));
          }
          if (msg.cmd !== 'extensions') return;
          const { op, id } = msg.request;
          const reply = (data, error = '') => respond({ kind: 'extensions', call: msg.call, data, error });
          if (op === 'store') {
            const key = id;
            window.info = {
              webStore: true,
              authorship: true,
              id: key,
              version: '1.0',
              name: '<img src=x onerror=alert(1)>',
              sites: ['https://example.org/*'],
              permissions: [],
              optional: [],
              javascript: true,
              summary: 'Public sample',
            };
            if (window.behavior === 'error') return reply(null, 'Нужен фоновый процесс');
            if (window.behavior === 'mismatch') return reply({ ...window.info, id: 'p'.repeat(32) });
            if (window.behavior === 'stall') {
              const info = window.info;
              window.late = () => reply(info);
              return;
            }
            if (window.behavior === 'many')
              window.info = {
                ...window.info,
                sites: Array.from({ length: 80 }, (_, i) => 'https://' + i + '.example.org/*'),
                permissions: ['history', 'tabs', 'scripting'],
              };
            return reply(window.info);
          }
          if (op === 'install') window.rows = [{ info: window.info, id, enabled: true }];
          if (op === 'remove') window.rows = [];
          if (op === 'set') window.rows[0].enabled = msg.request.enabled;
          reply(['list', 'install', 'set', 'remove'].includes(op) ? window.rows : null);
        },
      };
    },
    { android }
  );
  const q = (sel) => page.locator(sel);
  const offer = q('#store-offer');
  const go = async (url) => {
    await q('#urlbar').fill(url);
    await q('#urlbar').press('Enter');
  };
  const action = async (name) => {
    const el = q(`[data-do="${name}"]:visible`).first();
    if (android) await el.tap();
    else await el.click();
  };
  const ops = (op) =>
    page.evaluate(
      (op) => window.calls.filter((c) => c.cmd === 'extensions' && c.request.op === op).map((c) => c.request),
      op
    );
  const change = async (url, behavior = '') => {
    await page.evaluate(
      ({ url, behavior }) => {
        window.behavior = behavior;
        window.show(url);
      },
      { url, behavior }
    );
  };
  const geometry = async () => {
    const fit = await page.evaluate(() => {
      const strip = document.querySelector('#store-offer');
      const s = strip.getBoundingClientRect(),
        web = document.querySelector('#web').getBoundingClientRect();
      return (
        s.height > 10 &&
        s.width <= innerWidth + 1 &&
        strip.scrollWidth <= strip.clientWidth + 1 &&
        Math.abs(s.bottom - web.top) <= 1 &&
        web.height > 75 &&
        [...strip.querySelectorAll('button')].every(
          (el) => el.getBoundingClientRect().right <= innerWidth + 1
        )
      );
    });
    assert(fit, theme + ' store geometry');
  };
  await page.goto(shell + '#' + theme);
  await q('#urlbar').waitFor();
  await action('menu');
  await q('#drawer [data-do=extensions]').click();
  await q('#ext-quick').waitFor();
  assert(await q('#ext-quick').isChecked());
  const field = q('#ext-search');
  await field.fill('https://not-google.test/detail/' + first);
  await field.press('Enter');
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.cmd === 'open')), false);
  assert.equal(await field.evaluate((el) => el.validity.valid), false);
  const query = theme === 'north' ? 'Theme for Reader' : theme === 'dawn' ? listing + '?tag=private' : '';
  await field.fill(query);
  const target =
    theme === 'north'
      ? home + 'search/Theme%20for%20Reader'
      : theme === 'dawn'
        ? new URL(listing).href
        : home;
  if (theme === 'north') await field.press('Enter');
  else await action('extStore');
  await page.waitForFunction(() => window.tab);
  assert.equal(await page.evaluate(() => window.calls.findLast((c) => c.cmd === 'open').url), target);
  if (theme !== 'dawn') assert(await offer.isHidden());
  // A store navigation can be a same-document History API update.
  await change(listing + '?hl=ru&ref=private#section');
  const add = q('[data-do="extStoreAdd:' + first + '"]');
  await add.waitFor();
  await geometry();
  const requests = await ops('store');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, first);
  assert(!('url' in requests[0]));
  assert.equal((await ops('install')).length, 0);
  assert.match(await offer.innerText(), /example.org/);
  assert.equal(await offer.locator('img').count(), 0);
  await action('extStoreAdd:' + first);
  await offer.getByText('Установлено', { exact: true }).waitFor();
  assert.deepEqual(await ops('install'), [{ op: 'install', id: first }]);
  await offer.locator('button').click();
  await q('.extension-entry').waitFor();
  assert.match(await q('.extension-entry').innerText(), /Chrome Web Store/);
  await action('extToggle:' + first);
  await q('.extension-switch[aria-checked=false]').waitFor();
  await action('dismiss');
  await q('#drawer').waitFor({ state: 'hidden' });
  await offer.getByText('Выключено').waitFor();
  await offer.locator('button').click();
  await action('extRemove:' + first);
  await action('extDelete:' + first);
  await q('#ext-quick').waitFor();
  await action('dismiss');
  await q('#drawer').waitFor({ state: 'hidden' });
  await q('[data-do="extStoreReview:' + first + '"]').waitFor();

  if (android) {
    await change(home + 'detail/test/' + other, 'stall');
    await q('#store-offer [data-do=extStoreStop]').waitFor();
    await page.waitForFunction(() => typeof window.late === 'function');
    await change(home + 'search/another');
    await offer.waitFor({ state: 'hidden' });
    assert((await ops('cancel')).length > 0);
    await page.evaluate(() => window.late());
    assert.equal(await q('.extension-preview').count(), 0);
    await change(listing, 'error');
    await offer.getByText('Нужен фоновый процесс').waitFor();
    assert.equal(await add.count(), 0);
    await change(home + 'detail/' + other, 'many');
    await q('[data-do="extStoreAdd:' + other + '"]').waitFor();
    await geometry();
    await action('extStoreMore');
    await q('.extension-preview').waitFor();
    assert.match(await q('.extension-preview').innerText(), /79.example.org/);
    await action('extCancel');
    await action('dismiss');
    await q('#drawer').waitFor({ state: 'hidden' });
  }
  const before = (await ops('store')).length;
  for (const invalid of [
    'https://chromewebstore.google.com.evil.test/detail/' + first,
    'https://evil.test/?url=' + listing,
    'https://chromewebstore.google.com/detail/' + first + '/extra',
    'http://chromewebstore.google.com/detail/' + first,
    home + 'search/' + first,
    home + 'detail/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  ]) {
    await change(invalid);
    await offer.waitFor({ state: 'hidden' });
  }
  // Leaving the catalog ends prefetch. A normal link requires a preview.
  await change('https://outside.example.org/');
  await page.waitForFunction(() =>
    document.querySelector('#urlbar').value.startsWith('https://outside.example.org/')
  );
  await change('https://chrome.google.com/webstore/detail/' + first, 'mismatch');
  const review = 'extStoreReview:' + first;
  await q('[data-do="' + review + '"]').waitFor();
  await page.waitForTimeout(850);
  assert.equal((await ops('store')).length, before);
  await action(review);
  await q('.extension-warning').waitFor();
  assert.match(await q('.extension-warning').innerText(), /не соответствует/);
  assert.equal(await q('.extension-preview').count(), 0);
  await action('dismiss');
  await q('#drawer').waitFor({ state: 'hidden' });
  await change(listing, 'stall');
  await action(review);
  await q('#drawer [data-do=extStoreStop]').waitFor();
  await action('dismiss');
  await q('#drawer').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.late());
  await page.waitForTimeout(100);
  assert.equal(await q('.extension-preview').count(), 0);
  await change(listing);
  await action(review);
  await q('.extension-preview').waitFor();
  assert.match(await q('.extension-preview').innerText(), /Подписи Chrome Web Store/);
  assert.equal((await ops('install')).length, 1);
  await action('extConfirm:' + first);
  await q('.extension-entry').waitFor();
  assert.equal((await ops('install')).length, 2);
  await q('#ext-quick').uncheck();
  await action('extStore');
  await q('#drawer').waitFor({ state: 'hidden' });
  const noAuto = (await ops('store')).length;
  await change(home + 'detail/other/' + other);
  await q('[data-do="extStoreReview:' + other + '"]').waitFor();
  await page.waitForTimeout(870);
  assert.equal((await ops('store')).length, noAuto);
  await action('menu');
  await q('#drawer [data-do=private]').click();
  await q('body.incognito').waitFor();
  await go(listing);
  await page.waitForTimeout(120);
  assert(await offer.isHidden());
  assert.equal((await ops('store')).length, noAuto);
  assert.deepEqual(failures, []);
  console.log('Store OK', theme, width, android ? 'Android' : 'desktop');
  await page.close();
}

try {
  await run(false, 'north', 1230, 790);
  await run(true, 'dawn', 320, 604);
  await run(true, 'orbit', 810, 385);
} finally {
  await browser.close();
}
