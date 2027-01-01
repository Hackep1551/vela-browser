// Verify the shell works offline and does not decode every theme on startup.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const themes = { north: 'inter', dawn: 'manrope', orbit: 'onest' };
try {
  for (const embedded of [false, true]) {
    const ui = pathToFileURL(
      path.resolve(embedded ? 'browser/ui/vela-windows.html' : 'browser/ui/vela.html')
    ).href;
    for (const [theme, family] of Object.entries(themes)) {
      const page = await browser.newPage({
        locale: 'ru-RU',
        viewport: { width: 1120, height: 740 },
        reducedMotion: 'reduce',
      });
      const assets = new Set();
      const errors = [];
      page.setDefaultTimeout(6000);
      page.on('request', (r) => {
        if (r.url().split('#')[0] === ui || r.url().startsWith('data:')) return;
        if (!r.url().startsWith(new URL('theme/', ui).href)) errors.push('unexpected resource');
        assets.add(path.basename(r.url()));
      });
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('requestfailed', (r) => errors.push(r.failure()?.errorText));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 100));
      });
      await page.addInitScript(() => {
        window.ipc = {
          postMessage(raw) {
            if (JSON.parse(raw).cmd === 'ready')
              queueMicrotask(() =>
                window.__vela({ kind: 'ready', version: '0.10.0', testing: true, privateSupported: true })
              );
          },
        };
      });
      await page.goto(ui + '#' + theme);
      await page.locator('#query').waitFor();
      const loaded = await page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.toLowerCase());
      });
      assert.deepEqual(loaded, [family, family]);
      assert.deepEqual(
        assets,
        new Set(embedded ? [] : [theme + '.webp', family + '-latin.woff2', family + '-cyrillic.woff2'])
      );
      await page.keyboard.press('F2');
      await page.locator('#drawer[open] [data-do="scene:dawn"]').waitFor();
      for (const other of Object.keys(themes)) {
        const thumb = other + '-thumb.webp';
        assert.equal(assets.has(thumb), !embedded, thumb);
        assert.equal(assets.has(other + '.webp'), !embedded && other === theme);
      }
      await page.evaluate(async (themes) => {
        for (const name of themes) {
          const image = new Image();
          image.src = document.body.style
            .getPropertyValue('--' + name)
            .trim()
            .slice(5, -2);
          await image.decode();
          if (image.naturalWidth < 1000) throw Error('invalid wallpaper');
        }
      }, Object.keys(themes));
      if (embedded) assert.equal(assets.size, 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
  console.log('Local and embedded assets · three themes, Latin and Cyrillic fonts, previews OK');
} finally {
  await browser.close();
}
