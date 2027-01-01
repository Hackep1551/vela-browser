// Large collections should stay usable and only explicitly checked items enter the manual queue.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const errors = [];
try {
  for (const android of [false, true]) {
    const page = await browser.newPage({
      viewport: android ? { width: 360, height: 736 } : { width: 1110, height: 750 },
      locale: 'ru-RU',
      reducedMotion: 'reduce',
      hasTouch: android,
    });
    const $ = (s) => page.locator(s);
    const click = (cmd) =>
      $('[data-do="' + cmd + '"]:visible')
        .first()
        .click();
    page.setDefaultTimeout(6500);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push('unexpected network request');
    });
    await page.addInitScript((android) => {
      const bookmarks = Array.from({ length: 6000 }, (_, i) => ({
        title: 'Маршрут ' + i,
        url: 'https://example.org/paths/' + i,
      }));
      bookmarks[8].url = 'https://example.org/oauth/callback?state=sample&code=fixture';
      bookmarks[9].url = 'https://inside.local/';
      if (!localStorage.getItem('vela-browser.v1'))
        localStorage.setItem('vela-browser.v1', JSON.stringify({ bookmarks }));
      window.sent = [];
      window.ipc = {
        postMessage(raw) {
          const c = JSON.parse(raw);
          if (c.cmd === 'ready')
            queueMicrotask(() => window.__vela({ kind: 'ready', version: '0.10.0', testing: true, android }));
          if (c.cmd === 'devices') window.sent.push(c.request);
        },
      };
    }, android);
    await page.goto(pathToFileURL(path.resolve('browser/ui/vela.html')).href);
    await $('#query').waitFor();
    const reply = (msg) => page.evaluate((msg) => window.__vela(msg), msg);
    const peer = { kind: 'devices', stage: 'online', paired: true, options: {}, common: {}, name: 'Vela' };
    await reply(peer);
    await click('menu');
    await click('devices');
    await click('devicePick');
    const filter = $('#device-filter');
    const items = $('[data-device-item]');
    const send = $('[data-do="deviceSend"]');
    const select = async () => {
      const item = items.first();
      const title = await item.locator('..').innerText();
      await item.check();
      return title.match(/Маршрут (\d+)/)[1];
    };
    assert.equal(await items.count(), 48);
    assert(await send.isDisabled());
    assert.match(await $('#device-results .library-nav').innerText(), /из 5998/);
    assert.equal(await $('.drawbody').evaluate((el) => el.scrollWidth > el.clientWidth), false);
    const first = await select();
    await click('devicePage:1');
    const next = await select();
    assert.notEqual(first, next);
    await filter.fill('маршрут 5999');
    assert.equal(await items.count(), 1);
    const last = await select();
    assert.equal(last, '5999');
    await reply({ ...peer, sent: 20 });
    assert.match(await send.innerText(), /3/);
    await filter.fill('inside.local');
    assert.equal(await items.count(), 0);
    await filter.fill('oauth');
    assert.equal(await items.count(), 0);
    await click('deviceReview');
    assert.equal(await items.count(), 3, 'review includes selections outside the current filter');
    assert.equal(await filter.inputValue(), '');
    await click('deviceReview');
    assert(await items.first().isChecked());
    await items.first().uncheck();
    await click('devicePage:1');
    assert(await items.first().isChecked());
    await click('deviceSend');
    const queued = await page.evaluate(() => JSON.parse(localStorage.getItem('vela.inbox.v1')).pending);
    assert.deepEqual(
      queued.map((p) => p.url),
      [next, last].map((i) => 'https://example.org/paths/' + i)
    );
    assert(queued.every((p) => p.category === 'star'));
    await click('devicePick');
    assert(await send.isDisabled());
    await click('deviceBack');
    await page.keyboard.press('Escape');

    const collect = (id, incremental) =>
      page.evaluate(
        ({ id, incremental }) => {
          window.sent = [];
          window.__vela({ kind: 'deviceCollect', options: { bookmarks: true }, call: id, incremental });
          const packets = window.sent.filter((m) => m.op === 'pages');
          if (!packets.at(-1).last || packets.some((m) => m.pages.length > 128)) throw Error('batch size');
          return packets.flatMap((m) => m.pages).length;
        },
        { id, incremental }
      );
    assert.equal(await collect(1, false), 6000);
    assert.equal(await collect(2, true), 2, 'only the two queued items should remain');
    await reply({ kind: 'deviceDelivered', ids: queued.map((p) => p.stamp) });
    assert.equal(await collect(3, true), 0);

    const visit = {
      category: 'visit',
      url: 'https://example.org/project',
      stamp: 1700000000000,
      title: 'Тест',
    };
    const applied = async (call, pages) => {
      await reply({ kind: 'deviceApply', call, pages });
      return page.evaluate(() => window.sent.at(-1));
    };
    assert.equal((await applied(4, [visit, { ...visit, url: 'http://127.0.0.1/' }])).ok, false);
    assert.equal((await applied(5, [visit])).added, 1, 'a rejected batch must not mutate history');
    assert.equal((await applied(6, [visit])).added, 0);
    const history = await page.evaluate(() => JSON.parse(localStorage.getItem('vela-browser.v1')).history);
    assert.equal(history.length, 1);
    assert.match(history[0].time, /^\d{2}:\d{2}$/);
    // Receiving a batch must not interrupt a search that is already in progress.
    await $('#drawer').waitFor({ state: 'hidden' });
    const more = Array.from({ length: 12 }, (_, i) => ({
      ...visit,
      url: visit.url + '/' + i,
      stamp: visit.stamp + i,
    }));
    assert.equal((await applied(7, more)).added, 12);
    await click('menu');
    await $('#drawer [data-do="history"]').click();
    const query = $('#library-filter');
    await query.fill('маршрут');
    await query.evaluate((el) => {
      window.liveFilter = el;
      el.setSelectionRange(2, 5);
    });
    const match = { ...visit, title: 'Маршрут на выходные', url: visit.url + '/new' };
    assert.equal((await applied(8, [match])).added, 1);
    assert.equal(await $('#library-results .listing').count(), 1);
    assert.equal(await query.inputValue(), 'маршрут');
    assert.deepEqual(
      await query.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd]),
      [true, 2, 5]
    );
    assert(await query.evaluate((el) => el === window.liveFilter));
    assert.equal((await applied(9, [{ ...match, category: 'link', stamp: 1 }])).added, 1);
    assert(await query.evaluate((el) => el === window.liveFilter && el === document.activeElement));

    const extra = {
      ...visit,
      url: 'https://www.google.com/search?q=fixture-only',
      stamp: visit.stamp + 1000,
    };
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'vela-browser.v1' && value.includes('fixture-only')) {
          Storage.prototype.setItem = save;
          throw new DOMException('Storage is full', 'QuotaExceededError');
        }
        return save.call(this, key, value);
      };
    });
    const beforeFailure = await page.evaluate(() => localStorage.getItem('vela.inbox.v1'));
    const extraLink = { ...visit, category: 'link', url: visit.url + '/queued', stamp: 42 };
    assert.equal((await applied(10, [extraLink, extra])).ok, false);
    assert.equal(await page.evaluate(() => localStorage.getItem('vela.inbox.v1')), beforeFailure);
    assert.equal((await applied(11, [extra])).added, 1, 'retry the same visit after storage recovers');
    assert.equal(await $('.past-searches').count(), 1);
    assert.equal((await applied(12, [extra])).added, 0);
    await page.keyboard.press('Escape');
    if (await $('#drawer').isVisible()) await page.keyboard.press('Escape');
    await $('#drawer').waitFor({ state: 'hidden' });
    await click('menu');
    await $('#drawer [data-do="bookmarks"]').click();
    await query.fill('Маршрут 5999');
    await $('#drawer [data-do="delsaved:5999"]').click();
    await query.fill('Вторая закладка');
    const bookmark = { ...visit, category: 'bookmark', title: 'Вторая закладка', stamp: 0 };
    assert.equal((await applied(13, [bookmark])).added, 1);
    assert.equal(await $('#library-results .listing').count(), 1);
    assert(await query.evaluate((el) => el === document.activeElement));
    const ahead = await page.evaluate(() => Date.now() + 60_000);
    const skewed = [
      { ...visit, url: visit.url + '/skew', stamp: ahead },
      { ...visit, url: visit.url + '/bad-date', stamp: ahead + 172_800_000 },
    ];
    assert.equal((await applied(14, skewed)).added, 2);
    await page.reload();
    await $('#query').waitFor();
    await reply(peer);
    assert.equal((await applied(15, skewed)).added, 0, 'clock skew must not duplicate visits after restart');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vela-browser.v1')).history);
    assert.equal(saved.filter((p) => p.url.endsWith('/skew')).length, 1);
    assert.equal(saved.find((p) => p.url.endsWith('/skew')).visited, ahead);
    assert.equal(saved.find((p) => p.url.endsWith('/bad-date')).visited, undefined);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Device picker · 6000 bookmarks, search, paging, consent and incremental sync OK');
} finally {
  await browser.close();
}
