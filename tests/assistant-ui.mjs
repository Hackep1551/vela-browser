// Visual regression test for the actual bundled shell. The host stub never opens a site.
// Browser, HTTP, IPC and cursor integration are tested separately by the native --check.
import { chromium, webkit } from 'playwright';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const channel = process.argv.includes('--webkit') ? 'webkit' : 'chrome';
const browser =
  channel === 'webkit' ? await webkit.launch() : await chromium.launch({ channel, headless: true });
const shell = pathToFileURL(path.resolve('browser/ui/vela.html')).href;
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU' });
const page = await ctx.newPage(),
  errors = [];
const q = (selector) => page.locator(selector);
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (event) => {
  if (event.type() === 'error') errors.push(event.text().slice(0, 150));
});
page.on('request', (req) => {
  if (/^https?:/.test(req.url())) errors.push('unexpected network request');
});
page.setDefaultTimeout(3900);
page.setDefaultNavigationTimeout(30000);
fs.mkdirSync('dist/tests', { recursive: true });
await page.addInitScript(() => {
  window.ipc = {
    postMessage(data) {
      const { cmd, request } = JSON.parse(data);
      const push = (msg) => queueMicrotask(() => window.__vela(msg));
      if (cmd === 'ready') {
        push({ kind: 'ready', version: 'test', windows: true, testing: true });
        push({ kind: 'aiStatus', connection: null, canRemember: true, remembered: false });
      }
      if (cmd === 'assistant' && request.op === 'configure') {
        const { provider, model, base } = request.connection;
        push({
          kind: 'aiStatus',
          connection: { provider, model, base, hasKey: false },
          canRemember: true,
          remembered: false,
        });
      }
      if (cmd === 'assistant' && request.op === 'complete') {
        push({
          kind: 'aiEnd',
          run: request.run,
          reply: { text: '**Ответ** <img> [источник](https://example.org/)' },
        });
      }
    },
  };
});
const snap = async (name) => {
  await page.mouse.move(5, 3);
  await page.waitForTimeout(370);
  await page.screenshot({ path: 'dist/tests/ai-' + name + '.png' });
};
async function fits(name) {
  await page.evaluate(() =>
    Promise.all(
      ['#web', '#assistant'].flatMap((sel) =>
        document
          .querySelector(sel)
          .getAnimations()
          .map((anim) => anim.finished.catch(() => {}))
      )
    )
  );
  const result = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const visible = (e) => e.getClientRects().length;
    const bounds = r('#assistant'),
      web = r('#web');
    const controls = Array.from(
      document.querySelectorAll(
        '#assistant button,#assistant input,#assistant select,#assistant textarea,.toolbar .extras button'
      )
    ).filter(visible);
    return {
      diff: Math.abs(web.right - bounds.left),
      overflow: controls
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.right > innerWidth + 1 ||
            box.left < 0 ||
            (el.closest('#assistant') && box.left < bounds.left - 1)
          );
        })
        .map((el) => el.id || el.dataset.ai || el.dataset.do),
      width: bounds.width,
      height: bounds.height,
    };
  });
  assert.ok(result.width > 300 && result.height > 240 && result.diff < 2, JSON.stringify({ name, result }));
  assert.deepEqual(result.overflow, [], name);
}
try {
  for (const skin of ['north', 'dawn', 'orbit']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('about:blank');
    await page.goto(shell + '#' + skin);
    await page.waitForFunction((s) => document.body.dataset.theme === s, skin);
    await page.keyboard.press('Control+Shift+A');
    await q('#ai-config').waitFor();
    await fits(skin + ' setup');
    await snap(skin + '-setup');
    await q('#ai-provider').selectOption('custom');
    await q('#ai-base').fill('http://localhost:11434/v1');
    await q('#ai-model').fill('local-model');
    await q('#ai-connect').click();
    await q('#ai-question').waitFor();
    assert.equal(await q('[data-ai=tools]').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await q('.ai-tools [data-ai=search]').evaluate((el) => el.classList.contains('ai-available')),
      true
    );
    assert.match(await q('#ai-mode-info').innerText(), /Поиск и управление включены/);
    await q('.ai-tools [data-ai=search]').click();
    assert.equal(await q('.ai-tools [data-ai=search]').getAttribute('aria-pressed'), 'true');
    await q('[data-ai=noSearch]').click();
    assert.equal(await q('[data-ai=tools]').getAttribute('aria-pressed'), 'true');
    await q('[data-ai="tools"]').click();
    await q('#ai-question').fill('Зайди на ютуб и включи ролик');
    assert.match(await q('#ai-mode-info').innerText(), /управление включены/);
    await q('[data-ai="new"]').click();
    assert.equal(await q('[data-ai=tools]').getAttribute('aria-pressed'), 'true');
    if (skin === 'north') {
      await page.evaluate(() => localStorage.setItem('vela-tools-enabled', 'false'));
      await page.reload();
      await page.keyboard.press('Control+Shift+A');
      await q('#ai-provider').selectOption('custom');
      await q('#ai-base').fill('http://localhost:11434/v1');
      await q('#ai-model').fill('local-model');
      await q('#ai-connect').click();
      await q('#ai-question').waitFor();
      assert.equal(await q('[data-ai=tools]').getAttribute('aria-pressed'), 'true');
    }
    await q('[data-ai="tools"]').click();
    await snap(skin + '-chat');
    for (const [width, height] of [
      [1280, 720],
      [980, 650],
      [750, 590],
      [540, 420],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(115);
      await fits(skin + ' ' + width);
      if (width === 980 || width === 540) await snap(skin + '-' + width);
    }
    await q('[data-ai="guide"]').click();
    assert.equal(await q('[data-ai=tools]').getAttribute('aria-pressed'), 'true');
    await q('#ai-question').fill('Диалог');
    await q('#ai-question').press('Shift+Enter');
    assert.ok((await q('#ai-question').inputValue()).includes('\n'));
    await q('#ai-question').press('Enter');
    await q('.ai-reply .ai-source').waitFor({ state: 'attached' });
    assert.equal(await q('#ai-log img').count(), 0);
    await page.evaluate(() => window.__vela({ kind: 'aiSuspended' }));
    assert.match(await q('#ai-log').innerText(), /Диалог/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await q('[data-ai="close"]').click();
    await q('#assistant').waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () => document.querySelector('#web').getBoundingClientRect().right === innerWidth
    );
    assert.equal(await q('#web').evaluate((n) => n.getBoundingClientRect().right), 1440);
    await q('.ai-tool').click();
    assert.ok((await q('#ai-log').innerText()).includes('Диалог'));
    await q('[data-ai="new"]').click();
    assert.equal(await q('#ai-log').innerText(), '');
    await page.keyboard.press('Control+Shift+N');
    await q('#assistant').waitFor({ state: 'hidden' });
    assert.equal(await q('.ai-tool').count(), 0);
    console.log('Checked ' + skin + ' · 5 window sizes, setup, side panel, hotkeys and private tabs');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
