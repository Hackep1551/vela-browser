import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const shell = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const day = 86400000;
const page = await browser.newPage({
  viewport: { width: 1220, height: 820 },
  locale: 'ru-RU',
  reducedMotion: 'reduce',
});
const q = (sel) => page.locator(sel);
const action = (name) =>
  q('[data-do="' + name + '"]:visible')
    .first()
    .click();
const checks = () => page.evaluate(() => window.calls.filter((c) => c.cmd === 'checkUpdates'));
const opened = () => page.evaluate(() => window.calls.filter((c) => c.cmd === 'open'));
const reply = (result) => page.evaluate((result) => window.__vela({ kind: 'release', result }), result);
const offer = q('#release-offer');
const failures = [];
page.on('pageerror', (error) => failures.push(error.message));
page.on('request', (req) => {
  if (/^https?:/.test(req.url())) failures.push('network request');
});
page.setDefaultTimeout(4000);
page.setDefaultNavigationTimeout(30000);
await page.clock.install();
await page.addInitScript(() => {
  window.calls = [];
  window.ipc = {
    postMessage(data) {
      const call = JSON.parse(data);
      window.calls.push(call);
      if (call.cmd === 'ready')
        queueMicrotask(() =>
          window.__vela({
            kind: 'ready',
            windows: true,
            inAppUpdate: window.direct === true,
            version: window.direct ? '0.7.0' : '0.5.0',
          })
        );
    },
  };
});
async function about() {
  await action('menu');
  await action('help');
  await q('[data-do="releaseCheck"]').waitFor();
}
async function close() {
  await q('#drawer [data-do="dismiss"]').click();
  await q('dialog[open]').waitFor({ state: 'hidden' });
}
try {
  await page.goto(shell);
  await q('#query').waitFor();
  assert.equal((await checks()).length, 0);
  await page.keyboard.press('Control+t');
  await page.keyboard.press('Control+Shift+N');
  await q('.private-tag').waitFor();
  await page.clock.fastForward(11000);
  assert.deepEqual(await checks(), []);
  await action('menu');
  await action('help');
  assert.equal(await q('[data-do="releaseCheck"]').count(), 0);
  await close();
  await page.keyboard.press('Control+1');
  await page.waitForFunction(() => window.calls.some((c) => c.cmd === 'checkUpdates'));
  assert.deepEqual(await checks(), [{ cmd: 'checkUpdates' }]);
  await reply({ status: 'available', tag: 'v0.10.0', html_url: 'https://example.org/' });
  await offer.waitFor();
  for (const width of [360, 640, 1220]) {
    await page.setViewportSize({ width, height: 750 });
    const fits = await page.evaluate(() => {
      const banner = document.querySelector('#release-offer'),
        web = document.querySelector('#web');
      return (
        banner.scrollWidth <= banner.offsetWidth &&
        banner.getBoundingClientRect().bottom <= web.getBoundingClientRect().top
      );
    });
    assert.ok(fits, 'update banner at ' + width);
  }
  assert.deepEqual(await opened(), []);
  assert.match(await offer.innerText(), /0\.10\.0/);
  await page.keyboard.press('Control+Shift+N');
  await offer.waitFor({ state: 'hidden' });
  await page.keyboard.press('Control+1');
  await offer.waitFor();
  await action('releaseLater');
  await offer.waitFor({ state: 'hidden' });
  await page.reload();
  await q('#query').waitFor();
  await page.clock.fastForward(12000);
  assert.deepEqual(await checks(), []);
  assert.equal(await offer.isVisible(), false);
  await page.clock.fastForward(day);
  assert.equal((await checks()).length, 1);
  await reply({ status: 'available', tag: 'v0.10.0' });
  await offer.waitFor();
  await about();
  await action('releaseSkip');
  await close();
  assert.equal(await offer.isVisible(), false);
  await page.clock.fastForward(day + 10);
  await reply({ status: 'available', tag: 'v0.10.0' });
  assert.equal(await offer.isVisible(), false);
  await page.clock.fastForward(day + 10);
  await reply({ status: 'available', tag: 'v0.10.1' });
  await offer.waitFor();
  assert.deepEqual(await opened(), []);
  await action('releaseOpen');
  assert.deepEqual(
    (await opened()).map(({ private: priv, url }) => [priv, url]),
    [[false, 'https://github.com/Hackep1551/vela-browser/releases/tag/v0.10.1']]
  );
  await about();
  await q('#release-auto').uncheck();
  await close();
  await page.reload();
  await q('#query').waitFor();
  await page.clock.fastForward(2 * day);
  assert.deepEqual(await checks(), []);
  await about();
  assert.equal(await q('#release-auto').isChecked(), false);
  await action('releaseCheck');
  assert.equal(await q('[data-do="releaseCheck"]').isDisabled(), true);
  await reply({ status: 'available', tag: 'v1.0.0/../../other' });
  await q('.release-card[data-state="failed"]').waitFor();
  assert.equal(await q('[data-do="releaseOpen"]').count(), 0);
  for (const status of ['empty', 'limited', 'current']) {
    await action('releaseCheck');
    await reply({ status });
    await q('.release-card[data-state="' + status + '"]').waitFor();
  }
  await action('releaseCheck');
  await page.clock.fastForward(19000);
  await q('.release-card[data-state="failed"]').waitFor();
  assert.deepEqual(await opened(), []);
  await page.reload();
  await q('#query').waitFor();
  await about();
  await q('.release-card[data-state="failed"]').waitFor();
  await q('#release-auto').check();
  await close();
  await page.context().setOffline(true);
  await page.clock.fastForward(day + 10);
  assert.deepEqual(await checks(), []);
  await page.context().setOffline(false);
  await page.waitForFunction(() => window.calls.some((c) => c.cmd === 'checkUpdates'));
  await reply({ status: 'current' });
  assert.equal(await offer.isVisible(), false);
  await page.addInitScript(() => {
    window.direct = true;
  });
  await page.reload();
  await q('#query').waitFor();
  const messages = (name) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), name);
  const installation = (data) =>
    page.evaluate((msg) => window.__vela({ kind: 'installation', ...msg }), data);
  await page.clock.fastForward(12000);
  await reply({ status: 'available', tag: 'v0.8.0' });
  await offer.waitFor();
  await action('releaseInstall');
  await q('[data-do="releaseConfirm"]').waitFor();
  assert.deepEqual(await messages('installUpdate'), []);
  await action('releaseCancel');
  await close();
  assert.deepEqual(await messages('installUpdate'), []);
  await action('releaseInstall');
  await action('releaseConfirm');
  assert.deepEqual(await messages('installUpdate'), [{ cmd: 'installUpdate', tag: 'v0.8.0' }]);
  await installation({ status: 'progress', percent: 45 });
  await installation({ status: 'progress', percent: 67 });
  assert.equal(await q('.release-card progress').getAttribute('value'), '67');
  await action('releaseCancel');
  assert.deepEqual(await messages('cancelUpdate'), [{ cmd: 'cancelUpdate' }]);
  await installation({ status: 'failed', reason: 'canceled' });
  await action('releaseInstall');
  await action('releaseConfirm');
  await installation({ status: 'failed', reason: 'invalid' });
  assert.match(await q('.release-card').innerText(), /подпись/);
  assert.deepEqual(await messages('restartUpdate'), []);
  await action('releaseInstall');
  await action('releaseConfirm');
  await installation({ status: 'prepared' });
  assert.deepEqual(await messages('restartUpdate'), [{ cmd: 'restartUpdate' }]);
  assert.deepEqual(await opened(), []);
  assert.deepEqual(failures, []);
  console.log(
    'Release checks passed · daily timer, privacy, postponed and skipped tags, manual check, destination, offline mode'
  );
} finally {
  await browser.close();
}
