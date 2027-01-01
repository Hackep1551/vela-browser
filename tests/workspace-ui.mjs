// The shell never needs credentials to render sync, recall, preview, or grouping.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({
  viewport: { width: 1230, height: 800 },
  locale: 'ru-RU',
  timezoneId: 'Europe/Moscow',
});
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
  window.keep = [];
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
      if (c.cmd === 'pageTool' && c.action === 'idle' && !window.delayIdle)
        reply({
          kind: 'pageTool',
          action: c.action,
          id: c.id,
          call: c.call,
          ok: !window.keep.includes(c.id),
        });
    },
  };
});
try {
  await page.clock.install({ time: new Date('2026-11-07T23:59:35+03:00') });
  await page.goto(
    pathToFileURL(
      path.resolve(
        process.argv.includes('--webkit') ? 'browser/ui/vela.html' : 'browser/ui/vela-windows.html'
      )
    ).href
  );
  await $('#query').waitFor();
  assert.equal(await $('.hour').textContent(), '23:59');
  const day = await $('.date').textContent();
  await page.clock.fastForward(30_100);
  assert.equal(await $('.hour').textContent(), '00:00');
  assert.notEqual(await $('.date').textContent(), day);
  assert.equal((await calls('preparePage')).length, 0);
  await $('#query').click();
  assert.equal((await calls('preparePage')).length, 1);
  await key('Escape');
  await open('https://example.org/piano-0');
  assert.equal(await $('.alltabs').count(), 0);
  const firstWeb = (await calls('open')).at(-1);
  const firstButton = $('.tab .tabselect');
  await page.waitForFunction(() => document.querySelector('.tabselect')?.title === '/piano-0');
  await firstButton.evaluate((el) => (window.firstIcon = el.firstElementChild));
  const titleUpdate = { kind: 'state', id: firstWeb.id, url: firstWeb.url, title: 'Музыка <i>1</i>' };
  await reply(titleUpdate);
  await page.waitForFunction(
    (title) => document.querySelector('.tabselect')?.title === title,
    titleUpdate.title
  );
  assert(await firstButton.evaluate((el) => el.firstElementChild === window.firstIcon));
  assert.equal(await $('.tab i').count(), 0);
  assert.equal(
    await $('.tabclose').getAttribute('aria-label'),
    'Закрыть вкладку «' + titleUpdate.title + '»'
  );
  await reply({ ...titleUpdate, title: '/piano-0' });
  await $('.tab').evaluate((el) => (window.firstTab = el));
  const loadingState = { ...titleUpdate, title: '/piano-0', loading: true };
  // A slow page shows the spinner, a quick response leaves no delayed animation.
  await reply(loadingState);
  await page.clock.fastForward(210);
  await $('#frame.long-load .load-line.running').waitFor({ state: 'attached' });
  assert.equal(await $('[data-do="stop"]').count(), 1);
  await reply({ ...loadingState, loading: false });
  assert.equal(await $('#frame.long-load').count(), 0);
  await page.evaluate(async (msg) => {
    window.__vela(msg);
    await Promise.resolve();
    if (!document.querySelector('.load-line.running')) throw Error('loading state');
    if (document.querySelector('#frame.long-load')) throw Error('early spinner');
    window.__vela({ ...msg, loading: false });
  }, loadingState);
  await page.clock.fastForward(300);
  assert.equal(await $('#frame.long-load,.load-line.running').count(), 0);
  await page.evaluate(async (msg) => {
    window.__vela(msg);
    await Promise.resolve();
    document.querySelector('.horizontal [data-do="new"]').click();
  }, loadingState);
  await page.clock.fastForward(300);
  assert.equal(await $('#frame.long-load,.load-line.running').count(), 0);
  await reply({ ...loadingState, loading: false });
  await $('#query').fill('https://example.org/piano-1');
  await key('Enter');
  for (let i = 2; i < 10; i++) await open('https://example.org/piano-' + i);
  assert(
    await $('.tab')
      .first()
      .evaluate((el) => el === window.firstTab),
    'reuse the previous tab'
  );
  assert.equal(await $('.alltabs').count(), 1, 'the second tab adds the tab switcher');
  assert.equal(await $('.tab.selected').count(), 1);
  assert.equal(await $('.tabselect[aria-pressed="true"]').count(), 1);
  assert.equal(await $('.tab').count(), 10, 'grouping must default to off');
  await $('#snack.show [data-do="smart"]').waitFor();
  await action('smart');
  assert.equal(await $('[data-smart="smartTabs"]').isChecked(), false);
  await action('organize');
  assert.equal(await $('.tab').count(), 1);
  assert.equal(await $('.group-count').innerText(), '10');
  const groupTitle = await $('.group-count').getAttribute('title');
  const lastWeb = (await calls('open')).at(-1);
  await reply({ ...titleUpdate, id: lastWeb.id, url: lastWeb.url });
  await page.waitForFunction(
    (title) => document.querySelector('.tabselect')?.title === title,
    titleUpdate.title
  );
  assert.equal(await $('.group-count').getAttribute('title'), groupTitle);
  assert.equal(await $('.tabclose').getAttribute('title'), 'Закрыть вкладку «' + titleUpdate.title + '»');
  await reply({ ...titleUpdate, id: lastWeb.id, url: lastWeb.url, title: '/piano-9' });
  await dismiss();
  await $('#urlbar').fill('текст при перегруппировке');
  await reply({
    ...titleUpdate,
    url: 'https://other.example.org/piano-0',
    title: '/piano-0',
    finished: true,
  });
  await page.waitForFunction(() => document.querySelector('.group-count')?.textContent === '9');
  assert.equal(await $('#urlbar').inputValue(), 'текст при перегруппировке');
  assert(await $('#urlbar').evaluate((el) => el === document.activeElement));
  await reply({ ...titleUpdate, title: '/piano-0', finished: true });
  await page.waitForFunction(() => document.querySelector('.group-count')?.textContent === '10');
  await key('Escape');
  await action('tabs');
  await action('smart');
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
  const memory = $('[data-smart="tabSleep"]');
  assert.equal(await memory.isChecked(), false);
  // Three long-lived editors must not prevent the next tabs from going to sleep.
  const drafts = ids.slice(1, 4);
  await page.evaluate((ids) => (window.keep = ids), drafts);
  await memory.click();
  const probes = async () => (await calls('pageTool')).filter((c) => c.action === 'idle').map((c) => c.id);
  await page.clock.fastForward(14 * 60_000);
  assert.deepEqual(await probes(), []);
  await page.clock.fastForward(60_100);
  assert.deepEqual(await probes(), drafts);
  assert.equal((await calls('close')).length, 0);
  await page.clock.fastForward(60_100);
  assert.deepEqual((await probes()).slice(3), ids.slice(4, 7), 'keep scanning past protected editors');
  await page.clock.fastForward(60_100);
  assert.deepEqual(
    (await calls('close')).map((c) => c.id),
    ids.slice(4, 9)
  );
  assert.equal((await probes()).length, 8, 'avoid repeatedly querying the same protected editors');
  await page.evaluate(() => (window.delayIdle = true));
  await page.clock.fastForward(3 * 60_000 + 200);
  const old = (await calls('pageTool')).slice(-3);
  assert.deepEqual(
    old.map((c) => c.id),
    drafts,
    'retry editors after a cooldown'
  );
  await memory.click();
  await reply({ ...old[0], kind: 'pageTool', ok: true });
  assert.equal((await calls('close')).length, 5, 'ignore automatic reply after switching the feature off');
  await action('sleepNow');
  const manual = (await calls('pageTool')).slice(-3);
  assert.deepEqual(
    manual.map((c) => c.id),
    drafts
  );
  for (const c of old) await reply({ ...c, kind: 'pageTool', ok: true });
  assert.equal((await calls('close')).length, 5, 'a late reply cannot complete a new request');
  await $('#drawer').waitFor({ state: 'hidden' });
  await $('#urlbar').fill('текст при выгрузке');
  await $('#urlbar').evaluate((el) => el.setSelectionRange(1, 5));
  for (const c of manual) await reply({ ...c, kind: 'pageTool', ok: true });
  await page.waitForFunction(() => window.calls.filter((c) => c.cmd === 'close').length === 8);
  assert.deepEqual(
    await $('#urlbar').evaluate((el) => [
      document.activeElement === el,
      el.value,
      el.selectionStart,
      el.selectionEnd,
    ]),
    [true, 'текст при выгрузке', 1, 5]
  );
  await key('Escape');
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
  const onlineEvent = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const wakeups = async () => (await calls('devices')).filter((c) => c.request.op === 'networkReady').length;
  await onlineEvent();
  assert.equal(await wakeups(), 0, 'no device network activity before pairing');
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
  await onlineEvent();
  assert.equal(await wakeups(), 0, 'do not force a second sync over a live desktop connection');
  await reply({ ...paired, stage: 'offline' });
  await onlineEvent();
  assert.equal(await wakeups(), 1, 'retry immediately after the network returns');
  await reply(paired);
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
  const peerTime = await page.evaluate(() => Date.now() + 120_000);
  const incoming = Array.from({ length: 128 }, (_, i) => ({
    ...fake,
    category: 'visit',
    url: 'https://example.org/test-' + i,
    stamp: peerTime - i,
  }));
  await reply({ kind: 'deviceApply', call: 8, pages: incoming });
  assert.equal((await calls('devices')).at(-1).request.added, 128);
  await page.clock.fastForward(10_000);
  await reply({ kind: 'deviceApply', call: 9, pages: incoming });
  assert.equal((await calls('devices')).at(-1).request.added, 0);
  await reply({ kind: 'deviceApply', call: 10, pages: [{ ...fake, category: 'bookmark', stamp: 0 }] });
  assert.equal(await draft.inputValue(), 'черновик');
  assert.equal(await draft.evaluate((el) => document.activeElement === el), true);
  await key('Escape');
  await reply({ ...paired, stage: 'offline' });
  await action('menu');
  await action('private');
  await dismiss();
  await action('menu');
  assert.equal(await $('#drawer [data-do="devices"],#drawer [data-do="pageTools"]').count(), 0);
  const before = (await calls('devices')).length;
  await onlineEvent();
  await reply({ kind: 'deviceCollect', call: 9, options: { history: true } });
  assert.equal((await calls('devices')).length, before);
  await page.reload();
  await $('#query').waitFor();
  const burst = await page.evaluate(() => {
    const add = () => document.querySelector('.horizontal [data-do="new"]').click();
    for (let i = 0; i < 38; i++) add();
    const list = document.querySelector('.tablist');
    const running = [...list.children].flatMap((tab) =>
      tab.getAnimations().filter((a) => !('transitionProperty' in a))
    );
    return [
      list.children.length,
      document.querySelectorAll('.tab.selected').length,
      running.length,
      list.clientWidth,
    ];
  });
  assert.deepEqual(burst.slice(0, 2), [38, 1]);
  assert(burst[2] <= Math.ceil(burst[3] / 106) + 1, 'only animate tabs within the visible strip');
  await page.waitForFunction(() => {
    const el = document.querySelector('.tab.selected').getBoundingClientRect();
    const strip = document.querySelector('.tablist').getBoundingClientRect();
    return el.right <= strip.right + 1 && el.left >= strip.left - 1;
  });
  // Closing a background tab must not replace the field while the user edits a URL.
  await $('#urlbar').fill('недописанный запрос');
  const kept = await page.evaluate(() => {
    const input = document.querySelector('#urlbar');
    input.setSelectionRange(2, 7);
    const selected = document.querySelector('.tab.selected');
    const list = document.querySelector('.tablist');
    const first = list.firstElementChild;
    first.dispatchEvent(new PointerEvent('pointerdown', { button: 1, bubbles: true, cancelable: true }));
    return [
      !first.isConnected,
      document.querySelector('.tab.selected') === selected,
      document.activeElement === input,
      input.value,
      input.selectionStart,
      input.selectionEnd,
      list.childElementCount,
    ];
  });
  assert.deepEqual(kept, [true, true, true, 'недописанный запрос', 2, 7, 37]);
  await key('Escape');
  const closing = await page.evaluate(() => {
    const list = document.querySelector('.tablist');
    const first = list.firstElementChild;
    for (let i = 0; i < 36; i++) {
      const next = list.lastElementChild.previousElementSibling;
      list.querySelector('.selected .tabclose').click();
      if (next !== list.querySelector('.selected') || !next.querySelector('.tabselect[aria-pressed="true"]'))
        throw Error('wrong tab after close');
    }
    return [list.childElementCount, first.isConnected, document.querySelectorAll('.alltabs').length];
  });
  assert.deepEqual(closing, [1, true, 0]);
  await action('new');
  assert.equal(await $('.alltabs').count(), 1);
  await action('flip');
  await $('#side').waitFor();
  assert.equal(await $('.dock-title span').textContent(), '2');
  await $('#side .tab.selected .tabclose').click();
  assert.equal(await $('.dock-title span').textContent(), '1');
  await $('#side .tab.selected .tabclose').click();
  assert.equal(await $('.dock-title span').textContent(), '0');
  assert.equal(await $('.tab').count(), 0);
  await $('#query').waitFor();
  await action('flip');
  await open('https://example.org/one');
  await open('https://example.org/two');
  await open('https://example.org/three');
  await action('tabs');
  await action('smart');
  await action('organize');
  await dismiss();
  assert.equal(await $('.group-count').textContent(), '3');
  await $('.tab.selected .tabclose').click();
  assert.equal(await $('.group-count').textContent(), '2');
  assert.equal(await $('#urlbar').inputValue(), 'https://example.org/two');
  await $('.tab.selected .tabclose').click();
  assert.equal(await $('.group-count').count(), 0);
  assert.equal(await $('.alltabs').count(), 0);
  assert.equal(await $('#urlbar').inputValue(), 'https://example.org/one');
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
  await doc.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
  assert.equal((await probe('idle')).ok, false);
  assert.equal((await probe('excerpt')).text, 'Visible explanation');
  await doc.evaluate(() => {
    const s = window.getSelection();
    s.selectAllChildren(document.querySelector('#p'));
  });
  assert.equal((await probe('selection')).text, 'Visible explanation');
  await doc.evaluate(() => (document.querySelector('input').type = 'password'));
  assert.equal((await probe('selection')).text, undefined);
  await doc.evaluate(() => document.querySelector('form').remove());
  assert.equal((await probe('idle')).ok, true);
  await doc.evaluate(() => {
    const audio = document.createElement('audio');
    Object.defineProperty(audio, 'paused', { value: false });
    document.body.append(audio);
  });
  assert.equal((await probe('idle')).ok, false, 'playing audio keeps a background page alive');
  await doc.evaluate(() => {
    for (let i = 0; i < 48; i++) document.body.prepend(document.createElement('video'));
  });
  assert.equal((await probe('idle')).ok, false, 'a player beyond the scan limit is still protected');
  await doc.close();
} finally {
  await browser.close();
}
