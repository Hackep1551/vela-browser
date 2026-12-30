// The shell never needs credentials to render sync, recall, preview, or grouping.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1230, height: 800 }, locale: 'ru-RU' });
const errors = [];
const $ = (s) => page.locator(s);
const action = async (cmd) => {
  const el = '[data-do="' + cmd + '"]:visible';
  const dialog = $('#drawer[open] ' + el);
  return ((await dialog.count()) ? dialog : $(el)).first().click();
};
const reply = (v) => page.evaluate((v) => window.__vela(v), v);
const calls = (cmd) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), cmd);
const key = (k) => page.keyboard.press(k);
const dismiss = async () => {
  if (await $('#drawer[open]').count()) {
    await key('Escape');
    await $('#drawer').waitFor({ state: 'hidden' });
  }
};
const open = async (url) => {
  await action('new');
  await $('#query').fill(url);
  await key('Enter');
  await $('.tab.selected:not(.loading)').waitFor();
};
page.setDefaultTimeout(7000);
page.setDefaultNavigationTimeout(30000);
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.error(e.stack);
});
page.on('request', (r) => {
  if (/^https?:/i.test(r.url())) errors.push('unexpected request from UI');
});
await page.addInitScript(() => {
  localStorage.setItem(
    'vela-browser.v1',
    JSON.stringify({
      history: [
        { url: 'https://example.org/legacy', title: 'Старая запись', time: '13:00' },
        { url: 'https://auth.openai.com/authorize?state=fixture', title: 'Временный вход' },
        { url: 'http://127.0.0.1:1666/auth/callback?code=sample&state=example', title: 'Временный ответ' },
        { url: 'https://translate.google.com/?text=example', title: 'Временный перевод' },
      ],
    })
  );
  window.calls = [];
  window.ipc = {
    postMessage(raw) {
      const c = JSON.parse(raw);
      window.calls.push(c);
      const reply = (v) => queueMicrotask(() => window.__vela(v));
      if (c.cmd === 'ready')
        reply({ kind: 'ready', version: '0.10.0', windows: true, frame: true, tor: true, testing: true });
      if (c.cmd === 'open')
        reply({
          kind: 'state',
          id: c.id,
          url: c.url,
          title: new URL(c.url).pathname,
          finished: true,
          loading: false,
        });
      if (c.cmd === 'pageTool' && c.action === 'idle')
        reply({ kind: 'pageTool', action: c.action, id: c.id, ok: true });
    },
  };
});
try {
  await page.goto(pathToFileURL(path.resolve('browser/ui/vela.html')).href);
  await $('#query').waitFor();
  assert.equal((await calls('preparePage')).length, 0);
  await $('#query').click();
  assert.equal((await calls('preparePage')).length, 1);
  await key('Escape');
  for (let i = 0; i < 10; i++) await open('https://example.org/piano-' + i);
  assert.equal(await $('.tab').count(), 10, 'grouping must default to off');
  await $('#snack.show [data-do="smart"]').waitFor();
  await action('smart');
  assert.equal(await $('[data-smart="smartTabs"]').isChecked(), false);
  await action('organize');
  assert.equal(await $('.tab').count(), 1);
  assert.equal(await $('.group-count').innerText(), '10');
  await action('organize');
  await dismiss();
  assert.equal(await $('.tab').count(), 10);
  const ids = await $('.tab').evaluateAll((nodes) => nodes.map((n) => Number(n.dataset.id)));
  await action('menu');
  await action('split');
  await action('pairTab:' + ids[0]);
  await dismiss();
  await page.waitForFunction(() => window.calls.find((c) => c.cmd === 'show' && c.layout.beside));
  const pair = () => page.evaluate(() => window.calls.filter((c) => c.cmd === 'show').at(-1).layout);
  const left = await pair();
  assert.equal(left.beside.id, ids[0]);
  assert(left.area.x + left.area.w <= left.beside.area.x);
  await action('swapPanes');
  const right = await pair();
  assert(right.beside.area.x + right.beside.area.w <= right.area.x);
  await action('menu');
  await action('tabs');
  await action('smart');
  await action('sleepNow');
  await page.waitForFunction(() => window.calls.filter((c) => c.cmd === 'close').length === 8);
  const slept = (await calls('close')).map((c) => c.id);
  assert(!slept.includes(ids[0]) && !slept.includes(ids[9]), 'protect both live panes');
  await dismiss();
  await action('expandPane:' + ids[9]);
  await action('tab:' + ids[1]);
  await page.waitForFunction(() => window.calls.filter((c) => c.cmd === 'open').length > 10);
  assert.equal((await calls('open')).at(-1).id, ids[1]);
  await action('info');
  await action('shield');
  const shield = (key) => $('[data-shield="' + key + '"]');
  assert.equal(await shield('all').isChecked(), false);
  await shield('all').click();
  assert.equal((await calls('shield')).at(-1).enabled, true);
  await shield('site').click();
  assert.deepEqual((await calls('shield')).at(-1).exceptions, ['example.org']);
  await action('shieldRemove:0');
  assert.deepEqual((await calls('shield')).at(-1).exceptions, []);
  await shield('all').click();
  await dismiss();
  await action('menu');
  await action('pageTools');
  await action('translateSelection');
  const request = (await calls('pageTool')).at(-1);
  assert.equal(request.action, 'selection');
  await reply({ kind: 'pageTool', ...request, ok: true, text: 'Visible text <img onerror=1>' });
  assert.match(await $('.translate-text').innerText(), /Visible text/);
  assert.equal(await $('.translate-text img').count(), 0);
  await action('translationCancel');
  await action('translatePage');
  await action('translateNow');
  assert.equal(new URL((await calls('open')).at(-1).url).hostname, 'translate.google.com');
  await action('new');
  const n = (await calls('suggest')).length;
  await $('#query').fill('@история piano');
  await page.waitForTimeout(410);
  assert.equal((await calls('suggest')).length, n);
  await key('Enter');
  await $('.recall-set').first().waitFor();
  assert(!JSON.stringify(await calls('assistant')).includes('piano'));
  assert.equal((await calls('preparePage')).length, 1);
  await $('#recall-query').fill('старая');
  assert.match(await $('#recall-results').innerText(), /Старая запись/);
  assert.match(await $('#recall-results').innerText(), /Без даты/);
  await $('#recall-query').fill('вчера старая');
  assert.equal(await $('.recall-set').count(), 0);
  await $('#recall-query').fill('временн');
  assert.equal(await $('.recall-set').count(), 0);
  await dismiss();
  await action('menu');
  await action('devices');
  await action('deviceCode');
  await reply({ kind: 'devices', stage: 'off' });
  await $('#device-ticket').fill('VELA1-' + 'a'.repeat(64));
  await action('deviceJoin');
  assert.equal((await calls('devices')).at(-1).request.op, 'join');
  await reply({ kind: 'devices', stage: 'confirm', code: '000124', name: 'Android' });
  assert.equal(await $('.device-digits').innerText(), '000 124');
  await action('deviceConfirm');
  assert.equal((await calls('devices')).at(-1).request.code, 124);
  const paired = { kind: 'devices', paired: true, stage: 'online', options: {}, common: {}, name: 'Android' };
  await reply(paired);
  assert.equal(await $('[data-device-opt]:checked').count(), 0);
  await $('[data-device-opt="history"]').click();
  assert.equal((await calls('devices')).at(-1).request.op, 'confirm');
  await action('deviceAllow');
  assert.equal((await calls('devices')).at(-1).request.options.history, true);
  await reply({ kind: 'deviceCollect', call: 188, options: { history: true } });
  let packet = (await calls('devices')).at(-1).request;
  assert(packet.pages.some((p) => p.url.includes('piano')));
  assert(!packet.pages.some((p) => p.url.includes('translate.google.com')));
  await reply({ kind: 'deviceCollect', call: 189, options: {} });
  assert.equal((await calls('devices')).at(-1).request.pages.length, 0);
  const fake = {
    category: 'link',
    url: 'https://example.org/peer',
    stamp: 42,
    title: '<script>bad()</script>',
  };
  await reply({ kind: 'deviceApply', call: 7, pages: [fake] });
  await action('deviceInbox');
  assert.equal(await $('#drawer script').count(), 0);
  assert.equal(
    (await calls('open')).some((p) => p.url === fake.url),
    false
  );
  await action('deviceLink:0');
  assert.equal((await calls('open')).at(-1).url, fake.url);
  await dismiss();
  const draft = $('#urlbar');
  await draft.fill('черновик');
  const incoming = Array.from({ length: 128 }, (_, i) => ({
    ...fake,
    category: 'visit',
    url: 'https://example.org/test-' + i,
    stamp: Date.now() - i,
  }));
  await reply({ kind: 'deviceApply', call: 8, pages: incoming });
  assert.equal((await calls('devices')).at(-1).request.added, 128);
  await reply({ kind: 'deviceApply', call: 9, pages: incoming });
  assert.equal((await calls('devices')).at(-1).request.added, 0);
  await reply({ kind: 'deviceApply', call: 10, pages: [{ ...fake, category: 'bookmark', stamp: 0 }] });
  assert.equal(await draft.inputValue(), 'черновик');
  assert.equal(await draft.evaluate((el) => document.activeElement === el), true);
  await key('Escape');
  await action('menu');
  await action('private');
  await dismiss();
  await action('menu');
  assert.equal(await $('#drawer [data-do="devices"],#drawer [data-do="pageTools"]').count(), 0);
  const before = (await calls('devices')).length;
  await reply({ kind: 'deviceCollect', call: 9, options: { history: true } });
  assert.equal((await calls('devices')).length, before);
  assert.deepEqual(errors, []);
  console.log(
    'Workspace · groups default off, offer, split, idle, recall, translation and device consent OK'
  );

  const doc = await browser.newPage();
  await doc.route('https://fixture.invalid/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main><article><p id="p">Visible explanation</p></article></main><form><input type="text" value="private fixture"></form>',
    })
  );
  await doc.goto('https://fixture.invalid/');
  const program = fs.readFileSync('browser/ui/page-tool.js', 'utf8');
  const probe = (name) => doc.evaluate('(' + program + ')(' + JSON.stringify(name) + ')');
  assert.equal((await probe('idle')).ok, false);
  assert.equal((await probe('excerpt')).text, 'Visible explanation');
  await doc.evaluate(() => {
    const s = window.getSelection();
    s.selectAllChildren(document.querySelector('#p'));
  });
  assert.equal((await probe('selection')).text, 'Visible explanation');
  await doc.evaluate(() => (document.querySelector('input').type = 'password'));
  assert.equal((await probe('selection')).text, undefined);
  await doc.close();
} finally {
  await browser.close();
}
