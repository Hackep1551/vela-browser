import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const errors = [];
try {
  for (const mobile of [false, true]) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 360, height: 720 } : { width: 1280, height: 790 },
      locale: 'ru-RU',
    });
    page.setDefaultTimeout(7500);
    page.setDefaultNavigationTimeout(25000);
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.stack);
    });
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) errors.push('network request');
    });
    await page.addInitScript((mobile) => {
      const api = {
        provider: 'openai',
        base: 'https://api.openai.com/v1',
        hasKey: true,
        model: 'local-choice',
      };
      const account = {
        connected: true,
        active: false,
        email: 'reader@example.invalid',
        models: [
          { slug: 'fixture-1', label: 'First model' },
          { slug: 'fixture-2', label: 'Second model' },
        ],
        welcome: true,
      };
      window.calls = [];
      const push = (data) => queueMicrotask(() => window.__vela(data));
      const status = (info = {}, connection = api, planEvent = true) =>
        push({
          kind: 'aiStatus',
          connection,
          apiConnection: api,
          planEvent,
          plan: { info },
          canRemember: true,
          remembered: true,
        });
      window.ipc = {
        postMessage(raw) {
          const data = JSON.parse(raw);
          window.calls.push(data);
          if (data.cmd === 'ready') {
            push({
              kind: 'ready',
              version: '0.10.0',
              windows: !mobile,
              frame: !mobile,
              android: mobile,
              testing: true,
            });
            status({}, api, false);
          }
          if (data.cmd !== 'assistant') return;
          if (data.request.op === 'plan') {
            const t = data.request.task;
            if (t.action === 'check') status({}, api, true);
            if (t.action === 'login') push({ kind: 'aiPlan', plan: { signing: true, busy: true } });
            if (t.action === 'cancel') push({ kind: 'aiPlan', plan: { info: {} } });
            if (t.action === 'api') status({ ...account, welcome: false });
            if (t.action === 'logout') status({ registered: true });
            if (t.action === 'use')
              status(
                {
                  ...account,
                  welcome: false,
                  active: true,
                  selected: account.models.find((m) => m.slug === t.model),
                },
                {
                  provider: 'chatgpt',
                  base: 'https://api.openai.com/v1',
                  model: t.model,
                  display: account.models.find((m) => m.slug === t.model).label,
                }
              );
          }
        },
      };
      window.signed = () => status(account);
    }, mobile);
    await page.goto(pathToFileURL(path.resolve('browser/ui/vela.html')).href);
    const $ = (q) => page.locator(q);
    const ai = (key) =>
      $('[data-ai="' + key + '"]:visible')
        .first()
        .click();
    await $('#query').waitFor();
    await page.keyboard.press('Control+Shift+a');
    await $('#ai-model-chip').click();
    await page.evaluate(() =>
      window.__vela({
        kind: 'aiStatus',
        connection: null,
        plan: { blocked: true, info: { notice: 'Нет доступа' } },
      })
    );
    await $('[data-ai="planCheck"]').waitFor();
    assert.equal(await $('#ai-key').count(), 0);
    await ai('planCheck');
    await $('#ai-model-chip').click();
    await ai('planLogin');
    await ai('planCancel');
    assert.equal(await $('#ai-model').inputValue(), 'local-choice');
    await ai('planLogin');
    await page.evaluate(() => window.signed());
    await $('.plan-welcome').waitFor();
    if (process.env.VELA_QA_SHOTS)
      await page.screenshot({ path: '.work/v10/plan-' + (mobile ? 'mobile' : 'desktop') + '.png' });
    await $('#plan-model').selectOption('fixture-2');
    await ai('planUse');
    await $('#ai-usage').waitFor();
    assert.match(await $('#ai-model-chip').textContent(), /ChatGPT.*Second model/);
    await $('#ai-model-chip').click();
    assert.equal(await $('#ai-key').count(), 0);
    await ai('planApi');
    await $('#ai-model-chip').waitFor();
    assert.match(await $('#ai-model-chip').textContent(), /local-choice/);
    await $('#ai-model-chip').click();
    await ai('planForget');
    await ai('planLogout');
    await $('[data-ai="planLogin"]').waitFor();
    const actions = await page.evaluate(() =>
      window.calls.filter((c) => c.cmd === 'assistant').map((c) => c.request.task?.action)
    );
    assert.deepEqual(actions, ['check', 'login', 'cancel', 'login', 'use', 'api', 'logout']);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('ChatGPT · explicit choice, cancellation, model and key separation on desktop and Android OK');
} finally {
  await browser.close();
}
