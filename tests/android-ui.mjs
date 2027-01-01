// The native WebViews receive only the commands collected by this shell fixture.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const browser = await chromium.launch({ channel: 'chrome' });
const url = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const page = await browser.newPage({
  viewport: { width: 360, height: 736 },
  hasTouch: true,
  locale: 'ru-RU',
  reducedMotion: 'reduce',
});
const errors = [];
page.setDefaultTimeout(4000);
page.setDefaultNavigationTimeout(30000);
page.on('pageerror', (e) => errors.push(e.message));
page.on('request', (r) => {
  if (/^https?:/.test(r.url())) errors.push('Remote navigation in shell');
});
await page.addInitScript(() => {
  window.commands = [];
  window.ipc = {
    postMessage(raw) {
      const packet = JSON.parse(raw);
      commands.push(packet);
      const send = (msg) => queueMicrotask(() => window.__vela(msg));
      if (packet.cmd === 'ready') {
        send({
          kind: 'ready',
          testing: true,
          version: '0.7.0',
          android: true,
          inAppUpdate: true,
          isolatedScripts: false,
          privateSupported: location.hash !== '#old',
        });
        send({ kind: 'aiStatus', connection: null, canRemember: true, remembered: false });
      }
      if (packet.cmd === 'extensions') {
        const { op } = packet.request;
        const data =
          op === 'inspect'
            ? {
                name: '<img src=x onerror=alert(1)>',
                version: '1.0',
                id: 'a'.repeat(32),
                sites: ['https://example.org/*'],
                permissions: [],
                optional: [],
                javascript: true,
              }
            : op === 'list'
              ? []
              : null;
        send({ kind: 'extensions', call: packet.call, data });
      }
      if (packet.cmd === 'checkUpdates')
        send({ kind: 'release', result: { status: 'available', tag: 'v0.8.0' } });
      if (packet.cmd === 'wallet')
        send({ kind: 'wallet', call: packet.call, data: { exists: false, unlocked: false } });
      if (packet.cmd === 'open') {
        send({
          kind: 'state',
          id: packet.id,
          title: 'Fixture',
          url: packet.url,
          loading: false,
          finished: true,
        });
      }
    },
  };
});
const q = (sel) => page.locator(sel);
const tap = (cmd) =>
  q('[data-do="' + cmd + '"]:visible')
    .first()
    .tap();
const inMenu = (cmd) => q('#drawer [data-do="' + cmd + '"]').tap();
const count = () => q('#phone-bar [data-do=tabs] span').innerText();
const back = () => page.evaluate(() => window.__velaBack());
const last = (cmd) => page.evaluate((name) => commands.findLast((e) => e.cmd === name), cmd);
const waitToolbar = () => q('.toolbar [data-do=reload]').waitFor();
async function checkFit(label) {
  const result = await page.evaluate(() => {
    const bad = [];
    for (const node of document.querySelectorAll(
      '.toolbar button, #urlbar, #phone-bar button,.theme-pick,#query'
    )) {
      const r = node.getBoundingClientRect();
      if (!r.width) continue;
      if (r.x < -1 || r.right > innerWidth + 1 || r.width < 30 || r.height < 30)
        bad.push([node.dataset.do || node.id, r.x, r.width, r.height]);
    }
    const area = document.getElementById('web').getBoundingClientRect();
    const bar = document.querySelector('.toolbar').getBoundingClientRect(),
      nav = document.getElementById('phone-bar').getBoundingClientRect();
    if (area.top < bar.bottom - 1 || area.bottom > nav.top + 1 || area.height < 90)
      bad.push(['web', area.top, area.bottom, bar.bottom, nav.top]);
    return bad;
  });
  assert.deepEqual(result, [], label);
}
try {
  for (const [theme, width, height] of [
    ['north', 320, 600],
    ['dawn', 390, 808],
    ['orbit', 384, 784],
    ['orbit', 412, 884],
    ['north', 800, 372],
    ['dawn', 820, 1100],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto('about:blank');
    await page.goto(url + '#' + theme);
    await q('#phone-bar').waitFor();
    assert.equal(await q('body').getAttribute('data-theme'), theme);
    assert.equal(await count(), '0');
    assert.equal(await q('.tablist,.horizontal,#side,.travel,.who,.top-download').count(), 0);
    await checkFit('home ' + width);
    if (width === 390) {
      await q('#query').fill('пирог с капустой');
      await page.setViewportSize({ width, height: 425 });
      await q('.engine').tap();
      await q('#engine-menu').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'query');
      const button = await q('.engine').boundingBox();
      const popup = await q('#engine-menu').boundingBox();
      assert.ok(popup.y >= 0 && popup.y + popup.height <= 425);
      assert.ok(
        Math.min(Math.abs(popup.y + popup.height - button.y), Math.abs(popup.y - button.y - button.height)) <
          20
      );
      await q('#engine-menu [data-do="engineSet:yandex"]').tap();
      assert.equal(await q('#query').inputValue(), 'пирог с капустой');
      assert.equal(await q('#engine-menu').count(), 0);
      await page.setViewportSize({ width, height });
      await q('#query').fill('');
      await page.keyboard.press('Escape');
    }
    if (width === 320 || height < 400) {
      await tap('menu');
      await inMenu('extensions');
      await inMenu('extSample');
      const preview = q('.extension-preview');
      await preview.waitFor();
      assert.match(await preview.innerText(), /общей среде/);
      assert.equal(await preview.locator('img').count(), 0);
      assert.equal(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
      assert.equal((await last('extensions')).request.op, 'inspect');
      await inMenu('extCancel');
      await q('#ext-package').waitFor({ state: 'attached' });
      await inMenu('dismiss');
      await q('#drawer').waitFor({ state: 'hidden' });
      await tap('menu');
      await inMenu('help');
      await inMenu('releaseCheck');
      await inMenu('releaseInstall');
      assert.equal(await last('installUpdate'), undefined);
      await inMenu('releaseConfirm');
      assert.deepEqual(await last('installUpdate'), { cmd: 'installUpdate', tag: 'v0.8.0' });
      await page.evaluate(() => window.__vela({ kind: 'installation', status: 'permissionNeeded' }));
      assert.match(await q('.release-card').innerText(), /Android/);
      await page.evaluate(() =>
        window.__vela({ kind: 'installation', status: 'failed', reason: 'canceled' })
      );
      assert.equal(await last('restartUpdate'), undefined);
      await inMenu('releaseSkip');
      await inMenu('dismiss');
      await q('#drawer').waitFor({ state: 'hidden' });
    }
    if (theme === 'orbit') {
      assert.equal(await q('.theme-pick,.sets,.foot').count(), 0);
      await tap('menu');
      await inMenu('appearance');
      assert.equal(await q('#drawer [data-do^="layout:"]').count(), 0);
      await q('#drawer .design-foot [data-do=dismiss]').tap();
      await q('#drawer').waitFor({ state: 'hidden' });
    }
    await q('#urlbar').fill('example.org');
    await q('#urlbar').press('Enter');
    await waitToolbar();
    assert.equal((await last('open')).url, 'https://example.org/');
    await checkFit('page ' + width);
    await tap('reload');
    assert.equal((await last('navigate')).action, 'reload');
    await tap('menu');
    assert.equal(await back(), true);
    await q('#drawer').waitFor({ state: 'hidden' });
    assert.equal(await q('#urlbar').inputValue(), 'https://example.org/');
    await page.evaluate(() => window.__vela({ kind: 'external', url: 'https://example.net/second' }));
    await page.waitForFunction(
      () => document.querySelector('#phone-bar [data-do=tabs] span').innerText === '2'
    );
    assert.equal((await last('open')).url, 'https://example.net/second');
    await page.evaluate(() => window.__vela({ kind: 'external', url: 'javascript:alert(1)' }));
    assert.equal(await count(), '2');
    await tap('tabs');
    assert.equal(await q('#drawer .listing').count(), 2);
    await inMenu('split');
    await q('#drawer [data-do^="pairTab:"]').first().tap();
    await q('#drawer').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => window.commands.findLast((e) => e.cmd === 'show')?.layout?.beside);
    const { layout } = await last('show');
    const { area, beside } = layout;
    const stacked = width < 660;
    assert.equal(await q('#divider').getAttribute('aria-orientation'), stacked ? 'horizontal' : 'vertical');
    assert(stacked ? area.y + area.h < beside.area.y : area.x + area.w < beside.area.x);
    await page.evaluate((id) => window.__vela({ kind: 'focus', id }), beside.id);
    await page.waitForFunction(
      (id) => window.commands.findLast((e) => e.cmd === 'show')?.layout?.id === id,
      beside.id
    );
    const nextLayout = (await last('show')).layout;
    assert.equal(nextLayout.beside.id, layout.id);
    assert.deepEqual(nextLayout.area, beside.area, 'focus must not relocate the views');
    assert.deepEqual(nextLayout.beside.area, area);
    assert.equal(await q('#urlbar').inputValue(), 'https://example.org/');
    await tap('swapPanes');
    await page.waitForFunction(({ x, y }) => {
      const area = window.commands.findLast((e) => e.cmd === 'show').layout.area;
      return x === area.x && y === area.y;
    }, area);
    await tap('expandPane:' + beside.id);
    await q('#pair').waitFor({ state: 'hidden' });
    assert.equal(await count(), '2');
    await tap('tabs');
    await q('#drawer [data-do^="tab:"]').first().tap();
    await q('#drawer').waitFor({ state: 'hidden' });
    assert.equal(await q('#urlbar').inputValue(), 'https://example.org/');
    await tap('assistant');
    await q('#ai-config').waitFor();
    await page.waitForFunction(() => {
      const a = document.querySelector('#assistant').getBoundingClientRect(),
        web = document.getElementById('web').getBoundingClientRect();
      return innerWidth >= 700 ? web.right <= a.left + 1 : web.bottom <= a.top + 1;
    });
    assert.equal(await back(), true);
    await q('#assistant').waitFor({ state: 'hidden' });
    await tap('menu');
    await inMenu('private');
    await q('body.incognito').waitFor();
    await q('#urlbar').fill('https://example.com/test');
    await q('#urlbar').press('Enter');
    await waitToolbar();
    assert.equal((await last('open')).private, true);
    assert.equal(await q('.ai-tool').count(), 0);
    await checkFit('private ' + width);
    await tap('menu');
    assert.equal(await q('#drawer [data-do="extensions"]').count(), 0);
    await inMenu('dismiss');
    await q('#drawer').waitFor({ state: 'hidden' });
    assert.equal(await back(), true);
    assert.equal(await back(), true);
    await q('body:not(.incognito)').waitFor();
    assert.equal(await count(), '2');
  }
  await page.goto('about:blank');
  await page.goto(url + '#old');
  await tap('menu');
  await inMenu('private');
  assert.match(await q('#snack').innerText(), /WebView/);
  assert.equal(await count(), '0');
  assert.equal(await q('body.incognito').count(), 0);
  await page.keyboard.press('Escape');
  await q('#drawer').waitFor({ state: 'hidden' });
  await tap('menu');
  await inMenu('settings');
  await q('.preferences [data-do=importData]').tap();
  assert.equal(await q('#wallet [data-wallet=profiles]').count(), 0);
  assert.equal(await q('#wallet [data-wallet=file]').count(), 1);
  assert.equal(await q('#wallet [data-wallet=csv]').count(), 1);
  assert.equal(await back(), true);
  await q('#wallet').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(
    'Android shell · touch, navigation, external links, private tabs, import and AI on six sizes OK'
  );
} finally {
  await browser.close();
}
